// Product photos from lidl.pt (A23, A24, A27, A28, A31, A33, A34, A37): recorded pages, a fake clock, a real temp media dir.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { freshDb, NOW, withNapoleonRecipe } from './helpers.ts';
import { createProduct, getProduct } from '../src/domain/catalog.ts';
import { createDraft, applyReceipt } from '../src/domain/receipts.ts';
import { photoPass, findPhoto, setNoPhoto, saveOwnPhoto, deleteProductWithPhoto, siteStatus, NEGATIVE_CACHE_MS, PAUSE_MS, type PhotoDeps } from '../src/domain/productPhotos.ts';
import { LidlSite } from '../src/integrations/lidlSite.ts';
import { fixtureFetch, TINY_PNG, type FixtureLog } from '../src/integrations/lidlFixtures.ts';
import type { DB } from '../src/db/index.ts';

const DAY = 86400_000;
function deps(db: DB, o: { fetch?: typeof fetch; log?: FixtureLog } = {}) {
  let t = NOW;
  const log: FixtureLog = o.log ?? { urls: [], headers: [] };
  const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abp-'));
  const lidl = new LidlSite(db, o.fetch ?? fixtureFetch(log), { now: () => t, sleep: async () => {} }, async () => ['93.184.216.34']);
  const d: PhotoDeps & { at(ms: number): void; log: FixtureLog; file(url: string | null): string } = {
    db, lidl, mediaDir, now: () => t, log,
    at(ms) { t = ms; },
    file(url) { return path.join(mediaDir, 'products', path.basename(url ?? 'none')); },
  };
  return d;
}
/** A Lidl product the way a receipt leaves it: store Lidl and the PT receipt name remembered. */
function lidlProduct(db: DB, name: string, ptName: string, store = 'Lidl'): number {
  const id = createProduct(db, { name, base_unit: 'g', pack_qty: 250, store, price_cents: 199, price_date: '2026-12-10' }, NOW);
  db.prepare('INSERT INTO product_names(product_id, store, pt_name, last_seen) VALUES (?,?,?,?)').run(id, store, ptName, '2026-12-10');
  return id;
}
const searches = (l: FixtureLog) => l.urls.filter((u) => u.includes('/q/search')).length;

test('photo_downloaded_once', async () => {
  const db = freshDb(); const d = deps(db);
  const id = lidlProduct(db, 'Масло', 'MANTEIGA S/SAL 250G');
  await photoPass(d);
  const p = getProduct(db, id)!;
  assert.equal(p.lidl_title, 'NOVA AÇORES Manteiga');
  assert.equal(p.lidl_url, 'https://www.lidl.pt/p/nova-acores-manteiga/p11511975');
  assert.equal(p.photo_source, 'lidl');
  assert.match(p.photo_url!, /^\/media\/products\/\d+-[0-9a-f]{12}-[0-9a-f]{8}\.png$/);
  assert.ok(fs.readFileSync(d.file(p.photo_url)).equals(TINY_PNG), 'the image is stored locally');
  assert.equal(d.log.urls[0], 'https://www.lidl.pt/q/search?q=manteiga%20sem%20sal');
  const before = d.log.urls.length;
  d.at(NOW + 30 * DAY);
  await photoPass(d);
  assert.equal(d.log.urls.length, before, 'a product with a photo is never searched again');
  assert.equal(getProduct(db, id)!.photo_url, p.photo_url);
});

test('image_download_guards', async () => {
  const db = freshDb();
  const id = lidlProduct(db, 'Масло', 'MANTEIGA S/SAL 250G');
  const good = deps(db);
  await findPhoto(good, id, { manual: true });
  const kept = getProduct(db, id)!.photo_url;
  assert.ok(kept);
  for (const [label, body, headers] of [
    ['svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), {}],
    ['too big', TINY_PNG, { 'Content-Length': String(5 * 1024 * 1024 + 1) }],
  ] as const) {
    const fx = fixtureFetch();
    const d = deps(db, { fetch: (async (u: string, init?: RequestInit) => new URL(String(u)).pathname.startsWith('/assets/') ? new Response(new Uint8Array(body), { status: 200, headers }) : fx(u, init)) as typeof fetch });
    db.prepare("UPDATE products SET lidl_url = NULL WHERE id = ?").run(id);
    assert.equal(await findPhoto(d, id, { manual: true }), 'error', label);
    assert.equal(getProduct(db, id)!.photo_url, kept, `${label}: the product keeps its photo`);
    assert.equal(siteStatus(db)?.status, 'ok', `${label}: a bad image does not pause the site`);
  }
  const redirect = deps(db, { fetch: (async (u: string, init?: RequestInit) => {
    if (new URL(String(u)).pathname.startsWith('/assets/')) { assert.equal(init?.redirect, 'error'); throw new TypeError('redirect mode is set to error'); }
    return fixtureFetch()(u, init);
  }) as typeof fetch });
  assert.equal(await findPhoto(redirect, id, { manual: true }), 'error');
  assert.equal(getProduct(db, id)!.photo_url, kept);
});

test('negative_cache_7_days', async () => {
  const db = freshDb(); const d = deps(db);
  const id = lidlProduct(db, 'Розпушувач', 'FERMENTO PADEIRO 11G');
  await photoPass(d);
  assert.equal(searches(d.log), 2, 'no match: full words, then the head word');
  assert.equal(getProduct(db, id)!.photo_url, null);
  assert.equal(getProduct(db, id)!.lidl_checked_at, NOW);
  d.at(NOW + NEGATIVE_CACHE_MS - 1000); await photoPass(d);
  assert.equal(searches(d.log), 2, '7 days − 1 s: skipped');
  d.at(NOW + NEGATIVE_CACHE_MS); await photoPass(d);
  assert.equal(searches(d.log), 4, 'exactly 7 days: searched again');
  db.prepare('UPDATE products SET lidl_checked_at = ? WHERE id = ?').run(NOW, id);
  d.at(NOW + NEGATIVE_CACHE_MS + 1000); await photoPass(d);
  assert.equal(searches(d.log), 6, '7 days + 1 s: searched again');
});

test('worker_matches_after_apply', async () => {
  const db = freshDb(); const d = deps(db);
  const { butter, eggs, cream } = withNapoleonRecipe(db);
  const extra = [1, 2, 3].map((i) => createProduct(db, { name: `Борошно ${i}`, base_unit: 'g', pack_qty: 1000, store: 'Lidl', price_cents: 89, price_date: '2026-12-01' }, NOW));
  // nothing is searched for products that never came from Lidl
  const cont = createProduct(db, { name: 'Manteiga Continente', base_unit: 'g', pack_qty: 250, store: 'Continente', price_cents: 299, price_date: '2026-12-01' }, NOW);
  const rid = createDraft(db, { source: 'upload', store: 'Lidl', date: '2026-12-10', totalCents: 700, lines: [
    { raw: 'MANTEIGA S/SAL 250G', name: 'Масло', priceCents: 259, packQty: 250, baseUnit: 'g', isIngredient: true, productId: butter },
    { raw: 'OVOS L 10UN', name: 'Яйця', priceCents: 289, packQty: 10, baseUnit: 'pcs', isIngredient: true, productId: eggs },
  ] }, NOW);
  applyReceipt(db, rid, NOW);
  const r1 = await photoPass(d);
  assert.equal(r1.searched, 3, 'at most 3 products per pass');
  assert.equal(getProduct(db, butter)!.lidl_title, 'NOVA AÇORES Manteiga');
  assert.equal(getProduct(db, eggs)!.lidl_title, 'Ovos Classe M/L');
  const r2 = await photoPass(d);
  assert.equal(r2.searched, 2, 'the rest on the next pass');
  const r3 = await photoPass(d);
  assert.equal(r3.searched, 0);
  assert.equal(getProduct(db, cream)!.lidl_checked_at, null, 'a Continente product is not searched automatically');
  assert.equal(getProduct(db, cont)!.lidl_checked_at, null);
  assert.ok(extra.every((x) => getProduct(db, x)!.lidl_checked_at === NOW));
  assert.ok(!d.log.urls.some((u) => /continente/i.test(u)));
});

test('no_photo_sticks', async () => {
  const db = freshDb(); const d = deps(db);
  const id = lidlProduct(db, 'Масло', 'MANTEIGA S/SAL 250G');
  await photoPass(d);
  const file = d.file(getProduct(db, id)!.photo_url);
  assert.ok(fs.existsSync(file));
  setNoPhoto(d, id);
  assert.deepEqual([getProduct(db, id)!.photo_url, getProduct(db, id)!.photo_off], [null, 1]);
  assert.equal(fs.existsSync(file), false, 'the file is removed');
  const n = d.log.urls.length;
  d.at(NOW + 60 * DAY); await photoPass(d);
  assert.equal(d.log.urls.length, n, 'the worker never searches it again');
  // a later Lidl Plus receipt with an image URL does not bring a photo back either
  const rid = createDraft(db, { source: 'lidlplus', store: 'Lidl', date: '2026-12-12', totalCents: 259, lines: [{ raw: 'MANTEIGA S/SAL 250G', name: 'Масло', priceCents: 259, packQty: 250, baseUnit: 'g', isIngredient: true, productId: id, photoUrl: 'https://img.lidlplus.example/m.png' }] }, NOW);
  applyReceipt(db, rid, NOW);
  assert.equal(getProduct(db, id)!.photo_url, null);
  assert.equal(await findPhoto(d, id, { manual: true }), 'found', '«Знайти фото» brings it back');
  assert.deepEqual([getProduct(db, id)!.photo_off, getProduct(db, id)!.photo_source], [0, 'lidl']);
});

test('lidlplus_image_localized', async () => {
  const db = freshDb(); const log: FixtureLog = { urls: [], headers: [] };
  const fx = fixtureFetch(log);
  const d = deps(db, { log, fetch: (async (u: string, init?: RequestInit) => new URL(String(u)).hostname === 'img.lidlplus.com' ? new Response(new Uint8Array(TINY_PNG), { status: 200 }) : fx(u, init)) as typeof fetch });
  const id = lidlProduct(db, 'Масло', 'MANTEIGA S/SAL 250G');
  const rid = createDraft(db, { source: 'lidlplus', store: 'Lidl', date: '2026-12-10', totalCents: 259, lines: [{ raw: 'MANTEIGA S/SAL 250G', name: 'Масло', priceCents: 259, packQty: 250, baseUnit: 'g', isIngredient: true, productId: id, photoUrl: 'https://img.lidlplus.com/m.png' }] }, NOW);
  applyReceipt(db, rid, NOW);
  assert.equal(getProduct(db, id)!.photo_url, 'https://img.lidlplus.com/m.png', 'apply only fills the empty photo');
  const r = await photoPass(d);
  assert.equal(r.localised, 1);
  const p = getProduct(db, id)!;
  assert.match(p.photo_url!, /^\/media\/products\//);
  assert.equal(p.photo_source, 'lidlplus');
  assert.ok(fs.existsSync(d.file(p.photo_url)));
  assert.equal(searches(log), 0, 'a product with a photo is not searched on lidl.pt');
  // an outside image that fails is dropped, never shown as a link
  const bad = createProduct(db, { name: 'X', base_unit: 'g', pack_qty: 1, store: 'Continente', price_cents: 1, photo_url: 'http://insecure.example/x.png' }, NOW);
  const internal = createProduct(db, { name: 'Y', base_unit: 'g', pack_qty: 1, store: 'Continente', price_cents: 1, photo_url: 'https://127.0.0.1:8443/admin.png' }, NOW);
  const n = log.urls.length;
  await photoPass(d);
  assert.equal(getProduct(db, bad)!.photo_url, null);
  assert.equal(getProduct(db, internal)!.photo_url, null, 'an internal address is never fetched, the link is dropped');
  assert.ok(!log.urls.slice(n).some((u) => u.includes('127.0.0.1')));
});

test('site_failure_quiet_notice', async () => {
  const db = freshDb();
  let calls = 0;
  const d = deps(db, { fetch: (async () => { calls++; return new Response('Forbidden', { status: 403 }); }) as typeof fetch });
  const a = lidlProduct(db, 'Масло', 'MANTEIGA S/SAL 250G');
  lidlProduct(db, 'Яйця', 'OVOS L 10UN');
  await photoPass(d);
  assert.equal(calls, 1, 'the pass stops at the first site failure');
  const s = siteStatus(db)!;
  assert.deepEqual([s.status, s.reason, s.pausedUntil], ['error', 'blocked', NOW + PAUSE_MS]);
  assert.equal(getProduct(db, a)!.photo_url, null);
  d.at(NOW + PAUSE_MS - 1000); await photoPass(d);
  assert.equal(calls, 1, 'paused for 6 hours');
  d.at(NOW + PAUSE_MS); await photoPass(d);
  assert.equal(calls, 2, 'tried again after the pause');
  // layout change and network errors pause too; the product photo is unchanged
  const layout = deps(db, { fetch: (async () => new Response('<html>nova loja</html>', { status: 200 })) as typeof fetch });
  db.prepare("UPDATE products SET photo_url = '/media/products/keep.png', photo_source = 'lidl' WHERE id = ?").run(a);
  assert.equal(await findPhoto(layout, a, { manual: true }), 'error');
  assert.equal(siteStatus(db)!.reason, 'layout');
  assert.equal(getProduct(db, a)!.photo_url, '/media/products/keep.png');
  // a receipt still applies while lidl.pt is down
  const rid = createDraft(db, { source: 'upload', store: 'Lidl', date: '2026-12-11', totalCents: 259, lines: [{ raw: 'MANTEIGA S/SAL 250G', name: 'Масло', priceCents: 259, packQty: 250, baseUnit: 'g', isIngredient: true, productId: a }] }, NOW);
  assert.equal(applyReceipt(db, rid, NOW).updated, 1);
});

test('delete_product_removes_photo', async () => {
  const db = freshDb(); const d = deps(db);
  const id = lidlProduct(db, 'Масло', 'MANTEIGA S/SAL 250G');
  await findPhoto(d, id, { manual: true });
  const file = d.file(getProduct(db, id)!.photo_url);
  assert.ok(fs.existsSync(file));
  deleteProductWithPhoto(d, id);
  assert.equal(getProduct(db, id), undefined);
  assert.equal(fs.existsSync(file), false);
  // a product used in a recipe is refused and keeps its photo
  const { butter } = withNapoleonRecipe(db);
  await saveOwnPhoto(d, butter, TINY_PNG);
  const own = d.file(getProduct(db, butter)!.photo_url);
  assert.throws(() => deleteProductWithPhoto(d, butter), /рецептах/);
  assert.ok(fs.existsSync(own));
});
