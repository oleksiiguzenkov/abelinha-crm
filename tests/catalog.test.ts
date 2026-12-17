import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listCakes, setCakeArchived, deleteCake, getCake, cakePhoto, PLACEHOLDER_PHOTO, saveRecipe, getRecipeRow, createProduct, cakesByProduct } from '../src/domain/catalog.ts';
import { createOrder, getOrder, orderQuote, closeOrder } from '../src/domain/orders.ts';
import { freshDb, cakeId, NOW, TODAY, withNapoleonRecipe } from './helpers.ts';
import { DomainError } from '../src/domain/catalog.ts';

const ctx = { now: NOW, today: TODAY };

test('seed_catalogue', () => {
  const db = freshDb();
  const all = listCakes(db, { includeArchived: true });
  assert.equal(all.length, 28);
  assert.equal(all.filter((c) => c.unit === 'kg').length, 25);
  assert.ok(all.find((c) => c.slug === 'macarons'));
  assert.ok(all.find((c) => c.slug === 'zefir'));
  const nap = getCake(db, cakeId(db, 'napoleao-classico'))!;
  assert.equal(nap.price_cents, 3500);
  assert.match(nap.photo_url!, /^https:\/\/abelinhafeliz\.pt\/images\/products\/bolos\/napoleao-classico-02\.webp$/);
  assert.equal(cakePhoto(null), PLACEHOLDER_PHOTO);
});

test('archived_cake_not_offered', () => {
  const db = freshDb(); const c = cakeId(db, 'kyivskiy');
  const { id } = createOrder(db, { cakeId: c, weightG: 1000, dueDate: '2026-12-20', dueTime: '12:00', clientName: 'Ana' }, ctx);
  setCakeArchived(db, c, true);
  db.prepare('UPDATE cakes SET price_cents = 4000 WHERE id = ?').run(c);
  assert.ok(!listCakes(db).some((x) => x.id === c));
  assert.throws(() => createOrder(db, { cakeId: c, weightG: 1000, dueDate: '2026-12-20', dueTime: '12:00' }, ctx), (e: DomainError) => e.code === 'cake_archived');
  assert.equal(getOrder(db, id)!.unit_price_cents, 3500);
});

test('delete_cake_rules', () => {
  const db = freshDb(); const used = cakeId(db, 'kyivskiy'); const free = cakeId(db, 'trufelny');
  createOrder(db, { cakeId: used, weightG: 1000, dueDate: '2026-12-20', dueTime: '12:00' }, ctx);
  assert.throws(() => deleteCake(db, used), (e: DomainError) => e.code === 'cake_has_orders');
  saveRecipe(db, free, { summary: '', bakeMinPerUnit: 40, assemblyMinPerUnit: 0, steps: [], items: [] }, { manual: true });
  deleteCake(db, free);
  assert.equal(getCake(db, free), undefined);
  assert.equal(getRecipeRow(db, free), undefined);
});

test('recipe_edit_scope', () => {
  const db = freshDb(); const { cake, butter } = withNapoleonRecipe(db);
  const open = createOrder(db, { cakeId: cake, weightG: 1000, dueDate: '2026-12-20', dueTime: '12:00' }, ctx).id;
  const closed = createOrder(db, { cakeId: cake, weightG: 1000, dueDate: '2026-12-20', dueTime: '12:00' }, ctx).id;
  closeOrder(db, closed, { realWeightG: 1000, method: 'cash' }, 1, ctx);
  const beforeOpen = orderQuote(db, getOrder(db, open)!).costCents;
  const beforeClosed = orderQuote(db, getOrder(db, closed)!).costCents;
  saveRecipe(db, cake, { summary: '', bakeMinPerUnit: 46.6667, assemblyMinPerUnit: 30, steps: [], items: [{ productId: butter, rawName: '', qty: 600 }] }, { manual: true });
  assert.notEqual(orderQuote(db, getOrder(db, open)!).costCents, beforeOpen);
  assert.equal(orderQuote(db, getOrder(db, closed)!).costCents, beforeClosed);
});

test('bulk_delete_products_keeps_recipe_ones', async () => {
  // owner 2026-12-13: «массовое удаление» on «Ціни продуктів»
  const { web } = await import('./webkit.ts');
  const { createProduct, listProducts } = await import('../src/domain/catalog.ts');
  const w = await web();
  const { butter } = withNapoleonRecipe(w.db);
  const water = createProduct(w.db, { name: 'Питна вода', base_unit: 'ml', pack_qty: 6000, store: 'Lidl', price_cents: 96, price_date: '2026-11-27' }, NOW);
  const banana = createProduct(w.db, { name: 'Банани', base_unit: 'g', pack_qty: 802, store: 'Lidl', price_cents: 79, price_date: '2026-11-27' }, NOW);
  const page = await w.get('/prices');
  assert.match(page.body, /data-pick-all/); assert.match(page.body, new RegExp(`name="id" value="${water}"`));
  const r = await w.post('/prices/delete', { id: [String(water), String(banana), String(butter), '999999', 'abc'] } as unknown as Record<string, string>);
  assert.equal(r.status, 303);
  assert.match(r.location, /t=deleted/); assert.match(r.location, new RegExp(`kept=${butter}`));
  const names = listProducts(w.db).map((p) => p.name);
  assert.equal(names.includes('Питна вода'), false); assert.equal(names.includes('Банани'), false);
  assert.ok(names.includes('Масло 82%'), 'a product in a recipe is kept');
  const after = await w.get(r.location);
  assert.match(after.body, /Не видалено — є в рецептах або в активних замовленнях: Масло 82%/);
  assert.match((await w.post('/prices/delete', {})).location, /t=nothing_selected/);
  // a cross-site post is refused like every other form
  assert.equal((await w.post('/prices/delete', { id: String(banana) }, { origin: 'https://evil.example' })).status, 403);
});

test('product_unit_can_change_on_edit', async () => {
  // owner screenshot 2026-12-13: «Збиті вершки … 120 шт» — a receipt product with no pack size came in as pieces
  const { web } = await import('./webkit.ts');
  const { createProduct, getProduct } = await import('../src/domain/catalog.ts');
  const w = await web();
  const id = createProduct(w.db, { name: 'Збиті вершки', base_unit: 'pcs', pack_qty: 1, store: 'Lidl', price_cents: 159, price_date: '2026-11-27' }, NOW);
  const page = await w.get(`/prices/${id}`);
  assert.match(page.body, /name="unit"/); assert.match(page.body, /<option value="pcs" selected/);
  const r = await w.post(`/prices/${id}`, { name: 'Збиті вершки', unit: 'ml', pack: '250', price: '1,59', store: 'Lidl' });
  assert.equal(r.status, 303);
  const p = getProduct(w.db, id)!;
  assert.deepEqual([p.base_unit, p.pack_qty], ['ml', 250]);
  assert.equal((await w.post(`/prices/${id}`, { name: 'Збиті вершки', unit: 'kg', pack: '250', store: 'Lidl' })).status, 400, 'unknown unit refused');
});

test('cakes_by_product: each cake once, amounts summed, archived last, own lines only', () => {
  const db = freshDb();
  const mk = (name: string) => createProduct(db, { name, base_unit: 'g', pack_qty: 1000, store: 'Lidl', price_cents: null }, NOW);
  const sugar = mk('Цукор A'); const salt = mk('Сіль A'); const unused = mk('Пусто A');
  const save = (slug: string, items: [number | null, number][]) => saveRecipe(db, cakeId(db, slug), { summary: '', steps: [], items: items.map(([productId, qty]) => ({ productId, rawName: 'x', qty })) }, { manual: true });
  save('trufelny', [[sugar, 100], [salt, 2], [sugar, 50]]); save('kyivskiy', [[sugar, 200], [null, 5]]); save('zefir', [[sugar, 10]]);
  setCakeArchived(db, cakeId(db, 'kyivskiy'), true);
  const all = cakesByProduct(db);
  assert.deepEqual(all.get(sugar)!.map((c) => [c.id, c.qty, c.archived]).sort((a, b) => a[1] - b[1]), [[cakeId(db, 'zefir'), 10, 0], [cakeId(db, 'trufelny'), 150, 0], [cakeId(db, 'kyivskiy'), 200, 1]]);
  assert.equal(all.get(sugar)!.at(-1)!.id, cakeId(db, 'kyivskiy'));
  assert.deepEqual(all.get(salt)!.map((c) => c.qty), [2]);
  assert.equal(all.get(unused), undefined);
  assert.deepEqual([...cakesByProduct(db, salt).keys()], [salt]);
});
