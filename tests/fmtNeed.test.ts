import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fmtNeed } from '../src/web/views/orders.ts';

test('small amounts keep a decimal: 0,5 г of gelatine is not shown as 1 г', () => {
  const g = (n: number) => fmtNeed(n, 'g');
  assert.deepEqual([0.05, 0.5, 0.82, 3.8, 5, 9.96, 10, 24.5, 1500].map(g), ['0,05 г', '0,5 г', '0,8 г', '3,8 г', '5 г', '10 г', '10 г', '25 г', '1,5 кг']);
  assert.equal(fmtNeed(5.1, 'ml'), '5,1 мл');
  assert.equal(fmtNeed(129, 'ml'), '129 мл');
  assert.equal(fmtNeed(1.54, 'pcs'), '1,5 шт');
});
