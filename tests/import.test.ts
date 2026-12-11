import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NOW, cakeId } from './helpers.ts';
import { importChatgpt, missingRecipes, conversationsFrom, MAX_IMPORT_BYTES } from '../src/domain/importChatgpt.ts';
import { saveRecipe, getRecipeRow, createProduct } from '../src/domain/catalog.ts';
import { FakeAi } from '../src/ai/client.ts';
import { budgetState } from '../src/ai/budget.ts';

function exportJson(convs: { title: string; parts: string[] }[]): Buffer {
  return Buffer.from(JSON.stringify(convs.map((c, i) => ({
    title: c.title,
    mapping: Object.fromEntries(c.parts.map((p, j) => [`n${i}-${j}`, { message: { author: { role: j % 2 ? 'assistant' : 'user' }, content: { parts: [p] } } }])),
  }))));
}

test('import_matches_and_missing', async () => {
  const db = freshDb(); const ai = new FakeAi(db, () => NOW);
  const buf = exportJson([
    { title: 'Рецепт Медовик на 1 кг', parts: ['Порахуй склад', 'Борошно 300 г\nМед 100 г\nЯйця 3 шт\nВершки 200 мл'] },
    { title: 'Торт Мрія', parts: ['склад', 'Цукор 100 г'] },
    { title: 'Відпустка в Алгарве', parts: ['куди поїхати?'] },
  ]);
  const r = await importChatgpt(db, ai, buf, NOW);
  assert.equal(r.imported, 1);
  assert.deepEqual(r.unmatched, ['Торт Мрія']);
  assert.equal(r.scanned, 2, 'unrelated conversations are not sent to the AI');
  const med = cakeId(db, 'medovyk-chay');
  const items = db.prepare('SELECT ri.qty, p.name, p.base_unit FROM recipe_items ri JOIN products p ON p.id = ri.product_id WHERE ri.cake_id = ? ORDER BY ri.position').all(med) as { qty: number; name: string; base_unit: string }[];
  assert.deepEqual(items.map((i) => [i.name, i.qty, i.base_unit]), [['Борошно', 300, 'g'], ['Мед', 100, 'g'], ['Яйця', 3, 'pcs'], ['Вершки', 200, 'ml']]);
  const miss = missingRecipes(db);
  assert.equal(miss.find((m) => m.id === med)?.reason, 'немає ціни продукту');
  assert.ok(miss.some((m) => m.reason === 'немає рецепта'));
  assert.ok(budgetState(db, NOW).oneOffCents >= 0);
  assert.equal(ai.calls.filter((c) => c.task === 'import').length, 2);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM ai_usage WHERE one_off = 1').get() as { n: number }).n, 2);
});

test('reimport_keeps_manual', async () => {
  const db = freshDb(); const ai = new FakeAi(db, () => NOW);
  const med = cakeId(db, 'medovyk-chay');
  const honey = createProduct(db, { name: 'Мед гірський', base_unit: 'g', pack_qty: 500, store: 'Lidl', price_cents: 599 }, NOW);
  saveRecipe(db, med, { summary: 'мій рецепт', bakeMinPerUnit: 40, assemblyMinPerUnit: 20, steps: ['a'], items: [{ productId: honey, rawName: '', qty: 120 }] }, { manual: true }, NOW);
  const r = await importChatgpt(db, ai, exportJson([{ title: 'Рецепт Медовик', parts: ['Борошно 300 г\nМед 100 г'] }]), NOW);
  assert.deepEqual(r.keptManual, ['Медовик']);
  assert.equal(r.imported, 0);
  assert.equal(getRecipeRow(db, med)!.summary, 'мій рецепт');
  const items = db.prepare('SELECT product_id, qty FROM recipe_items WHERE cake_id = ?').all(med) as { product_id: number; qty: number }[];
  assert.deepEqual(items, [{ product_id: honey, qty: 120 }]);
});

test('import_size_limit', async () => {
  const db = freshDb(); const ai = new FakeAi(db, () => NOW);
  const big = Buffer.alloc(MAX_IMPORT_BYTES + 1, 0x20);
  await assert.rejects(importChatgpt(db, ai, big, NOW), (e: { status?: number }) => e.status === 413);
  assert.equal(ai.calls.length, 0);
  // exactly 30 MB is accepted by the size check (and then parsed)
  const exact = Buffer.alloc(MAX_IMPORT_BYTES, 0x20); exact.write('[]', 0);
  assert.deepEqual(conversationsFrom(exact), []);
  assert.throws(() => conversationsFrom(Buffer.from('{"not":"export"}')), (e: { status?: number }) => e.status === 400);
});
