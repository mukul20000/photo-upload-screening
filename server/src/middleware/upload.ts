// #secure
import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { UPLOAD_LIMITS } from '../config/constants.js';
import { HttpError, serviceBusy } from '../lib/errors.js';

/**
 * Multipart parsing with hard limits (FU-6a). Files stay in memory only (no temp files);
 * nothing about the client's filename or Content-Type is trusted downstream.
 */
const parser = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: UPLOAD_LIMITS.maxFileBytes,
    files: UPLOAD_LIMITS.maxFiles,
    fields: 0,
    parts: UPLOAD_LIMITS.maxFiles,
    fieldNameSize: 16,
    headerPairs: 20,
  },
}).array('files', UPLOAD_LIMITS.maxFiles);

/** Multipart overhead allowance on top of the file bytes. */
const MAX_REQUEST_BYTES = UPLOAD_LIMITS.maxFiles * UPLOAD_LIMITS.maxFileBytes + 1024 * 1024;

/** Concurrent in-memory multipart parses per process (each may buffer up to ~500 MB). */
const MAX_CONCURRENT_PARSES = 4;
let activeParses = 0;

export function parseUpload(req: Request, res: Response, next: NextFunction): void {
  if (!req.is('multipart/form-data')) {
    next(new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Expected multipart/form-data'));
    return;
  }
  const declaredLength = Number(req.get('content-length'));
  if (!Number.isSafeInteger(declaredLength) || declaredLength <= 0) {
    next(new HttpError(411, 'LENGTH_REQUIRED', 'Content-Length is required'));
    return;
  }
  if (declaredLength > MAX_REQUEST_BYTES) {
    next(new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Upload is too large — max 20 files of 25 MB each'));
    return;
  }
  if (activeParses >= MAX_CONCURRENT_PARSES) {
    next(serviceBusy(5));
    return;
  }
  activeParses++;
  let released = false;
  const release = () => {
    if (!released) {
      released = true;
      activeParses--;
    }
  };
  res.once('close', release);
  parser(req, res, (err: unknown) => {
    release();
    if (err instanceof multer.MulterError) {
      const tooBig = err.code === 'LIMIT_FILE_SIZE';
      const tooMany = err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_PART_COUNT';
      next(
        tooBig
          ? new HttpError(413, 'FILE_TOO_LARGE', 'Each file must be 25 MB or smaller')
          : tooMany
            ? new HttpError(400, 'TOO_MANY_FILES', 'Upload up to 20 files at a time')
            : new HttpError(400, 'INVALID_UPLOAD', 'Malformed upload — send files in the "files" field'),
      );
      return;
    }
    if (err) {
      next(new HttpError(400, 'INVALID_UPLOAD', 'Malformed upload'));
      return;
    }
    next();
  });
}
// #secure
