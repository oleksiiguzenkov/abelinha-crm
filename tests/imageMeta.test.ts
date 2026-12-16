// Own product photos leave without the place, camera and time (A20–A23).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import jpeg from 'jpeg-js';
// @ts-expect-error no types in the project; a test-only decoder
import { PNG } from 'pngjs';
import { stripMetadata, ImageError } from '../src/lib/imageMeta.ts';
import { TINY_PNG } from '../src/integrations/lidlFixtures.ts';
import { createProduct, getProduct } from '../src/domain/catalog.ts';
import { web } from './webkit.ts';
import { NOW } from './helpers.ts';
import { phoneJpeg, phonePng, phoneWebp, plainJpeg, leaks, WEBP_DATA } from './photoFixtures.ts';
import { shoot, send } from './photoKit.ts';

const orientationOf = (b: Buffer) => { const i = b.indexOf(Buffer.from('Exif\0\0II*\0', 'latin1')); return i < 0 ? null : b.readUInt16LE(i + 6 + 18); };

test('jpeg_metadata_removed', async () => {
  const dirty = await phoneJpeg(1);
  assert.equal(leaks(dirty).length, 9, 'the fixture holds every secret');
  const r = stripMetadata(dirty);
  assert.deepEqual(leaks(r.bytes), []);
  assert.ok(r.bytes.includes(Buffer.from('icc-kept')), 'the colour profile stays');
  const clean = await plainJpeg();
  const data = (b: Buffer) => b.subarray(b.indexOf(Buffer.from([0xff, 0xdb])));
  assert.ok(data(r.bytes).equals(data(clean)), 'tables and picture data byte for byte');
  assert.deepEqual(jpeg.decode(r.bytes).data, jpeg.decode(clean).data);
  assert.ok(stripMetadata(clean).bytes.equals(clean), 'a clean file is not touched');
  assert.ok(stripMetadata(r.bytes).bytes.equals(r.bytes));
  // cut anywhere = broken, never a half picture or an endless loop
  for (const n of [2, 3, 4, 20, 200, clean.length - 2, clean.length - 1]) assert.throws(() => stripMetadata(clean.subarray(0, n)), ImageError, `cut at ${n}`);
  assert.throws(() => stripMetadata(Buffer.from('not a picture at all')), ImageError);
});

test('png_webp_metadata_removed', () => {
  const dirty = phonePng(1);
  assert.ok(leaks(dirty).length >= 6);
  const p = stripMetadata(dirty).bytes;
  assert.deepEqual(leaks(p), []);
  assert.ok(p.includes(Buffer.from('pHYs')));
  assert.deepEqual(PNG.sync.read(p).data, PNG.sync.read(TINY_PNG).data);
  assert.ok(stripMetadata(TINY_PNG).bytes.equals(TINY_PNG));
  assert.throws(() => stripMetadata(TINY_PNG.subarray(0, TINY_PNG.length - 6)), ImageError);
  const w = stripMetadata(phoneWebp(1)).bytes;
  assert.deepEqual(leaks(w), []);
  assert.equal(w.readUInt32LE(4), w.length - 8, 'the RIFF size is right');
  assert.equal(w[20] & 0x0c, 0, 'no EXIF or XMP promised'); assert.equal(w[20] & 0x20, 0x20, 'the colour profile flag stays');
  assert.ok(w.includes(WEBP_DATA));
  assert.throws(() => stripMetadata(phoneWebp(1).subarray(0, 40)), ImageError);
});

test('orientation_kept', async () => {
  for (const o of [1, 3, 6, 8]) {
    const r = stripMetadata(await phoneJpeg(o));
    assert.equal(r.orientation, o); assert.equal(orientationOf(r.bytes), o === 1 ? null : o); assert.deepEqual(leaks(r.bytes), []);
    assert.ok(stripMetadata(r.bytes).bytes.equals(r.bytes), 'a second pass changes nothing');
    assert.equal(jpeg.decode(r.bytes).width, 64);
    const p = stripMetadata(phonePng(o)); assert.equal(p.orientation, o); assert.deepEqual(leaks(p.bytes), []); PNG.sync.read(p.bytes);
    const w = stripMetadata(phoneWebp(o)); assert.equal(w.orientation, o); assert.deepEqual(leaks(w.bytes), []);
    assert.equal(w.bytes.readUInt32LE(4), w.bytes.length - 8); assert.equal(stripMetadata(w.bytes).orientation, o);
  }
  // the AI is told how to turn what it gets
  const w = await web();
  await shoot(w, await phoneJpeg(6));
  assert.equal(w.ai.photoInputs[0].i.turn, 90); assert.equal(orientationOf(w.ai.photoInputs[0].image), 6);
});

test('every_own_photo_is_stripped', async () => {
  const w = await web();
  const id = createProduct(w.db, { name: 'Борошно', base_unit: 'g', pack_qty: 1000, store: 'Lidl', price_cents: 99 }, NOW);
  const dirty = await phoneJpeg(6);
  const stored = (pid: number) => fs.readFileSync(path.join(w.mediaDir, 'products', path.basename(getProduct(w.db, pid)!.photo_url!)));
  // product card
  assert.equal((await send(w, `/prices/${id}/photo/upload`, dirty)).status, 303);
  assert.deepEqual(leaks(stored(id)), []); assert.equal(orientationOf(stored(id)), 6);
  // web find
  const pick = 'web-00000000-0000-4000-8000-000000000001.jpg';
  fs.mkdirSync(path.join(w.mediaDir, 'lidl-cache'), { recursive: true }); fs.writeFileSync(path.join(w.mediaDir, 'lidl-cache', pick), dirty);
  const r = await w.post('/prices', { name: 'Цукор', unit: 'g', pack: '1000', price: '1,09', store: 'Continente', web_pick: pick });
  const wid = Number(/prices\/(\d+)/.exec(r.location)![1]);
  assert.equal(getProduct(w.db, wid)!.photo_source, 'own'); assert.deepEqual(leaks(stored(wid)), []);
  // snapshot: while it waits, at the AI, and as the product's photo
  const { file } = await shoot(w, dirty);
  assert.deepEqual(leaks(fs.readFileSync(path.join(w.mediaDir, 'lidl-cache', file))), []);
  assert.deepEqual(leaks(w.ai.photoInputs[0].image), []);
  const s = await w.post('/prices', { name: 'Масло', unit: 'g', pack: '250', price: '2,59', store: 'Continente', web_pick: file });
  const sid = Number(/prices\/(\d+)/.exec(s.location)![1]);
  assert.equal(getProduct(w.db, sid)!.photo_source, 'own'); assert.deepEqual(leaks(stored(sid)), []);
});
