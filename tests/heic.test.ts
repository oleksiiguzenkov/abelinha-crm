// HEIC/HEIF → JPEG on the server (spec §4) with a real 64×48 HEIC made by libheif (tests/fixtures/heic/small.heic).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { isHeic, heicToJpeg, declaredPixels, HeicError, MAX_HEIC_PIXELS } from '../src/lib/heic.ts';
import { sniff } from '../src/web/security.ts';

export const HEIC = fs.readFileSync(new URL('./fixtures/heic/small.heic', import.meta.url));

test('heic_detected_by_magic_bytes', () => {
  assert.equal(isHeic(HEIC), true);
  assert.equal(sniff(HEIC), 'heic');
  assert.ok(declaredPixels(HEIC) >= 64 * 48 && declaredPixels(HEIC) <= 64 * 64, 'coded size (may be padded to the HEVC block size)');
  assert.equal(isHeic(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])), false, 'a JPEG is not HEIC');
  const avif = Buffer.from(HEIC); avif.write('avif', 8, 'latin1');
  assert.equal(isHeic(avif), false, 'AVIF is not HEIC');
  const mp4 = Buffer.from(HEIC); mp4.write('isom', 8, 'latin1');
  for (let i = 16; i < 28; i += 4) mp4.write('isom', i, 'latin1');
  assert.equal(isHeic(mp4), false, 'an MP4 is not HEIC');
});

test('heic_converts_to_jpeg', async () => {
  const jpg = await heicToJpeg(HEIC);
  assert.deepEqual([...jpg.subarray(0, 3)], [0xff, 0xd8, 0xff]);
  assert.equal(sniff(jpg), 'jpeg');
  // SOF0/SOF2 frame header carries the size: height then width
  const sof = jpg.findIndex((v, i) => v === 0xff && (jpg[i + 1] === 0xc0 || jpg[i + 1] === 0xc2));
  assert.ok(sof > 0);
  assert.deepEqual([jpg.readUInt16BE(sof + 5), jpg.readUInt16BE(sof + 7)], [48, 64]);
});

test('broken_heic_is_an_error_not_a_crash', async () => {
  const cut = HEIC.subarray(0, Math.floor(HEIC.length / 2));
  await assert.rejects(heicToJpeg(cut), HeicError);
  const garbage = Buffer.concat([HEIC.subarray(0, 40), Buffer.alloc(400, 7)]);
  await assert.rejects(heicToJpeg(garbage), HeicError);
  await assert.rejects(heicToJpeg(Buffer.from('not an image at all')), HeicError);
  // a declared 100 000 × 100 000 image is refused before decoding
  const bomb = Buffer.from(HEIC); const i = bomb.indexOf('ispe', 0, 'latin1');
  bomb.writeUInt32BE(100_000, i + 8); bomb.writeUInt32BE(100_000, i + 12);
  assert.ok(declaredPixels(bomb) > MAX_HEIC_PIXELS);
  await assert.rejects(heicToJpeg(bomb), (e: unknown) => e instanceof HeicError && e.message === 'heic_size');
});
