// #secure
import { z } from 'zod';
import { UPLOAD_LIMITS } from '../config/constants.js';
import { badRequest } from './errors.js';

/** Centralised request-input schemas. Reject on failure — never coerce or clamp. */
export const uuidSchema = z.string().uuid();

/** 32 random bytes, base64url without padding → exactly 43 characters. */
export const batchTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export function parseUuidParam(value: unknown): string {
  // Express 5 params are strings, but duplicate/array shapes are still rejected explicitly.
  const result = uuidSchema.safeParse(value);
  if (!result.success) throw badRequest('Invalid identifier');
  return result.data.toLowerCase();
}

// Control characters (C0/C1), bidi overrides/isolates and zero-width characters.
// eslint-disable-next-line no-control-regex
const UNSAFE_FILENAME_CHARS = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g;

/**
 * FU-3b: the client filename is display-only. Strip any path, unsafe characters and
 * trailing dots/spaces, normalise Unicode, and cap the length. It is never used for
 * storage keys, paths, content types or headers, and React escapes it at render.
 */
export function sanitizeDisplayFilename(raw: unknown): string {
  if (typeof raw !== 'string') return 'photo';
  // Multer decodes the multipart header as latin1; bound before any further work.
  const bounded = raw.slice(0, 1024);
  let decoded = bounded;
  // Only a pure latin1 string can be a mis-decoded UTF-8 byte sequence.
  if (/^[\u0000-ÿ]*$/.test(bounded)) {
    try {
      decoded = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(bounded, 'latin1'));
    } catch {
      decoded = bounded; // Not valid UTF-8 bytes — keep the latin1 view, then sanitise.
    }
  }
  const baseName = decoded.split(/[\\/]/).pop() ?? '';
  const cleaned = baseName
    .normalize('NFC')
    .replace(UNSAFE_FILENAME_CHARS, '')
    .replace(/[.\s]+$/u, '')
    .trim()
    .slice(0, UPLOAD_LIMITS.maxFilenameLength);
  return cleaned.length > 0 ? cleaned : 'photo';
}
// #secure
