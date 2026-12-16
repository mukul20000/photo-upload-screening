// #secure
import type { RejectionCode } from '@prisma/client';
import { THRESHOLDS } from '../config/constants.js';

/** Pure, side-effect-free validation rules (no DB, no I/O) — unit-tested in test/rules.test.ts. */

export function hammingDistance(a: string, b: string): number {
  if (!/^[0-9a-f]{16}$/.test(a) || !/^[0-9a-f]{16}$/.test(b)) throw new Error('InvalidHash');
  let x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let count = 0;
  while (x > 0n) {
    count += Number(x & 1n);
    x >>= 1n;
  }
  return count;
}

export function checkSizeAndResolution(fileSizeBytes: number, width: number, height: number): RejectionCode | null {
  if (fileSizeBytes < THRESHOLDS.minFileBytes) return 'FILE_TOO_SMALL';
  if (width < THRESHOLDS.minWidth || height < THRESHOLDS.minHeight) return 'LOW_RESOLUTION';
  return null;
}

export interface DuplicateCandidate {
  sha256Hash: string | null;
  perceptualHash: string | null;
}

export function isDuplicate(sha256Hash: string, dHash: string, accepted: DuplicateCandidate[]): boolean {
  return accepted.some(
    (other) =>
      (other.sha256Hash !== null && other.sha256Hash === sha256Hash) ||
      (other.perceptualHash !== null && hammingDistance(other.perceptualHash, dHash) <= THRESHOLDS.maxDuplicateHamming),
  );
}

export function checkInspection(blurScore: number, faceCount: number, faceAreaRatio: number): RejectionCode | null {
  if (blurScore < THRESHOLDS.minBlurVariance) return 'BLURRY_IMAGE';
  if (faceCount === 0) return 'NO_FACE';
  if (faceCount > 1) return 'MULTIPLE_FACES';
  if (faceAreaRatio < THRESHOLDS.minFaceAreaRatio) return 'FACE_TOO_SMALL';
  return null;
}
// #secure
