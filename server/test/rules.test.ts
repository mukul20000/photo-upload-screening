// #secure
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkInspection, checkSizeAndResolution, hammingDistance, isDuplicate } from '../src/services/rules.js';
import { sanitizeDisplayFilename } from '../src/lib/validation.js';

test('hammingDistance counts differing bits and rejects malformed hashes', () => {
  assert.equal(hammingDistance('0000000000000000', '0000000000000000'), 0);
  assert.equal(hammingDistance('0000000000000000', 'ffffffffffffffff'), 64);
  assert.equal(hammingDistance('0000000000000000', '00000000000000ff'), 8);
  assert.throws(() => hammingDistance('xyz', '0000000000000000'));
  assert.throws(() => hammingDistance('0'.repeat(17), '0000000000000000'));
});

test('size & resolution rule: 50 KB and 512x512 boundaries', () => {
  assert.equal(checkSizeAndResolution(50 * 1024 - 1, 1000, 1000), 'FILE_TOO_SMALL');
  assert.equal(checkSizeAndResolution(50 * 1024, 511, 1000), 'LOW_RESOLUTION');
  assert.equal(checkSizeAndResolution(50 * 1024, 1000, 511), 'LOW_RESOLUTION');
  assert.equal(checkSizeAndResolution(50 * 1024, 512, 512), null);
});

test('duplicate rule: exact sha256 or dHash Hamming distance <= 8', () => {
  const sha = 'a'.repeat(64);
  assert.equal(isDuplicate(sha, '0000000000000000', [{ sha256Hash: sha, perceptualHash: null }]), true);
  assert.equal(isDuplicate(sha, '0000000000000000', [{ sha256Hash: 'b'.repeat(64), perceptualHash: '00000000000000ff' }]), true);
  assert.equal(isDuplicate(sha, '0000000000000000', [{ sha256Hash: 'b'.repeat(64), perceptualHash: '00000000000001ff' }]), false);
  assert.equal(isDuplicate(sha, '0000000000000000', []), false);
});

test('inspection rules run in order: blur, no face, multiple faces, face too small', () => {
  assert.equal(checkInspection(99.9, 0, 0), 'BLURRY_IMAGE');
  assert.equal(checkInspection(100, 0, 0), 'NO_FACE');
  assert.equal(checkInspection(500, 2, 0.3), 'MULTIPLE_FACES');
  assert.equal(checkInspection(500, 1, 0.0499), 'FACE_TOO_SMALL');
  assert.equal(checkInspection(500, 1, 0.05), null);
});

test('display filenames are stripped of paths, control and bidi characters, and capped', () => {
  assert.equal(sanitizeDisplayFilename('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeDisplayFilename('C:\\Users\\me\\selfie.jpg'), 'selfie.jpg');
  assert.equal(sanitizeDisplayFilename('evil\u202Egpj.exe'), 'evilgpj.exe');
  assert.equal(sanitizeDisplayFilename('line\r\nbreak.png'), 'linebreak.png');
  assert.equal(sanitizeDisplayFilename('trailing. . '), 'trailing');
  assert.equal(sanitizeDisplayFilename(''), 'photo');
  assert.equal(sanitizeDisplayFilename(undefined), 'photo');
  assert.equal(sanitizeDisplayFilename(`${'a'.repeat(400)}.jpg`).length, 255);
});
// #secure
