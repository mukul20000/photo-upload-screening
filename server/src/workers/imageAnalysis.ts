// #secure
import heicConvert from 'heic-convert';
import sharp from 'sharp';
import { fileTypeFromBuffer } from 'file-type';
import { THRESHOLDS, UPLOAD_LIMITS, isAllowedMime, type AllowedMime } from '../config/constants.js';
import type { PrepareResult } from '../queue/types.js';

/**
 * Pure image analysis. Runs ONLY inside the contained worker process (FU-6c): every
 * decoder that touches attacker bytes (libvips via sharp, libheif via heic-convert)
 * executes here, never on the API process.
 */

sharp.cache(false);
sharp.concurrency(1);

const SHARP_INPUT = { limitInputPixels: THRESHOLDS.maxInputPixels, failOn: 'error' as const };

const LAPLACIAN = [0, 1, 0, 1, -4, 1, 0, 1, 0];
const NEG_LAPLACIAN = LAPLACIAN.map((v) => -v);

/** Stage 1 + 2 inputs: re-verify type, convert HEIC, normalise, measure and hash. */
export async function prepareImage(input: Buffer, claimedMime: AllowedMime): Promise<PrepareResult> {
  // FU-6d: the worker re-validates its own input; it does not trust the caller's claim.
  if (input.length === 0 || input.length > UPLOAD_LIMITS.maxFileBytes) return { outcome: 'undecodable' };
  const detected = await fileTypeFromBuffer(input);
  if (!detected || !isAllowedMime(detected.mime) || sameFamily(detected.mime) !== sameFamily(claimedMime)) {
    return { outcome: 'undecodable' };
  }

  let decodable: Buffer = input;
  if (sameFamily(detected.mime) === 'heif') {
    // Check declared dimensions BEFORE forcing a full HEVC decode (decompression-bomb guard).
    const meta = await sharp(input, SHARP_INPUT).metadata();
    if (!meta.width || !meta.height || meta.width * meta.height > THRESHOLDS.maxInputPixels) {
      return { outcome: 'undecodable' };
    }
    const converted = await heicConvert({ buffer: input, format: 'JPEG', quality: 0.95 });
    decodable = Buffer.from(converted);
  }

  const meta = await sharp(decodable, SHARP_INPUT).metadata();
  if (!meta.width || !meta.height) return { outcome: 'undecodable' };
  // EXIF orientations 5–8 swap the axes.
  const swap = typeof meta.orientation === 'number' && meta.orientation >= 5;
  const width = swap ? meta.height : meta.width;
  const height = swap ? meta.width : meta.height;

  // Decode → keep pixels only → re-encode onto a fresh JPEG. rotate() applies EXIF
  // orientation; sharp drops all metadata (EXIF/GPS/device/XMP/ICC) unless asked to keep it.
  const normalized = await sharp(decodable, SHARP_INPUT)
    .rotate()
    .resize({
      width: THRESHOLDS.maxOutputEdge,
      height: THRESHOLDS.maxOutputEdge,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .jpeg({ quality: THRESHOLDS.jpegQuality, mozjpeg: false })
    .toBuffer();

  const dHash = await computeDHash(normalized);
  return { outcome: 'decoded', width, height, normalized: new Uint8Array(normalized), dHash };
}

function sameFamily(mime: string): 'jpeg' | 'png' | 'heif' | 'other' {
  if (mime === 'image/jpeg') return 'jpeg';
  if (mime === 'image/png') return 'png';
  if (mime === 'image/heic' || mime === 'image/heif') return 'heif';
  return 'other';
}

/**
 * Difference hash: 9x8 greyscale, compare each pixel with its right neighbour.
 * 8 rows × 8 comparisons = 64 bits, returned as 16 hex chars.
 */
export async function computeDHash(jpeg: Buffer): Promise<string> {
  const { data, info } = await sharp(jpeg, SHARP_INPUT)
    .greyscale()
    .resize(9, 8, { fit: 'fill', kernel: 'lanczos3' })
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.width !== 9 || info.height !== 8 || info.channels !== 1) throw new Error('DHashShape');
  let hash = 0n;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const left = data[y * 9 + x]!;
      const right = data[y * 9 + x + 1]!;
      hash = (hash << 1n) | (left > right ? 1n : 0n);
    }
  }
  return hash.toString(16).padStart(16, '0');
}

/**
 * Laplacian variance on a 256x256 greyscale render using sharp().convolve().
 * libvips clamps the uchar output at 0, so the signed response is reconstructed from
 * two passes (kernel and negated kernel): L = pos − neg. This matches the signed
 * Laplacian the 100 threshold is calibrated against instead of a clipped one.
 */
export async function computeBlurVariance(jpeg: Buffer): Promise<number> {
  const base = sharp(jpeg, SHARP_INPUT).greyscale().resize(256, 256, { fit: 'fill' });
  const [pos, neg] = await Promise.all([
    base.clone().convolve({ width: 3, height: 3, kernel: LAPLACIAN, scale: 1, offset: 0 }).raw().toBuffer(),
    base.clone().convolve({ width: 3, height: 3, kernel: NEG_LAPLACIAN, scale: 1, offset: 0 }).raw().toBuffer(),
  ]);
  if (pos.length !== 256 * 256 || neg.length !== pos.length) throw new Error('BlurShape');
  let sum = 0;
  let sumSq = 0;
  for (let i = 0; i < pos.length; i++) {
    const v = pos[i]! - neg[i]!;
    sum += v;
    sumSq += v * v;
  }
  const n = pos.length;
  const mean = sum / n;
  return sumSq / n - mean * mean;
}

/** RGB pixels for the face detector, downscaled so inference cost is bounded. */
export async function toDetectorInput(jpeg: Buffer, maxEdge = 1024): Promise<{ data: Buffer; width: number; height: number }> {
  const { data, info } = await sharp(jpeg, SHARP_INPUT)
    .resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true })
    .removeAlpha()
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.channels !== 3) throw new Error('DetectorShape');
  return { data, width: info.width, height: info.height };
}
// #secure
