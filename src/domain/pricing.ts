// The one place for price, cost, oven and prepayment (A1–A5, A8).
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
  ovenMinutes?: number | null;
  /** an order quoted before the surcharge was removed keeps it (orders.oven_surcharge, migration 9) */
  ovenSurcharge?: boolean;
  recipe: Recipe | null;
  settings: Settings;
}
export interface IngredientCost { productId: number | null; name: string; need: number; baseUnit: string; costCents: number | null; store: string; photo: string | null; group: string }
export interface Quote {
  factor: number;
  baseCents: number;
  packagingCents: number;
  decorCents: number;
  ovenMinutes: number | null;
  ovenKwh: number;
  ovenCostCents: number;
  ovenClientCents: number;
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

/**
 * The oven surcharge on the client price («Духовка»): removed by the owner on 2026-12-11 («убрать»).
 * Oven electricity counts neither in the client price nor in the cost price; ovenCostCents stays only as
 * the electricity estimate for analytics. Closed orders keep their stored snapshot.
 */
export const OVEN_SURCHARGE_TO_CLIENT = false;

export function ovenSurchargeCents(ovenCostCents: number, s: Settings, enabled = OVEN_SURCHARGE_TO_CLIENT): number {
  return enabled ? Math.round(ovenCostCents * s.ovenClientMultiplier) : 0;
}

export function unitFactor(unit: 'kg' | 'piece', weightG?: number | null, qty?: number | null): number {
  return unit === 'kg' ? (weightG ?? 0) / 1000 : (qty ?? 0);
}

export function ovenKwh(minutes: number, s: Settings): number {
  return minutes > 0 ? s.ovenPreheatKwh + (minutes / 60) * s.ovenKwhPerHour : 0;
}

export function quote(i: QuoteInput): Quote {
  const s = i.settings;
  const factor = unitFactor(i.unit, i.weightG, i.qty);
  const baseCents = Math.round(factor * i.unitPriceCents);
  const missing: string[] = [];
  const bake = i.recipe?.bakeMinPerUnit ?? null;
  const ovenMinutes = i.ovenMinutes ?? (bake !== null ? bake * factor : null);
  // no «час випікання» in `missing`: the recipe form no longer has the field (owner, 2026-12-11); the oven estimate uses stored minutes when there are any
  const kwh = ovenKwh(ovenMinutes ?? 0, s);
  const ovenCostCents = Math.round(kwh * s.tariffEurPerKwh * 100);
  const ovenClientCents = ovenSurchargeCents(ovenCostCents, s, i.ovenSurcharge ?? OVEN_SURCHARGE_TO_CLIENT);
  const decorCostCents = i.decorCostCents ?? Math.round((i.decorCents * s.decorCostPct) / 100);

  const ingredients: IngredientCost[] = [];
  let ingredientsCents = 0;
  if (!i.recipe || i.recipe.lines.length === 0) missing.push('склад рецепта');
  for (const l of i.recipe?.lines ?? []) {
    const need = l.qty * factor;
    let costCents: number | null = null;
    if (l.productId !== null && l.packQty && l.packPriceCents !== null) {
      costCents = Math.round((need / l.packQty) * l.packPriceCents);
      ingredientsCents += costCents;
    } else {
      missing.push(l.name);
    }
    ingredients.push({ productId: l.productId, name: l.name, need, baseUnit: l.baseUnit, costCents, store: l.store, photo: l.photo, group: l.group });
  }
  const priceCents = baseCents + i.packagingCents + i.decorCents + ovenClientCents;
  // oven electricity is not part of the cost price (owner, 2026-12-11)
  const costCents = ingredientsCents + i.packagingCostCents + decorCostCents;
  const profitCents = priceCents - costCents;
  return {
    factor, baseCents, packagingCents: i.packagingCents, decorCents: i.decorCents,
    ovenMinutes, ovenKwh: kwh, ovenCostCents, ovenClientCents, priceCents,
    prepayCents: Math.round((priceCents * s.prepayPct) / 100), prepayPct: s.prepayPct,
    ingredients, ingredientsCents, packagingCostCents: i.packagingCostCents, decorCostCents,
    costCents, costIncomplete: missing.length > 0, missing, profitCents,
    marginPct: priceCents > 0 ? (profitCents / priceCents) * 100 : 0,
    workMinutes: (ovenMinutes ?? 0) + (i.recipe?.assemblyMinPerUnit ?? 0) * factor,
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
