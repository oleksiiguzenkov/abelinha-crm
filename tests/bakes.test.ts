import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NOW, TODAY, cakeId, withNapoleonRecipe } from './helpers.ts';
import {
  createSliceBake, addSliceLine, setLineSlices, updateBake, mergeOrders, mergePreview, unmergeBake, closeBake, mergeSuggestions,
  getBake, bakeLines, bakeSummary, bakeEvents, defaultSlicePrice, mustBake,
} from '../src/domain/bakes.ts';
import { createOrder, getOrder, updateOrder, orderToInput, deleteOrder, cancelOrder, markPrepaid, stepStatus, closeOrder, orderQuote, orderEvents } from '../src/domain/orders.ts';
import { DomainError } from '../src/domain/catalog.ts';
import { saveSettings, getSettings } from '../src/domain/settings.ts';
import type { DB } from '../src/db/index.ts';

const ctx = { now: NOW, today: TODAY };
const code = (c: string) => (e: unknown) => e instanceof DomainError && e.code === c;
const order = (db: DB, o: object = {}) => createOrder(db, { cakeId: cakeId(db, 'napoleao-classico'), weightG: 1500, dueDate: '2026-12-19', dueTime: '15:00', clientName: 'Ana', ...o }, ctx).id;
const sale = (db: DB, o: object = {}) => createSliceBake(db, { cakeId: cakeId(db, 'napoleao-classico'), weightG: 2400, dueDate: '2026-12-19', dueTime: '12:00', dueTimeEnd: '18:00', ...o }, ctx);

test('single_order_is_one_bake', () => {
  const db = freshDb();
  const id = order(db);
  const o = getOrder(db, id)!;
  assert.ok(o.bake_id);
  const b = getBake(db, o.bake_id!)!;
  assert.equal(b.mode, 'single'); assert.equal(bakeLines(db, b.id).length, 1);
  assert.equal(b.weight_g, 1500); assert.equal(b.due_date, '2026-12-19');
  // editing the order's cake, weight and date updates its bake
  updateOrder(db, id, { ...orderToInput(o), cakeId: cakeId(db, 'kyivskiy'), weightG: 2000, dueDate: '2026-12-20' }, o.version, ctx);
  const b2 = getBake(db, o.bake_id!)!;
  assert.equal(b2.cake_id, cakeId(db, 'kyivskiy')); assert.equal(b2.weight_g, 2000); assert.equal(b2.due_date, '2026-12-20');
  // deleting the last unpaid line deletes the bake
  deleteOrder(db, id, getOrder(db, id)!.version);
  assert.equal(getBake(db, o.bake_id!), undefined);
  // a paid order cannot be deleted, so its bake stays
  const paid = order(db);
  markPrepaid(db, paid, 1000, getOrder(db, paid)!.version, ctx);
  assert.throws(() => deleteOrder(db, paid, getOrder(db, paid)!.version));
  assert.ok(getBake(db, getOrder(db, paid)!.bake_id!));
});

test('slice_price_default_and_lines', () => {
  const db = freshDb();
  assert.equal(defaultSlicePrice(3500, 200), 700);
  assert.equal(defaultSlicePrice(3500, 150), 550); // 5,25 → 5,50
  assert.equal(defaultSlicePrice(3500, 250), 900); // 8,75 → 9,00
  assert.equal(defaultSlicePrice(3320, 200), 650); // 6,64 → 6,50
  const id = sale(db);
  const b = mustBake(db, id);
  assert.equal(b.slice_g, 200); assert.equal(b.slice_price_cents, 700); assert.equal(b.mode, 'slices');
  assert.throws(() => sale(db, { sliceG: 180 }), code('slice'));
  assert.equal(mustBake(db, sale(db, { sliceG: 150 })).slice_price_cents, 550);
  assert.equal(mustBake(db, sale(db, { slicePriceCents: 800 })).slice_price_cents, 800); // editable
  const l = addSliceLine(db, id, { slices: 3, clientName: 'Rita' }, ctx);
  const o = getOrder(db, l.orderId)!;
  assert.equal(o.sale_kind, 'slices'); assert.equal(o.slices, 3); assert.equal(o.weight_g, 600);
  const q = orderQuote(db, o);
  assert.equal(q.priceCents, 2100); assert.equal(q.prepayCents, 2100); // full payment by default
  saveSettings(db, { slicePrepayFull: false });
  assert.equal(orderQuote(db, o).prepayCents, 1050);
  // each line has its own payment
  const l2 = addSliceLine(db, id, { slices: 2, clientName: 'Joana' }, ctx);
  markPrepaid(db, l.orderId, 2100, o.version, ctx);
  assert.equal(getOrder(db, l.orderId)!.prepaid_cents, 2100); assert.equal(getOrder(db, l2.orderId)!.prepaid_cents, 0);
  assert.throws(() => addSliceLine(db, id, { slices: 0 }, ctx), code('slices'));
  assert.throws(() => addSliceLine(db, id, { slices: 101 }, ctx), code('slices'));
  // slice price edit applies to unpaid open lines only
  updateBake(db, id, { slicePriceCents: 750 }, mustBake(db, id).version, ctx);
  assert.equal(getOrder(db, l.orderId)!.unit_price_cents, 700);
  assert.equal(getOrder(db, l2.orderId)!.unit_price_cents, 750);
});

test('oversell_warns_not_blocks', () => {
  const db = freshDb();
  const id = sale(db); // 2,4 kg / 200 g = 12 slices
  assert.equal(addSliceLine(db, id, { slices: 11 }, ctx).warning, null);
  assert.equal(addSliceLine(db, id, { slices: 1 }, ctx).warning, null); // exactly 12
  const w = addSliceLine(db, id, { slices: 1 }, ctx); // 13
  assert.ok(w.orderId, 'the line is still created');
  assert.match(w.warning!, /13 з 12/); assert.match(w.warning!, /2,6/);
  assert.equal(bakeSummary(db, mustBake(db, id)).oversell!.neededG, 2600);
});

test('merge_rules', () => {
  const db = freshDb(); withNapoleonRecipe(db);
  const a = order(db, { weightG: 1000, dueDate: '2026-12-19' });
  const b = order(db, { weightG: 1200, dueDate: '2026-12-20', clientName: 'Rita' });
  const other = order(db, { cakeId: cakeId(db, 'kyivskiy') });
  assert.throws(() => mergeOrders(db, [a], { mode: 'shared' }, ctx), code('merge_min'));
  assert.throws(() => mergeOrders(db, [a, a], { mode: 'shared' }, ctx), code('merge_min'));
  assert.throws(() => mergeOrders(db, [a, other], { mode: 'shared' }, ctx), (e: unknown) => e instanceof DomainError && e.code === 'merge_cake' && e.status === 409);
  assert.throws(() => mergeOrders(db, [a, b], { mode: 'slices', reserve: 3 }, ctx), code('reserve'));
  const p = mergePreview(db, [a, b], { mode: 'slices', reserve: 2 });
  assert.equal(p.weightG, 2600); assert.equal(p.slices, 13); assert.equal(p.dueDate, '2026-12-19');
  assert.ok(p.costCents > 0); assert.equal(p.warnings.length, 1); assert.match(p.warnings[0], /найранішої/);
  const priceA = orderQuote(db, getOrder(db, a)!).priceCents;
  const r = mergeOrders(db, [a, b], { mode: 'slices', reserve: 2 }, ctx);
  const bake = mustBake(db, r.bakeId);
  assert.equal(bake.mode, 'slices'); assert.equal(bake.weight_g, 2600); assert.equal(bake.reserve_slices, 2); assert.equal(bake.due_date, '2026-12-19');
  assert.deepEqual(bakeLines(db, r.bakeId).map((o) => o.id), [a, b]);
  // old one-line bakes are gone, line prices unchanged
  assert.equal(db.prepare("SELECT COUNT(*) n FROM bakes WHERE mode = 'single' AND id IN (SELECT bake_id FROM orders WHERE id IN (?,?))").get(a, b)!['n' as never], 0);
  assert.equal(orderQuote(db, getOrder(db, a)!).priceCents, priceA, 'the agreed line price does not change on merge');
  // a merged order cannot be merged again
  const c = order(db, { weightG: 1000 });
  assert.throws(() => mergeOrders(db, [a, c], { mode: 'shared' }, ctx), code('merge_shared'));
  // «Один торт» mode, same date, no warning
  const d = order(db, { weightG: 1000 });
  const one = mergeOrders(db, [c, d], { mode: 'shared' }, ctx);
  assert.equal(one.warnings.length, 0); assert.equal(mustBake(db, one.bakeId).mode, 'shared'); assert.equal(mustBake(db, one.bakeId).weight_g, 2000);
});

test('unmerge_keeps_history', () => {
  const db = freshDb();
  const a = order(db, { weightG: 1000 }); const b = order(db, { weightG: 1200 });
  const { bakeId } = mergeOrders(db, [a, b], { mode: 'shared' }, ctx);
  const made = unmergeBake(db, bakeId, ctx);
  assert.equal(made.length, 2);
  for (const id of [a, b]) {
    const o = getOrder(db, id)!;
    assert.notEqual(o.bake_id, bakeId);
    assert.equal(mustBake(db, o.bake_id!).mode, 'single');
    assert.equal(bakeLines(db, o.bake_id!).length, 1);
    const ev = orderEvents(db, id).map((e) => e.kind);
    assert.ok(ev.includes('merged') && ev.includes('unmerged'));
  }
  const old = mustBake(db, bakeId);
  assert.equal(old.status, 'cancelled');
  assert.deepEqual(bakeEvents(db, bakeId).map((e) => e.kind), ['merged', 'unmerged']);
  assert.throws(() => unmergeBake(db, bakeId, ctx), code('unmerge'));
});

test('bake_cost_once', () => {
  const db = freshDb(); withNapoleonRecipe(db);
  const a = order(db, { weightG: 1000 }); const b = order(db, { weightG: 1000 });
  const sep = orderQuote(db, getOrder(db, a)!).costCents + orderQuote(db, getOrder(db, b)!).costCents;
  const rev = orderQuote(db, getOrder(db, a)!).priceCents + orderQuote(db, getOrder(db, b)!).priceCents;
  const { bakeId } = mergeOrders(db, [a, b], { mode: 'shared' }, ctx);
  const sum = bakeSummary(db, mustBake(db, bakeId));
  // products scale, the oven is paid once
  assert.ok(sum.costCents < sep, `${sum.costCents} < ${sep}`);
  assert.equal(sum.quote.ovenKwh > 0, true);
  assert.equal(sum.revenueCents, rev);
  assert.equal(sum.profitCents, sum.revenueCents - sum.costCents);
  // slice containers per sold slice (setting)
  const s = sale(db);
  addSliceLine(db, s, { slices: 4 }, ctx);
  const ss = bakeSummary(db, mustBake(db, s));
  assert.equal(ss.containersCents, 4 * getSettings(db).sliceContainerCents);
  assert.equal(ss.revenueCents, 2800);
  assert.equal(ss.freeSlices, 8); assert.equal(ss.unsoldCents, 8 * 700);
});

test('close_bake', () => {
  const db = freshDb(); withNapoleonRecipe(db);
  const id = sale(db);
  const l1 = addSliceLine(db, id, { slices: 5 }, ctx).orderId; const l2 = addSliceLine(db, id, { slices: 4 }, ctx).orderId;
  const before = bakeSummary(db, mustBake(db, id));
  assert.throws(() => closeBake(db, id, 0, mustBake(db, id).version, ctx), code('weight'));
  assert.throws(() => closeBake(db, id, 2500, 999, ctx), code('stale'));
  const after = closeBake(db, id, 2600, mustBake(db, id).version, ctx);
  assert.equal(after.totalSlices, 13); assert.equal(after.freeSlices, 4);
  assert.notEqual(after.quote.ingredientsCents, before.quote.ingredientsCents);
  assert.equal(orderQuote(db, getOrder(db, l1)!).priceCents, 3500); // slice price unchanged
  assert.throws(() => closeBake(db, id, 2600, mustBake(db, id).version, ctx), code('closed'));
  // issue is marked per client
  markPrepaid(db, l1, 3500, getOrder(db, l1)!.version, ctx);
  let o = getOrder(db, l1)!;
  for (const st of ['in_work', 'ready', 'issued'] as const) { stepStatus(db, l1, st, o.version, ctx); o = getOrder(db, l1)!; }
  assert.equal(getOrder(db, l1)!.status, 'issued'); assert.equal(getOrder(db, l2)!.status, 'new');
  closeOrder(db, l1, { method: 'cash' }, getOrder(db, l1)!.version, ctx);
  assert.equal(getOrder(db, l1)!.final_price_cents, 3500);
});

test('cancel_slice_line', () => {
  const db = freshDb();
  const id = sale(db);
  const l = addSliceLine(db, id, { slices: 5 }, ctx).orderId;
  assert.equal(bakeSummary(db, mustBake(db, id)).freeSlices, 7);
  markPrepaid(db, l, 3500, getOrder(db, l)!.version, ctx);
  cancelOrder(db, l, { kind: 'keep' }, getOrder(db, l)!.version, ctx);
  const s = bakeSummary(db, mustBake(db, id));
  assert.equal(s.freeSlices, 12); assert.equal(s.soldSlices, 0);
  assert.equal(s.revenueCents, 3500, 'kept prepayment stays revenue (A24)');
  assert.ok(mustBake(db, id), 'the sale stays open');
  // +/- on a line
  const l2 = addSliceLine(db, id, { slices: 2 }, ctx).orderId;
  setLineSlices(db, l2, 4, ctx);
  assert.equal(getOrder(db, l2)!.weight_g, 800);
  assert.throws(() => setLineSlices(db, l2, 0, ctx), code('slices'));
});

test('merge_suggestion', () => {
  const db = freshDb();
  const a = order(db, { dueDate: '2026-12-19' }); const b = order(db, { dueDate: '2026-12-21' });
  order(db, { dueDate: '2026-12-24' }); // 3 days after 21 → 5 from the first: not grouped
  order(db, { cakeId: cakeId(db, 'kyivskiy'), dueDate: '2026-12-19' });
  const s = mergeSuggestions(db, TODAY);
  assert.equal(s.length, 1);
  assert.deepEqual(s[0].orderIds, [a, b]);
  const c = order(db, { dueDate: '2026-12-22' }); // 3 days from first: outside
  assert.deepEqual(mergeSuggestions(db, TODAY)[0].orderIds, [a, b]);
  void c;
});
