// Products without a price take the Lidl Plus price and pack (owner 2026-12-14: «Где блядь цены? Почему половины цен нет?»).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { freshDb, NOW, TODAY, withNapoleonRecipe } from './helpers.ts';
import { createProduct, getProduct } from '../src/domain/catalog.ts';
import { createOrder } from '../src/domain/orders.ts';
import { fillPlusPrice, photoPass, type PhotoDeps, type PlusPrice } from '../src/domain/productPhotos.ts';
import { packFromText, detailPrice } from '../src/integrations/lidlShopping.ts';
import { LidlSite } from '../src/integrations/lidlSite.ts';
import { fixtureFetch } from '../src/integrations/lidlFixtures.ts';
import { kvGet } from '../src/domain/kv.ts';
import { web } from './webkit.ts';
import type { DB } from '../src/db/index.ts';

const noPrice = (db: DB, name: string, unit: 'g' | 'ml' | 'pcs' = 'g', plus: string | null = 'P1') => {
  const id = createProduct(db, { name, base_unit: unit, pack_qty: unit === 'pcs' ? 1 : 1000, store: 'Lidl', price_cents: null }, NOW);
  db.prepare('UPDATE products SET lidl_plus_id = ?, plus_checked_at = ?, photo_off = 1 WHERE id = ?').run(plus, NOW, id);
  return id;
};
function deps(db: DB, price: PlusPrice): PhotoDeps & { at(ms: number): void } {
  let t = NOW;
  const lidl = new LidlSite(db, fixtureFetch({ urls: [], headers: [] }), { now: () => t, sleep: async () => {} }, async () => ['93.184.216.34']);
  return { db, lidl, mediaDir: fs.mkdtempSync(path.join(os.tmpdir(), 'abpp-')), now: () => t, plusPrice: price, at(ms) { t = ms; } };
}

test('lidl_pack_texts', () => {
  assert.deepEqual(packFromText('2kg'), { unit: 'g', qty: 2000 });
  assert.deepEqual(packFromText('3x11g'), { unit: 'g', qty: 33 });
  assert.deepEqual(packFromText('Emb. 125 g'), { unit: 'g', qty: 125 });
  assert.deepEqual(packFromText('1,5 l'), { unit: 'ml', qty: 1500 });
  assert.deepEqual(packFromText('12Stk.'), { unit: 'pcs', qty: 12 });
  assert.equal(packFromText('1 un = 2.29'), null);
  assert.equal(packFromText(null), null);
  assert.deepEqual(detailPrice({ price: { price: 1.58, annotations: ['1 kg = 0.79', '2kg'] } }), { priceCents: 158, pack: '2kg' });
  assert.deepEqual(detailPrice({ price: { price: 0, annotations: [] } }), { priceCents: null, pack: null });
});

test('price_filled_only_when_missing_and_pack_fits', () => {
  const db = freshDb();
  const sugar = noPrice(db, 'Цукор');
  assert.equal(fillPlusPrice(db, sugar, 158, '2kg', NOW), true);
  const p = getProduct(db, sugar)!;
  assert.deepEqual([p.price_cents, p.pack_qty], [158, 2000]);
  const h = db.prepare('SELECT price_cents, pack_qty, store FROM price_history WHERE product_id = ?').all(sugar);
  assert.deepEqual(h, [{ price_cents: 158, pack_qty: 2000, store: 'Lidl · Lidl Plus' }]);
  assert.equal(fillPlusPrice(db, sugar, 999, '1kg', NOW), false, 'a price already there stays');
  assert.equal(getProduct(db, sugar)!.price_cents, 158);
  const eggs = noPrice(db, 'Яйця', 'pcs');
  assert.equal(fillPlusPrice(db, eggs, 229, '1 un = 2.29', NOW), false, 'unreadable pack: no price');
  assert.equal(fillPlusPrice(db, eggs, 229, '500g', NOW), false, 'pack in another unit: no price');
  assert.equal(getProduct(db, eggs)!.price_cents, null);
  const juice = noPrice(db, 'Апельсиновий сік');
  assert.equal(fillPlusPrice(db, juice, 199, '1.5l', NOW), true, 'counted in grams, sold in litres: 1 ml = 1 g');
  assert.deepEqual([getProduct(db, juice)!.price_cents, getProduct(db, juice)!.pack_qty, getProduct(db, juice)!.base_unit], [199, 1500, 'g']);
});

test('worker_fills_lidl_prices_once_a_day', async () => {
  const db = freshDb();
  const a = noPrice(db, 'Кориця'); const b = noPrice(db, 'Крем-фреш'); const none = noPrice(db, 'Вершки', 'g', null);
  const asked: string[] = [];
  const d = deps(db, async (id) => { asked.push(id); return id === 'P1' ? { priceCents: 139, pack: '30g' } : null; });
  db.prepare("UPDATE products SET lidl_plus_id = 'P2' WHERE id = ?").run(b);
  await photoPass(d);
  assert.deepEqual(asked, ['P1', 'P2'], 'only products with a Lidl Plus id are asked');
  assert.deepEqual([getProduct(db, a)!.price_cents, getProduct(db, a)!.pack_qty], [139, 30]);
  assert.equal(getProduct(db, b)!.price_cents, null);
  assert.equal(getProduct(db, none)!.price_cents, null);
  await photoPass(d);
  assert.deepEqual(asked, ['P1', 'P2'], 'not asked again the same day');
  d.at(NOW + 86400_000 + 1);
  await photoPass(d);
  assert.deepEqual(asked, ['P1', 'P2', 'P2']);
});

test('lidl_price_failure_pauses_lidl_plus', async () => {
  const db = freshDb();
  noPrice(db, 'Кориця');
  const d = deps(db, async () => { throw new Error('lidl_500'); });
  await photoPass(d);
  assert.ok((kvGet<number | null>(db, 'lidl_plus_photo_pause', null) ?? 0) > NOW);
});

test('shopping_without_price_links_to_the_product_and_home_panels_are_exclusive', async () => {
  const w = await web(); const { cake, butter } = withNapoleonRecipe(w.db);
  w.db.prepare('UPDATE products SET price_cents = NULL WHERE id = ?').run(butter);
  createOrder(w.db, { cakeId: cake, weightG: 1000, dueDate: '2026-12-19', dueTime: '12:00', clientName: 'Ana' }, { now: NOW, today: TODAY });
  const r = await w.get('/shopping');
  assert.equal(r.status, 200);
  assert.match(r.body, new RegExp(`<a class="noprice" href="/prices/${butter}">ціна\\?</a>`));
  assert.match(r.body, /<details class="home" name="home">/);
});

test('a_receipt_price_wins_over_the_lidl_plus_estimate', async () => {
  const { createDraft, applyReceipt } = await import('../src/domain/receipts.ts');
  const db = freshDb();
  const id = noPrice(db, 'Цукор');
  fillPlusPrice(db, id, 999, '2kg', NOW);
  const rid = createDraft(db, { source: 'upload', store: 'Lidl', date: '2026-12-08', totalCents: 158, lines: [{ raw: 'ACUCAR 2KG', name: 'Цукор', priceCents: 158, packQty: 2000, baseUnit: 'g', isIngredient: true, productId: id }] }, NOW);
  applyReceipt(db, rid, NOW);
  assert.equal(getProduct(db, id)!.price_cents, 158, 'an older receipt still replaces the catalogue estimate');
});

test('one_refused_product_does_not_block_the_others', async () => {
  const { LidlShoppingError } = await import('../src/integrations/lidlShopping.ts');
  const db = freshDb();
  const a = noPrice(db, 'Кориця', 'g', 'BAD'); const b = noPrice(db, 'Крем-фреш', 'g', 'GOOD');
  const d = deps(db, async (id) => { if (id === 'BAD') throw new LidlShoppingError('api', 'lidl_400'); return { priceCents: 149, pack: '200g' }; });
  await photoPass(d);
  assert.equal(getProduct(db, b)!.price_cents, 149);
  assert.equal(getProduct(db, a)!.price_cents, null);
  assert.equal(kvGet<number | null>(db, 'lidl_plus_photo_pause', null), null, 'one refused id does not pause Lidl Plus');
});

test('thousands_dot_in_a_pack', () => { assert.deepEqual(packFromText('1.000 g'), { unit: 'g', qty: 1000 }); assert.deepEqual(packFromText('1.5 l'), { unit: 'ml', qty: 1500 }); });
