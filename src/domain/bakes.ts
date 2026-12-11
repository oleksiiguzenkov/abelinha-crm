// Bakes ("Випічка", spec §3.31): the physical cake that carries recipe, cost, shopping, oven time and the weigh-in.
// An order is a client line on a bake. createOrder() makes a one-line bake; this file adds slice sales and merging.
import type { DB } from '../db/index.ts';
import { tx } from '../db/index.ts';
import { DomainError, getCake } from './catalog.ts';
import { getSettings, type Settings } from './settings.ts';
import { quote, loadRecipe, type Quote } from './pricing.ts';
import { createOrder, getOrder, mustOrder, orderQuote, MAX_WEIGHT_G, type Order, type Ctx } from './orders.ts';
import { isOpen } from './orderStates.ts';
import { isValidDate, isValidTime, daysBetween } from '../lib/time.ts';
import { eur, kg } from '../lib/money.ts';

export const SLICE_SIZES = [150, 200, 250];
export const RESERVES = [0, 2, 4, 6];

export interface Bake {
  id: number; cake_id: number | null; cake_name: string; unit: 'kg' | 'piece'; mode: 'single' | 'shared' | 'slices';
  weight_g: number | null; qty: number | null; real_weight_g: number | null; due_date: string; due_time: string; due_time_end: string | null;
  slice_g: number; slice_price_cents: number; reserve_slices: number; oven_minutes: number | null; status: 'open' | 'closed' | 'cancelled';
  final_cost_cents: number | null; snapshot: string | null; closed_at: number | null; weight_asks: number; created_at: number; updated_at: number; version: number;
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
  db.prepare('INSERT INTO bake_events(bake_id, at, kind, text) VALUES (?,?,?,?)').run(bakeId, at, kind, text);
}
export function bakeEvents(db: DB, bakeId: number) {
  return db.prepare('SELECT * FROM bake_events WHERE bake_id = ? ORDER BY id').all(bakeId) as { at: number; kind: string; text: string }[];
}
function orderEvent(db: DB, orderId: number, at: number, kind: string, text: string) {
  db.prepare('INSERT INTO order_events(order_id, at, kind, text) VALUES (?,?,?,?)').run(orderId, at, kind, text);
}

/** Default slice price: €/kg × slice weight, rounded to 0,50 € (A107). */
export function defaultSlicePrice(pricePerKgCents: number, sliceG: number): number {
  return Math.round((pricePerKgCents * sliceG) / 1000 / 50) * 50;
}

/** Slots a line occupies: N slices, or its weight in slices. */
function lineSlices(o: Order, sliceG: number): number {
  if (o.status === 'cancelled') return 0;
  return o.sale_kind === 'slices' ? o.slices ?? 0 : Math.round((o.weight_g ?? 0) / sliceG);
}

export interface BakeSummary {
  bake: Bake; lines: Order[]; quote: Quote; costCents: number; containersCents: number; revenueCents: number; profitCents: number;
  totalSlices: number; soldSlices: number; freeSlices: number; unsoldCents: number; paidCents: number; oversell: { neededG: number; text: string } | null;
}

/** Cost once per bake (A111): products and oven on the bake weight, slice containers per sold slice; revenue = sum of lines. */
export function bakeSummary(db: DB, b: Bake, settings?: Settings): BakeSummary {
  const s = settings ?? getSettings(db);
  const lines = bakeLines(db, b.id);
  const live = lines.filter((o) => o.status !== 'cancelled');
  const revenueCents = lines.reduce((t, o) => t + lineRevenue(db, o, s), 0);
  const paidCents = live.reduce((t, o) => t + o.prepaid_cents + (o.balance_paid_cents ?? 0), 0);
  if (b.mode === 'single') {
    const o = lines[0];
    const q = o ? orderQuote(db, o, s) : bakeOnlyQuote(db, b, s);
    return { bake: b, lines, quote: q, costCents: q.costCents, containersCents: 0, revenueCents, profitCents: revenueCents - q.costCents,
      totalSlices: 0, soldSlices: 0, freeSlices: 0, unsoldCents: 0, paidCents, oversell: null };
  }
  const weight = b.real_weight_g ?? b.weight_g ?? 0;
  const totalSlices = Math.floor(weight / b.slice_g);
  const soldSlices = live.reduce((t, o) => t + lineSlices(o, b.slice_g), 0);
  const soldBySlice = live.filter((o) => o.sale_kind === 'slices').reduce((t, o) => t + (o.slices ?? 0), 0);
  const frozen = b.status === 'closed' && b.snapshot ? JSON.parse(b.snapshot) as { quote: Quote; containersCents: number } : null;
  const q = frozen?.quote ?? bakeOnlyQuote(db, b, s);
  const containersCents = frozen?.containersCents ?? soldBySlice * s.sliceContainerCents;
  const ownLineCosts = live.reduce((t, o) => t + orderQuote(db, o, s).costCents, 0);
  const costCents = q.costCents + containersCents + ownLineCosts;
  const freeSlices = Math.max(0, totalSlices - soldSlices);
  const oversell = soldSlices > totalSlices && b.status === 'open'
    ? { neededG: Math.ceil((soldSlices * b.slice_g) / 100) * 100, text: `Продано ${soldSlices} з ${totalSlices} шматочків — потрібно ${kg(Math.ceil((soldSlices * b.slice_g) / 100) * 100)}` } : null;
  return {
    bake: b, lines, quote: q, costCents, containersCents, revenueCents, profitCents: revenueCents - costCents, totalSlices, soldSlices, freeSlices,
    unsoldCents: b.mode === 'slices' ? freeSlices * b.slice_price_cents : 0, paidCents, oversell,
  };
}
function lineRevenue(db: DB, o: Order, s: Settings): number {
  if (o.status === 'cancelled') return o.prepaid_cents - (o.refund_cents ?? 0);
  return orderQuote(db, o, s).priceCents;
}
/** Products + oven for the bake weight, no client price. */
export function bakeOnlyQuote(db: DB, b: Bake, s: Settings, weightG?: number): Quote {
  return quote({ unit: b.unit, weightG: weightG ?? b.real_weight_g ?? b.weight_g, qty: b.qty, unitPriceCents: 0, packagingCents: 0, packagingCostCents: 0,
    decorCents: 0, decorCostCents: 0, ovenMinutes: b.oven_minutes, recipe: loadRecipe(db, b.cake_id), settings: s });
}

function checkBakeWeight(g: unknown, field = 'weight'): number {
  if (!Number.isInteger(g) || (g as number) <= 0 || (g as number) > MAX_WEIGHT_G) throw new DomainError('weight', 'Вага від 0,001 до 50 кг', 400, field);
  return g as number;
}

// ---- slice sale (A107, A108, A113)
export interface SliceBakeInput { cakeId: number; weightG: number; sliceG?: number; slicePriceCents?: number | null; dueDate: string; dueTime: string; dueTimeEnd?: string | null }
export function createSliceBake(db: DB, i: SliceBakeInput, ctx: Ctx): number {
  return tx(db, () => {
    const s = ctx.settings ?? getSettings(db);
    const cake = getCake(db, i.cakeId);
    if (!cake) throw new DomainError('cake_missing', 'Оберіть торт', 400, 'cakeId');
    if (cake.archived) throw new DomainError('cake_archived', 'Цей торт в архіві', 409, 'cakeId');
    if (cake.unit !== 'kg') throw new DomainError('unit', 'Шматочками продаються лише торти на вагу', 400, 'cakeId');
    checkBakeWeight(i.weightG);
    const sliceG = i.sliceG ?? s.sliceGDefault;
    if (!SLICE_SIZES.includes(sliceG)) throw new DomainError('slice', 'Шматочок 150, 200 або 250 г', 400, 'sliceG');
    const price = i.slicePriceCents ?? defaultSlicePrice(cake.price_cents, sliceG);
    if (!Number.isInteger(price) || price <= 0 || price > 100000) throw new DomainError('slice_price', 'Вкажіть ціну шматочка', 400, 'slicePrice');
    if (!isValidDate(i.dueDate) || daysBetween(ctx.today, i.dueDate) < 0) throw new DomainError('date', 'Вкажіть дату видачі (не в минулому)', 400, 'dueDate');
    if (!isValidTime(i.dueTime) || (i.dueTimeEnd && (!isValidTime(i.dueTimeEnd) || i.dueTimeEnd < i.dueTime))) throw new DomainError('time', 'Вкажіть час видачі, напр. 12:00–18:00', 400, 'dueTime');
    const id = Number(db.prepare(`INSERT INTO bakes(cake_id, cake_name, unit, mode, weight_g, due_date, due_time, due_time_end, slice_g, slice_price_cents, created_at, updated_at)
      VALUES (?,?,'kg','slices',?,?,?,?,?,?,?,?)`).run(cake.id, cake.name, i.weightG, i.dueDate, i.dueTime, i.dueTimeEnd ?? null, sliceG, price, ctx.now, ctx.now).lastInsertRowid);
    bakeEvent(db, id, ctx.now, 'created', `продаж шматочками: ${kg(i.weightG)}, шматочок ${sliceG} г по ${eur(price)}.`);
    return id;
  });
}

export interface SliceLineInput { slices: number; clientId?: number | null; clientName?: string; chatId?: number | null; proposalId?: number | null; source?: 'manual' | 'ai' }
/** Adds a buyer (N slices). Overselling only warns (A108). */
export function addSliceLine(db: DB, bakeId: number, i: SliceLineInput, ctx: Ctx & { formToken?: string | null }): { orderId: number; warning: string | null } {
  return tx(db, () => {
    const b = mustBake(db, bakeId);
    if (b.mode !== 'slices' || b.status !== 'open') throw new DomainError('bake_closed', 'Цей продаж уже закрито', 409);
    if (!Number.isInteger(i.slices) || i.slices < 1 || i.slices > 100) throw new DomainError('slices', 'Кількість шматочків від 1 до 100', 400, 'slices');
    if (!b.cake_id) throw new DomainError('cake_missing', 'Торт не знайдено', 409);
    const r = createOrder(db, { cakeId: b.cake_id, weightG: i.slices * b.slice_g, dueDate: b.due_date, dueTime: b.due_time, clientId: i.clientId ?? null, clientName: i.clientName, chatId: i.chatId ?? null },
      { ...ctx, today: daysBetween(ctx.today, b.due_date) < 0 ? b.due_date : ctx.today, source: i.source ?? 'manual', proposalId: i.proposalId ?? null,
        attach: { bakeId, saleKind: 'slices', slices: i.slices, unitPriceCents: b.slice_price_cents } });
    if (!r.existed) bakeEvent(db, bakeId, ctx.now, 'line', `покупець +${i.slices} шм. (замовлення #${r.id}).`);
    const sum = bakeSummary(db, mustBake(db, bakeId), ctx.settings);
    return { orderId: r.id, warning: sum.oversell?.text ?? null };
  });
}

/** Change a buyer's slice count (+/−). */
export function setLineSlices(db: DB, orderId: number, slices: number, ctx: Ctx): { warning: string | null } {
  return tx(db, () => {
    const o = mustOrder(db, orderId);
    if (o.sale_kind !== 'slices' || !o.bake_id) throw new DomainError('not_slices', 'Це не продаж шматочками', 409);
    if (!isOpen(o.status)) throw new DomainError('closed', 'Позицію вже закрито', 409);
    if (!Number.isInteger(slices) || slices < 1 || slices > 100) throw new DomainError('slices', 'Кількість шматочків від 1 до 100', 400, 'slices');
    const b = mustBake(db, o.bake_id);
    db.prepare('UPDATE orders SET slices = ?, weight_g = ?, version = version + 1, updated_at = ? WHERE id = ?').run(slices, slices * b.slice_g, ctx.now, orderId);
    orderEvent(db, orderId, ctx.now, 'changed', `шматочків: ${o.slices} → ${slices}.`);
    return { warning: bakeSummary(db, mustBake(db, b.id), ctx.settings).oversell?.text ?? null };
  });
}

/** Edit weight, slice size, slice price, reserve, window. Unpaid open slice lines follow a new slice price. */
export function updateBake(db: DB, bakeId: number, p: { weightG?: number; sliceG?: number; slicePriceCents?: number; reserve?: number; dueDate?: string; dueTime?: string; dueTimeEnd?: string | null }, version: number, ctx: Ctx): Bake {
  return tx(db, () => {
    const b = mustBake(db, bakeId);
    if (b.version !== version) throw new DomainError('stale', 'Випічку змінено на іншому пристрої. Оновіть сторінку.', 409);
    if (b.status !== 'open') throw new DomainError('closed', 'Випічку вже закрито', 409);
    if (b.mode === 'single') throw new DomainError('single', 'Змінюйте звичайне замовлення через «Змінити»', 409);
    const weight = p.weightG !== undefined ? checkBakeWeight(p.weightG) : b.weight_g;
    const sliceG = p.sliceG ?? b.slice_g;
    if (!SLICE_SIZES.includes(sliceG)) throw new DomainError('slice', 'Шматочок 150, 200 або 250 г', 400, 'sliceG');
    const price = p.slicePriceCents ?? b.slice_price_cents;
    if (!Number.isInteger(price) || price <= 0 || price > 100000) throw new DomainError('slice_price', 'Вкажіть ціну шматочка', 400, 'slicePrice');
    const reserve = p.reserve ?? b.reserve_slices;
    if (!RESERVES.includes(reserve)) throw new DomainError('reserve', 'Запас 0, 2, 4 або 6 шматочків', 400, 'reserve');
    const due = p.dueDate ?? b.due_date; const t = p.dueTime ?? b.due_time; const te = p.dueTimeEnd !== undefined ? p.dueTimeEnd : b.due_time_end;
    if (!isValidDate(due) || !isValidTime(t) || (te && !isValidTime(te))) throw new DomainError('date', 'Перевірте дату й час', 400, 'dueDate');
    db.prepare(`UPDATE bakes SET weight_g = ?, slice_g = ?, slice_price_cents = ?, reserve_slices = ?, due_date = ?, due_time = ?, due_time_end = ?, updated_at = ?, version = version + 1 WHERE id = ?`)
      .run(weight, sliceG, price, reserve, due, t, te ?? null, ctx.now, bakeId);
    if (sliceG !== b.slice_g) db.prepare("UPDATE orders SET weight_g = slices * ? WHERE bake_id = ? AND sale_kind = 'slices'").run(sliceG, bakeId);
    if (price !== b.slice_price_cents) {
      db.prepare("UPDATE orders SET unit_price_cents = ?, version = version + 1 WHERE bake_id = ? AND sale_kind = 'slices' AND prepaid_cents = 0 AND status IN ('new','in_work','ready')").run(price, bakeId);
    }
    bakeEvent(db, bakeId, ctx.now, 'changed', `вага ${kg(weight ?? 0)}, шматочок ${sliceG} г по ${eur(price)}, запас ${reserve}.`);
    return mustBake(db, bakeId);
  });
}

// ---- merge (A109, A110)
export interface MergeOpts { mode: 'slices' | 'shared'; reserve?: number; sliceG?: number }
export interface MergePreview { cakeId: number; cakeName: string; weightG: number; slices: number; sliceG: number; dueDate: string; dueTime: string; costCents: number; warnings: string[]; orders: Order[] }

function mergeCheck(db: DB, ids: number[], o: MergeOpts, s: Settings): MergePreview {
  const uniq = [...new Set(ids)];
  if (uniq.length < 2) throw new DomainError('merge_min', 'Оберіть щонайменше 2 замовлення', 400, 'orders');
  const orders = uniq.map((id) => { const x = getOrder(db, id); if (!x) throw new DomainError('order_gone', `Замовлення #${id} видалено`, 410); return x; });
  const cake = orders[0].cake_id;
  if (orders.some((x) => x.cake_id !== cake)) throw new DomainError('merge_cake', 'Обʼєднати можна лише замовлення одного торта', 409, 'orders');
  if (orders.some((x) => x.unit !== 'kg')) throw new DomainError('merge_unit', 'Обʼєднуються лише торти на вагу', 409, 'orders');
  if (orders.some((x) => !isOpen(x.status) || x.status === 'issued')) throw new DomainError('merge_closed', 'Закриті, видані чи скасовані замовлення не обʼєднуються', 409, 'orders');
  if (orders.some((x) => x.bake_id && bakeMode_(db, x.bake_id) !== 'single')) throw new DomainError('merge_shared', 'Замовлення вже у спільному торті', 409, 'orders');
  const reserve = o.mode === 'slices' ? o.reserve ?? 0 : 0;
  if (!RESERVES.includes(reserve)) throw new DomainError('reserve', 'Запас 0, 2, 4 або 6 шматочків', 400, 'reserve');
  const sliceG = o.sliceG ?? s.sliceGDefault;
  if (!SLICE_SIZES.includes(sliceG)) throw new DomainError('slice', 'Шматочок 150, 200 або 250 г', 400, 'sliceG');
  const sorted = [...orders].sort((a, b) => (a.due_date + a.due_time).localeCompare(b.due_date + b.due_time));
  const weightG = orders.reduce((t, x) => t + (x.weight_g ?? 0), 0) + reserve * sliceG;
  const warnings: string[] = [];
  if (new Set(orders.map((x) => x.due_date)).size > 1) warnings.push(`Різні дати видачі — торт буде готовий до найранішої (${sorted[0].due_date}). Решту клієнтів варто попросити підтвердити.`);
  const fake = { id: 0, cake_id: cake, unit: 'kg', weight_g: weightG, qty: null, real_weight_g: null, oven_minutes: null } as unknown as Bake;
  const q = bakeOnlyQuote(db, fake, s);
  const own = orders.reduce((t, x) => t + x.packaging_cost_cents + x.decor_cost_cents, 0);
  return { cakeId: cake!, cakeName: orders[0].cake_name, weightG, slices: Math.floor(weightG / sliceG), sliceG, dueDate: sorted[0].due_date, dueTime: sorted[0].due_time,
    costCents: q.costCents + own, warnings, orders };
}
function bakeMode_(db: DB, id: number) { return (db.prepare('SELECT mode FROM bakes WHERE id = ?').get(id) as { mode: string } | undefined)?.mode; }

export function mergePreview(db: DB, ids: number[], o: MergeOpts): MergePreview { return mergeCheck(db, ids, o, getSettings(db)); }

/** Merge ≥ 2 open orders of one cake into one bake; every check re-runs inside the transaction. */
export function mergeOrders(db: DB, ids: number[], o: MergeOpts, ctx: Ctx): { bakeId: number; warnings: string[] } {
  return tx(db, () => {
    const s = ctx.settings ?? getSettings(db);
    const p = mergeCheck(db, ids, o, s);
    const cake = getCake(db, p.cakeId);
    const price = defaultSlicePrice(cake?.price_cents ?? p.orders[0].unit_price_cents, p.sliceG);
    const bakeId = Number(db.prepare(`INSERT INTO bakes(cake_id, cake_name, unit, mode, weight_g, due_date, due_time, slice_g, slice_price_cents, reserve_slices, created_at, updated_at)
      VALUES (?,?,'kg',?,?,?,?,?,?,?,?,?)`).run(p.cakeId, p.cakeName, o.mode, p.weightG, p.dueDate, p.dueTime, p.sliceG, price, o.mode === 'slices' ? o.reserve ?? 0 : 0, ctx.now, ctx.now).lastInsertRowid);
    for (const x of p.orders) {
      const old = x.bake_id;
      db.prepare("UPDATE orders SET bake_id = ?, sale_kind = 'weight', version = version + 1, updated_at = ? WHERE id = ?").run(bakeId, ctx.now, x.id);
      if (old) db.prepare('DELETE FROM bakes WHERE id = ? AND NOT EXISTS (SELECT 1 FROM orders WHERE bake_id = ?)').run(old, old);
      orderEvent(db, x.id, ctx.now, 'merged', `обʼєднано у спільний торт (випічка #${bakeId}).`);
    }
    bakeEvent(db, bakeId, ctx.now, 'merged', `обʼєднано замовлення ${p.orders.map((x) => '#' + x.id).join(', ')}: ${kg(p.weightG)}${o.mode === 'slices' ? `, шматочками, запас ${o.reserve ?? 0}` : ', один торт'}.`);
    return { bakeId, warnings: p.warnings };
  });
}

/** Undo a merge: each line gets its own one-line bake back; history stays (A110). */
export function unmergeBake(db: DB, bakeId: number, ctx: Ctx): number[] {
  return tx(db, () => {
    const b = mustBake(db, bakeId);
    if (b.mode === 'single' || b.status !== 'open') throw new DomainError('unmerge', 'Цю випічку не можна розʼєднати', 409);
    const lines = bakeLines(db, bakeId);
    if (lines.some((o) => o.sale_kind === 'slices' && o.status !== 'cancelled')) throw new DomainError('unmerge_slices', 'Спершу приберіть покупців шматочків — вони не мають окремого торта', 409);
    const made: number[] = [];
    for (const o of lines.filter((x) => x.status !== 'cancelled')) {
      const nb = Number(db.prepare(`INSERT INTO bakes(cake_id, cake_name, unit, mode, weight_g, qty, due_date, due_time, oven_minutes, slice_g, created_at, updated_at)
        VALUES (?,?,?,'single',?,?,?,?,?,?,?,?)`).run(o.cake_id, o.cake_name, o.unit, o.weight_g, o.qty, o.due_date, o.due_time, o.oven_minutes, b.slice_g, ctx.now, ctx.now).lastInsertRowid);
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
export function closeBake(db: DB, bakeId: number, realWeightG: number, version: number, ctx: Ctx): BakeSummary {
  return tx(db, () => {
    const b = mustBake(db, bakeId);
    if (b.version !== version) throw new DomainError('stale', 'Випічку змінено на іншому пристрої. Оновіть сторінку.', 409);
    if (b.mode === 'single') throw new DomainError('single', 'Звичайне замовлення закривається на його сторінці', 409);
    if (b.status !== 'open') throw new DomainError('closed', 'Випічку вже закрито', 409);
    checkBakeWeight(realWeightG, 'realWeight');
    const s = ctx.settings ?? getSettings(db);
    const q = bakeOnlyQuote(db, b, s, realWeightG);
    const sold = bakeLines(db, bakeId).filter((o) => o.status !== 'cancelled' && o.sale_kind === 'slices').reduce((t, o) => t + (o.slices ?? 0), 0);
    const containersCents = sold * s.sliceContainerCents;
    db.prepare(`UPDATE bakes SET status = 'closed', real_weight_g = ?, final_cost_cents = ?, snapshot = ?, closed_at = ?, updated_at = ?, version = version + 1 WHERE id = ?`)
      .run(realWeightG, q.costCents + containersCents, JSON.stringify({ quote: q, containersCents, recipe: loadRecipe(db, b.cake_id), at: ctx.now }), ctx.now, ctx.now, bakeId);
    bakeEvent(db, bakeId, ctx.now, 'closed', `зважено: ${kg(realWeightG)} = ${Math.floor(realWeightG / b.slice_g)} шматочків по ${b.slice_g} г. Ціни шматочків не змінюються.`);
    return bakeSummary(db, mustBake(db, bakeId), s);
  });
}

// ---- suggestions (A114)
/** ≥ 2 open one-line orders of the same cake due within 2 days of each other. */
export function mergeSuggestions(db: DB, today: string): { cakeId: number; cakeName: string; orderIds: number[]; from: string; to: string }[] {
  const rows = db.prepare(`SELECT o.id, o.cake_id, o.cake_name, o.due_date FROM orders o JOIN bakes b ON b.id = o.bake_id
    WHERE b.mode = 'single' AND o.unit = 'kg' AND o.status IN ('new','prepaid','in_work') AND o.due_date >= ? ORDER BY o.cake_id, o.due_date, o.id`).all(today) as { id: number; cake_id: number; cake_name: string; due_date: string }[];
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

/** Open slice sales that a chat request could join. */
export function activeSliceBakes(db: DB, today: string): Bake[] {
  return db.prepare("SELECT * FROM bakes WHERE mode = 'slices' AND status = 'open' AND due_date >= ? ORDER BY due_date").all(today) as Bake[];
}
