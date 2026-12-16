// #secure
import { createHash, randomBytes } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { HttpError, notFound } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { prisma } from '../lib/prisma.js';
import { batchTokenSchema, parseUuidParam } from '../lib/validation.js';

/**
 * Capability-token authorisation for anonymous upload batches.
 *
 * POST /api/batches returns a 256-bit random token once; only its SHA-256 is stored.
 * Every batch/image route requires `Authorization: Bearer <token>` and the scope is part
 * of the query itself (id AND tokenHash), so a missing and a foreign batch are
 * indistinguishable (404). Bearer-only (no cookies), so CSRF does not apply.
 * Production with user accounts: replace with session/JWT auth and add ownerId to UploadBatch.
 */

export function generateBatchToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, tokenHash: hashToken(token) };
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

const unauthorized = () => new HttpError(401, 'UNAUTHORIZED', 'Missing or invalid batch token', { 'WWW-Authenticate': 'Bearer' });

export function readBearerTokenHash(req: Request): string {
  const header = req.get('authorization');
  if (typeof header !== 'string' || header.length > 64) throw unauthorized();
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(header);
  const parsed = batchTokenSchema.safeParse(match?.[1]);
  if (!parsed.success) throw unauthorized();
  return hashToken(parsed.data);
}

/** For /api/batches/:batchId/* — sets res.locals.batchId only for the token's own batch. */
export async function requireBatchAccess(req: Request, res: Response, next: NextFunction): Promise<void> {
  const tokenHash = readBearerTokenHash(req);
  const batchId = parseUuidParam(req.params.batchId);
  const batch = await prisma.uploadBatch.findFirst({ where: { id: batchId, tokenHash }, select: { id: true } });
  if (!batch) {
    logger.warn({ event: 'authz.batch_denied', route: req.route?.path ?? 'batch', ip: req.ip }, 'batch access denied');
    throw notFound();
  }
  res.locals.batchId = batch.id;
  next();
}

/** For /api/images/:id — the token's batch scope is applied inside the image query by the route. */
export function requireToken(req: Request, res: Response, next: NextFunction): void {
  res.locals.tokenHash = readBearerTokenHash(req);
  next();
}
// #secure
