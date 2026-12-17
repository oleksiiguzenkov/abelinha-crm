// «Інгредієнти на <вага>» inside the order and merged-cake pages (owner, 2026-12-12: no separate «Приготування» page,
// no ticks). The amounts come only from orderQuote() / bakeOnlyQuote(), the same functions the shopping list sums,
// so the two never disagree.
import type { DB } from '../db/index.ts';
import { getSettings } from './settings.ts';
import { orderQuote, type Order } from './orders.ts';
import { getBake, bakeOnlyQuote } from './bakes.ts';
import type { Quote } from './pricing.ts';
import { num } from '../lib/money.ts';
import { loadVideos, type Video } from './videos.ts';

// ---------- practical amounts
const UNIT: Record<string, string> = { g: 'г', ml: 'мл', pcs: 'шт' };
export interface Practical { value: number; text: string; exact: string | null }

/** The exact need with enough digits to never read as 0: three decimals, more for very small amounts. */
function exactText(need: number): string {
  if (need >= 0.001) return num(need, 3);
  const digits = Math.min(10, Math.max(4, 1 - Math.floor(Math.log10(need)) + 1));
  return num(need, digits);
}

/** г/мл: whole grams, 0.1 under 10, «менше 0,1» under 0.05 (never «0 г»); шт: up to a whole piece.
 *  `exact` only when the shown value is rounded. */
export function practical(need: number, unit: string): Practical {
  const u = UNIT[unit] ?? unit;
  if (unit !== 'pcs' && need > 0 && need < 0.05 - 1e-12) return { value: 0, text: `менше 0,1 ${u}`, exact: `${exactText(need)} ${u}` };
  let value: number;
  if (unit === 'pcs') value = Math.ceil(need - 1e-9);
  else if (need < 10) value = Math.round(need * 10 + 1e-7) / 10;
  else value = Math.round(need + 1e-7);
  const rounded = Math.abs(value - need) > 1e-9;
  return { value, text: `${num(value, 1)} ${u}`, exact: rounded ? `${exactText(need)} ${u}` : null };
}

// ---------- the block
export interface IngLine { name: string; productId: number | null; baseUnit: string; need: number; amount: Practical; photo: string | null; /** outside the recipe: this order only */ extra?: boolean }
export interface Ingredients {
  unit: 'kg' | 'piece';
  /** grams (kg cakes) or pieces the amounts are scaled to */
  weightG: number | null; qty: number | null;
  /** set when the amounts are for a merged cake (the whole bake) */
  bake: { id: number; weightG: number | null } | null;
  cakeId: number | null; cakeName: string; lines: IngLine[];
  /** the recipe's videos as they are now (owner 2026-12-15: «покажи видео и на странице заказа») */
  videos: Video[];
}
const videosOf = (db: DB, cakeId: number | null): Video[] => cakeId ? loadVideos(db, cakeId) : [];

function toLines(q: Quote): IngLine[] {
  return q.ingredients.map((i) => ({ name: i.name, productId: i.productId, baseUnit: i.baseUnit, need: i.need, amount: practical(i.need, i.baseUnit), photo: i.photo, extra: i.extra }));
}

/** An order's block: its own cake, or — when it is part of a merged cake — the whole bake. A closed order reads its snapshot. */
export function orderIngredients(db: DB, o: Order): Ingredients {
  const s = getSettings(db);
  const b = o.bake_id ? getBake(db, o.bake_id) : undefined;
  if (b && b.mode !== 'single' && b.status !== 'cancelled') return bakeIngredients(db, b.id);
  return { unit: o.unit, weightG: o.unit === 'kg' ? o.real_weight_g ?? o.weight_g : null, qty: o.unit === 'piece' ? o.qty : null, bake: null, cakeId: o.cake_id, cakeName: o.cake_name, lines: toLines(orderQuote(db, o, s)), videos: videosOf(db, o.cake_id) };
}

/** A merged cake's block, for its total (or weighed) weight. */
export function bakeIngredients(db: DB, bakeId: number): Ingredients {
  const b = getBake(db, bakeId)!;
  const w = b.real_weight_g ?? b.weight_g;
  return { unit: b.unit, weightG: b.unit === 'kg' ? w : null, qty: b.unit === 'piece' ? b.qty : null, bake: { id: b.id, weightG: w }, cakeId: b.cake_id, cakeName: b.cake_name, lines: toLines(bakeOnlyQuote(db, b, getSettings(db))), videos: videosOf(db, b.cake_id) };
}
