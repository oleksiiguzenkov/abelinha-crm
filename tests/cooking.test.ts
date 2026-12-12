// «Інгредієнти на <вага>» inside the order and merged-cake pages (owner, 2026-12-12: the separate «Приготування»
// page, its ticks and the what-if were removed by the owner's decision; their tests went with them).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NOW, TODAY, cakeId, withNapoleonRecipe } from './helpers.ts';
import { web, ORIGIN } from './webkit.ts';
import { orderIngredients, bakeIngredients, practical } from '../src/domain/cooking.ts';
import { createOrder, getOrder, cancelOrder } from '../src/domain/orders.ts';
import { mergeOrders, unmergeBake, updateBake, mustBake } from '../src/domain/bakes.ts';
import { shoppingList } from '../src/domain/shopping.ts';
import { openDb, type DB } from '../src/db/index.ts';
import { MIGRATIONS } from '../src/db/migrations.ts';
import { productInput, charCount } from '../src/web/routes/catalog.ts';

const ctx = { now: NOW, today: TODAY };
const order = (db: DB, o: object = {}) => createOrder(db, { cakeId: cakeId(db, 'napoleao-classico'), weightG: 1500, dueDate: '2026-12-19', dueTime: '15:00', clientName: 'Ana', ...o }, ctx).id;
const shopNeed = (db: DB, productId: number) => shoppingList(db, TODAY, '2027-01-31').groups.flatMap((g) => g.items).find((i) => i.productId === productId)!.need;

test('cooking_matches_shopping', () => {
  for (const grams of [1500, 1333]) {
    const db = freshDb(); const r = withNapoleonRecipe(db);
    const id = order(db, { weightG: grams });
    const v = orderIngredients(db, getOrder(db, id)!);
    for (const p of [r.butter, r.cream, r.eggs]) assert.equal(v.lines.find((l) => l.productId === p)!.need, shopNeed(db, p), `product ${p} at ${grams} g`);
  }
  const db = freshDb(); const r = withNapoleonRecipe(db);
  const butter = orderIngredients(db, getOrder(db, order(db, { weightG: 1333 }))!).lines.find((l) => l.productId === r.butter)!;
  assert.deepEqual([butter.amount.text, butter.amount.exact], ['400 г', '399,9 г']);
});

test('cooking_rounding_rules', () => {
  const t = (n: number, u: string) => { const p = practical(n, u); return [p.text, p.exact]; };
  assert.deepEqual(t(9.94, 'g'), ['9,9 г', '9,94 г']);
  assert.deepEqual(t(9.95, 'g'), ['10 г', '9,95 г']);
  assert.deepEqual(t(10, 'g'), ['10 г', null]);
  assert.deepEqual(t(10.5, 'ml'), ['11 мл', '10,5 мл']);
  assert.deepEqual(t(1250, 'g'), ['1 250 г', null]);
  assert.deepEqual(t(2.01, 'pcs'), ['3 шт', '2,01 шт']);
  assert.deepEqual(t(0.3 * 3, 'g'), ['0,9 г', null], 'floating noise is not "rounded"');
});

test('tiny_amounts_rounding', () => {
  const t = (n: number, u: string) => { const p = practical(n, u); return [p.text, p.exact]; };
  assert.deepEqual(t(0.049, 'g'), ['менше 0,1 г', '0,049 г'], 'just under 0,05: never «0 г»');
  assert.deepEqual(t(0.05, 'g'), ['0,1 г', '0,05 г'], 'exactly 0,05 rounds up');
  assert.deepEqual(t(0.051, 'ml'), ['0,1 мл', '0,051 мл']);
  const tiny = practical(0.0004, 'g');
  assert.equal(tiny.text, 'менше 0,1 г');
  assert.equal(tiny.exact, '0,0004 г', 'the exact value never reads as 0');
  assert.doesNotMatch(tiny.exact!, /^0 /);
  assert.deepEqual(t(0.3, 'pcs'), ['1 шт', '0,3 шт'], 'pieces are never «менше»');
});

test('order_ingredients_block', async () => {
  const w = await web(); const r = withNapoleonRecipe(w.db);
  const id = order(w.db, { weightG: 1500 });
  const page = await w.get(`/orders/${id}`);
  assert.equal(page.status, 200);
  assert.match(page.body, /Інгредієнти на 1,5 кг/);
  const butter = orderIngredients(w.db, getOrder(w.db, id)!).lines.find((l) => l.productId === r.butter)!;
  assert.equal(butter.amount.text, '450 г');
  assert.match(page.body, /<strong>Масло 82%<\/strong><\/span><span class="amt num">450 г<\/span>/);
  assert.doesNotMatch(page.body, /href="\/cooking/, 'no link to the removed page');
  // no recipe: a link to add one
  const k = order(w.db, { cakeId: cakeId(w.db, 'kyivskiy') });
  const kp = await w.get(`/orders/${k}`);
  assert.match(kp.body, /Рецепта ще немає\. <a href="\/recipes\/\d+\/edit">Додати рецепт<\/a>/);
  // cancelled: no block
  cancelOrder(w.db, id, { kind: 'keep' }, getOrder(w.db, id)!.version, ctx);
  assert.doesNotMatch((await w.get(`/orders/${id}`)).body, /Інгредієнти на/);
});

test('bake_ingredients_block', async () => {
  const w = await web(); const r = withNapoleonRecipe(w.db);
  const a = order(w.db, { weightG: 1000 }); const b = order(w.db, { weightG: 1200, clientName: 'Rita' });
  const { bakeId } = mergeOrders(w.db, [a, b], ctx);
  const v = bakeIngredients(w.db, bakeId);
  assert.equal(v.lines.find((l) => l.productId === r.butter)!.amount.text, '660 г', '300 × 2,2');
  assert.equal(v.lines.find((l) => l.productId === r.eggs)!.amount.text, '11 шт');
  for (const p of [r.butter, r.cream, r.eggs]) assert.equal(v.lines.find((l) => l.productId === p)!.need, shopNeed(w.db, p));
  const page = await w.get(`/bakes/${bakeId}`);
  assert.match(page.body, /Інгредієнти на 2,2 кг/);
  assert.match(page.body, /660 г/);
  updateBake(w.db, bakeId, { weightG: 2500 }, mustBake(w.db, bakeId).version, ctx);
  assert.match((await w.get(`/bakes/${bakeId}`)).body, /Інгредієнти на 2,5 кг[\s\S]*750 г/, 'the bake weight, not the order sum');
});

test('merged_order_shows_bake_block', async () => {
  const w = await web(); const r = withNapoleonRecipe(w.db);
  const a = order(w.db, { weightG: 1000 }); const b = order(w.db, { weightG: 1200, clientName: 'Rita' });
  const { bakeId } = mergeOrders(w.db, [a, b], ctx);
  const pa = await w.get(`/orders/${a}`);
  assert.match(pa.body, /Інгредієнти на 2,2 кг/, 'the whole merged cake');
  assert.match(pa.body, new RegExp(`Спільний торт: <a href="/bakes/${bakeId}">2,2 кг</a>`));
  assert.match(pa.body, /660 г/);
  unmergeBake(w.db, bakeId, ctx);
  const after = await w.get(`/orders/${a}`);
  assert.match(after.body, /Інгредієнти на 1 кг/, 'after unmerge: its own weight');
  assert.doesNotMatch(after.body, /Спільний торт/);
  assert.equal(orderIngredients(w.db, getOrder(w.db, a)!).lines.find((l) => l.productId === r.butter)!.amount.text, '300 г');
});

test('cooking_page_removed', async () => {
  const w = await web(); withNapoleonRecipe(w.db);
  const a = order(w.db);
  for (const url of ['/cooking', `/cooking/order/${a}`, '/cooking/bake/1']) assert.equal((await w.get(url)).status, 404, url);
  for (const url of [`/cooking/order/${a}/tick`, `/cooking/order/${a}/reset`]) assert.equal((await w.post(url, { item: 'p1', value: '1' })).status, 404, url);
  assert.doesNotMatch((await w.get('/more')).body, /Приготування|href="\/cooking"/);
  assert.equal(w.db.prepare("SELECT name FROM sqlite_master WHERE name = 'cooking_ticks'").get(), undefined, 'the tick table is dropped');
  // a fresh database runs every migration, 13 included
  const db = openDb(':memory:');
  assert.equal(db.pragma('user_version', { simple: true }), MIGRATIONS.length);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name = 'cooking_ticks'").get() as { n: number }).n, 0);
  void ORIGIN;
});

test('name_cap_code_points', async () => {
  const emoji = (n: number) => '🍰'.repeat(n);
  assert.equal(productInput({ name: emoji(199), unit: 'g', pack: '100' }, { defaultStore: 'Lidl' }).name, emoji(199));
  assert.equal(productInput({ name: emoji(200), unit: 'g', pack: '100' }, { defaultStore: 'Lidl' }).name, emoji(200), '200 emoji = 400 UTF-16 units, still 200 characters');
  assert.throws(() => productInput({ name: emoji(201), unit: 'g', pack: '100' }, { defaultStore: 'Lidl' }), /Назва до 200 символів/);
  assert.equal(charCount('é🍰a'), 3);
  const w = await web();
  const r = await w.post('/prices', { name: emoji(200), unit: 'g', pack: '100', store: 'Lidl' });
  assert.equal(r.status, 303, 'stored');
  assert.ok(w.db.prepare('SELECT 1 FROM products WHERE name = ?').get(emoji(200)), 'read back');
  assert.equal((await w.post('/prices', { name: emoji(201), unit: 'g', pack: '100', store: 'Lidl' })).status, 400);
  const form = await w.get('/prices/new');
  const ml = /name="name"[^>]*maxlength="(\d+)"|maxlength="(\d+)"[^>]*name="name"/.exec(form.body);
  assert.ok(ml, "the name field has a maxlength"); assert.ok(Number(ml[1] ?? ml[2]) >= 400, "the browser does not cut 200 emoji");
});
