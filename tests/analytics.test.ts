import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NOW, TODAY, withNapoleonRecipe, cakeId } from './helpers.ts';
import { monthTotals, analytics, analyticsCsv, csvCell, priceRiseHint } from '../src/domain/analytics.ts';
import { createOrder, closeOrder, cancelOrder, markPrepaid, deleteOrder, getOrder, orderQuote } from '../src/domain/orders.ts';
import { createClient } from '../src/domain/clients.ts';
import { channels } from '../src/channels/registry.ts';
import { zonedToUtc } from '../src/lib/time.ts';
import type { DB } from '../src/db/index.ts';

const ctx = { now: NOW, today: TODAY };
function mk(db: DB, cake: number, g: number, due: string, extra: Record<string, unknown> = {}) {
  return createOrder(db, { cakeId: cake, weightG: g, dueDate: due, dueTime: '12:00', clientName: 'Ana', ...extra }, ctx).id;
}

test('month_totals', () => {
  const db = freshDb(); const { cake } = withNapoleonRecipe(db);
  const a = mk(db, cake, 1000, '2026-12-14');
  const b = mk(db, cake, 2000, '2026-12-28');
  mk(db, cake, 3000, '2027-01-03');
  const del = mk(db, cake, 5000, '2026-12-20');
  deleteOrder(db, del, getOrder(db, del)!.version);
  closeOrder(db, a, { realWeightG: 1200, method: 'cash' }, getOrder(db, a)!.version, ctx);
  const qa = orderQuote(db, getOrder(db, a)!); const qb = orderQuote(db, getOrder(db, b)!);
  const t = monthTotals(db, '2026-12');
  assert.equal(t.orders, 2);
  assert.equal(t.revenue, qa.priceCents + qb.priceCents);
  assert.equal(t.cost, qa.costCents + qb.costCents);
  assert.equal(t.profit, t.revenue - t.cost);
  assert.equal(t.grams, 1200 + 2000, 'real weight for closed orders, ordered weight otherwise');
  assert.equal(t.avg, Math.round(t.revenue / 2));
  assert.equal(t.estimated, 1);
  assert.equal(monthTotals(db, '2027-01').orders, 1);
});

test('cancel_month_attribution', () => {
  const db = freshDb(); const { cake } = withNapoleonRecipe(db);
  const id = mk(db, cake, 2000, '2027-01-10');
  markPrepaid(db, id, 4000, getOrder(db, id)!.version, ctx);
  cancelOrder(db, id, { kind: 'refund_part', refundCents: 1500, spentCents: 1000 }, getOrder(db, id)!.version, ctx);
  const dec = monthTotals(db, '2026-12');
  assert.deepEqual([dec.revenue, dec.cost, dec.profit, dec.orders], [2500, 1000, 1500, 0]);
  const jan = monthTotals(db, '2027-01');
  assert.deepEqual([jan.revenue, jan.cost, jan.orders], [0, 0, 0]);
});

test('tabs_payloads', () => {
  const db = freshDb(); const { cake } = withNapoleonRecipe(db);
  mk(db, cake, 1000, '2026-12-14');
  for (const p of ['month', 'prev', 'year'] as const) {
    const a = analytics(db, p, TODAY);
    for (const k of ['totals', 'byMonth', 'cakes', 'chans', 'clients', 'funnel', 'heat', 'peaks', 'forecast', 'weeks', 'structure', 'changes', 'hints', 'weight', 'buckets', 'shares', 'oven']) {
      assert.ok(k in a, `${p}: ${k}`);
    }
    assert.deepEqual(a.chans.map((c) => c.channel), [...channels().map((c) => c.id), 'manual']);
    assert.equal(a.byMonth.length, 6);
    assert.equal(a.heat.length, 7);
  }
  assert.equal(analytics(db, 'month', TODAY).totals.orders, 1);
  assert.equal(analytics(db, 'prev', TODAY).totals.orders, 0);
  assert.equal(analytics(db, 'year', TODAY).bounds.months.length, 12);
});

test('csv_formula_injection', () => {
  for (const [v, want] of [['=HYPERLINK("x")', `"'=HYPERLINK(""x"")"`], ['+351 912', "'+351 912"], ['-5', "'-5"], ['@SUM(A1)', "'@SUM(A1)"], ['Ana; Rui', '"Ana; Rui"'], ['Olá', 'Olá']] as const) {
    assert.equal(csvCell(v), want, v);
  }
  const db = freshDb(); const { cake } = withNapoleonRecipe(db);
  const evil = createClient(db, '=cmd|calc!A1', '', NOW);
  mk(db, cake, 1000, '2026-12-14', { clientId: evil, clientName: undefined });
  const csv = analyticsCsv(db, 'month', TODAY);
  assert.ok(csv.startsWith('﻿'));
  assert.ok(csv.includes("'=cmd|calc!A1"));
  assert.equal(/;=cmd/.test(csv), false);
});

test('price_rise_hint_boundary', () => {
  assert.equal(priceRiseHint(10000, 499, 5), false, '4,99 % none');
  assert.equal(priceRiseHint(10000, 500, 5), true, '5,00 % hint');
  assert.equal(priceRiseHint(0, 500, 5), false);
  assert.equal(priceRiseHint(10000, -100, 5), false);
  // integrated: butter doubled since the window start
  const db = freshDb(); const { butter } = withNapoleonRecipe(db);
  db.prepare("UPDATE price_history SET purchased_at = '2026-05-01' WHERE product_id = ?").run(butter);
  db.prepare('UPDATE products SET price_cents = 600 WHERE id = ?').run(butter);
  const h = analytics(db, 'month', TODAY).hints;
  assert.equal(h.length, 1);
  assert.equal(h[0].name, 'Наполеон класичний');
  assert.ok(h[0].suggestCents > h[0].priceCents);
});

test('profit_per_hour', () => {
  const db = freshDb(); const { cake } = withNapoleonRecipe(db);
  const id = mk(db, cake, 1000, '2026-12-14');
  closeOrder(db, id, { realWeightG: 1000, method: 'cash' }, getOrder(db, id)!.version, ctx);
  const q = orderQuote(db, getOrder(db, id)!);
  assert.ok(Math.abs(q.workMinutes - 76.6667) < 0.01);
  const row = analytics(db, 'month', TODAY).cakes.find((c) => c.cakeId === cake)!;
  assert.equal(row.profitPerHour, Math.round(((q.priceCents - q.costCents) * 60) / q.workMinutes));
  assert.equal(row.profitPerKg, q.priceCents - q.costCents);
  const elec = analytics(db, 'month', TODAY).oven.at(-1)!;
  assert.equal(elec.cents, q.ovenCostCents);
});

test('same_name_two_clients', () => {
  const db = freshDb(); const { cake } = withNapoleonRecipe(db);
  const m1 = createClient(db, 'Maria Santos', '', NOW);
  const m2 = createClient(db, 'Maria Santos', '', NOW);
  mk(db, cake, 1000, '2026-12-14', { clientId: m1, clientName: undefined });
  mk(db, cake, 2000, '2026-12-15', { clientId: m2, clientName: undefined });
  mk(db, cake, 1000, '2026-12-16', { clientId: m2, clientName: undefined });
  const c = analytics(db, 'month', TODAY).clients.filter((x) => x.name === 'Maria Santos');
  assert.equal(c.length, 2);
  assert.deepEqual(c.map((x) => [x.clientId, x.orders]).sort(), [[m1, 1], [m2, 2]].sort());
  assert.equal(zonedToUtc(TODAY, '00:00') < NOW, true);
  assert.ok(cakeId(db, 'medovyk-chay'));
});

test('slices_format_and_unsold', async () => {
  const { createSliceBake, addSliceLine, mergeOrders, bakeSummary, mustBake } = await import('../src/domain/bakes.ts');
  const db = freshDb(); const { cake } = withNapoleonRecipe(db);
  const whole = mk(db, cake, 1000, '2026-12-14');
  const sale = createSliceBake(db, { cakeId: cake, weightG: 2400, dueDate: '2026-12-19', dueTime: '12:00' }, ctx);
  addSliceLine(db, sale, { slices: 5 }, ctx); addSliceLine(db, sale, { slices: 3 }, ctx);
  const a = mk(db, cake, 1000, '2026-12-20'); const b = mk(db, cake, 1000, '2026-12-20');
  const merged = mergeOrders(db, [a, b], { mode: 'shared' }, ctx).bakeId;
  const t = monthTotals(db, '2026-12');
  const sumSale = bakeSummary(db, mustBake(db, sale)); const sumMerged = bakeSummary(db, mustBake(db, merged));
  const qWhole = orderQuote(db, getOrder(db, whole)!);
  assert.equal(t.orders, 5, 'every client line counts as an order');
  assert.equal(t.revenue, qWhole.priceCents + sumSale.revenueCents + sumMerged.revenueCents);
  assert.equal(t.cost, qWhole.costCents + sumSale.costCents + sumMerged.costCents, 'bake cost once');
  assert.equal(sumSale.revenueCents, 8 * 700);
  assert.equal(t.unsold, 4 * 700, 'unsold slices shown separately');
  assert.equal(t.grams, 1000 + 2400 + 2000);
  const cakes = analytics(db, 'month', TODAY).cakes.filter((c) => c.cakeId === cake);
  assert.deepEqual(cakes.map((c) => c.format).sort(), ['slices', 'whole']);
  const sl = cakes.find((c) => c.format === 'slices')!;
  assert.equal(sl.revenue, 8 * 700); assert.equal(sl.unsold, 4 * 700);
});
