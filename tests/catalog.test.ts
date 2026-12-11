import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listCakes, setCakeArchived, deleteCake, getCake, cakePhoto, PLACEHOLDER_PHOTO, saveRecipe, getRecipeRow } from '../src/domain/catalog.ts';
import { createOrder, getOrder, orderQuote, closeOrder } from '../src/domain/orders.ts';
import { freshDb, cakeId, NOW, TODAY, withNapoleonRecipe } from './helpers.ts';
import { DomainError } from '../src/domain/catalog.ts';

const ctx = { now: NOW, today: TODAY };

test('seed_catalogue', () => {
  const db = freshDb();
  const all = listCakes(db, { includeArchived: true });
  assert.equal(all.length, 28);
  assert.equal(all.filter((c) => c.unit === 'kg').length, 25);
  assert.ok(all.find((c) => c.slug === 'macarons'));
  assert.ok(all.find((c) => c.slug === 'zefir'));
  const nap = getCake(db, cakeId(db, 'napoleao-classico'))!;
  assert.equal(nap.price_cents, 3500);
  assert.match(nap.photo_url!, /^https:\/\/abelinhafeliz\.pt\/images\/products\/bolos\/napoleao-classico-02\.webp$/);
  assert.equal(cakePhoto(null), PLACEHOLDER_PHOTO);
});

test('archived_cake_not_offered', () => {
  const db = freshDb(); const c = cakeId(db, 'kyivskiy');
  const { id } = createOrder(db, { cakeId: c, weightG: 1000, dueDate: '2026-12-20', dueTime: '12:00', clientName: 'Ana' }, ctx);
  setCakeArchived(db, c, true);
  db.prepare('UPDATE cakes SET price_cents = 4000 WHERE id = ?').run(c);
  assert.ok(!listCakes(db).some((x) => x.id === c));
  assert.throws(() => createOrder(db, { cakeId: c, weightG: 1000, dueDate: '2026-12-20', dueTime: '12:00' }, ctx), (e: DomainError) => e.code === 'cake_archived');
  assert.equal(getOrder(db, id)!.unit_price_cents, 3500);
});

test('delete_cake_rules', () => {
  const db = freshDb(); const used = cakeId(db, 'kyivskiy'); const free = cakeId(db, 'trufelny');
  createOrder(db, { cakeId: used, weightG: 1000, dueDate: '2026-12-20', dueTime: '12:00' }, ctx);
  assert.throws(() => deleteCake(db, used), (e: DomainError) => e.code === 'cake_has_orders');
  saveRecipe(db, free, { summary: '', bakeMinPerUnit: 40, assemblyMinPerUnit: 0, steps: [], items: [] }, { manual: true });
  deleteCake(db, free);
  assert.equal(getCake(db, free), undefined);
  assert.equal(getRecipeRow(db, free), undefined);
});

test('recipe_edit_scope', () => {
  const db = freshDb(); const { cake, butter } = withNapoleonRecipe(db);
  const open = createOrder(db, { cakeId: cake, weightG: 1000, dueDate: '2026-12-20', dueTime: '12:00' }, ctx).id;
  const closed = createOrder(db, { cakeId: cake, weightG: 1000, dueDate: '2026-12-20', dueTime: '12:00' }, ctx).id;
  closeOrder(db, closed, { realWeightG: 1000, method: 'cash' }, 1, ctx);
  const beforeOpen = orderQuote(db, getOrder(db, open)!).costCents;
  const beforeClosed = orderQuote(db, getOrder(db, closed)!).costCents;
  saveRecipe(db, cake, { summary: '', bakeMinPerUnit: 46.6667, assemblyMinPerUnit: 30, steps: [], items: [{ productId: butter, rawName: '', qty: 600 }] }, { manual: true });
  assert.notEqual(orderQuote(db, getOrder(db, open)!).costCents, beforeOpen);
  assert.equal(orderQuote(db, getOrder(db, closed)!).costCents, beforeClosed);
});
