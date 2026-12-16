// #secure
import { fork, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { THRESHOLDS, type AllowedMime } from '../config/constants.js';
import { config } from '../config/env.js';
import { errorKind, logger } from '../lib/logger.js';
import type { InspectResult, PrepareResult, WorkerRequest, WorkerResponse } from './types.js';

/**
 * A fixed-size pool of contained analysis processes.
 *
 * Containment mechanisms actually enforced here:
 *  - separate OS process per slot (a decoder crash or hang never takes down the API);
 *  - V8 heap ceiling via --max-old-space-size;
 *  - per-task absolute wall-clock deadline: on overrun the child is SIGKILLed and respawned;
 *  - minimal environment (no S3/DB credentials are inherited by the parser process);
 *  - stdout/stderr discarded (no unbounded diagnostic capture).
 * Native (libvips/libheif/WASM) memory, CPU quota, no-egress and read-only FS are NOT
 * enforceable portably from Node — they belong to the deployment layer (cgroup/container
 * limits, egress NetworkPolicy). See README "Security controls".
 */

type TaskInput = { kind: 'prepare'; input: Uint8Array; detectedMime: AllowedMime } | { kind: 'inspect'; jpeg: Uint8Array };

interface Pending {
  request: WorkerRequest;
  resolve: (value: WorkerResponse) => void;
  reject: (reason: Error) => void;
}

interface Slot {
  id: number;
  child: ChildProcess | null;
  ready: boolean;
  current: (Pending & { timer: NodeJS.Timeout }) | null;
  restartDelayMs: number;
}

const selfPath = fileURLToPath(import.meta.url);
const isTsRuntime = selfPath.endsWith('.ts');
const workerEntry = path.resolve(path.dirname(selfPath), '..', 'workers', isTsRuntime ? 'analysis.worker.ts' : 'analysis.worker.js');

export class WorkerPool {
  private readonly slots: Slot[] = [];
  private readonly waiting: Pending[] = [];
  private stopping = false;

  constructor(private readonly size: number) {}

  start(): void {
    for (let i = 0; i < this.size; i++) {
      const slot: Slot = { id: i, child: null, ready: false, current: null, restartDelayMs: 500 };
      this.slots.push(slot);
      this.spawn(slot);
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    for (const pending of this.waiting.splice(0)) pending.reject(new Error('WorkerPoolStopped'));
    for (const slot of this.slots) {
      if (slot.current) {
        clearTimeout(slot.current.timer);
        slot.current.reject(new Error('WorkerPoolStopped'));
        slot.current = null;
      }
      slot.child?.kill('SIGKILL');
    }
  }

  async prepare(input: Uint8Array, detectedMime: AllowedMime): Promise<PrepareResult> {
    const response = await this.run({ kind: 'prepare', input, detectedMime });
    if (!response.ok || response.kind !== 'prepare') throw new Error('WorkerTaskFailed');
    return validatePrepare(response.result);
  }

  async inspect(jpeg: Uint8Array): Promise<InspectResult> {
    const response = await this.run({ kind: 'inspect', jpeg });
    if (!response.ok || response.kind !== 'inspect') throw new Error('WorkerTaskFailed');
    return validateInspect(response.result);
  }

  private run(task: TaskInput): Promise<WorkerResponse> {
    if (this.stopping) return Promise.reject(new Error('WorkerPoolStopped'));
    return new Promise((resolve, reject) => {
      const request = { ...task, taskId: randomUUID() } as WorkerRequest;
      this.waiting.push({ request, resolve, reject });
      this.dispatch();
    });
  }

  private dispatch(): void {
    for (const slot of this.slots) {
      if (this.waiting.length === 0) return;
      if (!slot.ready || slot.current || !slot.child) continue;
      const pending = this.waiting.shift()!;
      const timer = setTimeout(() => this.onTimeout(slot), config.WORKER_TASK_TIMEOUT_MS);
      slot.current = { ...pending, timer };
      slot.child.send(pending.request, (err) => {
        if (err) this.failCurrent(slot, 'WorkerSendFailed');
      });
    }
  }

  private spawn(slot: Slot): void {
    if (this.stopping) return;
    const child = fork(workerEntry, [], {
      execArgv: [...(isTsRuntime ? ['--import', 'tsx'] : []), `--max-old-space-size=${config.WORKER_MAX_OLD_SPACE_MB}`],
      // Minimal environment: the parser process never receives DB or S3 credentials.
      env: { NODE_ENV: config.NODE_ENV },
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      serialization: 'advanced',
    });
    slot.child = child;
    slot.ready = false;

    child.on('message', (message: unknown) => this.onMessage(slot, child, message));
    child.on('exit', (code, signal) => {
      if (slot.child !== child) return;
      slot.child = null;
      slot.ready = false;
      this.failCurrent(slot, 'WorkerExited');
      if (this.stopping) return;
      logger.warn({ event: 'worker.exit', slot: slot.id, code, signal }, 'analysis worker exited');
      const delay = slot.restartDelayMs;
      slot.restartDelayMs = Math.min(slot.restartDelayMs * 2, 30_000);
      setTimeout(() => this.spawn(slot), delay).unref();
    });
    child.on('error', (err) => {
      logger.error({ event: 'worker.error', slot: slot.id, kind: errorKind(err) }, 'analysis worker error');
    });
  }

  private onMessage(slot: Slot, child: ChildProcess, message: unknown): void {
    if (slot.child !== child || typeof message !== 'object' || message === null) return;
    const msg = message as Record<string, unknown>;
    if ('ready' in msg) {
      if (msg.ready === true) {
        slot.ready = true;
        slot.restartDelayMs = 500;
        logger.info({ event: 'worker.ready', slot: slot.id }, 'analysis worker ready');
        this.dispatch();
      }
      return;
    }
    const current = slot.current;
    if (!current || msg.taskId !== current.request.taskId) return;
    clearTimeout(current.timer);
    slot.current = null;
    current.resolve(msg as unknown as WorkerResponse);
    this.dispatch();
  }

  private onTimeout(slot: Slot): void {
    logger.warn({ event: 'worker.timeout', slot: slot.id }, 'analysis task exceeded deadline; killing worker');
    this.failCurrent(slot, 'WorkerTimeout');
    // Kill the process: a hung decoder cannot be cancelled in-process.
    slot.child?.kill('SIGKILL');
  }

  private failCurrent(slot: Slot, reason: string): void {
    const current = slot.current;
    if (!current) return;
    clearTimeout(current.timer);
    slot.current = null;
    current.reject(new Error(reason));
  }
}

/** The worker's output is untrusted too: validate shape and ranges before use. */
function validateInspect(result: InspectResult): InspectResult {
  const { blurScore, faceCount, faceAreaRatio } = result;
  if (
    typeof blurScore !== 'number' || !Number.isFinite(blurScore) || blurScore < 0 ||
    !Number.isInteger(faceCount) || faceCount < 0 || faceCount > 100 ||
    typeof faceAreaRatio !== 'number' || !Number.isFinite(faceAreaRatio) || faceAreaRatio < 0 || faceAreaRatio > 1
  ) {
    throw new Error('WorkerResultRejected');
  }
  return { blurScore, faceCount, faceAreaRatio };
}

function validatePrepare(result: PrepareResult): PrepareResult {
  if (result.outcome === 'undecodable') return result;
  const { width, height, normalized, dHash } = result;
  if (
    !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
    width * height > THRESHOLDS.maxInputPixels ||
    !(normalized instanceof Uint8Array) || normalized.byteLength === 0 || normalized.byteLength > 40 * 1024 * 1024 ||
    typeof dHash !== 'string' || !/^[0-9a-f]{16}$/.test(dHash)
  ) {
    throw new Error('WorkerResultRejected');
  }
  return result;
}
// #secure
