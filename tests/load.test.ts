import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOrder, updateOrder } from '../src/domain/orders.ts';
import { weekLoad } from '../src/domain/load.ts';
import { freshDb, cakeId, NOW, TODAY } from './helpers.ts';

const ctx = { now: NOW, today: TODAY };

test('load_norm_boundary', () => {
  const db = freshDb(); const c = cakeId(db, 'medovyk-chay');
  // week of 2026-12-14 (Mon) .. 2026-12-20 (Sun)
  createOrder(db, { cakeId: c, weightG: 6000, dueDate: '2026-12-14', dueTime: '10:00' }, ctx);
  createOrder(db, { cakeId: c, weightG: 5800, dueDate: '2026-12-15', dueTime: '10:00' }, ctx);
  const r1 = createOrder(db, { cakeId: c, weightG: 200, dueDate: '2026-12-20', dueTime: '10:00' }, ctx);
  assert.equal(weekLoad(db, '2026-12-16').grams, 12000);
  assert.equal(r1.loadWarning, null); // exactly 12,000 kg: no warning
  // 12,001 kg is over the norm (an order is at least 200 g now, so +1 g is an edit)
  updateOrder(db, r1.id, { weightG: 201 }, 1, ctx);
  assert.deepEqual([weekLoad(db, '2026-12-16').grams, weekLoad(db, '2026-12-16').over], [12001, true]);
  const r2 = createOrder(db, { cakeId: c, weightG: 200, dueDate: '2026-12-17', dueTime: '10:00' }, ctx);
  assert.match(r2.loadWarning!, /Тиждень/); // above the norm warns but the order exists
  assert.ok(r2.id);
  // the next Monday is another week
  assert.equal(weekLoad(db, '2026-12-21').grams, 0);
});
