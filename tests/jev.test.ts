// Jev client against the in-process fake server (no network, plan T1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NOW, TEST_ENV } from './helpers.ts';
import { JevHttp, JevError, JEV_URL, JEV_TIMEOUT_MS, JEV_DEFAULT_PAUSE_MS, JEV_MAX_PAUSE_MS, jevPausedUntil } from '../src/ai/jev.ts';
import { fakeJev } from '../src/ai/jevFake.ts';
import { saveSettings, DEFAULTS } from '../src/domain/settings.ts';
import { loadConfig, ConfigError } from '../src/config.ts';
import { setLogSink } from '../src/lib/log.ts';

const code = (c: string) => (e: unknown) => e instanceof JevError && e.code === c;

test('jev_request_shape', async () => {
  const db = freshDb(); const f = fakeJev();
  const j = new JevHttp(db, f.state.key, () => NOW, f.fetch);
  const g = await j.gate('Відкритих замовлень немає\n[2026-12-11 10:00] клієнт: Olá\n[2026-12-11 10:05] ми: Combinado!');
  assert.equal(f.state.requests.length, 1);
  const r = f.state.requests[0];
  assert.equal(r.auth, `Bearer ${f.state.key}`);
  assert.equal(r.body.model, 'jev-latest');
  assert.equal(typeof r.body.state, 'string');
  assert.deepEqual(Object.keys(r.body.questions).sort(), ['agreed', 'change_or_paid']);
  for (const q of Object.values(r.body.questions) as { type: string; instructions: string; criteria: { true: string; false: string } }[]) {
    assert.equal(q.type, 'noul'); assert.ok(q.instructions.endsWith('?'), 'phrased as a yes/no question'); assert.ok(q.criteria.true && q.criteria.false);
  }
  assert.equal(g.agreed, 0.9); assert.equal(g.changeOrPaid, 0.08); assert.equal(g.model, 'jev-1.14.0');
  assert.equal(JEV_URL, 'https://api.typesafe.ai/v1/systemone', 'only the official host');
});

test('gate_failure_falls_back', async () => {
  const lines: string[] = [];
  setLogSink((l) => lines.push(JSON.stringify(l)));
  try {
    const db = freshDb();
    const cases: [object, string][] = [
      [{ status: 500 }, 'jev_http_500'], [{ status: 422 }, 'jev_http_422'],
      [{ status: 200, body: { answers: { agreed: { type: 'noul', noul: 1.4 }, change_or_paid: { type: 'noul', noul: 0.2 } } } }, 'jev_bad_answer'],
      [{ status: 200, body: { answers: {} } }, 'jev_bad_answer'],
    ];
    for (const [step, c] of cases) {
      const f = fakeJev(); f.state.script.push(step as never);
      await assert.rejects(new JevHttp(db, f.state.key, () => NOW, f.fetch).gate('x'), code(c), c);
    }
    const bad = fakeJev();
    await assert.rejects(new JevHttp(db, 'ts-wrong-key-000000000', () => NOW, bad.fetch).gate('x'), code('jev_http_401'));
    const down = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
    await assert.rejects(new JevHttp(db, 'k', () => NOW, down).gate('x'), code('jev_network'));
  } finally { setLogSink(() => {}); }
  assert.ok(!lines.some((l) => l.includes('ts-fake-key')), 'the key never reaches the log');
});

test('jev_timeout_5s', async () => {
  assert.equal(JEV_TIMEOUT_MS, 5000);
  const db = freshDb();
  const fast = fakeJev(); fast.state.script.push({ scores: { agreed: 0.5, change_or_paid: 0.1 }, delayMs: 30 });
  assert.equal((await new JevHttp(db, fast.state.key, () => NOW, fast.fetch, 50).gate('x')).agreed, 0.5, '30 ms < 50 ms: used');
  const slow = fakeJev(); slow.state.script.push({ scores: { agreed: 0.5, change_or_paid: 0.1 }, delayMs: 70 });
  await assert.rejects(new JevHttp(db, slow.state.key, () => NOW, slow.fetch, 50).gate('x'), code('jev_timeout'), '70 ms > 50 ms: timeout');
});

test('jev_retry_after', async () => {
  const db = freshDb(); const f = fakeJev(); let t = NOW;
  const j = new JevHttp(db, f.state.key, () => t, f.fetch);
  f.state.script.push({ status: 429, retryAfter: '30' });
  await assert.rejects(j.gate('x'), (e) => e instanceof JevError && e.code === 'jev_http_429' && e.retryAfterMs === 30_000);
  assert.equal(jevPausedUntil(db), NOW + 30_000);
  t = NOW + 29_000;
  await assert.rejects(j.gate('x'), code('jev_paused'));
  assert.equal(f.state.requests.length, 1, 'no request while paused');
  t = NOW + 30_000;
  assert.equal((await j.gate('x')).agreed, 0.1, 'called again at exactly 30 s');
  assert.equal(f.state.requests.length, 2);
  f.state.script.push({ status: 529 });
  await assert.rejects(j.gate('x'), code('jev_http_529'));
  assert.equal(jevPausedUntil(db), t + JEV_DEFAULT_PAUSE_MS, 'no retry-after: 60 s');
});

test('jev_retry_after_cap', async () => {
  assert.equal(JEV_MAX_PAUSE_MS, 3_600_000);
  const cases: [string, number][] = [['3599', 3_599_000], ['3600', 3_600_000], ['3601', 3_600_000], ['1e12', 3_600_000],
    [new Date(NOW + 2 * 3_600_000).toUTCString(), 3_600_000],
    // Malformed or past values fall back to the default pause instead of no pause (low finding, run 20261212-233200).
    ['-5', JEV_DEFAULT_PAUSE_MS], ['0', JEV_DEFAULT_PAUSE_MS], ['abc', JEV_DEFAULT_PAUSE_MS], ['1.2.3', JEV_DEFAULT_PAUSE_MS],
    [new Date(NOW - 60_000).toUTCString(), JEV_DEFAULT_PAUSE_MS]];
  for (const [h, ms] of cases) {
    const db = freshDb(); const f = fakeJev();
    f.state.script.push({ status: 429, retryAfter: h });
    await assert.rejects(new JevHttp(db, f.state.key, () => NOW, f.fetch).gate('x'), (e) => e instanceof JevError && e.retryAfterMs === ms, h);
    assert.equal(jevPausedUntil(db), NOW + ms, `retry-after ${h} → paused ${ms} ms`);
  }
});

test('jev_cost_in_budget', async () => {
  const db = freshDb(); const f = fakeJev();
  f.state.script.push({ status: 200, body: { model: 'jev-1.14.0', answers: { agreed: { type: 'noul', noul: 0.9 }, change_or_paid: { type: 'noul', noul: 0.1 } }, usage: { input_tokens: 1_000_000, output_tokens: 12 } } });
  await new JevHttp(db, f.state.key, () => NOW, f.fetch).gate('x');
  const row = db.prepare('SELECT task, model, input_tokens i, output_tokens o, cost_microeur c FROM ai_usage').get() as { task: string; model: string; i: number; o: number; c: number };
  assert.deepEqual(row, { task: 'gate', model: 'jev-1.14.0', i: 1_000_000, o: 0, c: Math.round(0.042 * DEFAULTS.usdToEur * 1e6) });
  saveSettings(db, { jevUsdPerMTok: 0.1 });
  f.state.script.push({ status: 200, body: { answers: { agreed: { type: 'noul', noul: 0.9 }, change_or_paid: { type: 'noul', noul: 0.1 } }, usage: { input_tokens: 1_000_000 } } });
  await new JevHttp(db, f.state.key, () => NOW, f.fetch).gate('x');
  assert.equal((db.prepare('SELECT cost_microeur c FROM ai_usage ORDER BY id DESC').get() as { c: number }).c, Math.round(0.1 * DEFAULTS.usdToEur * 1e6), 'the edited price applies at once');
  assert.equal(DEFAULTS.jevUsdPerMTok, 0.042);
});

test('config_typesafe_key', () => {
  assert.equal(loadConfig({ ...TEST_ENV }).typesafeKey, null, 'optional: the app starts without it');
  assert.equal(loadConfig({ ...TEST_ENV, TYPESAFE_API_KEY: 'ts-live-8f3k2m9q4w7e1r5t' }).typesafeKey, 'ts-live-8f3k2m9q4w7e1r5t');
  const prod = { ...TEST_ENV, NODE_ENV: 'production', ABELINHA_FAKES: '', PUBLIC_ORIGIN: 'https://crm.abelinhafeliz.pt' };
  for (const bad of ['your-typesafe-key-here', 'xxxxxxxxxxxxxxxxxxxx', 'changeme-changeme-123']) {
    assert.throws(() => loadConfig({ ...prod, TYPESAFE_API_KEY: bad }), (e) => e instanceof ConfigError && /TYPESAFE_API_KEY/.test(e.message), bad);
  }
  assert.throws(() => loadConfig({ ...TEST_ENV, TYPESAFE_API_KEY: 'short' }), ConfigError);
  assert.equal(loadConfig({ ...prod, TYPESAFE_API_KEY: 'ts-live-8f3k2m9q4w7e1r5t' }).typesafeKey, 'ts-live-8f3k2m9q4w7e1r5t');
});
