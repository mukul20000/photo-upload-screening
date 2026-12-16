// #secure
import type { AllowedMime } from '../config/constants.js';
import { errorKind, logger } from '../lib/logger.js';

export interface ImageJob {
  imageId: string;
  batchId: string;
  bytes: Buffer;
  detectedMime: AllowedMime;
  sha256Hash: string;
  fileSizeBytes: number;
}

/**
 * Queue abstraction. The in-process implementation below keeps local setup dependency-free;
 * a BullMQ/SQS implementation can replace it behind this interface (store the raw upload in
 * a quarantine prefix and enqueue only its key instead of the bytes).
 */
export interface JobQueue {
  /** Atomically reserve memory budget for `bytes` of payload; false when over budget. */
  tryReserve(bytes: number): boolean;
  /** Return a reservation that will not be enqueued (e.g. the request failed). */
  release(bytes: number): void;
  /** Enqueue a job whose bytes were previously reserved with tryReserve. */
  enqueue(job: ImageJob): void;
  drain(): Promise<void>;
}

export class InProcessJobQueue implements JobQueue {
  private readonly pending: ImageJob[] = [];
  private pendingBytes = 0;
  private active = 0;
  private idleResolvers: Array<() => void> = [];

  constructor(
    private readonly concurrency: number,
    private readonly maxPendingBytes: number,
    private readonly processor: (job: ImageJob) => Promise<void>,
  ) {}

  tryReserve(bytes: number): boolean {
    if (!Number.isSafeInteger(bytes) || bytes < 0) return false;
    // Synchronous check-and-increment: no await between them, so it is atomic on the event loop.
    if (this.pendingBytes + bytes > this.maxPendingBytes) return false;
    this.pendingBytes += bytes;
    return true;
  }

  release(bytes: number): void {
    this.pendingBytes = Math.max(0, this.pendingBytes - bytes);
  }

  enqueue(job: ImageJob): void {
    this.pending.push(job);
    this.pump();
  }

  drain(): Promise<void> {
    if (this.active === 0 && this.pending.length === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleResolvers.push(resolve));
  }

  private pump(): void {
    while (this.active < this.concurrency && this.pending.length > 0) {
      const job = this.pending.shift()!;
      this.active++;
      this.processor(job)
        .catch((err) => {
          // The processor marks rows FAILED itself; this is a last-resort guard.
          logger.error({ event: 'queue.job_unhandled', imageId: job.imageId, kind: errorKind(err) }, 'job failed');
        })
        .finally(() => {
          this.active--;
          this.release(job.bytes.length);
          this.pump();
          if (this.active === 0 && this.pending.length === 0) {
            for (const resolve of this.idleResolvers.splice(0)) resolve();
          }
        });
    }
  }
}
// #secure
