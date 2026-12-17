import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { web } from './webkit.ts';
import { solidPng } from '../src/integrations/imageSearch.ts';
import { createProduct, getProduct } from '../src/domain/catalog.ts';
import { saveOwnPhoto, setNoPhoto } from '../src/domain/productPhotos.ts';
import { smallPath, smallPhoto } from '../src/lib/smallPhoto.ts';

const KEEP = 'private, max-age=31536000, immutable';

test('list_photos_are_small_and_kept_by_the_device', async () => {
  const w = await web(); const media = path.join(w.dir, 'media');
  const id = createProduct(w.db, { name: 'Вершки', base_unit: 'ml', pack_qty: 500, store: 'Lidl', price_cents: 199 });
  await saveOwnPhoto({ db: w.db, mediaDir: media }, id, solidPng(900, 1200, [200, 120, 40]));
  const url = getProduct(w.db, id)!.photo_url!; const name = path.basename(url);
  assert.match((await w.get('/prices')).body, new RegExp(`src="${url}\\?small"`)); assert.match((await w.get(`/prices/${id}`)).body, new RegExp(`thumb prod lg" src="${url}"`), 'its own page shows the full one');
  const get = (u: string, cookie = w.cookie) => w.app.inject({ method: 'GET', url: u, headers: { cookie } });
  const small = await get(`${url}?small`); assert.equal(small.statusCode, 200); assert.equal(small.headers['content-type'], 'image/webp'); assert.equal(small.headers['cache-control'], KEEP);
  const m = await sharp(small.rawPayload).metadata(); assert.deepEqual([m.width, m.height], [240, 320]);
  const full = await get(url); assert.equal(full.headers['cache-control'], KEEP); assert.equal((await sharp(full.rawPayload).metadata()).width, 900);
  assert.equal((await get(`${url}?small`, '')).statusCode, 303, 'no session: no picture');
  // a new photo has a new name, and the old small copy goes with the old file
  assert.ok(fs.existsSync(smallPath(media, name)));
  await saveOwnPhoto({ db: w.db, mediaDir: media }, id, solidPng(400, 400, [20, 120, 200])); const next = getProduct(w.db, id)!.photo_url!; assert.notEqual(next, url);
  assert.ok(!fs.existsSync(smallPath(media, name))); assert.equal((await get(`${url}?small`)).statusCode, 404);
  await get(`${next}?small`); setNoPhoto({ db: w.db, mediaDir: media }, id); assert.ok(!fs.existsSync(smallPath(media, path.basename(next))));
});

test('an_unreadable_photo_is_shown_as_it_is_and_not_for_long', async () => {
  const w = await web(); const dir = path.join(w.dir, 'media', 'products'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, '9-x.png'), 'broken');
  const r = await w.app.inject({ method: 'GET', url: '/media/products/9-x.png?small', headers: { cookie: w.cookie } });
  assert.deepEqual([r.statusCode, r.headers['content-type'], r.headers['cache-control'], r.body], [200, 'image/png', 'private, max-age=3600', 'broken']);
});

test('a_photo_turned_by_the_phone_stands_upright', async () => {
  const w = await web(); const media = path.join(w.dir, 'media'); fs.mkdirSync(path.join(media, 'products'), { recursive: true });
  fs.writeFileSync(path.join(media, 'products', '8-x.jpg'), await sharp(solidPng(800, 600, [9, 9, 9])).jpeg().withMetadata({ orientation: 6 }).toBuffer());
  const [a, b] = await Promise.all([smallPhoto(media, '8-x.jpg'), smallPhoto(media, '8-x.jpg')]); assert.equal(a, b, 'made once');
  const m = await sharp(a!).metadata(); assert.deepEqual([m.width, m.height], [240, 320]);
});
