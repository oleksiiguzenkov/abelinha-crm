import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NOW, TODAY, withNapoleonRecipe } from './helpers.ts';
import { periodRange, shoppingList, setMark } from '../src/domain/shopping.ts';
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
  assert.deepEqual(periodRange('custom', TODAY, '2026-12-24', '2026-12-20'), { from: TODAY, to: '2026-12-13' }, 'reversed custom falls back');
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
  setMark(db, butter, l0.period, 'at_home', true);
  setMark(db, eggs, l0.period, 'bought', true);
  const l1 = shoppingList(db, TODAY, '2026-12-13');
  const it = (id: number) => l1.groups.flatMap((g) => g.items).find((i) => i.productId === id)!;
  assert.equal(it(butter).atHome, true);
  assert.equal(it(eggs).bought, true);
  assert.equal(l1.totalCents, l0.totalCents - it(butter).totalCents!);
  assert.equal(l1.count, l0.count - 1);
  // marks belong to the period; another period starts clean
  assert.equal(shoppingList(db, TODAY, '2026-12-17').groups.flatMap((g) => g.items).find((i) => i.productId === butter)!.atHome, false);
  setMark(db, butter, l0.period, 'at_home', false);
  assert.equal(shoppingList(db, TODAY, '2026-12-13').totalCents, l0.totalCents);
  assert.throws(() => setMark(db, butter, "x'; drop", 'bought', true));
});

test('merged_bake_once', async () => {
  const { mergeOrders } = await import('../src/domain/bakes.ts');
  const db = freshDb(); const { cake, butter } = withNapoleonRecipe(db);
  const a = order(db, cake, 1000, '2026-12-12'); const b = order(db, cake, 1200, '2026-12-13');
  const need = () => shoppingList(db, TODAY, '2026-12-13').groups.flatMap((g) => g.items).find((i) => i.productId === butter)!;
  assert.equal(need().need, 660);
  mergeOrders(db, [a, b], { mode: 'slices', reserve: 2 }, { now: NOW, today: TODAY });
  // one list for the bake: 2,2 kg + 2 reserve slices × 200 g = 2,6 kg → 780 g butter, counted once
  assert.equal(need().need, 780);
  assert.deepEqual(need().orders.sort(), [a, b].sort());
});
