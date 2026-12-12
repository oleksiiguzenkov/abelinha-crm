// «Приготування» (spec 2026-12-12-cooking-page): the cakes to bake and each recipe scaled to its cake.
// The amounts come only from orderQuote() / bakeOnlyQuote(), the same functions the shopping list sums,
// so the two never disagree. Ticks are stored per physical cake (an order that is its own cake, or a merged bake).
import type { DB } from '../db/index.ts';
import { tx } from '../db/index.ts';
import { DomainError, getCake } from './catalog.ts';
import { getSettings } from './settings.ts';
import { orderQuote, getOrder, type Order } from './orders.ts';
import { getBake, bakeOnlyQuote, bakeLines } from './bakes.ts';
import type { Quote } from './pricing.ts';
import { daysBetween } from '../lib/time.ts';
import { num } from '../lib/money.ts';

/** Statuses of an order still to bake (the same set as the shopping list). */
export const COOK_STATUSES = ['new', 'prepaid', 'in_work'] as const;
const COOK_SQL = "('new','prepaid','in_work')";
const isCook = (s: string) => (COOK_STATUSES as readonly string[]).includes(s);

export type Target = { kind: 'order' | 'bake'; id: number };

// ---------- practical amounts
const UNIT: Record<string, string> = { g: 'г', ml: 'мл', pcs: 'шт' };
export interface Practical { value: number; text: string; exact: string | null }
/** г/мл: whole grams, 0.1 under 10; шт: up to a whole piece. `exact` only when the shown value is rounded. */
export function practical(need: number, unit: string): Practical {
  const u = UNIT[unit] ?? unit;
  let value: number;
  if (unit === 'pcs') value = Math.ceil(need - 1e-9);
  else if (need < 10) value = Math.round(need * 10 + 1e-7) / 10;
  else value = Math.round(need + 1e-7);
  const rounded = Math.abs(value - need) > 1e-9;
  return { value, text: `${num(value, 1)} ${u}`, exact: rounded ? `${num(need, 3)} ${u}` : null };
}

// ---------- the list
export interface CookRow {
  target: Target; href: string; cakeName: string; cakePhoto: string | null; unit: 'kg' | 'piece'; weightG: number | null; qty: number | null;
  dueDate: string; dueTime: string; orders: { id: number; client: string; weightG: number | null }[];
}
export interface CookGroup { key: 'overdue' | 'today' | 'tomorrow' | 'later'; label: string; rows: CookRow[] }

const clientName = (db: DB, id: number | null) => (id ? (db.prepare('SELECT name FROM clients WHERE id = ?').get(id) as { name: string } | undefined)?.name ?? '' : '');

export function cookingList(db: DB, today: string): CookGroup[] {
  const rows: CookRow[] = [];
  const orders = db.prepare(`SELECT o.* FROM orders o LEFT JOIN bakes b ON b.id = o.bake_id
    WHERE o.status IN ${COOK_SQL} AND (o.bake_id IS NULL OR b.mode = 'single') ORDER BY o.due_date, o.due_time, o.id`).all() as Order[];
  for (const o of orders) {
    rows.push({ target: { kind: 'order', id: o.id }, href: `/cooking/order/${o.id}`, cakeName: o.cake_name, cakePhoto: o.cake_photo, unit: o.unit,
      weightG: o.unit === 'kg' ? o.real_weight_g ?? o.weight_g : null, qty: o.unit === 'piece' ? o.qty : null, dueDate: o.due_date, dueTime: o.due_time,
      orders: [{ id: o.id, client: clientName(db, o.client_id), weightG: o.weight_g }] });
  }
  const bakes = db.prepare(`SELECT b.* FROM bakes b WHERE b.mode != 'single' AND b.status = 'open'
    AND EXISTS (SELECT 1 FROM orders o WHERE o.bake_id = b.id AND o.status IN ${COOK_SQL}) ORDER BY b.due_date, b.due_time, b.id`).all() as NonNullable<ReturnType<typeof getBake>>[];
  for (const b of bakes) {
    const lines = bakeLines(db, b.id).filter((o) => o.status !== 'cancelled');
    const cake = b.cake_id ? getCake(db, b.cake_id) : undefined;
    rows.push({ target: { kind: 'bake', id: b.id }, href: `/cooking/bake/${b.id}`, cakeName: b.cake_name, cakePhoto: lines[0]?.cake_photo ?? cake?.photo_url ?? null, unit: b.unit,
      weightG: b.real_weight_g ?? b.weight_g, qty: b.qty, dueDate: b.due_date, dueTime: b.due_time,
      orders: lines.map((o) => ({ id: o.id, client: clientName(db, o.client_id), weightG: o.weight_g })) });
  }
  rows.sort((a, b) => (a.dueDate + a.dueTime).localeCompare(b.dueDate + b.dueTime) || a.href.localeCompare(b.href));
  const groups: CookGroup[] = [
    { key: 'overdue', label: 'Прострочено', rows: [] }, { key: 'today', label: 'Сьогодні', rows: [] },
    { key: 'tomorrow', label: 'Завтра', rows: [] }, { key: 'later', label: 'Пізніше', rows: [] },
  ];
  for (const r of rows) {
    const d = daysBetween(today, r.dueDate);
    groups[d < 0 ? 0 : d === 0 ? 1 : d === 1 ? 2 : 3].rows.push(r);
  }
  return groups.filter((g) => g.rows.length);
}

// ---------- one cake
export interface CookLine { key: string; name: string; productId: number | null; baseUnit: string; need: number; amount: Practical; photo: string | null; ticked: boolean }
export interface CookView {
  target: Target; cakeId: number | null; cakeName: string; cakePhoto: string | null; unit: 'kg' | 'piece';
  /** grams (kg cakes) or pieces the amounts are scaled to */
  weightG: number | null; qty: number | null;
  /** the cake's own weight / quantity (the what-if leaves it unchanged) */
  baseWeightG: number | null; baseQty: number | null; whatIf: boolean;
  /** merged bake only: the sum of its live orders' weights, when it differs from the bake weight */
  ordersSumG: number | null;
  dueDate: string; dueTime: string; state: 'cook' | 'done' | 'cancelled'; statusText: string;
  orders: { id: number; client: string; weightG: number | null; qty: number | null; status: string }[];
  hasRecipe: boolean; summary: string; steps: string[]; lines: CookLine[];
}

/** Where a cake lives: an order of a merged bake is cooked on the bake's page, a single bake on its order's. */
export function resolveTarget(db: DB, t: Target): { redirect: string } | null {
  if (t.kind === 'order') {
    const o = getOrder(db, t.id);
    if (!o) throw new DomainError('not_found', 'Замовлення не знайдено', 404);
    if (o.bake_id && getBake(db, o.bake_id)?.mode !== 'single') return { redirect: `/cooking/bake/${o.bake_id}` };
    return null;
  }
  const b = getBake(db, t.id);
  if (!b) throw new DomainError('not_found', 'Торт не знайдено', 404);
  if (b.mode === 'single') {
    const o = db.prepare('SELECT id FROM orders WHERE bake_id = ? LIMIT 1').get(b.id) as { id: number } | undefined;
    if (!o) throw new DomainError('not_found', 'Торт не знайдено', 404);
    return { redirect: `/cooking/order/${o.id}` };
  }
  return null;
}

function keysOf(q: Quote): string[] {
  const seen = new Map<string, number>();
  return q.ingredients.map((i) => {
    const base = i.productId ? `p${i.productId}` : `n${i.name}`;
    const n = (seen.get(base) ?? 0) + 1; seen.set(base, n);
    return n === 1 ? base : `${base}#${n}`;
  });
}

export function cookingView(db: DB, t: Target, opts: { weightG?: number; qty?: number } = {}): CookView {
  if (resolveTarget(db, t)) throw new DomainError('moved', 'Цей торт готується на іншій сторінці', 409);
  const s = getSettings(db);
  let q: Quote; let v: Omit<CookView, 'lines' | 'hasRecipe' | 'summary' | 'steps' | 'cakeId'> & { cakeId: number | null };
  if (t.kind === 'order') {
    const o = getOrder(db, t.id)!;
    const baseW = o.unit === 'kg' ? o.real_weight_g ?? o.weight_g : null;
    const w = o.unit === 'kg' ? opts.weightG ?? baseW : null;
    const qty = o.unit === 'piece' ? opts.qty ?? o.qty : null;
    const whatIf = (o.unit === 'kg' && opts.weightG !== undefined) || (o.unit === 'piece' && opts.qty !== undefined);
    // a closed order reads its frozen snapshot; a what-if on it uses the live recipe
    q = orderQuote(db, whatIf ? { ...o, qty, snapshot: null } : o, s, o.unit === 'kg' && opts.weightG !== undefined ? { weightG: opts.weightG } : {});
    const state = isCook(o.status) ? 'cook' : o.status === 'cancelled' ? 'cancelled' : 'done';
    v = { target: t, cakeId: o.cake_id, cakeName: o.cake_name, cakePhoto: o.cake_photo, unit: o.unit, weightG: w, qty, baseWeightG: baseW, baseQty: o.qty, whatIf, ordersSumG: null,
      dueDate: o.due_date, dueTime: o.due_time, state, statusText: o.status,
      orders: [{ id: o.id, client: clientName(db, o.client_id), weightG: o.weight_g, qty: o.qty, status: o.status }] };
  } else {
    const b = getBake(db, t.id)!;
    const live = bakeLines(db, b.id).filter((o) => o.status !== 'cancelled');
    const baseW = b.real_weight_g ?? b.weight_g;
    const whatIf = opts.weightG !== undefined;
    q = bakeOnlyQuote(db, b, s, opts.weightG);
    const sum = live.reduce((t2, o) => t2 + (o.weight_g ?? 0), 0);
    const state = b.status === 'cancelled' ? 'cancelled' : b.status === 'closed' || !live.some((o) => isCook(o.status)) ? 'done' : 'cook';
    const cake = b.cake_id ? getCake(db, b.cake_id) : undefined;
    v = { target: t, cakeId: b.cake_id, cakeName: b.cake_name, cakePhoto: live[0]?.cake_photo ?? cake?.photo_url ?? null, unit: b.unit,
      weightG: opts.weightG ?? baseW, qty: b.qty, baseWeightG: baseW, baseQty: b.qty, whatIf, ordersSumG: sum !== baseW ? sum : null,
      dueDate: b.due_date, dueTime: b.due_time, state, statusText: b.status,
      orders: live.map((o) => ({ id: o.id, client: clientName(db, o.client_id), weightG: o.weight_g, qty: o.qty, status: o.status })) };
  }
  const r = v.cakeId ? db.prepare('SELECT summary, steps FROM recipes WHERE cake_id = ?').get(v.cakeId) as { summary: string; steps: string } | undefined : undefined;
  let steps: string[] = [];
  try { const p = JSON.parse(r?.steps ?? '[]'); if (Array.isArray(p)) steps = p.filter((x) => typeof x === 'string' && x.trim()); } catch { steps = []; }
  const ticks = ticksFor(db, t);
  const keys = keysOf(q);
  const lines = q.ingredients.map((i, n) => ({ key: keys[n], name: i.name, productId: i.productId, baseUnit: i.baseUnit, need: i.need, amount: practical(i.need, i.baseUnit), photo: i.photo, ticked: ticks.has(keys[n]) }));
  return { ...v, hasRecipe: lines.length > 0, summary: r?.summary ?? '', steps, lines };
}

// ---------- ticks
const col = (t: Target) => (t.kind === 'order' ? 'order_id' : 'bake_id');

export function ticksFor(db: DB, t: Target): Set<string> {
  return new Set((db.prepare(`SELECT item_key FROM cooking_ticks WHERE ${col(t)} = ?`).all(t.id) as { item_key: string }[]).map((r) => r.item_key));
}

/** Re-reads the cake and its current recipe inside the transaction: gone → 404, cancelled or closed → 409, unknown ingredient → 400. */
function guard(db: DB, t: Target): CookView {
  const v = cookingView(db, t);
  const closed = v.state === 'cancelled' || v.statusText === 'closed';
  if (closed) throw new DomainError('not_cooking', v.state === 'cancelled' ? 'Цей торт скасовано — готувати не треба' : 'Цей торт уже закрито', 409);
  return v;
}

export function setTick(db: DB, t: Target, key: string, on: boolean, now: number): void {
  tx(db, () => {
    const v = guard(db, t);
    if (!v.lines.some((l) => l.key === key)) throw new DomainError('item', 'Такого інгредієнта немає в рецепті', 400, 'item');
    if (on) db.prepare(`INSERT INTO cooking_ticks(${col(t)}, item_key, at) VALUES (?,?,?) ON CONFLICT DO NOTHING`).run(t.id, key, now);
    else db.prepare(`DELETE FROM cooking_ticks WHERE ${col(t)} = ? AND item_key = ?`).run(t.id, key);
  });
}

export function resetTicks(db: DB, t: Target): void {
  tx(db, () => {
    guard(db, t);
    db.prepare(`DELETE FROM cooking_ticks WHERE ${col(t)} = ?`).run(t.id);
  });
}
