import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NOW, TODAY, withNapoleonRecipe, cakeId, closeAll } from './helpers.ts';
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
  // owner 2026-12-14: «должна учитывать только закрытые позиции» — the open order b is not counted yet
  const t = monthTotals(db, '2026-12');
  assert.equal(t.orders, 1);
  assert.equal(t.revenue, qa.priceCents);
  assert.equal(t.cost, qa.costCents);
  assert.equal(t.profit, t.revenue - t.cost);
  assert.equal(t.grams, 1200, 'real weight of the closed order');
  assert.equal(t.estimated, 0);
  assert.equal(monthTotals(db, '2027-01').orders, 0, 'nothing closed in January yet');
  const a12 = analytics(db, 'month', TODAY);
  assert.equal(a12.open.orders, 1); assert.equal(a12.open.revenue, qb.priceCents);
  assert.equal(a12.forecast.confirmedOrders, 1, 'next month forecast still sees open orders');
  assert.equal(a12.funnel.issued, 1);
  closeAll(db);
  const all = monthTotals(db, '2026-12');
  assert.equal(all.orders, 2);
  assert.equal(all.revenue, qa.priceCents + qb.priceCents);
  assert.equal(all.cost, qa.costCents + qb.costCents);
  assert.equal(all.grams, 1200 + 2000);
  assert.equal(all.avg, Math.round(all.revenue / 2));
  assert.equal(analytics(db, 'month', TODAY).open.orders, 0);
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
  mk(db, cake, 1000, '2026-12-14'); closeAll(db);
  for (const p of ['month', 'prev', 'year'] as const) {
    const a = analytics(db, p, TODAY);
    for (const k of ['totals', 'byMonth', 'cakes', 'chans', 'clients', 'funnel', 'heat', 'peaks', 'forecast', 'weeks', 'structure', 'changes', 'hints', 'weight', 'buckets', 'shares']) {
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
  closeAll(db);
  const csv = analyticsCsv(db, 'month', TODAY);
  assert.ok(csv.startsWith('﻿'));
  assert.ok(csv.includes("'=cmd|calc!A1"));
  assert.equal(/;=cmd/.test(csv), false);
  // read by a person: no internal words, the date as it is written here, a loss is a number
  assert.ok(!/manual|closed|2026-12/.test(csv), csv);
  assert.ok(csv.includes('14.12.2026') && csv.includes('вручну'));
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

test('profit_per_kg', () => {
  const db = freshDb(); const { cake } = withNapoleonRecipe(db);
  const id = mk(db, cake, 1000, '2026-12-14');
  closeOrder(db, id, { realWeightG: 1000, method: 'cash' }, getOrder(db, id)!.version, ctx);
  const q = orderQuote(db, getOrder(db, id)!);
  const row = analytics(db, 'month', TODAY).cakes.find((c) => c.cakeId === cake)!;
  assert.equal('profitPerHour' in row, false, 'minutes are not asked any more, so no per-hour figure');
  assert.equal(row.profitPerKg, q.priceCents - q.costCents);
  assert.equal('oven' in analytics(db, 'month', TODAY), false, 'no oven electricity chart');
});

test('same_name_two_clients', () => {
  const db = freshDb(); const { cake } = withNapoleonRecipe(db);
  const m1 = createClient(db, 'Maria Santos', '', NOW);
  const m2 = createClient(db, 'Maria Santos', '', NOW);
  mk(db, cake, 1000, '2026-12-14', { clientId: m1, clientName: undefined });
  mk(db, cake, 2000, '2026-12-15', { clientId: m2, clientName: undefined });
  mk(db, cake, 1000, '2026-12-16', { clientId: m2, clientName: undefined });
  closeAll(db);
  const c = analytics(db, 'month', TODAY).clients.filter((x) => x.name === 'Maria Santos');
  assert.equal(c.length, 2);
  assert.deepEqual(c.map((x) => [x.clientId, x.orders]).sort(), [[m1, 1], [m2, 2]].sort());
  assert.equal(zonedToUtc(TODAY, '00:00') < NOW, true);
  assert.ok(cakeId(db, 'medovyk-chay'));
});

test('analytics_shared_bake_once', async () => {
  const { mergeOrders, bakeSummary, mustBake } = await import('../src/domain/bakes.ts');
  const db = freshDb(); const { cake } = withNapoleonRecipe(db);
  const whole = mk(db, cake, 1000, '2026-12-14');
  const a = mk(db, cake, 1000, '2026-12-20'); const b = mk(db, cake, 300, '2026-12-20');
  const merged = mergeOrders(db, [a, b], ctx).bakeId;
  closeAll(db);
  const t = monthTotals(db, '2026-12');
  const sumMerged = bakeSummary(db, mustBake(db, merged));
  const qWhole = orderQuote(db, getOrder(db, whole)!);
  assert.equal(t.orders, 3, 'every client order counts as an order');
  assert.equal(t.revenue, qWhole.priceCents + sumMerged.revenueCents);
  assert.equal(t.cost, qWhole.costCents + sumMerged.costCents, 'the merged cake cost once');
  assert.equal(t.grams, 1000 + 1300);
  assert.equal('unsold' in t, false);
  const cakes = analytics(db, 'month', TODAY).cakes.filter((c) => c.cakeId === cake);
  assert.equal(cakes.length, 1, 'one row per cake, no separate format');
  assert.equal('format' in cakes[0], false);
});
