import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOrder } from '../src/domain/orders.ts';
import { weekLoad } from '../src/domain/load.ts';
import { freshDb, cakeId, NOW, TODAY } from './helpers.ts';

const ctx = { now: NOW, today: TODAY };

test('load_norm_boundary', () => {
  const db = freshDb(); const c = cakeId(db, 'medovyk-chay');
  // week of 2026-12-14 (Mon) .. 2026-12-20 (Sun)
  createOrder(db, { cakeId: c, weightG: 6000, dueDate: '2026-12-14', dueTime: '10:00' }, ctx);
  const r1 = createOrder(db, { cakeId: c, weightG: 6000, dueDate: '2026-12-20', dueTime: '10:00' }, ctx);
  assert.equal(weekLoad(db, '2026-12-16').grams, 12000);
  assert.equal(r1.loadWarning, null); // exactly 12,000 kg: no warning
  const r2 = createOrder(db, { cakeId: c, weightG: 1, dueDate: '2026-12-17', dueTime: '10:00' }, ctx);
  assert.match(r2.loadWarning!, /Тиждень/); // 12,001 kg warns but the order exists
  assert.ok(r2.id);
  // the next Monday is another week
  assert.equal(weekLoad(db, '2026-12-21').grams, 0);
});
