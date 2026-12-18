// Daily ECB USD→EUR rate (spec 2026-12-18 decision 13): A47, A48, A50.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { NOW, freshDb } from './helpers.ts';
import { parseEcb, refreshFx } from '../src/domain/fx.ts';
import { getSettings, rateSource } from '../src/domain/settings.ts';
import { recordUsage } from '../src/ai/budget.ts';
import { MIGRATIONS } from '../src/db/migrations.ts';
import { migrate } from '../src/db/index.ts';
import { setLogSink } from '../src/lib/log.ts';

const xml = (rate: string, date = '2026-12-17') => `<?xml version="1.0" encoding="UTF-8"?><gesmes:Envelope><Cube><Cube time='${date}'><Cube currency='USD' rate='${rate}'/><Cube currency='JPY' rate='160.1'/></Cube></Cube></gesmes:Envelope>`;
const answer = (body: string, status = 200) => (async () => new Response(body, { status })) as unknown as typeof fetch;

test('fx_ecb_parsed_and_used', async () => {
  assert.deepEqual(parseEcb(xml('1.0711')), { usdToEur: 0.93362, date: '2026-12-17' });
  const db = freshDb();
  assert.equal(getSettings(db).usdToEur, 0.92, 'default before the first rate');
  assert.equal(await refreshFx(db, NOW, answer(xml('1.0711'))), true);
  assert.equal(getSettings(db).usdToEur, 0.93362);
  assert.deepEqual(rateSource(db), { usdToEur: 0.93362, fixed: false, date: '2026-12-17' });
  recordUsage(db, { task: 'reply', model: 'gpt-6-luna', inputTokens: 1_000_000, outputTokens: 0 }, NOW);
  const c = (db.prepare('SELECT cost_microeur c FROM ai_usage ORDER BY id DESC').get() as { c: number }).c;
  assert.equal(c, Math.round(0.10 * 0.93362 * 1e6), 'a new cost uses the daily rate');
});

test('fx_failure_keeps_last', async () => {
  const logs: string[] = []; setLogSink((l) => logs.push(l));
  try {
    const db = freshDb();
    await refreshFx(db, NOW, answer(xml('1.0711')));
    for (const bad of [answer('', 500), answer('<html>not xml</html>'), answer(xml('3.4483')) /* 0.29 */, answer(xml('0.3322')) /* 3.0102 */,
      (async () => { throw new Error('offline'); }) as unknown as typeof fetch]) {
      assert.equal(await refreshFx(db, NOW, bad), false);
      assert.equal(getSettings(db).usdToEur, 0.93362, 'last rate kept');
    }
    assert.equal(logs.filter((l) => l.includes('"fx_failed"')).length, 5);
    assert.ok(logs.every((l) => !l.includes('1.0711')), 'no content in logs');
    // the range ends are accepted: 1/3.3333333 ≈ 0.3, 1/0.3333333 ≈ 3
    assert.equal(parseEcb(xml('3.3333333'))?.usdToEur, 0.3);
    assert.equal(parseEcb(xml('0.33333334'))?.usdToEur, 3);
    assert.equal(parseEcb(xml('3.4483')), null);
    assert.equal(parseEcb(xml('0.3322')), null);
    assert.equal(parseEcb(xml('1.07', '2026-13-40')), null);
  } finally { setLogSink(() => {}); }
});

test('fx_migration_drops_old_rate_keeps_costs', () => {
  const db = new Database(':memory:');
  for (let i = 0; i < 24; i++) db.exec(MIGRATIONS[i]);
  db.pragma('user_version = 24');
  db.prepare("INSERT INTO settings(key, value) VALUES ('usdToEur', '0.95'), ('aiBudgetEur', '20')").run();
  db.prepare("INSERT INTO ai_usage(at, month, task, model, input_tokens, output_tokens, cost_microeur, one_off) VALUES (?, '2026-12', 'reply', 'gpt-6-luna', 1000, 0, 123456, 0)").run(NOW);
  assert.equal(migrate(db), MIGRATIONS.length - 24);
  assert.equal(db.prepare("SELECT 1 FROM settings WHERE key = 'usdToEur'").get(), undefined, 'no override after deploy');
  assert.equal(getSettings(db).aiBudgetEur, 20, 'other settings kept');
  assert.equal(rateSource(db).fixed, false);
  assert.equal((db.prepare('SELECT cost_microeur c FROM ai_usage').get() as { c: number }).c, 123456, 'past costs not recomputed');
});
