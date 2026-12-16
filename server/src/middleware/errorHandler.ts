// #secure
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { HttpError } from '../lib/errors.js';
import { errorKind, logger } from '../lib/logger.js';

/**
 * Generic error responses: a fixed code/message plus a correlation id. Exception text,
 * stack traces, SQL and paths never reach the client; the server log gets only the error
 * class name under the same correlation id.
 */
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  const correlationId = randomUUID();
  if (err instanceof HttpError) {
    if (err.status >= 500) logger.warn({ event: 'http.error', status: err.status, code: err.publicCode, correlationId }, 'request failed');
    for (const [name, value] of Object.entries(err.headers)) res.setHeader(name, value);
    res.status(err.status).json({ error: { code: err.publicCode, message: err.publicMessage, correlationId } });
    return;
  }
  // body-parser style errors (e.g. malformed JSON) expose a numeric status; never their message.
  const status = typeof err === 'object' && err !== null && 'status' in err ? Number((err as { status: unknown }).status) : NaN;
  if (Number.isInteger(status) && status >= 400 && status < 500) {
    res.status(status).json({ error: { code: 'BAD_REQUEST', message: 'Invalid request', correlationId } });
    return;
  }
  logger.error({ event: 'http.unhandled_error', method: req.method, kind: errorKind(err), correlationId }, 'unhandled error');
  res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong — please try again', correlationId } });
}

export function notFoundHandler(_req: Request, res: Response): void {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Resource not found' } });
}
// #secure
