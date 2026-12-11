// ChatGPT export import (A60): extracts recipes per 1 kg; never overwrites a manually edited recipe.
import type { DB } from '../db/index.ts';
import type { AiClient } from '../ai/client.ts';
import { listCakes, listProducts, createProduct, saveRecipe, getRecipeRow, DomainError } from './catalog.ts';
import { matchProduct } from './receipts.ts';

export const MAX_IMPORT_BYTES = 30 * 1024 * 1024;

interface Conv { title?: string; mapping?: Record<string, { message?: { author?: { role?: string }; content?: { parts?: unknown[] } } | null }> }

export function conversationsFrom(buf: Buffer): { title: string; text: string }[] {
  if (buf.length > MAX_IMPORT_BYTES) throw new DomainError('too_large', 'Файл більший за 30 МБ', 413);
  let data: unknown;
  try { data = JSON.parse(buf.toString('utf8')); } catch { throw new DomainError('bad_json', 'Це не conversations.json з експорту ChatGPT', 400); }
  if (!Array.isArray(data)) throw new DomainError('bad_json', 'Це не conversations.json з експорту ChatGPT', 400);
  return (data as Conv[]).map((c) => ({
    title: String(c.title ?? '').slice(0, 200),
    text: Object.values(c.mapping ?? {}).map((n) => (n.message?.content?.parts ?? []).filter((p) => typeof p === 'string').join('\n')).filter(Boolean).join('\n').slice(0, 40000),
  }));
}

const HINT = /рецепт|склад|інгредієнт|ингредиент|калькуляц|собівартіст|себестоим|на 1 ?кг|торт|bolo|cake/i;

export async function importChatgpt(db: DB, ai: AiClient, buf: Buffer, now: number): Promise<{ imported: number; keptManual: string[]; unmatched: string[]; scanned: number }> {
  const convs = conversationsFrom(buf);
  const cakes = listCakes(db, { includeArchived: true });
  const catalog = cakes.map((c) => ({ id: c.id, name: c.name, name_pt: c.name_pt }));
  const candidates = convs.filter((c) => HINT.test(c.title) || HINT.test(c.text.slice(0, 5000)) || cakes.some((k) => c.title.toLowerCase().includes(k.name.toLowerCase()))).slice(0, 80);
  const res = { imported: 0, keptManual: [] as string[], unmatched: [] as string[], scanned: candidates.length };
  for (const c of candidates) {
    const out = await ai.recipes(c.title, c.text, catalog);
    for (const r of out.recipes) {
      const cake = cakes.find((k) => k.id === r.cakeId) ?? cakes.find((k) => k.name.toLowerCase() === r.cakeName.toLowerCase());
      if (!cake) { res.unmatched.push(r.cakeName); continue; }
      const existing = getRecipeRow(db, cake.id);
      if (existing?.manual) { res.keptManual.push(cake.name); continue; }
      const products = listProducts(db);
      const items = r.ingredients.filter((i) => i.qtyPerKg > 0).map((i) => {
        let pid = matchProduct(products, i.name);
        if (!pid) {
          pid = createProduct(db, { name: i.name.slice(0, 80), base_unit: i.unit, pack_qty: i.unit === 'pcs' ? 10 : 1000, store: 'Lidl', price_cents: null }, now);
          products.push({ id: pid, name: i.name, base_unit: i.unit, pack_qty: 1, store: 'Lidl', price_cents: null, price_date: null, photo_url: null, group_name: 'Інше', not_bought: 0, aliases: '[]', photo_source: null, photo_off: 0, lidl_url: null, lidl_title: null, lidl_candidates: '[]', lidl_checked_at: null });
        }
        return { productId: pid, rawName: i.name, qty: i.qtyPerKg };
      });
      saveRecipe(db, cake.id, { summary: r.summary.slice(0, 300), bakeMinPerUnit: r.bakeMinPerKg, assemblyMinPerUnit: r.assemblyMinPerKg ?? 0, steps: r.steps.slice(0, 30), items, source: `ChatGPT: «${c.title}»` }, { manual: false }, now);
      res.imported++;
    }
  }
  return res;
}

/** "Бракує складу": cakes without a recipe, without bake time, or with products lacking a price. */
export function missingRecipes(db: DB): { id: number; name: string; reason: string }[] {
  return (db.prepare(`SELECT c.id, c.name,
      CASE WHEN r.cake_id IS NULL THEN 'немає рецепта'
           WHEN NOT EXISTS (SELECT 1 FROM recipe_items i WHERE i.cake_id = c.id) THEN 'немає складу'
           WHEN r.bake_min_per_unit IS NULL THEN 'немає часу випікання'
           WHEN EXISTS (SELECT 1 FROM recipe_items i LEFT JOIN products p ON p.id = i.product_id WHERE i.cake_id = c.id AND (p.id IS NULL OR p.price_cents IS NULL)) THEN 'немає ціни продукту'
           ELSE '' END AS reason
    FROM cakes c LEFT JOIN recipes r ON r.cake_id = c.id WHERE c.archived = 0 ORDER BY c.name`).all() as { id: number; name: string; reason: string }[]).filter((r) => r.reason);
}
