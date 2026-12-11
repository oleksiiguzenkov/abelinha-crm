import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NOW, TODAY, cakeId, withNapoleonRecipe } from './helpers.ts';
import {
  mergeOrders, mergePreview, unmergeBake, closeBake, mergeSuggestions, mergeHint, mergeMarks, splitByWeight,
  getBake, bakeLines, bakeSummary, bakeEvents, mustBake,
} from '../src/domain/bakes.ts';
import { createOrder, getOrder, updateOrder, orderToInput, deleteOrder, cancelOrder, markPrepaid, stepStatus, closeOrder, orderQuote, orderEvents } from '../src/domain/orders.ts';
import { DomainError } from '../src/domain/catalog.ts';
import { saveSettings, getSettings, DEFAULTS } from '../src/domain/settings.ts';
import type { DB } from '../src/db/index.ts';

const ctx = { now: NOW, today: TODAY };
const code = (c: string) => (e: unknown) => e instanceof DomainError && e.code === c;
const order = (db: DB, o: object = {}) => createOrder(db, { cakeId: cakeId(db, 'napoleao-classico'), weightG: 1500, dueDate: '2026-12-19', dueTime: '15:00', clientName: 'Ana', ...o }, ctx).id;

test('single_order_is_one_bake', () => {
  const db = freshDb();
  const id = order(db);
  const o = getOrder(db, id)!;
  assert.ok(o.bake_id);
  const b = getBake(db, o.bake_id!)!;
  assert.equal(b.mode, 'single'); assert.equal(bakeLines(db, b.id).length, 1);
  assert.equal(b.weight_g, 1500); assert.equal(b.due_date, '2026-12-19');
  updateOrder(db, id, { ...orderToInput(o), cakeId: cakeId(db, 'kyivskiy'), weightG: 2000, dueDate: '2026-12-20' }, o.version, ctx);
  const b2 = getBake(db, o.bake_id!)!;
  assert.equal(b2.cake_id, cakeId(db, 'kyivskiy')); assert.equal(b2.weight_g, 2000); assert.equal(b2.due_date, '2026-12-20');
  deleteOrder(db, id, getOrder(db, id)!.version);
  assert.equal(getBake(db, o.bake_id!), undefined);
  const paid = order(db);
  markPrepaid(db, paid, 1000, getOrder(db, paid)!.version, ctx);
  assert.throws(() => deleteOrder(db, paid, getOrder(db, paid)!.version));
  assert.ok(getBake(db, getOrder(db, paid)!.bake_id!));
  // the last unpaid line of a merged cake takes the cake with it
  const a = order(db, { weightG: 1000 }); const c = order(db, { weightG: 1000 });
  const { bakeId } = mergeOrders(db, [a, c], ctx);
  cancelOrder(db, a, { kind: 'keep' }, getOrder(db, a)!.version, ctx);
  deleteOrder(db, c, getOrder(db, c)!.version);
  assert.ok(getBake(db, bakeId), 'a cancelled line still belongs to the cake');
});

test('small_order_is_ordinary', () => {
  const db = freshDb();
  assert.throws(() => order(db, { weightG: 199 }), code('weight'));
  const id = order(db, { weightG: 300, packagingCents: 200 });
  const o = getOrder(db, id)!;
  assert.equal(o.sale_kind, 'whole'); assert.equal(o.unit_price_cents, 3500);
  assert.equal(mustBake(db, o.bake_id!).mode, 'single');
  const q = orderQuote(db, o);
  assert.equal(q.baseCents, 1050, '0,3 kg × 35 €/kg'); assert.equal(q.priceCents, 1250, 'plus packaging');
  assert.equal(q.prepayCents, Math.round(1250 * getSettings(db).prepayPct / 100));
  assert.ok(order(db, { weightG: 200 }));
});

test('order_weight_cap_1000kg', () => {
  const db = freshDb();
  assert.ok(order(db, { weightG: 1_000_000 }));
  assert.throws(() => order(db, { weightG: 1_000_001 }), (e: unknown) => e instanceof DomainError && e.code === 'weight' && /не більше 1000 кг/.test(e.message));
});

test('merge_one_mode', () => {
  const db = freshDb(); withNapoleonRecipe(db);
  const a = order(db, { weightG: 1000 }); const b = order(db, { weightG: 1200, clientName: 'Rita' });
  const p = mergePreview(db, [a, b]);
  assert.equal(p.weightG, 2200); assert.equal(p.dueDate, '2026-12-19'); assert.ok(p.costCents > 0);
  assert.equal('slices' in p, false);
  const { bakeId } = mergeOrders(db, [a, b], ctx);
  const bake = mustBake(db, bakeId);
  assert.equal(bake.mode, 'shared'); assert.equal(bake.weight_g, 2200);
  const cols = (db.prepare('PRAGMA table_info(bakes)').all() as { name: string }[]).map((c) => c.name);
  assert.ok(!cols.includes('reserve_slices') && !cols.includes('slice_g'));
});

test('merge_keeps_each_order', () => {
  const db = freshDb();
  const a = order(db, { weightG: 1000, packagingLabel: 'Коробка', packagingCents: 400 }); const b = order(db, { weightG: 300 });
  markPrepaid(db, a, 1000, getOrder(db, a)!.version, ctx);
  const before = [a, b].map((id) => ({ price: orderQuote(db, getOrder(db, id)!).priceCents, paid: getOrder(db, id)!.prepaid_cents, pack: getOrder(db, id)!.packaging_cents, st: getOrder(db, id)!.status }));
  mergeOrders(db, [a, b], ctx);
  const after = [a, b].map((id) => ({ price: orderQuote(db, getOrder(db, id)!).priceCents, paid: getOrder(db, id)!.prepaid_cents, pack: getOrder(db, id)!.packaging_cents, st: getOrder(db, id)!.status }));
  assert.deepEqual(after, before);
  stepStatus(db, a, 'in_work', getOrder(db, a)!.version, ctx);
  assert.equal(getOrder(db, a)!.status, 'in_work'); assert.equal(getOrder(db, b)!.status, 'new');
});

test('merge_rules', () => {
  const db = freshDb(); withNapoleonRecipe(db);
  const a = order(db, { weightG: 1000, dueDate: '2026-12-19' });
  const b = order(db, { weightG: 1200, dueDate: '2026-12-20', clientName: 'Rita' });
  const other = order(db, { cakeId: cakeId(db, 'kyivskiy') });
  assert.throws(() => mergeOrders(db, [a], ctx), code('merge_min'));
  assert.throws(() => mergeOrders(db, [a, a], ctx), code('merge_min'));
  assert.throws(() => mergeOrders(db, [a, other], ctx), (e: unknown) => e instanceof DomainError && e.code === 'merge_cake' && e.status === 409);
  const p = mergePreview(db, [a, b]);
  assert.equal(p.weightG, 2200); assert.equal(p.dueDate, '2026-12-19');
  assert.equal(p.warnings.length, 1); assert.match(p.warnings[0], /найранішої/);
  const priceA = orderQuote(db, getOrder(db, a)!).priceCents;
  const r = mergeOrders(db, [a, b], ctx);
  const bake = mustBake(db, r.bakeId);
  assert.equal(bake.mode, 'shared'); assert.equal(bake.weight_g, 2200); assert.equal(bake.due_date, '2026-12-19');
  assert.deepEqual(bakeLines(db, r.bakeId).map((o) => o.id), [a, b]);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM bakes WHERE mode = 'single' AND id IN (SELECT bake_id FROM orders WHERE id IN (?,?))").get(a, b)!['n' as never], 0);
  assert.equal(orderQuote(db, getOrder(db, a)!).priceCents, priceA);
  const c = order(db, { weightG: 1000 });
  assert.throws(() => mergeOrders(db, [a, c], ctx), code('merge_shared'));
  // closed or issued orders are refused
  const d = order(db, { weightG: 1000 });
  markPrepaid(db, d, 100, getOrder(db, d)!.version, ctx);
  for (const st of ['in_work', 'ready', 'issued'] as const) stepStatus(db, d, st, getOrder(db, d)!.version, ctx);
  assert.throws(() => mergeOrders(db, [c, d], ctx), code('merge_closed'));
  const e = order(db, { weightG: 1000 });
  const one = mergeOrders(db, [c, e], ctx);
  assert.equal(one.warnings.length, 0); assert.equal(mustBake(db, one.bakeId).weight_g, 2000);
});

test('unmerge_keeps_history', () => {
  const db = freshDb();
  const a = order(db, { weightG: 1000 }); const b = order(db, { weightG: 1200 });
  const { bakeId } = mergeOrders(db, [a, b], ctx);
  const made = unmergeBake(db, bakeId, ctx);
  assert.equal(made.length, 2);
  for (const id of [a, b]) {
    const o = getOrder(db, id)!;
    assert.notEqual(o.bake_id, bakeId);
    assert.equal(mustBake(db, o.bake_id!).mode, 'single');
    const ev = orderEvents(db, id).map((e) => e.kind);
    assert.ok(ev.includes('merged') && ev.includes('unmerged'));
  }
  assert.equal(mustBake(db, bakeId).status, 'cancelled');
  assert.deepEqual(bakeEvents(db, bakeId).map((e) => e.kind), ['merged', 'unmerged']);
  assert.throws(() => unmergeBake(db, bakeId, ctx), code('unmerge'));
});

test('bake_cost_once', () => {
  const db = freshDb(); withNapoleonRecipe(db);
  const a = order(db, { weightG: 1000 }); const b = order(db, { weightG: 1000 });
  const sep = orderQuote(db, getOrder(db, a)!).costCents + orderQuote(db, getOrder(db, b)!).costCents;
  const rev = orderQuote(db, getOrder(db, a)!).priceCents + orderQuote(db, getOrder(db, b)!).priceCents;
  const { bakeId } = mergeOrders(db, [a, b], ctx);
  const sum = bakeSummary(db, mustBake(db, bakeId));
  assert.ok(sum.costCents < sep, `${sum.costCents} < ${sep}`);
  assert.equal(sum.quote.ovenKwh > 0, true);
  assert.equal(sum.revenueCents, rev);
  assert.equal(sum.profitCents, sum.revenueCents - sum.costCents);
  assert.equal(sum.containersCents, 0);
});

test('cost_share_by_weight', () => {
  assert.deepEqual([...splitByWeight(1000, [{ id: 1, grams: 1000 }, { id: 2, grams: 1200 }])], [[1, 455], [2, 545]]);
  assert.deepEqual([...splitByWeight(100, [{ id: 1, grams: 1 }, { id: 2, grams: 1 }, { id: 3, grams: 1 }])].map(([, v]) => v).reduce((t, v) => t + v, 0), 100);
  const db = freshDb(); withNapoleonRecipe(db);
  const a = order(db, { weightG: 1000 }); const b = order(db, { weightG: 1200 });
  const { bakeId } = mergeOrders(db, [a, b], ctx);
  const sum = bakeSummary(db, mustBake(db, bakeId));
  const sa = sum.shares.get(a)!; const sb = sum.shares.get(b)!;
  assert.equal(sa + sb, sum.quote.costCents, 'the shares add up exactly to the cake cost');
  assert.ok(Math.abs(sa / sb - 1000 / 1200) < 0.01, `${sa}:${sb} ≈ 1000:1200`);
});

test('weigh_in_keeps_prices_reshare_cost', () => {
  for (const real of [2150, 2600]) {
    const db = freshDb(); withNapoleonRecipe(db);
    const a = order(db, { weightG: 1000 }); const b = order(db, { weightG: 1200 });
    const prices = [a, b].map((x) => orderQuote(db, getOrder(db, x)!).priceCents);
    const { bakeId } = mergeOrders(db, [a, b], ctx);
    const before = bakeSummary(db, mustBake(db, bakeId));
    assert.throws(() => closeBake(db, bakeId, 0, mustBake(db, bakeId).version, ctx), code('weight'));
    assert.throws(() => closeBake(db, bakeId, real, 999, ctx), code('stale'));
    const after = closeBake(db, bakeId, real, mustBake(db, bakeId).version, ctx);
    assert.deepEqual([a, b].map((x) => orderQuote(db, getOrder(db, x)!).priceCents), prices, 'prices stay as quoted');
    assert.notEqual(after.quote.costCents, before.quote.costCents, 'the cake cost follows the real weight');
    assert.equal(after.shares.get(a)! + after.shares.get(b)!, after.quote.costCents);
    assert.ok(Math.abs(after.shares.get(a)! / after.quote.costCents - 1000 / 2200) < 0.01);
    assert.equal(mustBake(db, bakeId).real_weight_g, real);
    assert.doesNotMatch(bakeEvents(db, bakeId).map((e) => e.text).join(' '), /шматоч/);
    assert.throws(() => closeBake(db, bakeId, real, mustBake(db, bakeId).version, ctx), code('closed'));
    // each client is issued and closed separately at the quoted price
    markPrepaid(db, a, 1000, getOrder(db, a)!.version, ctx);
    for (const st of ['in_work', 'ready', 'issued'] as const) stepStatus(db, a, st, getOrder(db, a)!.version, ctx);
    closeOrder(db, a, { method: 'cash' }, getOrder(db, a)!.version, ctx);
    assert.equal(getOrder(db, a)!.final_price_cents, prices[0]); assert.equal(getOrder(db, b)!.status, 'new');
  }
});

test('merge_suggestion', () => {
  const db = freshDb();
  const a = order(db, { dueDate: '2026-12-19' }); const b = order(db, { dueDate: '2026-12-21' });
  order(db, { dueDate: '2026-12-24' });
  order(db, { cakeId: cakeId(db, 'kyivskiy'), dueDate: '2026-12-19' });
  const s = mergeSuggestions(db, TODAY);
  assert.equal(s.length, 1);
  assert.deepEqual(s[0].orderIds, [a, b]);
  order(db, { dueDate: '2026-12-22' });
  assert.deepEqual(mergeSuggestions(db, TODAY)[0].orderIds, [a, b]);
});

test('merge_hint_threshold', () => {
  const db = freshDb();
  assert.equal(DEFAULTS.mergeHintBelowG, 1000);
  const n = order(db, { weightG: 2000 });
  const cake = cakeId(db, 'napoleao-classico');
  const at = (g: number) => mergeHint(db, { cakeId: cake, weightG: g, dueDate: '2026-12-19' })?.id;
  assert.equal(at(999), n, '0,999 kg < 1 kg');
  assert.equal(at(1000), undefined, 'exactly 1 kg is not below');
  assert.equal(at(1001), undefined);
  saveSettings(db, { mergeHintBelowG: 0 });
  assert.equal(at(999), undefined, '0 turns the hint off');
});

test('merge_hint_candidates', () => {
  const db = freshDb();
  const cake = cakeId(db, 'napoleao-classico');
  const hint = (o: object = {}) => mergeHint(db, { cakeId: cake, weightG: 500, dueDate: '2026-12-19', ...o })?.id;
  assert.equal(hint(), undefined, 'nothing to merge with');
  order(db, { dueDate: '2026-12-20' });
  assert.equal(hint(), undefined, 'the day after does not count');
  order(db, { cakeId: cakeId(db, 'kyivskiy') });
  assert.equal(hint(), undefined, 'another cake does not count');
  const cancelled = order(db);
  cancelOrder(db, cancelled, { kind: 'keep' }, getOrder(db, cancelled)!.version, ctx);
  assert.equal(hint(), undefined, 'a cancelled order does not count');
  const issued = order(db);
  markPrepaid(db, issued, 100, getOrder(db, issued)!.version, ctx);
  for (const st of ['in_work', 'ready', 'issued'] as const) stepStatus(db, issued, st, getOrder(db, issued)!.version, ctx);
  assert.equal(hint(), undefined, 'an issued order does not count');
  const m1 = order(db); const m2 = order(db);
  mergeOrders(db, [m1, m2], ctx);
  assert.equal(hint(), undefined, 'an order already in a merged cake does not count');
  // two clients named the same: the hint names the matching order by id
  const ana1 = order(db, { clientName: 'Ana', dueDate: '2026-12-22' });
  const ana2 = order(db, { clientName: 'Ana', dueDate: '2026-12-23' });
  assert.equal(hint({ dueDate: '2026-12-23' }), ana2);
  assert.equal(hint({ dueDate: '2026-12-22' }), ana1);
  assert.equal(mergeHint(db, { cakeId: cake, weightG: 500, dueDate: '2026-12-22', excludeId: ana1 }), undefined, 'never itself');
});

test('list_marks_mergeable', () => {
  const db = freshDb();
  const small = order(db, { weightG: 500 }); const big = order(db, { weightG: 2000 });
  const mid = order(db, { weightG: 1500, dueDate: '2026-12-20' });
  const lone = order(db, { weightG: 500, dueDate: '2026-12-21' });
  order(db, { weightG: 2000, dueDate: '2026-12-22' });
  let m = mergeMarks(db, TODAY);
  assert.equal(m.get(small), big); assert.equal(m.has(big), false, 'only the small order is marked');
  assert.equal(m.has(lone), false, 'the partner is on another date');
  assert.equal(m.has(mid), false);
  const exact = order(db, { weightG: 1000 });
  assert.equal(mergeMarks(db, TODAY).has(exact), false, 'exactly 1 kg is not below');
  saveSettings(db, { mergeHintBelowG: 2000 });
  order(db, { weightG: 2000, dueDate: '2026-12-20' });
  assert.ok(mergeMarks(db, TODAY).has(mid), 'a new threshold applies at once');
  saveSettings(db, { mergeHintBelowG: 0 });
  assert.equal(mergeMarks(db, TODAY).size, 0);
  saveSettings(db, { mergeHintBelowG: 1000 });
  mergeOrders(db, [small, big], ctx);
  m = mergeMarks(db, TODAY);
  assert.equal(m.has(small), false, 'gone after the merge');
});

test('merge_hint_setting', () => {
  const db = freshDb();
  assert.equal(getSettings(db).mergeHintBelowG, 1000);
  assert.throws(() => saveSettings(db, { mergeHintBelowG: -1 }));
  assert.throws(() => saveSettings(db, { mergeHintBelowG: 1_000_001 }));
  assert.throws(() => saveSettings(db, { mergeHintBelowG: 1.5 }));
  saveSettings(db, { mergeHintBelowG: 0 }); assert.equal(getSettings(db).mergeHintBelowG, 0);
  saveSettings(db, { mergeHintBelowG: 1_000_000 }); assert.equal(getSettings(db).mergeHintBelowG, 1_000_000);
});

test('demo_has_no_slices', async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const { setupFakes } = await import('../src/demo.ts');
  const db = freshDb();
  await setupFakes(db, fs.mkdtempSync(path.join(os.tmpdir(), 'abd-')), () => NOW);
  assert.ok((db.prepare('SELECT COUNT(*) n FROM orders').get() as { n: number }).n >= 2, 'the demo has orders');
  assert.equal((db.prepare("SELECT COUNT(*) n FROM bakes WHERE mode NOT IN ('single','shared')").get() as { n: number }).n, 0);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM orders WHERE sale_kind NOT IN ('whole','weight')").get() as { n: number }).n, 0);
  assert.equal((db.prepare("SELECT COUNT(*) n FROM proposals WHERE kind NOT IN ('new','change','maybe_existing','paid')").get() as { n: number }).n, 0);
  assert.doesNotMatch(fs.readFileSync('src/demo.ts', 'utf8'), /slice|шматоч/i);
});
