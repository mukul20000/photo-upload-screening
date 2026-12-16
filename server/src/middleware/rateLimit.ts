// #secure
import type { Request, Response } from 'express';
import { rateLimit, ipKeyGenerator, type Options } from 'express-rate-limit';
import { logger } from '../lib/logger.js';

/**
 * Multi-dimensional application rate limits (per-IP, per-batch, endpoint-global).
 *
 * LOCAL/SINGLE-INSTANCE ONLY: these use express-rate-limit's in-process MemoryStore so the
 * project boots without Redis. Before running more than one instance, pass a shared atomic
 * store (rate-limit-redis / a Postgres-backed store) via `store` in `base()` — in-memory
 * counters multiply the effective limit by the instance count. Edge/WAF limits are
 * expected in front of the API as well.
 */

function base(overrides: Partial<Options>): ReturnType<typeof rateLimit> {
  return rateLimit({
    standardHeaders: 'draft-6',
    legacyHeaders: false,
    handler: (req: Request, res: Response, _next, options) => {
      logger.warn({ event: 'ratelimit.blocked', limiter: overrides.identifier ?? 'unknown', ip: req.ip, method: req.method }, 'rate limit exceeded');
      res.status(options.statusCode).json({ error: { code: 'RATE_LIMITED', message: 'Too many requests — please slow down' } });
    },
    ...overrides,
  });
}

const ipKey = (req: Request): string => ipKeyGenerator(req.ip ?? '0.0.0.0');

/** Whole API, per IP. Polling every 1.2 s is ~50 req/min per open tab. */
export const apiIpLimiter = base({ identifier: 'api-ip', windowMs: 60_000, limit: 240, keyGenerator: ipKey });

/** Batch creation (unauthenticated): strictest. */
export const createBatchIpLimiter = base({ identifier: 'create-batch-ip', windowMs: 60 * 60_000, limit: 30, keyGenerator: ipKey });

/** Upload: per IP, per batch, and an endpoint-wide ceiling. Uploads are the expensive path. */
export const uploadIpLimiter = base({ identifier: 'upload-ip', windowMs: 10 * 60_000, limit: 40, keyGenerator: ipKey });
export const uploadBatchLimiter = base({
  identifier: 'upload-batch',
  windowMs: 10 * 60_000,
  limit: 20,
  keyGenerator: (_req, res) => `batch:${String(res.locals.batchId)}`,
});
export const uploadGlobalLimiter = base({ identifier: 'upload-global', windowMs: 60_000, limit: 120, keyGenerator: () => 'global' });

/** Deletes: per IP. */
export const deleteIpLimiter = base({ identifier: 'delete-ip', windowMs: 60_000, limit: 60, keyGenerator: ipKey });
// #secure
