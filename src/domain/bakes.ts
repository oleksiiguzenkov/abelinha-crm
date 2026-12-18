// Bakes ("Випічка", spec §3.31): the physical cake that carries recipe, cost, shopping and the weigh-in.
// An order is a client line on a bake. createOrder() makes a one-line bake; this file merges real orders into one cake.
import { viaText } from './via.ts';
import type { DB } from '../db/index.ts';
import { tx } from '../db/index.ts';
import { DomainError } from './catalog.ts';
import { getSettings, type Settings } from './settings.ts';
import { quote, loadRecipe, type Quote } from './pricing.ts';
import { getOrder, mustOrder, orderExtras, orderQuote, checkExtraCost, MAX_WEIGHT_G, type Order, type Ctx } from './orders.ts';
import { isOpen } from './orderStates.ts';
import { isValidDate, isValidTime, daysBetween } from '../lib/time.ts';
import { kg, eur } from '../lib/money.ts';

export interface Bake {
  id: number; cake_id: number | null; cake_name: string; unit: 'kg' | 'piece'; mode: 'single' | 'shared';
  weight_g: number | null; qty: number | null; real_weight_g: number | null; due_date: string; due_time: string; due_time_end: string | null;
  oven_minutes: number | null; status: 'open' | 'closed' | 'cancelled';
  final_cost_cents: number | null; snapshot: string | null; closed_at: number | null; weight_asks: number; created_at: number; updated_at: number; version: number;
  /** «Непередбачені витрати» entered at the weigh-in (migration 14); split between the orders by weight */
  extra_cost_cents: number;
}

export function getBake(db: DB, id: number): Bake | undefined { return db.prepare('SELECT * FROM bakes WHERE id = ?').get(id) as Bake | undefined; }
export function mustBake(db: DB, id: number): Bake {
  const b = getBake(db, id);
  if (!b) throw new DomainError('bake_gone', 'Випічку не знайдено', 404);
  return b;
}
export function bakeLines(db: DB, bakeId: number): Order[] {
  return db.prepare('SELECT * FROM orders WHERE bake_id = ? ORDER BY id').all(bakeId) as Order[];
}
function bakeEvent(db: DB, bakeId: number, at: number, kind: string, text: string) {
  db.prepare('INSERT INTO bake_events(bake_id, at, kind, text) VALUES (?,?,?,?)').run(bakeId, at, kind, viaText(text));
}
export function bakeEvents(db: DB, bakeId: number) {
  return db.prepare('SELECT * FROM bake_events WHERE bake_id = ? ORDER BY id').all(bakeId) as { at: number; kind: string; text: string }[];
}
function orderEvent(db: DB, orderId: number, at: number, kind: string, text: string) {
  db.prepare('INSERT INTO order_events(order_id, at, kind, text) VALUES (?,?,?,?)').run(orderId, at, kind, viaText(text));
}

export interface BakeSummary {
  bake: Bake; lines: Order[]; quote: Quote; costCents: number; containersCents: number; revenueCents: number; profitCents: number; paidCents: number;
  /** order id → its share of the bake's product cost, by ordered weight; the shares add up exactly to that cost */
  shares: Map<number, number>;
  /** the cake's unexpected costs (in costCents) and each order's part of them, by ordered weight */
  extraCents: number; extraShares: Map<number, number>;
}

/** Splits `total` cents by weight; the largest remainders get the leftover cents, so the parts add up exactly. */
export function splitByWeight(total: number, parts: { id: number; grams: number }[]): Map<number, number> {
  const out = new Map<number, number>();
  const sumG = parts.reduce((t, p) => t + Math.max(0, p.grams), 0);
  if (!parts.length) return out;
  if (!sumG) { parts.forEach((p, i) => out.set(p.id, i === 0 ? total : 0)); return out; }
  const raw = parts.map((p) => ({ id: p.id, exact: (total * Math.max(0, p.grams)) / sumG }));
  let left = total - raw.reduce((t, r) => t + Math.floor(r.exact), 0);
  const order = [...raw].sort((x, y) => (y.exact - Math.floor(y.exact)) - (x.exact - Math.floor(x.exact)) || x.id - y.id);
  for (const r of raw) out.set(r.id, Math.floor(r.exact));
  for (const r of order) { if (left <= 0) break; out.set(r.id, out.get(r.id)! + 1); left--; }
  return out;
}

/** Cost once per bake (A111): products on the bake weight, split between the orders by weight; revenue = sum of lines. */
export function bakeSummary(db: DB, b: Bake, settings?: Settings): BakeSummary {
  const s = settings ?? getSettings(db);
  const lines = bakeLines(db, b.id);
  const live = lines.filter((o) => o.status !== 'cancelled');
  const revenueCents = lines.reduce((t, o) => t + lineRevenue(db, o, s), 0);
  const paidCents = live.reduce((t, o) => t + o.prepaid_cents + (o.balance_paid_cents ?? 0), 0);
  if (b.mode === 'single') {
    const o = lines[0];
    const q = o ? orderQuote(db, o, s) : bakeOnlyQuote(db, b, s);
    const extra = o?.extra_cost_cents ?? 0;
    const cost = q.costCents + extra;
    return { bake: b, lines, quote: q, costCents: cost, containersCents: 0, revenueCents, profitCents: revenueCents - cost, paidCents,
      shares: new Map(o ? [[o.id, cost]] : []), extraCents: extra, extraShares: new Map(o ? [[o.id, extra]] : []) };
  }
  // a cake closed under the old container-cost rule keeps the cost it was closed with
  const frozen = b.status === 'closed' && b.snapshot ? JSON.parse(b.snapshot) as { quote: Quote; containersCents?: number } : null;
  const q = frozen?.quote ?? bakeOnlyQuote(db, b, s);
  const containersCents = frozen?.containersCents ?? 0;
  const extraCents = b.extra_cost_cents ?? 0;
  const ownLineCosts = live.reduce((t, o) => t + orderQuote(db, o, s).costCents, 0);
  const costCents = q.costCents + containersCents + extraCents + ownLineCosts;
  const parts = live.map((o) => ({ id: o.id, grams: o.weight_g ?? 0 }));
  const shares = splitByWeight(q.costCents + containersCents + extraCents, parts);
  const extraShares = splitByWeight(extraCents, parts);
  return { bake: b, lines, quote: q, costCents, containersCents, revenueCents, profitCents: revenueCents - costCents, paidCents, shares, extraCents, extraShares };
}
function lineRevenue(db: DB, o: Order, s: Settings): number {
  if (o.status === 'cancelled') return o.prepaid_cents - (o.refund_cents ?? 0);
  return orderQuote(db, o, s).priceCents;
}
/** Products for the bake weight, no client price. */
export function bakeOnlyQuote(db: DB, b: Bake, s: Settings, weightG?: number): Quote {
  return quote({ unit: b.unit, weightG: weightG ?? b.real_weight_g ?? b.weight_g, qty: b.qty, unitPriceCents: 0, packagingCents: 0, packagingCostCents: 0,
    decorCents: 0, decorCostCents: 0, recipe: loadRecipe(db, b.cake_id), settings: s });
}

function checkBakeWeight(g: unknown, field = 'weight'): number {
  if (!Number.isInteger(g) || (g as number) <= 0 || (g as number) > MAX_WEIGHT_G) throw new DomainError('weight', 'Вага від 0,001 до 50 кг', 400, field);
  return g as number;
}

/** Edit the weight and the window of a merged cake. */
export function updateBake(db: DB, bakeId: number, p: { weightG?: number; dueDate?: string; dueTime?: string; dueTimeEnd?: string | null }, version: number, ctx: Ctx): Bake {
  return tx(db, () => {
    const b = mustBake(db, bakeId);
    if (b.version !== version) throw new DomainError('stale', 'Випічку змінено на іншому пристрої. Оновіть сторінку.', 409);
    if (b.status !== 'open') throw new DomainError('closed', 'Випічку вже закрито', 409);
    if (b.mode === 'single') throw new DomainError('single', 'Змінюйте звичайне замовлення через «Змінити»', 409);
    const weight = p.weightG !== undefined ? checkBakeWeight(p.weightG) : b.weight_g;
    const due = p.dueDate ?? b.due_date; const t = p.dueTime ?? b.due_time; const te = p.dueTimeEnd !== undefined ? p.dueTimeEnd : b.due_time_end;
    if (!isValidDate(due) || !isValidTime(t) || (te && !isValidTime(te))) throw new DomainError('date', 'Перевірте дату й час', 400, 'dueDate');
    db.prepare('UPDATE bakes SET weight_g = ?, due_date = ?, due_time = ?, due_time_end = ?, updated_at = ?, version = version + 1 WHERE id = ?')
      .run(weight, due, t, te ?? null, ctx.now, bakeId);
    bakeEvent(db, bakeId, ctx.now, 'changed', `вага ${kg(weight ?? 0)}.`);
    return mustBake(db, bakeId);
  });
}

// ---- merge (A109, A110): one physical cake whose weight is the sum of the selected orders
export interface MergePreview { cakeId: number; cakeName: string; weightG: number; dueDate: string; dueTime: string; costCents: number; warnings: string[]; orders: Order[] }

/** The orders the merge screen offers and the hint may name: open (not ready or issued), by weight, still their own cake,
 *  with nothing added outside the recipe (that cake is made for one client). */
export const MERGEABLE_SQL = "b.mode = 'single' AND o.unit = 'kg' AND o.status IN ('new','prepaid','in_work') AND NOT EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id)";

function mergeCheck(db: DB, ids: number[], s: Settings): MergePreview {
  const uniq = [...new Set(ids)];
  if (uniq.length < 2) throw new DomainError('merge_min', 'Оберіть щонайменше 2 замовлення', 400, 'orders');
  const orders = uniq.map((id) => { const x = getOrder(db, id); if (!x) throw new DomainError('order_gone', `Замовлення #${id} видалено`, 410); return x; });
  const cake = orders[0].cake_id;
  if (orders.some((x) => x.cake_id !== cake)) throw new DomainError('merge_cake', 'Обʼєднати можна лише замовлення одного торта', 409, 'orders');
  if (orders.some((x) => x.unit !== 'kg')) throw new DomainError('merge_unit', 'Обʼєднуються лише торти на вагу', 409, 'orders');
  if (orders.some((x) => !isOpen(x.status) || x.status === 'issued')) throw new DomainError('merge_closed', 'Закриті, видані чи скасовані замовлення не обʼєднуються', 409, 'orders');
  if (orders.some((x) => x.bake_id && bakeMode_(db, x.bake_id) !== 'single')) throw new DomainError('merge_shared', 'Замовлення вже у спільному торті', 409, 'orders');
  const own1 = orders.find((x) => orderExtras(db, x.id).length);
  if (own1) throw new DomainError('merge_extras', `У замовленні #${own1.id} є продукти не за рецептом (${orderExtras(db, own1.id).map((x) => x.name).join(', ')}) — це окремий торт`, 409, 'orders');
  const sorted = [...orders].sort((a, b) => (a.due_date + a.due_time).localeCompare(b.due_date + b.due_time));
  const weightG = orders.reduce((t, x) => t + (x.weight_g ?? 0), 0);
  const warnings: string[] = [];
  if (new Set(orders.map((x) => x.due_date)).size > 1) warnings.push(`Різні дати видачі — торт буде готовий до найранішої (${sorted[0].due_date}). Решту клієнтів варто попросити підтвердити.`);
  const fake = { id: 0, cake_id: cake, unit: 'kg', weight_g: weightG, qty: null, real_weight_g: null, oven_minutes: null } as unknown as Bake;
  const q = bakeOnlyQuote(db, fake, s);
  const own = orders.reduce((t, x) => t + x.packaging_cost_cents + x.decor_cost_cents, 0);
  return { cakeId: cake!, cakeName: orders[0].cake_name, weightG, dueDate: sorted[0].due_date, dueTime: sorted[0].due_time, costCents: q.costCents + own, warnings, orders };
}
function bakeMode_(db: DB, id: number) { return (db.prepare('SELECT mode FROM bakes WHERE id = ?').get(id) as { mode: string } | undefined)?.mode; }

export function mergePreview(db: DB, ids: number[]): MergePreview { return mergeCheck(db, ids, getSettings(db)); }

/** Merge ≥ 2 open orders of one cake into one cake; every check re-runs inside the transaction. Each order keeps its own price. */
export function mergeOrders(db: DB, ids: number[], ctx: Ctx): { bakeId: number; warnings: string[] } {
  return tx(db, () => {
    const s = ctx.settings ?? getSettings(db);
    const p = mergeCheck(db, ids, s);
    const bakeId = Number(db.prepare(`INSERT INTO bakes(cake_id, cake_name, unit, mode, weight_g, due_date, due_time, created_at, updated_at)
      VALUES (?,?,'kg','shared',?,?,?,?,?)`).run(p.cakeId, p.cakeName, p.weightG, p.dueDate, p.dueTime, ctx.now, ctx.now).lastInsertRowid);
    for (const x of p.orders) {
      const old = x.bake_id;
      db.prepare("UPDATE orders SET bake_id = ?, sale_kind = 'weight', version = version + 1, updated_at = ? WHERE id = ?").run(bakeId, ctx.now, x.id);
      if (old) db.prepare('DELETE FROM bakes WHERE id = ? AND NOT EXISTS (SELECT 1 FROM orders WHERE bake_id = ?)').run(old, old);
      orderEvent(db, x.id, ctx.now, 'merged', `обʼєднано в один торт (випічка #${bakeId}).`);
    }
    bakeEvent(db, bakeId, ctx.now, 'merged', `обʼєднано замовлення ${p.orders.map((x) => '#' + x.id).join(', ')}: один торт ${kg(p.weightG)}.`);
    return { bakeId, warnings: p.warnings };
  });
}

/** Undo a merge: each line gets its own one-line bake back; history stays (A110). */
export function unmergeBake(db: DB, bakeId: number, ctx: Ctx): number[] {
  return tx(db, () => {
    const b = mustBake(db, bakeId);
    if (b.mode === 'single' || b.status !== 'open') throw new DomainError('unmerge', 'Цю випічку не можна розʼєднати', 409);
    const lines = bakeLines(db, bakeId);
    const made: number[] = [];
    for (const o of lines.filter((x) => x.status !== 'cancelled')) {
      const nb = Number(db.prepare(`INSERT INTO bakes(cake_id, cake_name, unit, mode, weight_g, qty, due_date, due_time, oven_minutes, created_at, updated_at)
        VALUES (?,?,?,'single',?,?,?,?,?,?,?)`).run(o.cake_id, o.cake_name, o.unit, o.weight_g, o.qty, o.due_date, o.due_time, o.oven_minutes, ctx.now, ctx.now).lastInsertRowid);
      db.prepare("UPDATE orders SET bake_id = ?, sale_kind = 'whole', version = version + 1, updated_at = ? WHERE id = ?").run(nb, ctx.now, o.id);
      orderEvent(db, o.id, ctx.now, 'unmerged', `розʼєднано: знову окремий торт (випічка #${nb}).`);
      made.push(nb);
    }
    db.prepare("UPDATE bakes SET status = 'cancelled', updated_at = ?, version = version + 1 WHERE id = ?").run(ctx.now, bakeId);
    bakeEvent(db, bakeId, ctx.now, 'unmerged', `розʼєднано на ${made.length} окремі торти.`);
    return made;
  });
}

// ---- weigh-in (A112)
export function closeBake(db: DB, bakeId: number, realWeightG: number, version: number, ctx: Ctx, extraCostCents?: number | null): BakeSummary {
  return tx(db, () => {
    const b = mustBake(db, bakeId);
    if (b.version !== version) throw new DomainError('stale', 'Випічку змінено на іншому пристрої. Оновіть сторінку.', 409);
    if (b.mode === 'single') throw new DomainError('single', 'Звичайне замовлення закривається на його сторінці', 409);
    if (b.status !== 'open') throw new DomainError('closed', 'Випічку вже закрито', 409);
    checkBakeWeight(realWeightG, 'realWeight');
    const extra = checkExtraCost(extraCostCents);
    const s = ctx.settings ?? getSettings(db);
    const q = bakeOnlyQuote(db, b, s, realWeightG);
    db.prepare(`UPDATE bakes SET status = 'closed', real_weight_g = ?, final_cost_cents = ?, extra_cost_cents = ?, snapshot = ?, closed_at = ?, updated_at = ?, version = version + 1 WHERE id = ?`)
      .run(realWeightG, q.costCents + extra, extra, JSON.stringify({ quote: q, containersCents: 0, extraCostCents: extra, recipe: loadRecipe(db, b.cake_id), at: ctx.now }), ctx.now, ctx.now, bakeId);
    bakeEvent(db, bakeId, ctx.now, 'closed', `зважено: ${kg(realWeightG)}${extra ? `, непередбачені витрати ${eur(extra)}` : ''}. Ціни замовлень не змінюються, собівартість ділиться за вагою.`);
    return bakeSummary(db, mustBake(db, bakeId), s);
  });
}

// ---- suggestions (A114)
/** ≥ 2 open one-line orders of the same cake due within 2 days of each other. */
export function mergeSuggestions(db: DB, today: string): { cakeId: number; cakeName: string; orderIds: number[]; from: string; to: string }[] {
  const rows = db.prepare(`SELECT o.id, o.cake_id, o.cake_name, o.due_date FROM orders o JOIN bakes b ON b.id = o.bake_id
    WHERE ${MERGEABLE_SQL} AND o.due_date >= ? ORDER BY o.cake_id, o.due_date, o.id`).all(today) as { id: number; cake_id: number; cake_name: string; due_date: string }[];
  const out: { cakeId: number; cakeName: string; orderIds: number[]; from: string; to: string }[] = [];
  let group: typeof rows = [];
  const flush = () => { if (group.length >= 2) out.push({ cakeId: group[0].cake_id, cakeName: group[0].cake_name, orderIds: group.map((g) => g.id), from: group[0].due_date, to: group[group.length - 1].due_date }); group = []; };
  for (const r of rows) {
    if (group.length && (r.cake_id !== group[0].cake_id || daysBetween(group[0].due_date, r.due_date) > 2)) flush();
    group.push(r);
  }
  flush();
  return out;
}

/** «Обʼєднати з #N»: a new order below the threshold (strictly less) for a cake and date that already have an open mergeable order. Nothing merges by itself. */
export function mergeHint(db: DB, i: { cakeId: number | null | undefined; weightG: number | null | undefined; dueDate: string | null | undefined; excludeId?: number }, settings?: Settings): Order | undefined {
  const s = settings ?? getSettings(db);
  const g = i.weightG ?? 0;
  if (!s.mergeHintBelowG || !i.cakeId || !i.dueDate || !(g > 0) || g >= s.mergeHintBelowG) return undefined;
  return db.prepare(`SELECT o.* FROM orders o JOIN bakes b ON b.id = o.bake_id WHERE ${MERGEABLE_SQL} AND o.cake_id = ? AND o.due_date = ? AND o.id != ? ORDER BY o.id LIMIT 1`)
    .get(i.cakeId, i.dueDate, i.excludeId ?? 0) as Order | undefined;
}

/** «можна обʼєднати» without AI: small open order id → the lowest id of another open mergeable order of the same cake and date. */
export function mergeMarks(db: DB, today: string, settings?: Settings): Map<number, number> {
  const s = settings ?? getSettings(db);
  if (!s.mergeHintBelowG) return new Map();
  const rows = db.prepare(`SELECT o.id, (SELECT MIN(p.id) FROM orders p JOIN bakes pb ON pb.id = p.bake_id
      WHERE pb.mode = 'single' AND p.unit = 'kg' AND p.status IN ('new','prepaid','in_work') AND NOT EXISTS (SELECT 1 FROM order_items pi WHERE pi.order_id = p.id) AND p.cake_id = o.cake_id AND p.due_date = o.due_date AND p.id != o.id) AS partner
    FROM orders o JOIN bakes b ON b.id = o.bake_id WHERE ${MERGEABLE_SQL} AND o.due_date >= ? AND o.weight_g > 0 AND o.weight_g < ?`).all(today, s.mergeHintBelowG) as { id: number; partner: number | null }[];
  return new Map(rows.filter((r) => r.partner).map((r) => [r.id, r.partner!]));
}
