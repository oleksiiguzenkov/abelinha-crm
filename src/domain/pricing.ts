// The one place for price, cost and prepayment (A1–A5, A8). No oven anywhere (owner, 2026-12-13: «Убери полностью все, что связано с духовкой»).
import type { DB } from '../db/index.ts';
import type { Settings } from './settings.ts';

export interface RecipeLine {
  productId: number | null; name: string; qty: number; baseUnit: string;
  packQty: number | null; packPriceCents: number | null; store: string; photo: string | null; group: string;
}
export interface Recipe { bakeMinPerUnit: number | null; assemblyMinPerUnit: number; lines: RecipeLine[] }

export interface QuoteInput {
  unit: 'kg' | 'piece';
  weightG?: number | null;
  qty?: number | null;
  unitPriceCents: number;
  packagingCents: number;
  packagingCostCents: number;
  decorCents: number;
  decorCostCents?: number | null;
  recipe: Recipe | null;
  /** products outside the recipe, for this order only: `qty` is the whole amount, never scaled by the weight */
  extras?: RecipeLine[];
  settings: Settings;
}
export interface IngredientCost { productId: number | null; name: string; need: number; baseUnit: string; costCents: number | null; store: string; photo: string | null; group: string; /** not from the recipe: this order only */ extra?: boolean }
export interface Quote {
  factor: number;
  baseCents: number;
  packagingCents: number;
  decorCents: number;
  priceCents: number;
  prepayCents: number;
  /** the share asked as prepayment; missing in old snapshots (then the setting) */
  prepayPct?: number;
  ingredients: IngredientCost[];
  ingredientsCents: number;
  packagingCostCents: number;
  decorCostCents: number;
  costCents: number;
  costIncomplete: boolean;
  missing: string[];
  profitCents: number;
  marginPct: number;
  workMinutes: number;
}

export function unitFactor(unit: 'kg' | 'piece', weightG?: number | null, qty?: number | null): number {
  return unit === 'kg' ? (weightG ?? 0) / 1000 : (qty ?? 0);
}

export function quote(i: QuoteInput): Quote {
  const s = i.settings;
  const factor = unitFactor(i.unit, i.weightG, i.qty);
  const baseCents = Math.round(factor * i.unitPriceCents);
  const missing: string[] = [];
  const decorCostCents = i.decorCostCents ?? Math.round((i.decorCents * s.decorCostPct) / 100);

  const ingredients: IngredientCost[] = [];
  let ingredientsCents = 0;
  if (!i.recipe || i.recipe.lines.length === 0) missing.push('склад рецепта');
  const lines = [...(i.recipe?.lines ?? []).map((l) => ({ l, need: l.qty * factor, extra: false })), ...(i.extras ?? []).map((l) => ({ l, need: l.qty, extra: true }))];
  for (const { l, need, extra } of lines) {
    let costCents: number | null = null;
    if (l.productId !== null && l.packQty && l.packPriceCents !== null) {
      costCents = Math.round((need / l.packQty) * l.packPriceCents);
      ingredientsCents += costCents;
    } else {
      missing.push(l.name);
    }
    ingredients.push({ productId: l.productId, name: l.name, need, baseUnit: l.baseUnit, costCents, store: l.store, photo: l.photo, group: l.group, ...(extra ? { extra } : {}) });
  }
  const priceCents = baseCents + i.packagingCents + i.decorCents;
  const costCents = ingredientsCents + i.packagingCostCents + decorCostCents;
  const profitCents = priceCents - costCents;
  return {
    factor, baseCents, packagingCents: i.packagingCents, decorCents: i.decorCents,
    priceCents,
    prepayCents: Math.round((priceCents * s.prepayPct) / 100), prepayPct: s.prepayPct,
    ingredients, ingredientsCents, packagingCostCents: i.packagingCostCents, decorCostCents,
    costCents, costIncomplete: missing.length > 0, missing, profitCents,
    marginPct: priceCents > 0 ? (profitCents / priceCents) * 100 : 0,
    workMinutes: (i.recipe?.assemblyMinPerUnit ?? 0) * factor,
  };
}

export function loadRecipe(db: DB, cakeId: number | null): Recipe | null {
  if (cakeId === null) return null;
  const r = db.prepare('SELECT bake_min_per_unit, assembly_min_per_unit FROM recipes WHERE cake_id = ?').get(cakeId) as
    { bake_min_per_unit: number | null; assembly_min_per_unit: number } | undefined;
  if (!r) return null;
  const lines = db.prepare(`SELECT ri.product_id, COALESCE(p.name, ri.raw_name) AS name, ri.qty, COALESCE(p.base_unit, 'g') AS base_unit,
      p.pack_qty, p.price_cents, COALESCE(p.store, '') AS store, p.photo_url, COALESCE(p.group_name, 'Інше') AS group_name
    FROM recipe_items ri LEFT JOIN products p ON p.id = ri.product_id WHERE ri.cake_id = ? ORDER BY ri.position, ri.id`).all(cakeId) as any[];
  return {
    bakeMinPerUnit: r.bake_min_per_unit,
    assemblyMinPerUnit: r.assembly_min_per_unit,
    lines: lines.map((l) => ({
      productId: l.product_id, name: l.name, qty: l.qty, baseUnit: l.base_unit, packQty: l.pack_qty,
      packPriceCents: l.price_cents, store: l.store, photo: l.photo_url, group: l.group_name,
    })),
  };
}
