// #secure
import { Prisma, type RejectionCode } from '@prisma/client';
import { REJECTION_MESSAGES } from '../config/constants.js';
import { errorKind, logger } from '../lib/logger.js';
import { prisma } from '../lib/prisma.js';
import type { ImageJob } from '../queue/jobQueue.js';
import type { WorkerPool } from '../queue/workerPool.js';
import { checkInspection, checkSizeAndResolution, isDuplicate, type DuplicateCandidate } from './rules.js';
import type { StorageService } from './storage.service.js';

export { checkInspection, checkSizeAndResolution, hammingDistance, isDuplicate } from './rules.js';

/**
 * Six validation rules, cheapest first:
 *   1. format & HEIC conversion   (upload magic bytes + worker re-verification/decode)
 *   2. size & resolution          (no extra work: values come from step 1)
 *   3. duplicate / similarity     (DB lookup; re-checked under a per-batch lock at commit)
 *   4. blur                       (256x256 Laplacian variance)
 *   5. face count                 (WASM face detector — the expensive step)
 *   6. face size ratio            (from step 5's boxes)
 * The first failing rule wins. Any unexpected error marks the row FAILED, never leaves
 * it stuck in PROCESSING.
 */

// ---------- Orchestration ----------

interface Metrics {
  width?: number;
  height?: number;
  perceptualHash?: string;
  blurScore?: number;
  faceCount?: number;
  faceAreaRatio?: number;
}

async function acceptedInBatch(db: Prisma.TransactionClient | typeof prisma, batchId: string, excludeId: string): Promise<DuplicateCandidate[]> {
  // Scoped to the job's own batch; bounded by MAX_IMAGES_PER_BATCH.
  return db.image.findMany({
    where: { batchId, status: 'ACCEPTED', NOT: { id: excludeId } },
    select: { sha256Hash: true, perceptualHash: true },
  });
}

export class ImageValidator {
  constructor(
    private readonly pool: WorkerPool,
    private readonly storage: StorageService,
  ) {}

  async process(job: ImageJob): Promise<void> {
    let uploadedKey: string | null = null;
    try {
      // Re-authorise at execution time: the row must still exist, belong to this batch
      // and be PROCESSING (it may have been deleted while queued).
      const row = await prisma.image.findFirst({
        where: { id: job.imageId, batchId: job.batchId, status: 'PROCESSING' },
        select: { id: true },
      });
      if (!row) return;

      // Rule 1: format & HEIC conversion (inside the contained worker).
      const prepared = await this.pool.prepare(new Uint8Array(job.bytes), job.detectedMime);
      if (prepared.outcome === 'undecodable') {
        await this.finish(job, null, 'UNSUPPORTED_FORMAT', {});
        return;
      }
      const metrics: Metrics = { width: prepared.width, height: prepared.height, perceptualHash: prepared.dHash };
      const normalized = Buffer.from(prepared.normalized);

      // The normalised JPEG is stored for accepted AND rejected photos so the UI can show
      // a preview of what was rejected. It is a re-encoded, metadata-free rebuild (FU-12).
      const key = this.storage.buildKey(job.batchId);

      // Rule 2: size & resolution.
      const sizeRule = checkSizeAndResolution(job.fileSizeBytes, prepared.width, prepared.height);
      if (sizeRule) {
        await this.storage.putJpeg(key, normalized);
        uploadedKey = key;
        await this.finish(job, key, sizeRule, metrics);
        return;
      }

      // Rule 3 (preliminary): skip the expensive steps for an obvious duplicate.
      if (isDuplicate(job.sha256Hash, prepared.dHash, await acceptedInBatch(prisma, job.batchId, job.imageId))) {
        await this.storage.putJpeg(key, normalized);
        uploadedKey = key;
        await this.finish(job, key, 'DUPLICATE_IMAGE', metrics);
        return;
      }

      // Rules 4–6: blur, face count, face size.
      const inspected = await this.pool.inspect(prepared.normalized);
      metrics.blurScore = inspected.blurScore;
      metrics.faceCount = inspected.faceCount;
      metrics.faceAreaRatio = inspected.faceAreaRatio;
      const inspectionRule = checkInspection(inspected.blurScore, inspected.faceCount, inspected.faceAreaRatio);

      await this.storage.putJpeg(key, normalized);
      uploadedKey = key;
      // finish() re-runs rule 3 under the batch lock when the photo would be accepted.
      await this.finish(job, key, inspectionRule, metrics);
    } catch (err) {
      logger.error({ event: 'image.processing_failed', imageId: job.imageId, kind: errorKind(err) }, 'image processing failed');
      await this.markFailed(job, uploadedKey);
    }
  }

  /**
   * Commit the outcome. Acceptance takes a transaction-scoped advisory lock keyed on the
   * batch, so two workers finishing near-identical photos cannot both be accepted.
   * The conditional update (status = PROCESSING) makes a concurrent DELETE win cleanly.
   */
  private async finish(job: ImageJob, key: string | null, rule: RejectionCode | null, metrics: Metrics): Promise<void> {
    const publicUrl = key ? this.storage.publicUrlFor(key) : null;
    const updated = await prisma.$transaction(async (tx) => {
      let code = rule;
      if (code === null) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${job.batchId}::text, 0))`;
        const accepted = await acceptedInBatch(tx, job.batchId, job.imageId);
        if (metrics.perceptualHash && isDuplicate(job.sha256Hash, metrics.perceptualHash, accepted)) code = 'DUPLICATE_IMAGE';
      }
      const result = await tx.image.updateMany({
        where: { id: job.imageId, batchId: job.batchId, status: 'PROCESSING' },
        data: {
          status: code === null ? 'ACCEPTED' : 'REJECTED',
          rejectionCode: code,
          rejectionReason: code === null ? null : REJECTION_MESSAGES[code],
          s3Key: key,
          publicUrl,
          sha256Hash: job.sha256Hash,
          ...metrics,
        },
      });
      return result.count;
    });
    if (updated === 0 && key) {
      // The image was deleted while processing: do not leave an orphaned object behind.
      await this.storage.delete(key).catch((err) => {
        logger.warn({ event: 'storage.orphan_delete_failed', kind: errorKind(err) }, 'orphan cleanup failed');
      });
    }
  }

  private async markFailed(job: ImageJob, uploadedKey: string | null): Promise<void> {
    try {
      const result = await prisma.image.updateMany({
        where: { id: job.imageId, batchId: job.batchId, status: 'PROCESSING' },
        data: { status: 'FAILED', rejectionCode: 'PROCESSING_FAILED', rejectionReason: REJECTION_MESSAGES.PROCESSING_FAILED },
      });
      // A FAILED (or concurrently deleted) row carries no s3Key, so any object uploaded
      // during this attempt is removed. finish() only throws before its commit, so this
      // never deletes the object of a committed row.
      if (uploadedKey) await this.storage.delete(uploadedKey);
      if (result.count === 0) logger.info({ event: 'image.failed_after_delete', imageId: job.imageId }, 'row already gone');
    } catch (err) {
      logger.error({ event: 'image.mark_failed_error', imageId: job.imageId, kind: errorKind(err) }, 'could not mark image failed');
    }
  }
}

/**
 * Rows left PROCESSING by a crashed/restarted process can never complete (the bytes lived
 * in memory). Fail them after a grace period comfortably longer than the worst-case job.
 */
export async function failStaleProcessing(olderThanMs: number): Promise<number> {
  const cutoff = new Date(Date.now() - olderThanMs);
  const result = await prisma.image.updateMany({
    where: { status: 'PROCESSING', updatedAt: { lt: cutoff } },
    data: { status: 'FAILED', rejectionCode: 'PROCESSING_FAILED', rejectionReason: REJECTION_MESSAGES.PROCESSING_FAILED },
  });
  return result.count;
}
// #secure
