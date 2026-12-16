// #secure
import { isAllowedMime, UPLOAD_LIMITS } from '../config/constants.js';
import type { WorkerReady, WorkerRequest, WorkerResponse } from '../queue/types.js';
import { detectFaces, initFaceDetector } from './faceDetector.js';
import { computeBlurVariance, prepareImage, toDetectorInput } from './imageAnalysis.js';

/**
 * Contained analysis process (FU-6c). Forked by WorkerPool with a V8 heap ceiling, a
 * minimal environment and a per-task wall-clock deadline enforced by the parent (which
 * kills this process on overrun). Every IPC message is untrusted input and is validated
 * here before use (FU-6d). Errors are reported as a bare failure — no exception text
 * crosses the boundary.
 */

const TASK_ID = /^[0-9a-f-]{36}$/;
const MAX_JPEG_BYTES = 40 * 1024 * 1024;

function send(message: WorkerResponse | WorkerReady): void {
  if (process.send) process.send(message);
}

function isBytes(value: unknown, max: number): value is Uint8Array {
  return value instanceof Uint8Array && value.byteLength > 0 && value.byteLength <= max;
}

function toBuffer(bytes: Uint8Array): Buffer {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

async function handle(raw: unknown): Promise<void> {
  if (typeof raw !== 'object' || raw === null) return;
  const msg = raw as Partial<WorkerRequest>;
  if (typeof msg.taskId !== 'string' || !TASK_ID.test(msg.taskId)) return;
  const taskId = msg.taskId;
  try {
    if (msg.kind === 'prepare') {
      const { input, detectedMime } = msg as Extract<WorkerRequest, { kind: 'prepare' }>;
      if (!isBytes(input, UPLOAD_LIMITS.maxFileBytes) || typeof detectedMime !== 'string' || !isAllowedMime(detectedMime)) {
        send({ taskId, ok: false });
        return;
      }
      const result = await prepareImage(toBuffer(input), detectedMime).catch(() => ({ outcome: 'undecodable' as const }));
      send({ taskId, ok: true, kind: 'prepare', result });
      return;
    }
    if (msg.kind === 'inspect') {
      const { jpeg } = msg as Extract<WorkerRequest, { kind: 'inspect' }>;
      if (!isBytes(jpeg, MAX_JPEG_BYTES)) {
        send({ taskId, ok: false });
        return;
      }
      const buffer = toBuffer(jpeg);
      const blurScore = await computeBlurVariance(buffer);
      const detectorInput = await toDetectorInput(buffer);
      const faces = await detectFaces(detectorInput.data, detectorInput.width, detectorInput.height);
      send({ taskId, ok: true, kind: 'inspect', result: { blurScore, ...faces } });
      return;
    }
    send({ taskId, ok: false });
  } catch {
    send({ taskId, ok: false });
  }
}

async function main(): Promise<void> {
  if (!process.send) {
    process.stderr.write('analysis worker must be started by the WorkerPool\n');
    process.exit(2);
  }
  try {
    await initFaceDetector();
  } catch {
    send({ ready: false });
    process.exit(3);
  }
  // Tasks are handled strictly one at a time; the parent never sends a second task
  // before the first one settles, but serialise defensively anyway.
  let chain = Promise.resolve();
  process.on('message', (message) => {
    chain = chain.then(() => handle(message));
  });
  process.on('disconnect', () => process.exit(0));
  send({ ready: true });
}

void main();
// #secure
