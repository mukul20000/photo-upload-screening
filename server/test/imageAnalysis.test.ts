// #secure
import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import { computeBlurVariance, computeDHash, prepareImage } from '../src/workers/imageAnalysis.js';
import { hammingDistance } from '../src/services/rules.js';

/** Deterministic high-frequency test pattern (checkerboard + gradient), no external fixtures. */
async function patternJpeg(size = 1024): Promise<Buffer> {
  const raw = Buffer.alloc(size * size * 3);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const checker = ((x >> 4) + (y >> 4)) % 2 === 0 ? 220 : 30;
      const i = (y * size + x) * 3;
      raw[i] = checker;
      raw[i + 1] = (x * 255) / size;
      raw[i + 2] = (y * 255) / size;
    }
  }
  return sharp(raw, { raw: { width: size, height: size, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
}

test('blur: a sharp pattern scores well above 100, a heavily blurred copy below it', async () => {
  const crisp = await patternJpeg();
  const blurred = await sharp(crisp).blur(12).jpeg().toBuffer();
  const crispScore = await computeBlurVariance(crisp);
  const blurredScore = await computeBlurVariance(blurred);
  assert.ok(crispScore > 100, `crisp score ${crispScore}`);
  assert.ok(blurredScore < 100, `blurred score ${blurredScore}`);
});

test('dHash: a re-encoded/resized copy is near-identical; a flipped image is not', async () => {
  const original = await patternJpeg();
  const resized = await sharp(original).resize(700, 700).jpeg({ quality: 70 }).toBuffer();
  const flipped = await sharp(original).flop().jpeg().toBuffer();
  const [a, b, c] = await Promise.all([computeDHash(original), computeDHash(resized), computeDHash(flipped)]);
  assert.match(a, /^[0-9a-f]{16}$/);
  assert.ok(hammingDistance(a, b) <= 8, `resized distance ${hammingDistance(a, b)}`);
  assert.ok(hammingDistance(a, c) > 8, `flipped distance ${hammingDistance(a, c)}`);
});

test('prepareImage: normalises EXIF orientation and strips metadata', async () => {
  // 800x600 landscape stored with EXIF orientation 6 (rotate 90° CW) → displays as 600x800.
  const withExif = await sharp(await patternJpeg(800).then((b) => sharp(b).resize(800, 600).toBuffer()))
    .withMetadata({ orientation: 6, exif: { IFD0: { Make: 'CanaryDeviceMaker' } } })
    .jpeg()
    .toBuffer();
  const result = await prepareImage(withExif, 'image/jpeg');
  assert.equal(result.outcome, 'decoded');
  if (result.outcome !== 'decoded') return;
  assert.equal(result.width, 600);
  assert.equal(result.height, 800);
  const meta = await sharp(Buffer.from(result.normalized)).metadata();
  assert.equal(meta.width, 600);
  assert.equal(meta.height, 800);
  assert.equal(meta.exif, undefined);
  assert.equal(Buffer.from(result.normalized).includes('CanaryDeviceMaker'), false);
});

test('prepareImage: rejects mislabeled, truncated and non-image bytes', async () => {
  const png = await sharp(await patternJpeg(600)).png().toBuffer();
  assert.deepEqual(await prepareImage(png, 'image/jpeg'), { outcome: 'undecodable' });
  assert.deepEqual(await prepareImage(Buffer.from('<?php echo 1; ?>'), 'image/png'), { outcome: 'undecodable' });
  const jpeg = await patternJpeg(600);
  const truncated = jpeg.subarray(0, 200);
  const outcome = await prepareImage(truncated, 'image/jpeg').catch(() => ({ outcome: 'undecodable' as const }));
  assert.equal(outcome.outcome, 'undecodable');
});

test('prepareImage: refuses a decompression bomb (> 40 MP) before decoding', async () => {
  // 8000x8000 = 64 MP of a flat colour compresses to a tiny PNG.
  const bomb = await sharp({ create: { width: 8000, height: 8000, channels: 3, background: '#808080' } }).png().toBuffer();
  const outcome = await prepareImage(bomb, 'image/png').catch(() => ({ outcome: 'undecodable' as const }));
  assert.equal(outcome.outcome, 'undecodable');
});
// #secure
