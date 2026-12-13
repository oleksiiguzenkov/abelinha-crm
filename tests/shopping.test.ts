import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NOW, TODAY, withNapoleonRecipe } from './helpers.ts';
import { periodRange, shoppingList, setMark, setHome } from '../src/domain/shopping.ts';
import { createOrder, cancelOrder, getOrder } from '../src/domain/orders.ts';

function order(db: ReturnType<typeof freshDb>, cake: number, g: number, due: string) {
  return createOrder(db, { cakeId: cake, weightG: g, dueDate: due, dueTime: '12:00', clientName: 'Ana' }, { now: NOW, today: TODAY }).id;
}

test('until_sunday_inclusive', () => {
  // 2026-12-11 is a Friday
  assert.deepEqual(periodRange('sunday', TODAY), { from: TODAY, to: '2026-12-13' });
  assert.deepEqual(periodRange('sunday', '2026-12-13'), { from: '2026-12-13', to: '2026-12-13' }, 'on Sunday: just today');
  assert.deepEqual(periodRange('week', TODAY), { from: TODAY, to: '2026-12-17' });
  assert.deepEqual(periodRange('custom', TODAY, '2026-12-20', '2026-12-24'), { from: '2026-12-20', to: '2026-12-24' });
  assert.deepEqual(periodRange('custom', TODAY, '2026-12-24', '2026-12-20'), { from: TODAY, to: '9999-12-31' }, 'reversed custom falls back to all orders');
  const db = freshDb(); const { cake, butter } = withNapoleonRecipe(db);
  order(db, cake, 1000, '2026-12-13');
  order(db, cake, 1000, '2026-12-14');
  const r = periodRange('sunday', TODAY);
  const items = shoppingList(db, r.from, r.to).groups.flatMap((g) => g.items);
  assert.equal(items.find((i) => i.productId === butter)!.need, 300, 'Sunday included, Monday not');
  assert.deepEqual(items.find((i) => i.productId === butter)!.orders.length, 1);
});

test('round_to_packs', () => {
  const db = freshDb(); const { cake, butter, eggs, cream } = withNapoleonRecipe(db);
  const a = order(db, cake, 1500, '2026-12-12');
  order(db, cake, 1000, '2026-12-13');
  const cancelled = order(db, cake, 3000, '2026-12-13');
  cancelOrder(db, cancelled, { kind: 'keep' }, getOrder(db, cancelled)!.version, { now: NOW, today: TODAY });
  const l = shoppingList(db, TODAY, '2026-12-13');
  const it = (id: number) => l.groups.flatMap((g) => g.items).find((i) => i.productId === id)!;
  assert.deepEqual([it(butter).need, it(butter).packs, it(butter).totalCents], [750, 3, 747]);
  assert.deepEqual([it(eggs).need, it(eggs).packs, it(eggs).totalCents], [12.5, 2, 548]);
  assert.deepEqual([it(cream).need, it(cream).packs, it(cream).totalCents], [750, 4, 476]);
  assert.equal(l.totalCents, 747 + 548 + 476);
  assert.deepEqual(l.groups.map((g) => g.store), ['Lidl', 'Continente'], 'grouped by last store, Lidl first');
  assert.ok(it(butter).orders.includes(a));
});

test('have_at_home_excluded', () => {
  const db = freshDb(); const { cake, butter, eggs } = withNapoleonRecipe(db);
  order(db, cake, 1000, '2026-12-12');
  const l0 = shoppingList(db, TODAY, '2026-12-13');
  const before = (id: number) => l0.groups.flatMap((g) => g.items).find((i) => i.productId === id)!;
  setMark(db, butter, l0.period, 'at_home', true); // «Усе є»
  setMark(db, eggs, l0.period, 'bought', true, before(eggs).toBuy);
  const l1 = shoppingList(db, TODAY, '2026-12-13');
  const it = (id: number) => l1.groups.flatMap((g) => g.items).find((i) => i.productId === id)!;
  assert.equal(it(butter).atHome, true); assert.equal(it(butter).packs, 0);
  assert.equal(it(eggs).bought, true);
  assert.equal(l1.totalCents, l0.totalCents - before(butter).totalCents!);
  assert.equal(l1.count, l0.count - 1);
  // what is at home belongs to the product, not to the period
  assert.equal(shoppingList(db, TODAY, '2026-12-17').groups.flatMap((g) => g.items).find((i) => i.productId === butter)!.atHome, true);
  setMark(db, butter, l0.period, 'at_home', false);
  assert.equal(shoppingList(db, TODAY, '2026-12-13').totalCents, l0.totalCents);
  assert.throws(() => setMark(db, butter, "x'; drop", 'bought', true));
});

test('part_at_home', () => {
  // owner 2026-12-13: «кнопка "Є вдома" принимает только весь ингредиент. А что если есть только часть?»
  const db = freshDb(); const { cake, butter } = withNapoleonRecipe(db);
  order(db, cake, 2000, '2026-12-12'); // butter 600 g, packs of 250 g @ 2,49
  const get = () => shoppingList(db, TODAY, '2026-12-13').groups.flatMap((g) => g.items).find((i) => i.productId === butter)!;
  assert.deepEqual([get().need, get().toBuy, get().packs, get().totalCents], [600, 600, 3, 747]);
  setHome(db, butter, 300);
  assert.deepEqual([get().homeQty, get().toBuy, get().packs, get().totalCents, get().atHome], [300, 300, 2, 498, false]);
  setHome(db, butter, 5000); // more than needed: nothing to buy, at home counts only what is needed
  assert.deepEqual([get().homeQty, get().toBuy, get().packs, get().atHome], [600, 0, 0, true]);
  setHome(db, butter, null);
  assert.equal(get().toBuy, 600);
  assert.throws(() => setHome(db, butter, -1));
});

test('bought_tick_kept_in_all_orders_until_more_is_needed', () => {
  const db = freshDb(); const { cake, butter } = withNapoleonRecipe(db);
  order(db, cake, 1000, '2026-12-12');
  const r = periodRange('all', TODAY);
  const get = () => shoppingList(db, r.from, r.to).groups.flatMap((g) => g.items).find((i) => i.productId === butter)!;
  const l = shoppingList(db, r.from, r.to);
  assert.equal(l.period, 'all', 'one key, not one per day');
  setMark(db, butter, 'all', 'bought', true, get().toBuy);
  assert.equal(shoppingList(db, '2026-12-12', r.to).groups.flatMap((g) => g.items).find((i) => i.productId === butter)!.bought, true, 'still ticked tomorrow');
  order(db, cake, 1000, '2026-12-20');
  assert.equal(get().bought, false, 'a new order needs more: the tick no longer counts');
});

test('shared_bake_shopping_once', async () => {
  const { mergeOrders } = await import('../src/domain/bakes.ts');
  const db = freshDb(); const { cake, butter } = withNapoleonRecipe(db);
  const a = order(db, cake, 1000, '2026-12-12'); const b = order(db, cake, 1200, '2026-12-13');
  const need = () => shoppingList(db, TODAY, '2026-12-13').groups.flatMap((g) => g.items).find((i) => i.productId === butter)!;
  assert.equal(need().need, 660);
  mergeOrders(db, [a, b], { now: NOW, today: TODAY });
  // one list for the cake: 1,0 + 1,2 = 2,2 kg → 660 g butter, counted once (no reserve)
  assert.equal(need().need, 660);
  assert.deepEqual(need().orders.sort(), [a, b].sort());
});

test('default_all_orders_any_date', async () => {
  // owner 2026-12-13: «Как только сформирован заказ, его ингредиенты должны сразу появиться в закупках»; on a Sunday the
  // old default «До неділі» was just that day, so an order for Saturday was missing
  const db = freshDb(); const { cake, butter } = withNapoleonRecipe(db);
  const sunday = '2026-12-13';
  const id = createOrder(db, { cakeId: cake, weightG: 1000, dueDate: '2026-12-19', dueTime: '12:00', clientName: 'Ana' }, { now: NOW, today: sunday }).id;
  createOrder(db, { cakeId: cake, weightG: 1000, dueDate: '2027-03-01', dueTime: '12:00', clientName: 'Bo' }, { now: NOW, today: sunday });
  assert.deepEqual(periodRange('all', sunday), { from: sunday, to: '9999-12-31' });
  assert.deepEqual(periodRange('', sunday), periodRange('all', sunday), 'the default');
  const r = periodRange('all', sunday);
  const it = shoppingList(db, r.from, r.to).groups.flatMap((g) => g.items).find((i) => i.productId === butter)!;
  assert.equal(it.need, 600, 'both orders, any date'); assert.ok(it.orders.includes(id));
  const s = periodRange('sunday', sunday);
  assert.equal(shoppingList(db, s.from, s.to).count, 0, '«До неділі» on Sunday: still just today');
});

test('each_ingredient_says_which_orders_and_how_much', async () => {
  // owner 2026-12-13: «в закупках должно указываться именно то количество, которое нужно для заказа. И каждый ингредиент
  // заказа должен показывать, к какому заказу или каким заказам он относится»
  const { mergeOrders } = await import('../src/domain/bakes.ts');
  const db = freshDb(); const { cake, butter } = withNapoleonRecipe(db);
  const a = order(db, cake, 1000, '2026-12-12');
  const b = order(db, cake, 2000, '2026-12-13');
  const c = order(db, cake, 500, '2026-12-13'); const d = order(db, cake, 500, '2026-12-13');
  mergeOrders(db, [c, d], { now: NOW, today: TODAY });
  const it = shoppingList(db, TODAY, '2026-12-13').groups.flatMap((g) => g.items).find((i) => i.productId === butter)!;
  assert.equal(it.need, 300 * (1 + 2 + 0.5 + 0.5), 'exact need, not packs');
  assert.deepEqual(it.perOrder.map((x) => [x.orderIds, x.need]), [[[a], 300], [[b], 600], [[c, d], 300]]);
  assert.match(it.perOrder[0].label, /Наполеон.*Ana/);
  assert.equal(it.perOrder.reduce((t, x) => t + x.need, 0), it.need, 'the parts add up');
});

test('all_at_home_is_what_is_needed_now_and_unit_change_clears_it', async () => {
  // review F2: «Усе є» is what the orders need now, a later order shows the rest; F4: a new unit clears the home amount
  const { updateProduct } = await import('../src/domain/catalog.ts');
  const db = freshDb(); const { cake, butter } = withNapoleonRecipe(db);
  order(db, cake, 1000, '2026-12-12'); // 300 g
  const get = () => shoppingList(db, TODAY, '2026-12-31').groups.flatMap((g) => g.items).find((i) => i.productId === butter)!;
  setHome(db, butter, get().need); // what the route stores for «Усе є»
  assert.equal(get().atHome, true);
  order(db, cake, 2000, '2026-12-20'); // +600 g
  assert.deepEqual([get().homeQty, get().toBuy, get().atHome], [300, 600, false], 'the new order is to buy');
  updateProduct(db, butter, { base_unit: 'pcs' }, TODAY, NOW);
  assert.equal((db.prepare('SELECT home_qty FROM products WHERE id = ?').get(butter) as { home_qty: number | null }).home_qty, null);
});
