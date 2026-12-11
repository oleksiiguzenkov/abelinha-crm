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
}
export interface ShopList { from: string; to: string; period: string; groups: { store: string; items: ShopItem[]; totalCents: number }[]; totalCents: number; count: number; missingPrice: number; extras: { id: number; name: string; store: string; price_cents: number | null; bought: number }[] }

export function periodRange(kind: string, today: string, from?: string, to?: string): { from: string; to: string } {
  if (kind === 'week') return { from: today, to: addDays(today, 6) };
  if (kind === 'custom' && from && to && isValidDate(from) && isValidDate(to) && daysBetween(from, to) >= 0 && daysBetween(from, to) <= 62) return { from, to };
  return { from: today, to: untilSunday(today) }; // "до неділі", Sunday included
}

export function shoppingList(db: DB, from: string, to: string): ShopList {
  const s = getSettings(db);
  const period = `${from}_${to}`;
  const orders = db.prepare(`SELECT * FROM orders WHERE status IN ('new','prepaid','in_work') AND due_date BETWEEN ? AND ? ORDER BY due_date`).all(from, to) as Order[];
  const map = new Map<string, ShopItem>();
  for (const o of orders) {
    for (const ing of orderQuote(db, o, s).ingredients) {
      const key = ing.productId ? `p${ing.productId}` : `n${ing.name}`;
      let it = map.get(key);
      if (!it) {
        const p = ing.productId ? getProduct(db, ing.productId) : undefined;
        it = { productId: ing.productId, name: ing.name, need: 0, baseUnit: ing.baseUnit, packQty: p?.pack_qty ?? null, packs: 0, priceCents: p?.price_cents ?? null,
          totalCents: null, store: p?.store ?? 'Без продукту', photo: p?.photo_url ?? null, bought: false, atHome: false, orders: [], priceDate: p?.price_date ?? null, ptName: p ? ptNameFor(db, p.id, p.store) : null };
        map.set(key, it);
      }
      it.need += ing.need;
      if (!it.orders.includes(o.id)) it.orders.push(o.id);
    }
  }
  // shared and slice bakes: products once for the whole cake (A111)
  const bakes = db.prepare(`SELECT * FROM bakes WHERE mode != 'single' AND status = 'open' AND due_date BETWEEN ? AND ?`).all(from, to) as Bake[];
  for (const b of bakes) {
    for (const ing of bakeOnlyQuote(db, b, s).ingredients) {
      const key = ing.productId ? `p${ing.productId}` : `n${ing.name}`;
      let it = map.get(key);
      if (!it) {
        const p = ing.productId ? getProduct(db, ing.productId) : undefined;
        it = { productId: ing.productId, name: ing.name, need: 0, baseUnit: ing.baseUnit, packQty: p?.pack_qty ?? null, packs: 0, priceCents: p?.price_cents ?? null,
          totalCents: null, store: p?.store ?? 'Без продукту', photo: p?.photo_url ?? null, bought: false, atHome: false, orders: [], priceDate: p?.price_date ?? null, ptName: p ? ptNameFor(db, p.id, p.store) : null };
        map.set(key, it);
      }
      it.need += ing.need;
      for (const o of db.prepare("SELECT id FROM orders WHERE bake_id = ? AND status != 'cancelled'").all(b.id) as { id: number }[]) if (!it.orders.includes(o.id)) it.orders.push(o.id);
    }
  }
  const marks = db.prepare('SELECT product_id, bought, at_home FROM shopping_marks WHERE period = ?').all(period) as { product_id: number; bought: number; at_home: number }[];
  const groups = new Map<string, ShopItem[]>();
  let total = 0; let count = 0; let missing = 0;
  for (const it of map.values()) {
    it.packs = it.packQty ? Math.ceil(it.need / it.packQty - 1e-9) : 0;
    it.totalCents = it.priceCents !== null && it.packQty ? it.packs * it.priceCents : null;
    const m = marks.find((x) => x.product_id === it.productId);
    it.bought = !!m?.bought; it.atHome = !!m?.at_home;
    if (it.totalCents === null) missing++;
    if (!it.atHome) { total += it.totalCents ?? 0; count++; }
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

export function setMark(db: DB, productId: number, period: string, field: 'bought' | 'at_home', value: boolean): void {
  if (!/^\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}$/.test(period)) throw new Error('bad period');
  db.prepare(`INSERT INTO shopping_marks(product_id, period, ${field}) VALUES (?,?,?) ON CONFLICT(product_id, period) DO UPDATE SET ${field} = excluded.${field}`)
    .run(productId, period, value ? 1 : 0);
}
