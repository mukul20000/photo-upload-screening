// #secure
import type { RejectionCode } from './api';

/** Client-side checks are a UX convenience only — the server re-validates every byte. */
export const ACCEPTED_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.heic'] as const;
export const ACCEPT_ATTRIBUTE = '.jpg,.jpeg,.png,.heic,image/jpeg,image/png,image/heic';
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_FILES_PER_REQUEST = 20;
export const TARGET_PHOTOS = 10;

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : name.slice(dot).toLowerCase();
}

export function isHeic(file: File): boolean {
  return extensionOf(file.name) === '.heic' || file.type === 'image/heic' || file.type === 'image/heif';
}

export function validateClientFile(file: File): string | null {
  if (!(ACCEPTED_EXTENSIONS as readonly string[]).includes(extensionOf(file.name))) {
    return 'Unsupported format — use JPG, PNG or HEIC';
  }
  if (file.size > MAX_FILE_BYTES) return 'File is larger than 25 MB';
  if (file.size === 0) return 'File is empty';
  return null;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Short badge label and a "how to fix" tooltip per rejection code (closed, client-owned map). */
export const REJECTION_COPY: Record<RejectionCode, { label: string; hint: string }> = {
  UNSUPPORTED_FORMAT: { label: 'Unsupported file', hint: 'Upload a JPG, PNG or HEIC photo straight from your camera or phone.' },
  FILE_TOO_SMALL: { label: 'File too small', hint: 'This looks heavily compressed. Upload the original photo (at least 50 KB).' },
  LOW_RESOLUTION: { label: 'Resolution too low', hint: 'Use a photo that is at least 512 × 512 pixels — avoid screenshots or thumbnails.' },
  DUPLICATE_IMAGE: { label: 'Duplicate photo', hint: 'This is too similar to a photo you already uploaded. Try a different pose, outfit or background.' },
  BLURRY_IMAGE: { label: 'Blurry face detected', hint: 'Hold the camera steady, tap to focus on your face and use good lighting.' },
  NO_FACE: { label: 'No face detected', hint: 'Make sure your face is clearly visible, facing the camera and not covered.' },
  MULTIPLE_FACES: { label: 'Multiple faces detected', hint: 'Upload solo photos only — crop out or avoid other people in the frame.' },
  FACE_TOO_SMALL: { label: 'Face too far away', hint: 'Move closer so your head and shoulders fill more of the frame.' },
  PROCESSING_FAILED: { label: 'Processing failed', hint: 'Something went wrong on our side. Delete this photo and upload it again.' },
};
// #secure
