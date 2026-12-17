// Products outside the recipe, for one order only (owner 2026-12-17: «Красный бархат, но с вишней… исключительно к этому заказу»).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOrder, updateOrder, mustOrder, orderQuote, orderExtras, previewQuote, previewEditQuote, closeOrder, deleteOrder, orderEvents, type OrderInput } from '../src/domain/orders.ts';
import { createProduct, deleteProduct, updateProduct, getProduct, DomainError } from '../src/domain/catalog.ts';
import { shoppingList, periodRange } from '../src/domain/shopping.ts';
import { orderIngredients } from '../src/domain/cooking.ts';
import { mergeOrders, mergeMarks, mergeSuggestions, mergeHint } from '../src/domain/bakes.ts';
import { exportClient } from '../src/domain/privacy.ts';
import { loadRecipe } from '../src/domain/pricing.ts';
import { freshDb, NOW, TODAY, withNapoleonRecipe } from './helpers.ts';
import { web } from './webkit.ts';

const ctx = { now: NOW, today: TODAY };
const setup = (db = freshDb()) => {
  const r = withNapoleonRecipe(db);
  const cherry = createProduct(db, { name: 'Вишня заморожена', base_unit: 'g', pack_qty: 1000, store: 'Lidl', price_cents: 400, price_date: TODAY }, NOW);
  const order = (o: Partial<OrderInput> = {}) => createOrder(db, { cakeId: r.cake, weightG: 2000, dueDate: '2026-12-20', dueTime: '12:00', clientName: 'Ana', ...o }, ctx).id;
  return { db, ...r, cherry, order };
};
const code = (c: string) => (e: unknown) => e instanceof DomainError && e.code === c;

test('an extra adds to the cost of its order only; price, recipe and other orders stay', () => {
  const { db, cake, cherry, order } = setup();
  const before = JSON.stringify(loadRecipe(db, cake));
  const plain = orderQuote(db, mustOrder(db, order())); const o = mustOrder(db, order({ extras: [{ productId: cherry, qty: 300 }] })); const q = orderQuote(db, o);
  assert.equal(q.costCents - plain.costCents, 120, '300 g for the whole 2 kg cake, not per kg');
  assert.equal(q.priceCents, plain.priceCents); assert.equal(q.prepayCents, plain.prepayCents);
  assert.equal(JSON.stringify(loadRecipe(db, cake)), before);
  const ings = orderIngredients(db, o).lines;
  assert.deepEqual(ings.filter((l) => l.extra).map((l) => [l.name, l.amount.text]), [['Вишня заморожена', '300 г']]);
  assert.equal(ings.length, 4);
  const i = { cakeId: cake, weightG: 2000, dueDate: '2026-12-20', dueTime: '12:00' };
  assert.equal(previewQuote(db, { ...i, extras: [{ productId: cherry, qty: 300 }, { productId: cherry, qty: NaN }, { productId: 0, qty: 5 }] }).costCents, q.costCents, 'a half-filled row waits');
});

test('shopping counts it once and names the order; a recipe product is summed', () => {
  const { db, cherry, butter, order } = setup();
  order(); const id = order({ extras: [{ productId: cherry, qty: 300 }, { productId: butter, qty: 50 }] });
  const { from, to } = periodRange('all', TODAY);
  const items = shoppingList(db, from, to).groups.flatMap((g) => g.items);
  const c = items.find((x) => x.productId === cherry)!; const b = items.find((x) => x.productId === butter)!;
  assert.equal(c.need, 300); assert.deepEqual(c.orders, [id]);
  assert.equal(b.need, 600 + 650); assert.equal(b.perOrder.find((x) => x.orderIds[0] === id)!.need, 650);
});

test('editing: kept when not sent, replaced, cleared; the preview agrees with the save', () => {
  const { db, cherry, eggs, order } = setup();
  const id = order({ extras: [{ productId: cherry, qty: 300 }] });
  let o = updateOrder(db, id, { notes: 'x' }, 1, ctx);
  assert.deepEqual(orderExtras(db, id).map((x) => x.qty), [300]);
  const next = [{ productId: cherry, qty: 450.5 }, { productId: eggs, qty: 2 }];
  const pre = previewEditQuote(db, o, { extras: next });
  o = updateOrder(db, id, { extras: next }, o.version, ctx);
  assert.equal(orderQuote(db, o).costCents, pre.costCents);
  const ev = orderEvents(db, id).at(-1)!; assert.deepEqual(JSON.parse(ev.after_json!).extras, next);
  const same = updateOrder(db, id, { extras: next }, o.version, ctx); assert.equal(same.version, o.version, 'nothing changed, nothing written');
  o = updateOrder(db, id, { extras: [] }, o.version, ctx);
  assert.equal(orderExtras(db, id).length, 0);
});

test('refused: no product, no amount, too many', () => {
  const { cherry, order } = setup();
  for (const extras of [[{ productId: 0, qty: 5 }], [{ productId: 99999, qty: 5 }], [{ productId: cherry, qty: NaN }], [{ productId: cherry, qty: 0 }], [{ productId: cherry, qty: 100001 }], Array.from({ length: 31 }, () => ({ productId: cherry, qty: 1 }))]) {
    assert.throws(() => order({ extras }), (e: unknown) => e instanceof DomainError && e.field === 'extras');
  }
});

test('such an order is never merged, offered for merging, or given extras inside a merged cake', () => {
  const { db, cake, cherry, order } = setup();
  const a = order({ weightG: 500 }); const b = order({ weightG: 500, extras: [{ productId: cherry, qty: 100 }] });
  assert.throws(() => mergeOrders(db, [a, b], ctx), code('merge_extras'));
  assert.equal(mergeMarks(db, TODAY).size, 0); assert.equal(mergeSuggestions(db, TODAY).length, 0);
  assert.equal(mergeHint(db, { cakeId: cake, weightG: 300, dueDate: '2026-12-20', excludeId: a }), undefined);
  const c = order({ weightG: 500 }); mergeOrders(db, [a, c], ctx); const m = mustOrder(db, a);
  assert.throws(() => updateOrder(db, a, { extras: [{ productId: cherry, qty: 1 }] }, m.version, ctx), code('shared_bake'));
  updateOrder(db, a, { notes: 'ok', extras: [] }, m.version, ctx);
});

test('a product of an active order is not deleted; after closing it can be, and the order keeps its figures', () => {
  const { db, cherry, order } = setup();
  const id = order({ extras: [{ productId: cherry, qty: 300 }] });
  assert.throws(() => deleteProduct(db, cherry), code('product_in_use'));
  const o = closeOrder(db, id, { realWeightG: 2200, method: 'cash' }, 1, ctx);
  const cost = orderQuote(db, o).costCents; assert.equal(orderQuote(db, o).ingredients.find((x) => x.extra)!.need, 300, 'the real weight does not scale it');
  deleteProduct(db, cherry); assert.equal(getProduct(db, cherry), undefined);
  assert.equal(orderQuote(db, mustOrder(db, id)).costCents, cost);
  assert.deepEqual(orderExtras(db, id).map((x) => [x.name, x.productId]), [['Вишня заморожена', null]]);
  const id2 = order(); deleteOrder(db, id2, 1);
});

test('the form: create, error keeps the rows, edit, and a form without the block keeps them', async () => {
  const w = await web(); const { cherry, cake } = setup(w.db);
  const token = () => crypto.randomUUID();
  const f = { cakeId: String(cake), weight: '1', dueDate: '2026-12-20', dueTime: '12:00', clientName: 'Ana', x_form: '1' };
  const bad = await w.post('/orders', { ...f, form_token: token(), x_product: [String(cherry), ''], x_qty: ['', ''] });
  assert.equal(bad.status, 400); assert.match(bad.body, /id="e-extras">Вкажіть, скільки потрібно: «Вишня заморожена»/);
  assert.match(bad.body, new RegExp(`value="${cherry}"[^>]* selected`));
  const ok = await w.post('/orders', { ...f, form_token: token(), x_product: [String(cherry), ''], x_qty: ['250,5', ''] });
  assert.equal(ok.status, 303, ok.body.slice(0, 300)); const id = Number(/\/orders\/(\d+)/.exec(ok.location!)![1]);
  assert.equal(orderExtras(w.db, id)[0].qty, 250.5);
  const page = (await w.get(`/orders/${id}`)).body;
  assert.match(page, /\+ Вишня заморожена/); assert.match(page, /не за рецептом, лише для цього замовлення/);
  assert.match((await w.get(`/orders/${id}/edit`)).body, /name="x_qty"[^>]*value="250,5"/);
  const { x_form: _, ...old } = f;
  assert.equal((await w.post(`/orders/${id}`, { ...old, version: '1', notes: 'n' })).status, 303); assert.equal(orderExtras(w.db, id).length, 1);
  assert.equal((await w.post(`/orders/${id}`, { ...f, version: '2' })).status, 303); assert.equal(orderExtras(w.db, id).length, 0);
});

test('a unit change never turns pieces of an active order into grams; grams to millilitres is the same amount', () => {
  const { db, cherry, eggs, order } = setup();
  const id = order({ extras: [{ productId: eggs, qty: 3 }, { productId: cherry, qty: 300 }] });
  assert.throws(() => updateProduct(db, eggs, { base_unit: 'g' }, TODAY, NOW), code('unit_in_order'));
  assert.throws(() => updateProduct(db, cherry, { base_unit: 'pcs' }, TODAY, NOW), code('unit_in_order'));
  updateProduct(db, cherry, { base_unit: 'ml' }, TODAY, NOW); updateProduct(db, eggs, { base_unit: 'pcs', price_cents: 300 }, TODAY, NOW);
  updateOrder(db, id, { extras: [] }, 1, ctx);
  updateProduct(db, eggs, { base_unit: 'g' }, TODAY, NOW);
});

test('a speck too small to show is refused, not stored as 0; the client file has the extras', async () => {
  const w = await web(); const { cherry, cake } = setup(w.db);
  const f = { cakeId: String(cake), weight: '1', dueDate: '2026-12-20', dueTime: '12:00', clientName: 'Ana', x_form: '1', x_product: String(cherry) };
  assert.equal((await w.post('/orders', { ...f, form_token: crypto.randomUUID(), x_qty: '0,0004' })).status, 400);
  const ok = await w.post('/orders', { ...f, form_token: crypto.randomUUID(), x_qty: '0,001' }); assert.equal(ok.status, 303);
  const o = mustOrder(w.db, Number(/\/orders\/(\d+)/.exec(ok.location!)![1]));
  assert.equal((await w.post(`/orders/${o.id}`, { ...f, version: '1', x_qty: '0,001', notes: 'n' })).status, 303);
  assert.deepEqual((exportClient(w.db, o.client_id!).orders[0] as unknown as { extra_products: unknown }).extra_products, [{ name: 'Вишня заморожена', qty: 0.001, base_unit: 'g' }]);
});
