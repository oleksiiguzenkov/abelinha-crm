import { test } from 'node:test';
import assert from 'node:assert/strict';
import { quote, loadRecipe, ovenSurchargeCents, OVEN_SURCHARGE_TO_CLIENT } from '../src/domain/pricing.ts';
import { getSettings, DEFAULTS } from '../src/domain/settings.ts';
import { freshDb, withNapoleonRecipe, cakeId } from './helpers.ts';
import { saveRecipe } from '../src/domain/catalog.ts';

test('price_weight_cake', () => {
  const db = freshDb(); const { cake } = withNapoleonRecipe(db);
  const q = quote({ unit: 'kg', weightG: 2000, unitPriceCents: 3500, packagingCents: 400, packagingCostCents: 140, decorCents: 2000, recipe: loadRecipe(db, cake), settings: getSettings(db) });
  assert.equal(q.baseCents, 7000);
  // no «Духовка» surcharge on the client price any more (owner, 2026-12-11)
  assert.equal(q.ovenClientCents, 0);
  assert.equal(q.priceCents, 7000 + 400 + 2000);
});

test('price_piece_item', () => {
  const db = freshDb();
  const q = quote({ unit: 'piece', qty: 12, unitPriceCents: 400, packagingCents: 0, packagingCostCents: 0, decorCents: 0, recipe: loadRecipe(db, cakeId(db, 'mini-pavlova')), settings: getSettings(db) });
  assert.equal(q.baseCents, 4800);
  assert.equal(q.priceCents, 4800);
});

test('cost_components', () => {
  const db = freshDb(); const { cake } = withNapoleonRecipe(db);
  const q = quote({ unit: 'kg', weightG: 2000, unitPriceCents: 3500, packagingCents: 400, packagingCostCents: 140, decorCents: 2000, recipe: loadRecipe(db, cake), settings: getSettings(db) });
  // butter 600 g of 250 g @ 2,49 = 5,98; cream 600 ml of 200 ml @ 1,19 = 3,57; eggs 10 of 10 @ 2,74
  assert.deepEqual(q.ingredients.map((i) => i.costCents), [598, 357, 274]);
  assert.equal(q.decorCostCents, 600); // 30% of 20 €
  assert.equal(q.ovenCostCents, 35); // electricity estimate (analytics only)
  assert.equal(q.costCents, 598 + 357 + 274 + 140 + 600, 'no oven electricity in cost');
  assert.equal(q.costIncomplete, false);
  assert.equal(q.profitCents, 9400 - q.costCents);
  const edited = quote({ unit: 'kg', weightG: 2000, unitPriceCents: 3500, packagingCents: 400, packagingCostCents: 140, decorCents: 2000, decorCostCents: 250, recipe: loadRecipe(db, cake), settings: getSettings(db) });
  assert.equal(edited.decorCostCents, 250);
});

test('cost_incomplete_when_price_missing', () => {
  const db = freshDb(); const { cake, butter } = withNapoleonRecipe(db);
  db.prepare('UPDATE products SET price_cents = NULL WHERE id = ?').run(butter);
  const q = quote({ unit: 'kg', weightG: 1000, unitPriceCents: 3500, packagingCents: 0, packagingCostCents: 0, decorCents: 0, recipe: loadRecipe(db, cake), settings: getSettings(db) });
  assert.equal(q.costIncomplete, true);
  assert.ok(q.missing.includes('Масло 82%'));
  assert.equal(q.ingredients[0].costCents, null);
  assert.equal(q.ingredientsCents, Math.round(300 / 200 * 119) + Math.round(5 / 10 * 274));
  const none = quote({ unit: 'kg', weightG: 1000, unitPriceCents: 3500, packagingCents: 0, packagingCostCents: 0, decorCents: 0, recipe: loadRecipe(db, cakeId(db, 'kyivskiy')), settings: getSettings(db) });
  assert.equal(none.costIncomplete, true);
});

test('oven_linear_in_weight', () => {
  const db = freshDb(); const c = cakeId(db, 'medovyk-chay');
  saveRecipe(db, c, { summary: '', bakeMinPerUnit: 60, assemblyMinPerUnit: 0, steps: [], items: [] }, { manual: true });
  const s = getSettings(db);
  const q1 = quote({ unit: 'kg', weightG: 1000, unitPriceCents: 3300, packagingCents: 0, packagingCostCents: 0, decorCents: 0, recipe: loadRecipe(db, c), settings: s });
  const q2 = quote({ unit: 'kg', weightG: 2000, unitPriceCents: 3300, packagingCents: 0, packagingCostCents: 0, decorCents: 0, recipe: loadRecipe(db, c), settings: s });
  assert.equal(q1.ovenMinutes, 60); assert.equal(q2.ovenMinutes, 120);
  assert.equal(q1.ovenCostCents, Math.round((0.3 + 1 * 0.9) * 0.207 * 100));
  assert.equal(q2.ovenCostCents, Math.round((0.3 + 2 * 0.9) * 0.207 * 100));
});

test('oven_override', () => {
  const db = freshDb(); const { cake } = withNapoleonRecipe(db);
  const q = quote({ unit: 'kg', weightG: 2000, unitPriceCents: 3500, packagingCents: 0, packagingCostCents: 0, decorCents: 0, ovenMinutes: 30, recipe: loadRecipe(db, cake), settings: getSettings(db) });
  assert.equal(q.ovenMinutes, 30);
  assert.equal(q.ovenCostCents, Math.round((0.3 + 0.5 * 0.9) * 0.207 * 100));
});

test('prepayment_half', () => {
  const q = quote({ unit: 'kg', weightG: 1500, unitPriceCents: 3300, packagingCents: 200, packagingCostCents: 0, decorCents: 0, ovenMinutes: 0, recipe: null, settings: DEFAULTS });
  assert.equal(q.priceCents, 5150);
  assert.equal(q.prepayCents, 2575);
  const odd = quote({ unit: 'kg', weightG: 1000, unitPriceCents: 3301, packagingCents: 0, packagingCostCents: 0, decorCents: 0, ovenMinutes: 0, recipe: null, settings: DEFAULTS });
  assert.equal(odd.prepayCents, 1651); // 16,505 rounds half up
});

test('oven_surcharge_switch', () => {
  const s = getSettings(freshDb());
  assert.equal(OVEN_SURCHARGE_TO_CLIENT, false);
  assert.equal(ovenSurchargeCents(35, s), 0);
  assert.equal(ovenSurchargeCents(35, { ...s, ovenClientMultiplier: 2 }, true), 70, 'switching it back on restores the surcharge');
});

test('packaging_price_passes_to_cost', () => {
  const db = freshDb(); const { cake } = withNapoleonRecipe(db);
  const args = { unit: 'kg' as const, weightG: 1000, unitPriceCents: 3500, decorCents: 0, recipe: loadRecipe(db, cake), settings: getSettings(db) };
  const none = quote({ ...args, packagingCents: 0, packagingCostCents: 0 });
  const box = quote({ ...args, packagingCents: 450, packagingCostCents: 450 });
  assert.equal(box.priceCents - none.priceCents, 450);
  assert.equal(box.costCents - none.costCents, 450);
  assert.equal(box.packagingCents, 450);
});
