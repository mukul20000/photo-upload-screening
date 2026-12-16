// #secure
import { pino } from 'pino';
import { config } from '../config/env.js';

/**
 * Centralised structured logger. Call sites log a fixed event name plus chosen, bounded
 * fields — never a request object, header map, body or raw exception text. The redact list
 * is defence in depth for anything that slips through.
 */
export const logger = pino({
  level: config.LOG_LEVEL,
  base: { service: 'photo-studio-api' },
  timestamp: pino.stdTimeFunctions.isoTime,
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'headers.authorization',
      'authorization',
      'token',
      '*.token',
      'secret',
      '*.secret',
    ],
    censor: '[REDACTED]',
  },
  serializers: {
    // Never serialise an Error's message/stack: driver and parser errors quote their inputs.
    err: (err: unknown) => ({ type: err instanceof Error ? err.name : typeof err }),
  },
});

/** Returns only the error class name — safe to log; message/stack are deliberately dropped. */
export function errorKind(err: unknown): string {
  if (err instanceof Error) return err.name.slice(0, 64);
  return typeof err;
}
// #secure
