// Cakes, recipes and products (A10, A11, A55, A58, A59, A61).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DB } from '../db/index.ts';
import { storeFor } from './stores.ts';
import type { Video } from './videos.ts';

export class DomainError extends Error {
  constructor(public code: string, message: string, public status = 409, public field?: string) { super(message); this.name = 'DomainError'; }
}

export interface Cake { id: number; slug: string; name: string; name_pt: string; description: string; photo_url: string | null; unit: 'kg' | 'piece'; price_cents: number; archived: number; site_url: string | null }

export const PLACEHOLDER_PHOTO = '/static/cake-placeholder.svg';
export function cakePhoto(url: string | null | undefined): string { return url || PLACEHOLDER_PHOTO; }

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function seedCatalog(db: DB, now = Date.now()): number {
  const n = (db.prepare('SELECT COUNT(*) AS n FROM cakes').get() as { n: number }).n;
  if (n > 0) return 0;
  const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'seed', 'catalog.json'), 'utf8')) as
    { photoBase: string; cakes: { slug: string; name: string; name_pt: string; unit: 'kg' | 'piece'; price: number; photo: string | null }[] };
  const ins = db.prepare(`INSERT INTO cakes(slug, name, name_pt, photo_url, unit, price_cents, site_url, created_at) VALUES (?,?,?,?,?,?,?,?)`);
  db.transaction(() => {
    for (const c of data.cakes) {
      ins.run(c.slug, c.name, c.name_pt, c.photo ? data.photoBase + c.photo : null, c.unit, Math.round(c.price * 100),
        `https://abelinhafeliz.pt/bolos/${c.slug}`, now);
    }
  })();
  return data.cakes.length;
}

export function listCakes(db: DB, opts: { includeArchived?: boolean } = {}): Cake[] {
  return db.prepare(`SELECT * FROM cakes ${opts.includeArchived ? '' : 'WHERE archived = 0'} ORDER BY name COLLATE NOCASE`).all() as Cake[];
}
export function getCake(db: DB, id: number): Cake | undefined {
  return db.prepare('SELECT * FROM cakes WHERE id = ?').get(id) as Cake | undefined;
}

export function saveCake(db: DB, c: { id?: number; name: string; name_pt?: string; unit: 'kg' | 'piece'; price_cents: number; photo_url?: string | null; description?: string }, now = Date.now()): number {
  if (c.id) {
    const r = db.prepare('UPDATE cakes SET name=?, name_pt=?, unit=?, price_cents=?, photo_url=COALESCE(?, photo_url), description=? WHERE id=?')
      .run(c.name, c.name_pt ?? '', c.unit, c.price_cents, c.photo_url ?? null, c.description ?? '', c.id);
    if (!r.changes) throw new DomainError('not_found', 'Торт не знайдено', 404);
    return c.id;
  }
  const slug = c.name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') + '-' + now.toString(36);
  return Number(db.prepare('INSERT INTO cakes(slug, name, name_pt, unit, price_cents, photo_url, description, created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(slug, c.name, c.name_pt ?? '', c.unit, c.price_cents, c.photo_url ?? null, c.description ?? '', now).lastInsertRowid);
}

export function setCakeArchived(db: DB, id: number, archived: boolean): void {
  db.prepare('UPDATE cakes SET archived = ? WHERE id = ?').run(archived ? 1 : 0, id);
}

export function deleteCake(db: DB, id: number): void {
  db.transaction(() => {
    const used = (db.prepare('SELECT COUNT(*) AS n FROM orders WHERE cake_id = ?').get(id) as { n: number }).n;
    if (used > 0) throw new DomainError('cake_has_orders', 'Торт є в замовленнях — його можна лише архівувати');
    db.prepare('DELETE FROM recipes WHERE cake_id = ?').run(id);
    db.prepare('DELETE FROM cakes WHERE id = ?').run(id);
  })();
}

// ---- recipes
export interface RecipeInput {
  /** bake / assembly minutes: no longer on the form (owner, 2026-12-11); undefined keeps the stored values */
  summary: string; bakeMinPerUnit?: number | null; assemblyMinPerUnit?: number; steps: string[];
  items: { productId: number | null; rawName: string; qty: number }[]; source?: string;
  /** undefined keeps the stored videos (a form opened before videos existed) */
  videos?: Video[];
}
export function saveRecipe(db: DB, cakeId: number, r: RecipeInput, opts: { manual: boolean }, now = Date.now()): void {
  if (!getCake(db, cakeId)) throw new DomainError('not_found', 'Торт не знайдено', 404);
  db.transaction(() => {
    const cur = getRecipeRow(db, cakeId);
    const bake = r.bakeMinPerUnit === undefined ? (cur?.bake_min_per_unit ?? null) : r.bakeMinPerUnit;
    const asm = r.assemblyMinPerUnit === undefined ? (cur?.assembly_min_per_unit ?? 0) : r.assemblyMinPerUnit;
    db.prepare(`INSERT INTO recipes(cake_id, summary, bake_min_per_unit, assembly_min_per_unit, steps, source, manual, updated_at)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(cake_id) DO UPDATE SET summary=excluded.summary, bake_min_per_unit=excluded.bake_min_per_unit,
      assembly_min_per_unit=excluded.assembly_min_per_unit, steps=excluded.steps, source=COALESCE(NULLIF(excluded.source,''), recipes.source),
      manual=MAX(recipes.manual, excluded.manual), updated_at=excluded.updated_at`)
      .run(cakeId, r.summary, bake, asm, JSON.stringify(r.steps), r.source ?? '', opts.manual ? 1 : 0, now);
    db.prepare('DELETE FROM recipe_items WHERE cake_id = ?').run(cakeId);
    const ins = db.prepare('INSERT INTO recipe_items(cake_id, product_id, raw_name, qty, manual, position) VALUES (?,?,?,?,?,?)');
    r.items.forEach((it, i) => ins.run(cakeId, it.productId, it.rawName, it.qty, opts.manual ? 1 : 0, i));
    if (r.videos) {
      db.prepare('DELETE FROM recipe_videos WHERE cake_id = ?').run(cakeId);
      const vid = db.prepare('INSERT INTO recipe_videos(cake_id, position, video_id, start_s, is_short) VALUES (?,?,?,?,?)');
      r.videos.forEach((v, i) => vid.run(cakeId, i, v.id, v.start, v.short ? 1 : 0));
    }
  })();
}
export function getRecipeRow(db: DB, cakeId: number) {
  return db.prepare('SELECT * FROM recipes WHERE cake_id = ?').get(cakeId) as
    { cake_id: number; summary: string; bake_min_per_unit: number | null; assembly_min_per_unit: number; steps: string; source: string; manual: number } | undefined;
}

/** «Немає рецепта»: cakes without a recipe, without ingredients, or with products lacking a price. */
export function missingRecipes(db: DB): { id: number; name: string; reason: string }[] {
  return (db.prepare(`SELECT c.id, c.name,
      CASE WHEN r.cake_id IS NULL THEN 'немає рецепта'
           WHEN NOT EXISTS (SELECT 1 FROM recipe_items i WHERE i.cake_id = c.id) THEN 'немає складу'
           WHEN EXISTS (SELECT 1 FROM recipe_items i LEFT JOIN products p ON p.id = i.product_id WHERE i.cake_id = c.id AND (p.id IS NULL OR p.price_cents IS NULL)) THEN 'немає ціни продукту'
           ELSE '' END AS reason
    FROM cakes c LEFT JOIN recipes r ON r.cake_id = c.id WHERE c.archived = 0 ORDER BY c.name`).all() as { id: number; name: string; reason: string }[]).filter((r) => r.reason);
}

// ---- products
export interface Product { id: number; name: string; base_unit: 'g' | 'ml' | 'pcs'; pack_qty: number; store: string; price_cents: number | null; price_date: string | null; photo_url: string | null; group_name: string; not_bought: number; aliases: string;
  photo_source: 'lidl' | 'own' | 'lidlplus' | null; photo_off: number; lidl_url: string | null; lidl_title: string | null; lidl_candidates: string; lidl_checked_at: number | null; lidl_plus_id?: string | null; plus_checked_at?: number | null; unit_guessed?: number; home_qty?: number | null }
export function getProduct(db: DB, id: number): Product | undefined { return db.prepare('SELECT * FROM products WHERE id = ?').get(id) as Product | undefined; }
export function listProducts(db: DB): Product[] { return db.prepare('SELECT * FROM products ORDER BY name COLLATE NOCASE').all() as Product[]; }

export interface ProductCake { id: number; name: string; photo_url: string | null; unit: 'kg' | 'piece'; archived: number; qty: number }
/** The cakes whose recipe has the product, by product id (owner 2026-12-17); a product on two lines of one recipe is one row with the sum. Archived cakes come last. */
export function cakesByProduct(db: DB, productId?: number): Map<number, ProductCake[]> {
  const rows = db.prepare(`SELECT i.product_id, c.id, c.name, c.photo_url, c.unit, c.archived, SUM(i.qty) AS qty FROM recipe_items i JOIN cakes c ON c.id = i.cake_id
    WHERE i.product_id IS NOT NULL AND (@id IS NULL OR i.product_id = @id) GROUP BY i.product_id, c.id`).all({ id: productId ?? null }) as (ProductCake & { product_id: number })[];
  rows.sort((a, b) => a.archived - b.archived || a.name.localeCompare(b.name, 'uk'));
  const out = new Map<number, ProductCake[]>();
  for (const { product_id, ...c } of rows) out.set(product_id, [...(out.get(product_id) ?? []), c]);
  return out;
}

/** The shopping list groups by the shop and «Відправити в Lidl Plus» sends only the «Lidl» group, so a name is stored in one spelling only. */
export { canonicalStore } from './stores.ts';

export function createProduct(db: DB, p: { name: string; base_unit: 'g' | 'ml' | 'pcs'; pack_qty: number; store: string; price_cents: number | null; price_date?: string | null; photo_url?: string | null; group_name?: string }, now = Date.now()): number {
  const store = storeFor(db, p.store);
  return db.transaction(() => {
    const id = Number(db.prepare('INSERT INTO products(name, base_unit, pack_qty, store, price_cents, price_date, photo_url, group_name, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(p.name, p.base_unit, p.pack_qty, store, p.price_cents, p.price_date ?? null, p.photo_url ?? null, p.group_name ?? 'Інше', now).lastInsertRowid);
    if (p.price_cents !== null && p.price_date) {
      db.prepare('INSERT INTO price_history(product_id, price_cents, pack_qty, store, purchased_at, created_at) VALUES (?,?,?,?,?,?)')
        .run(id, p.price_cents, p.pack_qty, store, p.price_date, now);
    }
    return id;
  })();
}

/** Manual edit of price / pack / store: recorded in the history as a manual entry dated today. */
export function updateProduct(db: DB, id: number, p: { name?: string; base_unit?: 'g' | 'ml' | 'pcs'; pack_qty?: number; store?: string; price_cents?: number | null; group_name?: string; not_bought?: boolean }, today: string, now = Date.now()): void {
  const cur = getProduct(db, id);
  if (!cur) throw new DomainError('not_found', 'Продукт не знайдено', 404);
  const store = storeFor(db, p.store ?? cur.store);
  db.transaction(() => {
    const priceChanged = p.price_cents !== undefined && p.price_cents !== cur.price_cents;
    const packChanged = p.pack_qty !== undefined && p.pack_qty !== cur.pack_qty;
    // a unit set by the owner is no longer a guess (the recipe offers grams first only for guessed «1 шт» products)
    // a new unit: the amount at home was in the old one (3 шт is not 3 г), so it is cleared (review F4)
    const unitChanged = p.base_unit !== undefined && p.base_unit !== cur.base_unit;
    // 3 шт added to an order must not become 3 г (1 г = 1 мл stays the same amount)
    if (unitChanged && (p.base_unit === 'pcs' || cur.base_unit === 'pcs')) {
      const o = db.prepare("SELECT o.id FROM order_items i JOIN orders o ON o.id = i.order_id WHERE i.product_id = ? AND o.status NOT IN ('closed','cancelled') LIMIT 1").get(id) as { id: number } | undefined;
      if (o) throw new DomainError('unit_in_order', `«${cur.name}» додано до замовлення № ${o.id} не за рецептом — спершу приберіть його там, потім змініть одиницю`, 409, 'unit');
    }
    db.prepare(`UPDATE products SET name=?, base_unit=?, unit_guessed=?, pack_qty=?, store=?, price_cents=?, group_name=?, not_bought=?, price_date=?, home_qty=? WHERE id=?`).run(
      p.name ?? cur.name, p.base_unit ?? cur.base_unit, p.base_unit !== undefined ? 0 : cur.unit_guessed ?? 0, p.pack_qty ?? cur.pack_qty, store, p.price_cents === undefined ? cur.price_cents : p.price_cents,
      p.group_name ?? cur.group_name, p.not_bought === undefined ? cur.not_bought : p.not_bought ? 1 : 0,
      priceChanged || packChanged ? today : cur.price_date, unitChanged ? null : cur.home_qty ?? null, id);
    if ((priceChanged || packChanged) && (p.price_cents ?? cur.price_cents) !== null) {
      db.prepare('INSERT INTO price_history(product_id, price_cents, pack_qty, store, purchased_at, created_at) VALUES (?,?,?,?,?,?)')
        .run(id, p.price_cents ?? cur.price_cents, p.pack_qty ?? cur.pack_qty, `${store} · вручну`, today, now);
    }
  })();
}

export function deleteProduct(db: DB, id: number): void {
  db.transaction(() => {
    const used = (db.prepare('SELECT COUNT(*) AS n FROM recipe_items WHERE product_id = ?').get(id) as { n: number }).n;
    if (used > 0) throw new DomainError('product_in_use', 'Продукт є в рецептах — позначте його «не купується»');
    if (db.prepare("SELECT 1 FROM order_items i JOIN orders o ON o.id = i.order_id WHERE i.product_id = ? AND o.status NOT IN ('closed','cancelled') LIMIT 1").get(id)) throw new DomainError('product_in_use', 'Продукт додано до активного замовлення — спершу приберіть його там');
    db.prepare('UPDATE receipt_lines SET product_id = NULL WHERE product_id = ?').run(id);
    db.prepare('DELETE FROM products WHERE id = ?').run(id);
  })();
}
