// #secure
import type { RejectionCode } from '@prisma/client';

/** Upload limits (FU-6a artefact bounds). */
export const UPLOAD_LIMITS = {
  maxFiles: 20,
  maxFileBytes: 25 * 1024 * 1024,
  maxFilenameLength: 255,
} as const;

/** Validation thresholds — see README "Validation thresholds". */
export const THRESHOLDS = {
  minFileBytes: 50 * 1024,
  minWidth: 512,
  minHeight: 512,
  /** sharp decoder ceiling: refuses before allocating (decompression-bomb guard). */
  maxInputPixels: 40_000_000,
  /** Normalised output is capped so a single image cannot dominate memory/storage. */
  maxOutputEdge: 4096,
  maxDuplicateHamming: 8,
  minBlurVariance: 100,
  minFaceAreaRatio: 0.05,
  /** Detector confidence below which a candidate is not counted as a face. */
  minFaceConfidence: 0.5,
  /** Face-mesh verification score required to count a detection as a real face. */
  minFaceMeshScore: 0.5,
  jpegQuality: 90,
} as const;

/** Allow-list of server-detected types (FU-2). Every entry has a decode/re-encode branch. */
export const ALLOWED_MIME = ['image/jpeg', 'image/png', 'image/heic', 'image/heif'] as const;
export type AllowedMime = (typeof ALLOWED_MIME)[number];

export function isAllowedMime(value: string): value is AllowedMime {
  return (ALLOWED_MIME as readonly string[]).includes(value);
}

/** User-facing copy for each rejection code — a closed, server-owned map. */
export const REJECTION_MESSAGES: Record<RejectionCode, string> = {
  UNSUPPORTED_FORMAT: 'Unsupported or unreadable file — upload a JPG, PNG or HEIC photo',
  FILE_TOO_SMALL: 'File is too small — minimum 50 KB required',
  LOW_RESOLUTION: 'Resolution too low — minimum 512x512px required',
  DUPLICATE_IMAGE: 'Too similar to another uploaded photo',
  BLURRY_IMAGE: 'Blurry face detected — upload a sharper photo',
  NO_FACE: 'No clear face detected in photo',
  MULTIPLE_FACES: 'Multiple faces detected — upload solo photos only',
  FACE_TOO_SMALL: 'Face is too far away — use a closer portrait',
  PROCESSING_FAILED: 'We could not process this photo — please try uploading it again',
};
// #secure
