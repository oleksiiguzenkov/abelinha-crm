// Receipts from any store (spec §2): draft -> owner edits -> "Оновити ціни". The one price-apply path (A49–A53, A56).
import type { DB } from '../db/index.ts';
import { tx } from '../db/index.ts';
import type { AiClient } from '../ai/client.ts';
import { DomainError, listProducts, getProduct, createProduct, type Product, canonicalStore } from './catalog.ts';
import { isValidDate, daysBetween } from '../lib/time.ts';
import { cleanText } from './orders.ts';

export interface ReceiptLine { id: number; receipt_id: number; is_fee: number; raw: string; name: string; product_id: number | null; price_cents: number; pack_qty: number | null; base_unit: string | null; skipped: number; add_new: number; photo_url: string | null }
export interface Receipt { id: number; source: string; external_id: string | null; store: string; online: number; fees_cents: number; purchased_at: string | null; file_path: string | null; status: string; total_cents: number | null; created_at: number }

/** Filter chips on the prices page; every other shop and online orders fall under «Інші й онлайн». Shops themselves are a growing table (stores). */
export const MAIN_STORES = ['Lidl', 'Continente', 'Pingo Doce'];
export const OTHER_STORES = 'Інші й онлайн';

export interface Store { id: number; name: string; online: number }
export function listStores(db: DB): Store[] { return db.prepare('SELECT id, name, online FROM stores ORDER BY name COLLATE NOCASE').all() as Store[]; }
export { canonicalStore } from './catalog.ts';

/** Adds a shop the first time a receipt names it (case-insensitive), returns its canonical name. */
export function ensureStore(db: DB, name: string, online: boolean, now: number): string {
  const n = canonicalStore(cleanText(name, 40, 'store').replace(/\s+/g, ' '));
  if (!n) return 'Інше';
  // SQLite NOCASE folds ASCII only: compare in JS so «MINIPREÇO» = «Minipreço»
  const key = n.toLocaleLowerCase('pt');
  const ex = (db.prepare('SELECT name FROM stores').all() as { name: string }[]).find((x) => x.name.toLocaleLowerCase('pt') === key);
  if (ex) return ex.name;
  db.prepare('INSERT INTO stores(name, online, created_at) VALUES (?,?,?)').run(n, online ? 1 : 0, now);
  return n;
}
export function storeGroup(db: DB, store: string): string {
  const s = db.prepare('SELECT name, online FROM stores WHERE name = ?').get(store) as { name: string; online: number } | undefined;
  return s && !s.online && MAIN_STORES.includes(s.name) ? s.name : OTHER_STORES;
}

/** Portuguese receipt names of a product (per store), newest first. */
export function ptNames(db: DB, productId: number): { store: string; pt_name: string; last_seen: string | null }[] {
  return db.prepare('SELECT store, pt_name, last_seen FROM product_names WHERE product_id = ? ORDER BY last_seen DESC, rowid DESC').all(productId) as { store: string; pt_name: string; last_seen: string | null }[];
}
/** The name to look for on the shelf: the one from this store, else the latest from any. */
export function ptNameFor(db: DB, productId: number, store?: string | null): string | null {
  const all = ptNames(db, productId);
  return (store ? all.find((n) => n.store.toLowerCase() === store.toLowerCase()) : undefined)?.pt_name ?? all[0]?.pt_name ?? null;
}
/** A confirmed match remembered for later receipts (A117). */
function rememberedMatch(db: DB, store: string, raw: string): number | null {
  const r = (db.prepare('SELECT product_id FROM product_names WHERE store = ? AND pt_name = ? LIMIT 1').get(store, raw.trim()) as { product_id: number } | undefined)
    ?? (db.prepare('SELECT product_id FROM product_names WHERE pt_name = ? LIMIT 1').get(raw.trim()) as { product_id: number } | undefined);
  return r?.product_id ?? null;
}

export function matchProduct(products: Product[], name: string, raw = ''): number | null {
  const n = name.trim().toLowerCase(); const r = raw.trim().toLowerCase();
  for (const p of products) {
    if (p.name.toLowerCase() === n) return p.id;
    const aliases = JSON.parse(p.aliases) as string[];
    if (r && aliases.some((a) => a.toLowerCase() === r)) return p.id;
  }
  return null;
}

export interface DraftLine { raw: string; name: string; priceCents: number; packQty: number | null; baseUnit: 'g' | 'ml' | 'pcs' | null; isIngredient: boolean; isFee?: boolean; productId: number | null; photoUrl?: string | null }

export function createDraft(db: DB, d: { source: string; externalId?: string | null; store: string; online?: boolean; date: string | null; totalCents: number | null; filePath?: string | null; lines: DraftLine[] }, now: number): number {
  return tx(db, () => {
    if (d.externalId && db.prepare('SELECT 1 FROM receipts WHERE external_id = ?').get(d.externalId)) return 0;
    const products = listProducts(db);
    const store = canonicalStore(d.store.trim().slice(0, 40));
    const fees = d.lines.filter((l) => l.isFee).reduce((t, l) => t + l.priceCents, 0);
    const id = Number(db.prepare('INSERT INTO receipts(source, external_id, store, purchased_at, file_path, total_cents, created_at, online, fees_cents) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(d.source, d.externalId ?? null, store, d.date && isValidDate(d.date) ? d.date : null, d.filePath ?? null, d.totalCents, now, d.online ? 1 : 0, fees).lastInsertRowid);
    const ins = db.prepare('INSERT INTO receipt_lines(receipt_id, raw, name, product_id, price_cents, pack_qty, base_unit, skipped, photo_url, is_fee, add_new) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
    const lines = foldDiscounts(d.lines.slice(0, 300));
    for (const l of lines) {
      // fees are an expense line, never an ingredient price (A116)
      if (l.isFee) { ins.run(id, l.raw.slice(0, 120), l.name.slice(0, 120), null, l.priceCents, null, null, 1, null, 1, 0); continue; }
      // a discount already folded into its item stays visible among the skipped lines
      if (l.priceCents < 0) { ins.run(id, l.raw.slice(0, 120), l.name.slice(0, 120), null, l.priceCents, null, null, 1, null, 0, 0); continue; }
      const remembered = rememberedMatch(db, store, l.raw);
      const pid = remembered ?? (l.productId && products.some((p) => p.id === l.productId) ? l.productId : matchProduct(products, l.name, l.raw));
      const skipped = remembered ? 0 : l.isIngredient ? 0 : 1;
      // an ingredient with no known product becomes a new product unless the owner unticks it (an empty catalog must fill up)
      ins.run(id, l.raw.slice(0, 120), l.name.slice(0, 120), pid, l.priceCents, l.packQty, l.baseUnit, skipped, l.photoUrl ?? null, 0, !skipped && !pid ? 1 : 0);
    }
    return id;
  });
}

/** A negative line right after an item (Lidl Plus «Promoção», «Desconto») is that item's discount: the item keeps the price
 *  actually paid; the discount line stays as a skipped line. */
export function foldDiscounts(lines: DraftLine[]): DraftLine[] {
  const out = lines.map((l) => ({ ...l }));
  for (let i = 1; i < out.length; i++) {
    const l = out[i];
    if (l.isFee || l.priceCents >= 0) continue;
    let j = i - 1;
    while (j >= 0 && (out[j].isFee || out[j].priceCents < 0)) j--;
    // a discount that would make the item free is left alone (never a 0 € price)
    if (j >= 0 && out[j].priceCents + l.priceCents > 0) out[j].priceCents += l.priceCents;
  }
  return out;
}

export async function draftFromUpload(db: DB, ai: AiClient, file: Buffer, mime: string, filePath: string, now: number): Promise<number> {
  const products = listProducts(db).map((p) => ({ id: p.id, name: p.name }));
  const r = await ai.receipt(file, mime, products);
  return createDraft(db, {
    source: 'upload', store: r.store, online: r.online, date: r.date, totalCents: r.totalEur !== null ? Math.round(r.totalEur * 100) : null, filePath,
    lines: r.lines.map((l) => ({ raw: l.raw, name: l.name, priceCents: Math.round(l.priceEur * 100), packQty: l.packQty, baseUnit: l.baseUnit, isIngredient: l.isIngredient, isFee: l.isFee, productId: l.productId })),
  }, now);
}

export function getReceipt(db: DB, id: number): { r: Receipt; lines: ReceiptLine[] } {
  const r = db.prepare('SELECT * FROM receipts WHERE id = ?').get(id) as Receipt | undefined;
  if (!r) throw new DomainError('not_found', 'Чек не знайдено', 404);
  return { r, lines: db.prepare('SELECT * FROM receipt_lines WHERE receipt_id = ? ORDER BY id').all(id) as ReceiptLine[] };
}

export function editDraft(db: DB, id: number, e: { store?: string; date?: string; lines?: { id: number; productId?: number | null; skipped?: boolean; addNew?: boolean }[] }): void {
  tx(db, () => {
    const { r } = getReceipt(db, id);
    if (r.status !== 'draft') throw new DomainError('applied', 'Чек уже застосовано', 409);
    if (e.store !== undefined) db.prepare('UPDATE receipts SET store = ? WHERE id = ?').run(canonicalStore(cleanText(e.store, 40, 'store')), id);
    if (e.date !== undefined) {
      if (!isValidDate(e.date)) throw new DomainError('date', 'Вкажіть дату чека', 400, 'date');
      db.prepare('UPDATE receipts SET purchased_at = ? WHERE id = ?').run(e.date, id);
    }
    for (const l of e.lines ?? []) {
      const sets: string[] = []; const args: unknown[] = [];
      if (l.productId !== undefined) { if (l.productId !== null && !getProduct(db, l.productId)) throw new DomainError('product', 'Продукт не знайдено', 400); sets.push('product_id = ?'); args.push(l.productId); }
      if (l.skipped !== undefined) {
        const fee = db.prepare('SELECT is_fee FROM receipt_lines WHERE id = ? AND receipt_id = ?').get(l.id, id) as { is_fee: number } | undefined;
        if (fee?.is_fee && !l.skipped) throw new DomainError('fee', 'Доставка і сервісний збір — окрема витрата, не інгредієнт', 400);
        sets.push('skipped = ?'); args.push(l.skipped ? 1 : 0);
      }
      if (l.addNew !== undefined) { sets.push('add_new = ?'); args.push(l.addNew ? 1 : 0); }
      if (sets.length) db.prepare(`UPDATE receipt_lines SET ${sets.join(', ')} WHERE id = ? AND receipt_id = ?`).run(...args, l.id, id);
    }
  });
}

/** The latest real purchase; a Lidl Plus catalogue price (an estimate, productPhotos.fillPlusPrice) never holds back a receipt (review 133430 H1). */
function lastPurchase(db: DB, productId: number, excludeReceipt: number): string | null {
  const r = db.prepare("SELECT MAX(purchased_at) AS d FROM price_history WHERE product_id = ? AND (receipt_id IS NULL OR receipt_id != ?) AND store NOT LIKE '% · Lidl Plus'").get(productId, excludeReceipt) as { d: string | null };
  return r.d;
}

/** Price per the product's own pack (12 eggs at 3,19 € -> 2,66 € per 10). */
export function normalisePrice(priceCents: number, linePack: number | null, lineUnit: string | null, p: Product): number {
  if (!linePack || !lineUnit || lineUnit !== p.base_unit || linePack === p.pack_qty) return priceCents;
  return Math.round((priceCents * p.pack_qty) / linePack);
}

export interface ApplyResult { updated: number; historyOnly: number; created: number }

export function applyReceipt(db: DB, id: number, now: number): ApplyResult {
  return tx(db, () => {
    const { r, lines } = getReceipt(db, id);
    if (r.status !== 'draft') throw new DomainError('applied', 'Чек уже застосовано', 409);
    if (!r.purchased_at) throw new DomainError('date', 'Вкажіть дату чека', 400, 'date');
    const store = ensureStore(db, r.store || 'Інше', !!(r as Receipt & { online?: number }).online, now);
    if (store !== r.store) db.prepare('UPDATE receipts SET store = ? WHERE id = ?').run(store, id);
    const remember = db.prepare('INSERT INTO product_names(product_id, store, pt_name, last_seen) VALUES (?,?,?,?) ON CONFLICT(product_id, store, pt_name) DO UPDATE SET last_seen = MAX(COALESCE(last_seen, \'\'), excluded.last_seen)');
    const res: ApplyResult = { updated: 0, historyOnly: 0, created: 0 };
    const createdHere = new Set<string>(); // the same unknown item on two lines makes one product
    for (const l of lines) {
      if (l.skipped || (l as ReceiptLine & { is_fee?: number }).is_fee) continue;
      if (l.product_id) {
        const p = getProduct(db, l.product_id)!;
        const price = normalisePrice(l.price_cents, l.pack_qty, l.base_unit, p);
        const last = lastPurchase(db, p.id, id);
        db.prepare('INSERT INTO price_history(product_id, price_cents, pack_qty, store, purchased_at, receipt_id, created_at, pt_name) VALUES (?,?,?,?,?,?,?,?)')
          .run(p.id, price, p.pack_qty, store, r.purchased_at, id, now, l.raw);
        remember.run(p.id, store, l.raw.trim(), r.purchased_at);
        const aliases = new Set(JSON.parse(p.aliases) as string[]); aliases.add(l.raw);
        db.prepare("UPDATE products SET aliases = ?, photo_url = CASE WHEN photo_off = 0 AND (photo_url IS NULL OR trim(photo_url) = '') THEN COALESCE(?, photo_url) ELSE photo_url END WHERE id = ?").run(JSON.stringify([...aliases].slice(-20)), l.photo_url, p.id);
        if (last === null || r.purchased_at > last) {
          db.prepare('UPDATE products SET price_cents = ?, price_date = ?, store = ? WHERE id = ?').run(price, r.purchased_at, store, p.id);
          res.updated++;
        } else res.historyOnly++;
      } else if (l.add_new && l.price_cents > 0) { // a discount or a free line never becomes a product
        const key = (l.name || l.raw).trim().toLowerCase();
        if (createdHere.has(key)) { res.historyOnly++; continue; }
        createdHere.add(key);
        const pid = createProduct(db, { name: l.name || l.raw, base_unit: (l.base_unit as 'g' | 'ml' | 'pcs') ?? 'pcs', pack_qty: l.pack_qty && l.pack_qty > 0 ? l.pack_qty : 1, store, price_cents: l.price_cents, price_date: r.purchased_at, photo_url: l.photo_url }, now);
        db.prepare('UPDATE price_history SET receipt_id = ?, pt_name = ? WHERE product_id = ?').run(id, l.raw, pid);
        remember.run(pid, store, l.raw.trim(), r.purchased_at);
        // no unit on the line: «1 шт» is only a guess, the recipe offers grams first for it
        db.prepare('UPDATE products SET aliases = ?, unit_guessed = ? WHERE id = ?').run(JSON.stringify([l.raw]), l.base_unit ? 0 : 1, pid);
        res.created++;
      }
    }
    db.prepare("UPDATE receipts SET status = 'applied', applied_at = ? WHERE id = ?").run(now, id);
    return res;
  });
}

export function priceHistory(db: DB, productId: number) {
  return db.prepare('SELECT * FROM price_history WHERE product_id = ? ORDER BY purchased_at DESC, id DESC LIMIT 50').all(productId) as
    { price_cents: number; pack_qty: number; store: string; purchased_at: string; pt_name: string | null }[];
}

/** "Давно не оновлювались" (A57): older than staleDays; exactly staleDays is still fresh. */
export function isStale(priceDate: string | null, today: string, staleDays: number): boolean {
  return !priceDate || daysBetween(priceDate, today) > staleDays;
}

/** Delivery and service fees of online orders: a separate expense, per month (A116). */
export function feesInMonth(db: DB, ym: string): number {
  return (db.prepare("SELECT COALESCE(SUM(fees_cents), 0) AS n FROM receipts WHERE status = 'applied' AND substr(purchased_at, 1, 7) = ?").get(ym) as { n: number }).n;
}
