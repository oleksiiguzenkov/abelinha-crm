// Shopping list (A54): products of open orders in a period, rounded up to packs, grouped by the last store.
import type { DB } from '../db/index.ts';
import { getSettings } from './settings.ts';
import { orderQuote, type Order } from './orders.ts';
import { getProduct } from './catalog.ts';
import { bakeOnlyQuote, type Bake } from './bakes.ts';
import { ptNameFor } from './receipts.ts';
import { addDays, untilSunday, isValidDate, daysBetween } from '../lib/time.ts';

export interface ShopItem {
  /** Portuguese name from the receipts, to find it on the shelf (A117). */
  ptName: string | null;
  productId: number | null; name: string; need: number; baseUnit: string; packQty: number | null; packs: number; priceCents: number | null;
  totalCents: number | null; store: string; photo: string | null; bought: boolean; atHome: boolean; orders: number[]; priceDate: string | null;
  /** at home (products.home_qty, capped at need) and what is left to buy; packs and price come from toBuy */
  homeQty: number; toBuy: number;
  /** how much of it each order needs (owner 2026-12-13: «каждый ингредиент … к какому заказу или каким заказам он относится»);
   *  a merged cake is one entry for its orders together */
  perOrder: { orderIds: number[]; label: string; dueDate: string; need: number }[];
}
export interface ShopList { from: string; to: string; period: string; groups: { store: string; items: ShopItem[]; totalCents: number }[]; totalCents: number; count: number; missingPrice: number; extras: { id: number; name: string; store: string; price_cents: number | null; bought: number }[] }

/** «Усі замовлення» (the default, owner 2026-12-13): every open order due from today on, whatever its date. */
export const ALL_TO = '9999-12-31';
export const PERIODS = ['all', 'sunday', 'week', 'custom'] as const;
/** «Усе є вдома»: covers any need */
export const ALL_HOME = 1e9;
/** marks key: «Усі замовлення» keeps its ticks (not one key per day) */
export const periodKey = (from: string, to: string) => (to === ALL_TO ? 'all' : `${from}_${to}`);

export function periodRange(kind: string, today: string, from?: string, to?: string): { from: string; to: string } {
  if (kind === 'sunday') return { from: today, to: untilSunday(today) }; // "до неділі", Sunday included
  if (kind === 'week') return { from: today, to: addDays(today, 6) };
  if (kind === 'custom' && from && to && isValidDate(from) && isValidDate(to) && daysBetween(from, to) >= 0 && daysBetween(from, to) <= 62) return { from, to };
  return { from: today, to: ALL_TO };
}

export function shoppingList(db: DB, from: string, to: string): ShopList {
  const s = getSettings(db);
  const period = periodKey(from, to);
  const orders = db.prepare(`SELECT * FROM orders WHERE status IN ('new','prepaid','in_work') AND due_date BETWEEN ? AND ? ORDER BY due_date`).all(from, to) as Order[];
  const map = new Map<string, ShopItem>();
  const clientName = (id: number | null) => id === null ? '' : (db.prepare('SELECT name FROM clients WHERE id = ?').get(id) as { name: string } | undefined)?.name ?? '';
  const share = (it: ShopItem, orderIds: number[], label: string, dueDate: string, need: number) => {
    const e = it.perOrder.find((x) => x.orderIds.join() === orderIds.join());
    if (e) e.need += need; else it.perOrder.push({ orderIds, label, dueDate, need });
  };
  for (const o of orders) {
    for (const ing of orderQuote(db, o, s).ingredients) {
      const key = ing.productId ? `p${ing.productId}` : `n${ing.name}`;
      let it = map.get(key);
      if (!it) {
        const p = ing.productId ? getProduct(db, ing.productId) : undefined;
        it = { productId: ing.productId, name: ing.name, need: 0, baseUnit: ing.baseUnit, packQty: p?.pack_qty ?? null, packs: 0, priceCents: p?.price_cents ?? null,
          totalCents: null, store: p?.store ?? 'Без продукту', photo: p?.photo_url ?? null, bought: false, atHome: false, orders: [], perOrder: [], homeQty: 0, toBuy: 0, priceDate: p?.price_date ?? null, ptName: p ? ptNameFor(db, p.id, p.store) : null };
        map.set(key, it);
      }
      it.need += ing.need;
      if (!it.orders.includes(o.id)) it.orders.push(o.id);
      share(it, [o.id], [o.cake_name, clientName(o.client_id)].filter(Boolean).join(' · '), o.due_date, ing.need);
    }
  }
  // merged cakes: products once for the whole cake (A111)
  const bakes = db.prepare(`SELECT * FROM bakes WHERE mode != 'single' AND status = 'open' AND due_date BETWEEN ? AND ?`).all(from, to) as Bake[];
  for (const b of bakes) {
    for (const ing of bakeOnlyQuote(db, b, s).ingredients) {
      const key = ing.productId ? `p${ing.productId}` : `n${ing.name}`;
      let it = map.get(key);
      if (!it) {
        const p = ing.productId ? getProduct(db, ing.productId) : undefined;
        it = { productId: ing.productId, name: ing.name, need: 0, baseUnit: ing.baseUnit, packQty: p?.pack_qty ?? null, packs: 0, priceCents: p?.price_cents ?? null,
          totalCents: null, store: p?.store ?? 'Без продукту', photo: p?.photo_url ?? null, bought: false, atHome: false, orders: [], perOrder: [], homeQty: 0, toBuy: 0, priceDate: p?.price_date ?? null, ptName: p ? ptNameFor(db, p.id, p.store) : null };
        map.set(key, it);
      }
      it.need += ing.need;
      const ids = (db.prepare("SELECT id FROM orders WHERE bake_id = ? AND status != 'cancelled' ORDER BY id").all(b.id) as { id: number }[]).map((o) => o.id);
      for (const id of ids) if (!it.orders.includes(id)) it.orders.push(id);
      share(it, ids, `${b.cake_name} · обʼєднаний торт`, b.due_date, ing.need);
    }
  }
  const marks = db.prepare('SELECT product_id, bought, bought_need FROM shopping_marks WHERE period = ?').all(period) as { product_id: number; bought: number; bought_need: number | null }[];
  const groups = new Map<string, ShopItem[]>();
  let total = 0; let count = 0; let missing = 0;
  for (const it of map.values()) {
    const home = it.productId ? (getProduct(db, it.productId)?.home_qty ?? 0) : 0;
    it.homeQty = Math.min(Math.max(home, 0), it.need);
    it.toBuy = Math.max(0, it.need - it.homeQty);
    it.atHome = it.toBuy <= 1e-9;
    it.packs = it.packQty && !it.atHome ? Math.ceil(it.toBuy / it.packQty - 1e-9) : 0;
    it.totalCents = it.priceCents !== null && it.packQty ? it.packs * it.priceCents : null;
    const m = marks.find((x) => x.product_id === it.productId);
    // a tick counts while the orders need no more than was left to buy when it was ticked
    it.bought = !!m?.bought && (m.bought_need === null || it.toBuy <= m.bought_need + 1e-9);
    if (it.totalCents === null) missing++;
    if (!it.atHome) { total += it.totalCents ?? 0; count++; }
    it.perOrder.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.orderIds[0] - b.orderIds[0]);
    const g = groups.get(it.store) ?? []; g.push(it); groups.set(it.store, g);
  }
  const extras = db.prepare('SELECT id, name, store, price_cents, bought FROM extra_shopping WHERE period = ?').all(period) as ShopList['extras'];
  for (const e of extras) { total += e.price_cents ?? 0; count++; }
  return {
    from, to, period, totalCents: total, count, missingPrice: missing, extras,
    groups: [...groups.entries()].sort(([a], [b]) => (a === 'Lidl' ? -1 : b === 'Lidl' ? 1 : a.localeCompare(b)))
      .map(([store, items]) => ({ store, items: items.sort((a, b) => a.name.localeCompare(b.name)), totalCents: items.filter((i) => !i.atHome).reduce((t, i) => t + (i.totalCents ?? 0), 0) })),
  };
}

/** How much of a product is at home, in its unit: null/0 = nothing, ALL_HOME = everything (owner, 2026-12-13). */
export function setHome(db: DB, productId: number, qty: number | null): void {
  if (qty !== null && !(qty >= 0 && qty <= ALL_HOME)) throw new Error('bad qty');
  db.prepare('UPDATE products SET home_qty = ? WHERE id = ?').run(qty ? qty : null, productId);
}

/** «Куплено» per period; `at_home` sets «усе є» on the product (kept for callers of the old per-period mark). */
export function setMark(db: DB, productId: number, period: string, field: 'bought' | 'at_home', value: boolean, boughtNeed: number | null = null): void {
  if (period !== 'all' && !/^\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}$/.test(period)) throw new Error('bad period');
  if (field === 'at_home') { setHome(db, productId, value ? ALL_HOME : null); return; }
  db.prepare(`INSERT INTO shopping_marks(product_id, period, bought, bought_need) VALUES (?,?,?,?) ON CONFLICT(product_id, period) DO UPDATE SET bought = excluded.bought, bought_need = excluded.bought_need`)
    .run(productId, period, value ? 1 : 0, value ? boughtNeed : null);
}
