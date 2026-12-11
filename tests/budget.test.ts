import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NOW } from './helpers.ts';
import { recordUsage, budgetState, costMicroEur } from '../src/ai/budget.ts';
import { saveSettings } from '../src/domain/settings.ts';
import { eur } from '../src/lib/money.ts';

const notes = (db: ReturnType<typeof freshDb>, k: string) => (db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE dedupe LIKE ?").get(`${k}%`) as { n: number }).n;

test('budget_thresholds', () => {
  const db = freshDb();
  saveSettings(db, { aiBudgetEur: 15 });
  const use = (micro: number) => recordUsage(db, { task: 'proposal', model: 'claude-haiku-5-5', inputTokens: 1, outputTokens: 1, costMicroEur: micro }, NOW);
  use(11_998_500); // 79,99 %
  assert.equal(budgetState(db, NOW).level, 'ok');
  assert.equal(notes(db, 'budget'), 0);
  use(1_500); // exactly 80,00 %
  assert.equal(budgetState(db, NOW).level, 'warn80');
  assert.equal(notes(db, 'budget80'), 1);
  use(1_000_000);
  assert.equal(notes(db, 'budget80'), 1, 'one warning per month');
  assert.equal(notes(db, 'budget100'), 0);
  use(1_999_999); // 14,999999 €
  assert.equal(budgetState(db, NOW).level, 'warn80');
  use(1); // exactly 100 %
  assert.equal(budgetState(db, NOW).level, 'over100');
  assert.equal(notes(db, 'budget100'), 1);
  use(1_000_000); // calls continue above the budget
  const s = budgetState(db, NOW);
  assert.equal(s.overCents, 100);
  assert.equal(`перевищено на ${eur(s.overCents)}`, 'перевищено на 1,00 €');
  assert.equal(notes(db, 'budget100'), 1);
  assert.equal(notes(db, 'budget'), 2);
  // per-call cost from the price table: haiku 1M in + 1M out = 0.6 USD
  assert.equal(costMicroEur('claude-haiku-5-5', 1e6, 1e6), Math.round(0.6 * 0.86 * 1e6));
  // next month starts again
  const next = NOW + 31 * 86400_000;
  assert.equal(budgetState(db, next).level, 'ok');
});

test('one_off_separate', () => {
  const db = freshDb();
  recordUsage(db, { task: 'import', model: 'claude-opus-5-5', inputTokens: 1, outputTokens: 1, costMicroEur: 2_000_000, oneOff: true }, NOW);
  recordUsage(db, { task: 'reply', model: 'claude-haiku-5-5', inputTokens: 1, outputTokens: 1, costMicroEur: 1_000_000 }, NOW);
  const s = budgetState(db, NOW);
  assert.equal(s.oneOffCents, 200);
  assert.equal(s.regularCents, 100);
  assert.equal(s.spentCents, 300, 'one-off tasks count in the budget');
});
