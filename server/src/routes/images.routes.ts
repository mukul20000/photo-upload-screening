// #secure
import { createHash } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { fileTypeFromBuffer } from 'file-type';
import type { Image } from '@prisma/client';
import { isAllowedMime, REJECTION_MESSAGES, type AllowedMime } from '../config/constants.js';
import { config } from '../config/env.js';
import { HttpError, badRequest, notFound, serviceBusy } from '../lib/errors.js';
import { errorKind, logger } from '../lib/logger.js';
import { prisma } from '../lib/prisma.js';
import { parseUuidParam, sanitizeDisplayFilename } from '../lib/validation.js';
import { generateBatchToken, requireBatchAccess, requireToken } from '../middleware/batchAuth.js';
import {
  createBatchIpLimiter,
  deleteIpLimiter,
  uploadBatchLimiter,
  uploadGlobalLimiter,
  uploadIpLimiter,
} from '../middleware/rateLimit.js';
import { parseUpload } from '../middleware/upload.js';
import type { JobQueue } from '../queue/jobQueue.js';
import type { StorageService } from '../services/storage.service.js';

/** Declarations that carry no type claim (FU-4). Any other value is a claim that must match. */
const NO_CLAIM = new Set(['', 'application/octet-stream']);
const DECLARED_ALIASES: Record<string, AllowedMime[]> = {
  'image/jpeg': ['image/jpeg'],
  'image/jpg': ['image/jpeg'],
  'image/pjpeg': ['image/jpeg'],
  'image/png': ['image/png'],
  'image/heic': ['image/heic', 'image/heif'],
  'image/heif': ['image/heic', 'image/heif'],
  'image/heic-sequence': ['image/heic', 'image/heif'],
  'image/heif-sequence': ['image/heic', 'image/heif'],
};
/** file-type only needs the leading bytes for these formats; bounding the slice bounds the work. */
const SNIFF_BYTES = 4100;

type ImageDto = {
  id: string;
  originalFilename: string;
  status: Image['status'];
  rejectionCode: Image['rejectionCode'];
  rejectionReason: string | null;
  width: number | null;
  height: number | null;
  url: string | null;
  createdAt: string;
};

const DTO_SELECT = {
  id: true,
  originalFilename: true,
  status: true,
  rejectionCode: true,
  rejectionReason: true,
  width: true,
  height: true,
  s3Key: true,
  createdAt: true,
} as const;
type DtoRow = Pick<Image, keyof typeof DTO_SELECT>;

function noStore(res: Response): void {
  res.setHeader('Cache-Control', 'private, no-store');
}

async function toDto(row: DtoRow, storage: StorageService): Promise<ImageDto> {
  let url: string | null = null;
  if (row.s3Key) {
    try {
      url = await storage.readUrl(row.s3Key);
    } catch (err) {
      logger.warn({ event: 'storage.url_failed', imageId: row.id, kind: errorKind(err) }, 'could not issue read URL');
    }
  }
  return {
    id: row.id,
    originalFilename: row.originalFilename,
    status: row.status,
    rejectionCode: row.rejectionCode,
    // Always re-derived from the closed server-side map, not the stored free text.
    rejectionReason: row.rejectionCode ? REJECTION_MESSAGES[row.rejectionCode] : null,
    width: row.width,
    height: row.height,
    url,
    createdAt: row.createdAt.toISOString(),
  };
}

async function detectMime(buffer: Buffer): Promise<AllowedMime | null> {
  if (buffer.length === 0) return null;
  const detected = await fileTypeFromBuffer(buffer.subarray(0, SNIFF_BYTES));
  return detected && isAllowedMime(detected.mime) ? detected.mime : null;
}

function declarationMatches(declared: unknown, detected: AllowedMime): boolean {
  const value = typeof declared === 'string' ? declared.trim().toLowerCase() : '';
  if (NO_CLAIM.has(value)) return true;
  return DECLARED_ALIASES[value]?.includes(detected) ?? false;
}

export function createImagesRouter(deps: { queue: JobQueue; storage: StorageService }): Router {
  const router = Router();

  /** POST /api/batches — create an upload session; returns its capability token once. */
  router.post('/batches', createBatchIpLimiter, async (req: Request, res: Response) => {
    const { token, tokenHash } = generateBatchToken();
    const batch = await prisma.uploadBatch.create({ data: { tokenHash }, select: { id: true, createdAt: true } });
    logger.info({ event: 'batch.created', batchId: batch.id, ip: req.ip }, 'batch created');
    noStore(res);
    res.status(201).json({ batchId: batch.id, token, createdAt: batch.createdAt.toISOString() });
  });

  /** POST /api/batches/:batchId/images — validate magic bytes, persist PROCESSING rows, enqueue, 202. */
  router.post(
    '/batches/:batchId/images',
    uploadIpLimiter,
    uploadGlobalLimiter,
    requireBatchAccess,
    uploadBatchLimiter,
    parseUpload,
    async (req: Request, res: Response) => {
      const batchId = res.locals.batchId as string;
      const files = Array.isArray(req.files) ? req.files : [];
      if (files.length === 0) throw badRequest('Attach at least one photo in the "files" field');

      const existing = await prisma.image.count({ where: { batchId } });
      if (existing + files.length > config.MAX_IMAGES_PER_BATCH) {
        throw new HttpError(409, 'BATCH_FULL', `A batch holds at most ${config.MAX_IMAGES_PER_BATCH} photos — delete some first`);
      }

      type Prepared = { file: Express.Multer.File; filename: string; detected: AllowedMime | null; sha256Hash: string };
      const prepared: Prepared[] = [];
      for (const file of files) {
        const detected = await detectMime(file.buffer);
        const typeOk = detected !== null && declarationMatches(file.mimetype, detected);
        prepared.push({
          file,
          filename: sanitizeDisplayFilename(file.originalname),
          detected: typeOk ? detected : null,
          sha256Hash: createHash('sha256').update(file.buffer).digest('hex'),
        });
      }

      const queuedBytes = prepared.filter((p) => p.detected).reduce((sum, p) => sum + p.file.size, 0);
      if (!deps.queue.tryReserve(queuedBytes)) throw serviceBusy(10);

      let created: DtoRow[];
      try {
        created = await prisma.$transaction(
          prepared.map((p) =>
            prisma.image.create({
              data: {
                batchId,
                originalFilename: p.filename,
                mimeType: p.detected ?? 'unknown',
                fileSizeBytes: p.file.size,
                sha256Hash: p.sha256Hash,
                // Rule 1 at the edge: bytes that are not JPEG/PNG/HEIC never reach a decoder.
                ...(p.detected
                  ? { status: 'PROCESSING' as const }
                  : { status: 'REJECTED' as const, rejectionCode: 'UNSUPPORTED_FORMAT' as const, rejectionReason: REJECTION_MESSAGES.UNSUPPORTED_FORMAT }),
              },
              select: DTO_SELECT,
            }),
          ),
        );
      } catch (err) {
        deps.queue.release(queuedBytes);
        throw err;
      }

      created.forEach((row, index) => {
        const p = prepared[index]!;
        if (!p.detected) return;
        deps.queue.enqueue({
          imageId: row.id,
          batchId,
          bytes: p.file.buffer,
          detectedMime: p.detected,
          sha256Hash: p.sha256Hash,
          fileSizeBytes: p.file.size,
        });
      });

      logger.info(
        { event: 'images.uploaded', batchId, count: created.length, rejectedAtEdge: prepared.filter((p) => !p.detected).length },
        'images accepted for processing',
      );
      noStore(res);
      res.status(202).json({ images: await Promise.all(created.map((row) => toDto(row, deps.storage))) });
    },
  );

  /** GET /api/batches/:batchId/images — categorised listing for the batch. */
  router.get('/batches/:batchId/images', requireBatchAccess, async (_req: Request, res: Response) => {
    const batchId = res.locals.batchId as string;
    const rows = await prisma.image.findMany({
      where: { batchId },
      orderBy: { createdAt: 'asc' },
      select: DTO_SELECT,
      take: config.MAX_IMAGES_PER_BATCH,
    });
    const dtos = await Promise.all(rows.map((row) => toDto(row, deps.storage)));
    const accepted = dtos.filter((d) => d.status === 'ACCEPTED');
    const rejected = dtos.filter((d) => d.status === 'REJECTED' || d.status === 'FAILED');
    const processing = dtos.filter((d) => d.status === 'PROCESSING' || d.status === 'PENDING');
    noStore(res);
    res.json({
      summary: { total: dtos.length, accepted: accepted.length, rejected: rejected.length, processing: processing.length },
      accepted,
      rejected,
      processing,
    });
  });

  /** DELETE /api/images/:id — removes the S3 object, then the row. Scoped to the caller's batch token. */
  router.delete('/images/:id', deleteIpLimiter, requireToken, async (req: Request, res: Response) => {
    const id = parseUuidParam(req.params.id);
    const tokenHash = res.locals.tokenHash as string;
    const image = await prisma.image.findFirst({
      where: { id, batch: { tokenHash } },
      select: { id: true, batchId: true, s3Key: true },
    });
    if (!image) throw notFound();

    if (image.s3Key) {
      try {
        await deps.storage.delete(image.s3Key);
      } catch (err) {
        logger.error({ event: 'image.delete_storage_failed', imageId: id, kind: errorKind(err) }, 'storage delete failed');
        throw new HttpError(502, 'STORAGE_UNAVAILABLE', 'Could not delete the photo right now — please retry');
      }
    }
    const removed = await prisma.image.deleteMany({ where: { id: image.id, batchId: image.batchId, s3Key: image.s3Key } });
    if (removed.count === 0) {
      // A worker committed a new key between our read and delete: remove that row and object too.
      const current = await prisma.image.findFirst({ where: { id: image.id, batchId: image.batchId }, select: { s3Key: true } });
      if (current?.s3Key) await deps.storage.delete(current.s3Key);
      await prisma.image.deleteMany({ where: { id: image.id, batchId: image.batchId } });
    }
    logger.info({ event: 'image.deleted', imageId: id, batchId: image.batchId, ip: req.ip }, 'image deleted');
    res.status(204).end();
  });

  return router;
}
// #secure
