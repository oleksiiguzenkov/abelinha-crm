// Close modal: real weight and «Непередбачені витрати» (cost only), merged-cake split, no-JS page (plan 2026-12-13-close-modal).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { web } from './webkit.ts';
import { freshDb, withNapoleonRecipe, NOW, TODAY } from './helpers.ts';
import type { DB } from '../src/db/index.ts';
import { MIGRATIONS } from '../src/db/migrations.ts';
import { createOrder, closeOrder, getOrder, orderQuote, MAX_EXTRA_COST_CENTS } from '../src/domain/orders.ts';
import { mergeOrders, closeBake, getBake, bakeSummary, bakeLines } from '../src/domain/bakes.ts';
import { monthTotals, analyticsCsv } from '../src/domain/analytics.ts';
import { DomainError } from '../src/domain/catalog.ts';

const ctx = { now: NOW, today: TODAY };
const code = (c: string) => (e: unknown) => e instanceof DomainError && e.code === c;
const mk = (db: DB, cake: number, g: number, who = 'Ana') => createOrder(db, { cakeId: cake, weightG: g, dueDate: '2026-12-19', dueTime: '15:00', clientName: who }, ctx).id;
const ver = (db: DB, id: number) => getOrder(db, id)!.version;

test('close_extra_cost_only', () => {
  const db = freshDb(); const { cake } = withNapoleonRecipe(db);
  const a = mk(db, cake, 1500, 'Ana'); const b = mk(db, cake, 1500, 'Bia');
  closeOrder(db, a, { realWeightG: 1600, method: 'cash', extraCostCents: 1250 }, ver(db, a), ctx);
  closeOrder(db, b, { realWeightG: 1600, method: 'cash' }, ver(db, b), ctx);
  const A = getOrder(db, a)!; const B = getOrder(db, b)!;
  assert.equal(A.final_price_cents, B.final_price_cents, 'the client price ignores the extra');
  assert.equal(A.final_price_cents, orderQuote(db, A).priceCents, 'price is the re-weighed price');
  assert.equal(A.extra_cost_cents, 1250); assert.equal(B.extra_cost_cents, 0);
  assert.equal(A.final_cost_cents, B.final_cost_cents! + 1250);
  const sa = bakeSummary(db, getBake(db, A.bake_id!)!); const sb = bakeSummary(db, getBake(db, B.bake_id!)!);
  assert.equal(sa.profitCents, sb.profitCents - 1250, 'margin drops by exactly the extra');
  assert.equal(getBake(db, A.bake_id!)!.extra_cost_cents, 1250, 'the one-line bake mirrors the extra');
  assert.match(JSON.stringify(db.prepare('SELECT text FROM order_events WHERE order_id = ? AND kind = ?').get(a, 'closed')), /непередбачені витрати 12,50/);
});

test('close_extra_validation', async () => {
  const w = await web(); const { cake } = withNapoleonRecipe(w.db);
  const post = async (extraCost: string) => {
    const id = mk(w.db, cake, 1500);
    const r = await w.post(`/orders/${id}/close`, { version: ver(w.db, id), realWeight: '1,5', method: 'cash', extraCost });
    return { r, o: getOrder(w.db, id)! };
  };
  for (const [input, cents] of [['', 0], ['0', 0], ['12,50', 1250], ['12.50', 1250], ['10000,00', MAX_EXTRA_COST_CENTS], ['10 000', 1_000_000]] as const) {
    const { r, o } = await post(input);
    assert.equal(r.status, 303, `«${input}» accepted`);
    assert.deepEqual([o.status, o.extra_cost_cents], ['closed', cents], `«${input}» → ${cents}`);
  }
  for (const input of ['-0,01', '10000,01', '10 000,01', 'abc', '1,234']) {
    const { r, o } = await post(input);
    assert.equal(r.status, 400, `«${input}» refused`);
    assert.match(r.body, /id="e-extraCost"/);
    assert.deepEqual([o.status, o.extra_cost_cents, o.final_cost_cents], ['new', 0, null], `«${input}»: nothing written`);
  }
  assert.equal(MAX_EXTRA_COST_CENTS, 1_000_000);
});

test('close_real_weight_bounds', () => {
  const db = freshDb(); const { cake } = withNapoleonRecipe(db);
  const tryClose = (g: number) => { const id = mk(db, cake, 1500); return () => closeOrder(db, id, { realWeightG: g, method: 'cash', balancePaidCents: 0 }, ver(db, id), ctx); };
  // Owner 2026-12-13: «200г - не нужно оставлять» — any positive real weight closes.
  assert.equal(tryClose(150)().real_weight_g, 150);
  assert.equal(tryClose(1)().real_weight_g, 1);
  assert.throws(tryClose(0), code('weight'));
  assert.equal(tryClose(200)().real_weight_g, 200);
  assert.equal(tryClose(1_000_000)().real_weight_g, 1_000_000);
  assert.throws(tryClose(1_000_001), code('weight'));
});

test('close_huge_cake_empty_balance', () => {
  // Low finding of run 20261212-233200: a balance over 10 000 € must not block closing.
  const db = freshDb(); const { cake } = withNapoleonRecipe(db);
  const id = mk(db, cake, 1500);
  const o = closeOrder(db, id, { realWeightG: 1_000_000, method: 'cash' }, ver(db, id), ctx);
  assert.equal(o.status, 'closed');
  assert.ok((o.balance_paid_cents ?? 0) > 1_000_000, 'balance above 10 000 € accepted');
});

function mergedThree(db: DB, cake: number) {
  const ids = [mk(db, cake, 1000, 'Ana'), mk(db, cake, 1200, 'Bia'), mk(db, cake, 800, 'Cris')];
  const { bakeId } = mergeOrders(db, ids, ctx);
  return { ids, bakeId };
}

test('bake_close_extra_split', () => {
  const db = freshDb(); const { cake } = withNapoleonRecipe(db);
  const twin = freshDb(); const t = withNapoleonRecipe(twin);
  const m = mergedThree(db, cake); const n = mergedThree(twin, t.cake);
  const pricesBefore = m.ids.map((id) => orderQuote(db, getOrder(db, id)!).priceCents);
  closeBake(db, m.bakeId, 3000, getBake(db, m.bakeId)!.version, ctx, 1001);
  closeBake(twin, n.bakeId, 3000, getBake(twin, n.bakeId)!.version, ctx);
  const b = getBake(db, m.bakeId)!;
  assert.equal(b.extra_cost_cents, 1001);
  assert.equal(b.final_cost_cents, getBake(twin, n.bakeId)!.final_cost_cents! + 1001);
  const s = bakeSummary(db, b); const s0 = bakeSummary(twin, getBake(twin, n.bakeId)!);
  assert.equal(s.costCents, s0.costCents + 1001, 'the cake cost grows by the extra');
  assert.equal(s.profitCents, s0.profitCents - 1001);
  // 1000 / 1200 / 800 g of 3000 g: 333.67 / 400.4 / 266.9 → largest remainders get the 2 left-over cents
  assert.deepEqual(m.ids.map((id) => s.extraShares.get(id)), [334, 400, 267]);
  assert.equal([...s.extraShares.values()].reduce((x, y) => x + y, 0), 1001);
  assert.equal([...s.shares.values()].reduce((x, y) => x + y, 0), s.quote.costCents + 1001, 'shares add up exactly to the cake cost');
  m.ids.forEach((id, i) => assert.ok(Math.abs(s.shares.get(id)! - s0.shares.get(n.ids[i])! - s.extraShares.get(id)!) <= 1, 'each share grows by its weight part of the extra (±1 cent rounding)'));
  assert.deepEqual(m.ids.map((id) => orderQuote(db, getOrder(db, id)!).priceCents), pricesBefore, 'no order price changes');
  // a line of the cake takes no extra of its own on close
  const line = m.ids[0];
  closeOrder(db, line, { method: 'cash', extraCostCents: 5000 }, ver(db, line), ctx);
  assert.equal(getOrder(db, line)!.extra_cost_cents, 0);
  assert.equal(bakeSummary(db, getBake(db, m.bakeId)!).extraCents, 1001);
});

test('bake_close_extra_validation', async () => {
  const w = await web(); const { cake } = withNapoleonRecipe(w.db);
  const { bakeId } = mergedThree(w.db, cake);
  for (const bad of ['-0,01', '10000,01', 'abc']) {
    const r = await w.post(`/bakes/${bakeId}/close`, { realWeight: '3', extraCost: bad, version: getBake(w.db, bakeId)!.version });
    assert.equal(r.status, 400, bad);
    assert.match(r.body, /<dialog id="close-dlg"[^>]*open data-autoopen/, 'the error re-opens the dialog');
    assert.match(r.body, /<title>Помилка:/);
    assert.match(r.body, new RegExp(`name="extraCost" type="text" value="${bad}"`), 'the value is kept');
    assert.deepEqual([getBake(w.db, bakeId)!.status, getBake(w.db, bakeId)!.extra_cost_cents], ['open', 0]);
  }
  const ok = await w.post(`/bakes/${bakeId}/close`, { realWeight: '3', extraCost: '', version: getBake(w.db, bakeId)!.version });
  assert.equal(ok.status, 303);
  assert.deepEqual([getBake(w.db, bakeId)!.status, getBake(w.db, bakeId)!.extra_cost_cents], ['closed', 0]);
  const again = await w.post(`/bakes/${bakeId}/close`, { realWeight: '3', extraCost: '5', version: getBake(w.db, bakeId)!.version });
  assert.equal(again.status, 409, 'a closed cake is not closed twice');
  assert.equal(getBake(w.db, bakeId)!.extra_cost_cents, 0);
  const stale = mergedThree(w.db, cake).bakeId;
  assert.equal((await w.post(`/bakes/${stale}/close`, { realWeight: '3', extraCost: '5', version: 999 })).status, 409);
  assert.equal(getBake(w.db, stale)!.status, 'open');
});

test('close_dialog_markup', async () => {
  const w = await web(); const { cake } = withNapoleonRecipe(w.db);
  const id = mk(w.db, cake, 1500);
  const r = await w.get(`/orders/${id}`);
  assert.match(r.body, /<dialog id="close-dlg" class="dlg" aria-labelledby="close-dlg-h" data-back="\/orders\/\d+" >/, 'closed until opened');
  assert.match(r.body, /<label for="f-realWeight">Реальна вага, кг<\/label>/);
  assert.match(r.body, /name="realWeight" type="text" value="1,5"/, 'prefilled with the ordered weight');
  assert.match(r.body, /<label for="f-extraCost">Непередбачені витрати, €/);
  assert.match(r.body, /напр\. коржі не вдалися й довелося переробити/);
  assert.match(r.body, /name="extraCost" type="text" value="" inputmode="decimal"/);
  assert.match(r.body, /name="method" value="cash"/); assert.match(r.body, /name="balance"/);
  assert.match(r.body, /<button class="btn primary\s*" type="submit"\s*>Закрити<\/button>/);
  assert.match(r.body, /href="\/orders\/\d+" data-dialog-cancel>Скасувати<\/a>/);
  assert.match(r.body, new RegExp(`href="/orders/${id}/close" data-dialog="close-dlg"`), 'the close link opens the dialog, or the page without JS');
});

test('close_dialog_shared_line', async () => {
  const w = await web(); const { cake } = withNapoleonRecipe(w.db);
  const { ids, bakeId } = mergedThree(w.db, cake);
  const r = await w.get(`/orders/${ids[0]}/close`);
  assert.equal(r.status, 200);
  assert.match(r.body, /id="close-shared"/);
  assert.doesNotMatch(r.body, /name="realWeight"|name="extraCost"/);
  assert.match(r.body, new RegExp(`href="/bakes/${bakeId}/close"`));
});

test('closed_page_extra_line', async () => {
  const w = await web(); const { cake } = withNapoleonRecipe(w.db);
  const a = mk(w.db, cake, 1500); const b = mk(w.db, cake, 1500);
  closeOrder(w.db, a, { realWeightG: 1500, method: 'cash', extraCostCents: 1250 }, ver(w.db, a), ctx);
  closeOrder(w.db, b, { realWeightG: 1500, method: 'cash', extraCostCents: 0 }, ver(w.db, b), ctx);
  const pa = (await w.get(`/orders/${a}`)).body;
  assert.match(pa, /Непередбачені витрати[\s\S]{0,200}12,50/);
  assert.doesNotMatch(pa, /<dialog/, 'a closed order has no close dialog');
  assert.doesNotMatch((await w.get(`/orders/${b}`)).body, /Непередбачені витрати/, 'no line at 0');
  const { ids, bakeId } = mergedThree(w.db, cake);
  closeBake(w.db, bakeId, 3000, getBake(w.db, bakeId)!.version, ctx, 1001);
  closeOrder(w.db, ids[0], { method: 'cash' }, ver(w.db, ids[0]), ctx);
  const ps = (await w.get(`/orders/${ids[0]}`)).body;
  assert.match(ps, /Непередбачені витрати[\s\S]{0,120}частка спільного торта[\s\S]{0,120}3,34/);
  assert.match((await w.get(`/bakes/${bakeId}`)).body, /Непередбачені витрати[\s\S]{0,200}10,01/);
  assert.equal(bakeLines(w.db, bakeId).length, 3);
});

test('analytics_extra_total', () => {
  const build = (extra: boolean) => {
    const db = freshDb(); const { cake } = withNapoleonRecipe(db);
    const a = mk(db, cake, 1500);
    closeOrder(db, a, { realWeightG: 1500, method: 'cash', extraCostCents: extra ? 1250 : 0 }, ver(db, a), ctx);
    const { bakeId } = mergedThree(db, cake);
    closeBake(db, bakeId, 3000, getBake(db, bakeId)!.version, ctx, extra ? 1001 : 0);
    return { db, a };
  };
  const x = build(true); const y = build(false);
  const tx = monthTotals(x.db, '2026-12'); const ty = monthTotals(y.db, '2026-12');
  assert.equal(tx.extra, 2251); assert.equal(ty.extra, 0);
  assert.equal(tx.revenue, ty.revenue, 'revenue unchanged');
  assert.equal(tx.cost, ty.cost + 2251); assert.equal(tx.profit, ty.profit - 2251);
  const costOf = (db: DB, id: number) => analyticsCsv(db, 'month', TODAY).split('\r\n').map((l) => l.split(';')).find((c) => c[0] === String(id))![9].replace(/"/g, '');
  assert.equal(Math.round(Number(costOf(x.db, x.a).replace(',', '.')) * 100) - Math.round(Number(costOf(y.db, y.a).replace(',', '.')) * 100), 1250, 'CSV cost includes the extra');
});

test('analytics_page_shows_extra', async () => {
  const w = await web(); const { cake } = withNapoleonRecipe(w.db);
  const a = mk(w.db, cake, 1500);
  closeOrder(w.db, a, { realWeightG: 1500, method: 'cash', extraCostCents: 1250 }, ver(w.db, a), ctx);
  assert.match((await w.get('/analytics')).body, /Непередбачені витрати[\s\S]{0,200}12,50/);
  assert.match((await w.get('/analytics?tab=money')).body, /Непередбачені витрати \(у собівартості\)[\s\S]{0,80}12,50/);
});

test('migration_extra_cost_default', () => {
  const db = freshDb(); const { cake } = withNapoleonRecipe(db);
  const a = mk(db, cake, 1500);
  closeOrder(db, a, { realWeightG: 1600, method: 'cash' }, ver(db, a), ctx);
  const before = getOrder(db, a)!; const totalBefore = monthTotals(db, '2026-12');
  // back to the schema before migration 14, then apply it
  db.exec('ALTER TABLE orders DROP COLUMN extra_cost_cents; ALTER TABLE bakes DROP COLUMN extra_cost_cents;');
  db.pragma('user_version = 13');
  assert.equal(MIGRATIONS.length, 14);
  db.exec(MIGRATIONS[13]);
  const after = getOrder(db, a)!;
  assert.equal(after.extra_cost_cents, 0);
  assert.equal(after.final_cost_cents, before.final_cost_cents, 'an order closed before keeps its cost');
  assert.equal(getBake(db, after.bake_id!)!.extra_cost_cents, 0);
  assert.deepEqual(monthTotals(db, '2026-12'), totalBefore);
});

test('close_page_nojs_errors', async () => {
  const w = await web(); const { cake } = withNapoleonRecipe(w.db);
  const id = mk(w.db, cake, 1500);
  const page = await w.get(`/orders/${id}/close`);
  assert.equal(page.status, 200);
  assert.match(page.body, /<dialog id="close-dlg"[^>]*open data-autoopen/, 'the form is shown open without JS');
  assert.match(page.body, /<form method="post" action="\/orders\/\d+\/close"/);
  const bad = await w.post(`/orders/${id}/close`, { version: ver(w.db, id), realWeight: '1,6', extraCost: 'abc', method: 'card' });
  assert.equal(bad.status, 400);
  assert.match(bad.body, /<title>Помилка:/);
  assert.match(bad.body, /class="errsum"/);
  assert.match(bad.body, /<dialog id="close-dlg"[^>]*open data-autoopen/);
  assert.match(bad.body, /name="realWeight" type="text" value="1,6"/); assert.match(bad.body, /name="extraCost" type="text" value="abc"/);
  assert.match(bad.body, /name="method" value="card" checked/);
  const low = await w.post(`/orders/${id}/close`, { version: ver(w.db, id), realWeight: '0', method: 'cash' });
  assert.equal(low.status, 400); assert.match(low.body, /Вкажіть реальну вагу/);
  const ok = await w.post(`/orders/${id}/close`, { version: ver(w.db, id), realWeight: '1,6', extraCost: '7,5', method: 'cash' });
  assert.equal(ok.status, 303);
  assert.deepEqual([getOrder(w.db, id)!.status, getOrder(w.db, id)!.real_weight_g, getOrder(w.db, id)!.extra_cost_cents], ['closed', 1600, 750]);
  const gone = await w.get(`/orders/${id}/close`);
  assert.equal(gone.status, 303, 'a closed order’s close page goes back to the order');
});

test('close_links_point_to_close', async () => {
  const w = await web(); const { cake } = withNapoleonRecipe(w.db);
  const { bakeId } = mergedThree(w.db, cake);
  const bp = await w.get(`/bakes/${bakeId}`);
  assert.match(bp.body, new RegExp(`href="/bakes/${bakeId}/close" data-dialog="close-dlg"`));
  assert.match(bp.body, /<dialog id="close-dlg" class="dlg"[^>]*data-back="\/bakes\/\d+" >/);
  const cp = await w.get(`/bakes/${bakeId}/close`);
  assert.equal(cp.status, 200); assert.match(cp.body, /<dialog id="close-dlg"[^>]*open data-autoopen/);
  assert.match(cp.body, /<label for="f-extraCost">Непередбачені витрати, €/);
  const src = readFileSync(new URL('../src/web/routes/orders.ts', import.meta.url), 'utf8');
  assert.ok(src.includes('href="/bakes/${b.id}/close"'), 'the Today weigh-in row opens the bake dialog');
  assert.ok(readFileSync(new URL('../src/jobs/reminders.ts', import.meta.url), 'utf8').includes('link: `/orders/${r.id}/close`'), 'the push link opens the order dialog');
});
