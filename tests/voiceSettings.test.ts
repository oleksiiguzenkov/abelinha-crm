// Settings and foundations of Абелинья (spec 2026-12-18): A42, A49, A51, A59.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NOW, TEST_ENV, freshDb, cakeId } from './helpers.ts';
import { web } from './webkit.ts';
import { loadConfig, ConfigError } from '../src/config.ts';
import { getSettings, rateSource } from '../src/domain/settings.ts';
import { kvSet } from '../src/domain/kv.ts';
import { createOrder, markPrepaid, stepStatus, orderEvents, mustOrder } from '../src/domain/orders.ts';
import { mergeOrders, bakeEvents } from '../src/domain/bakes.ts';
import { withVia } from '../src/domain/via.ts';

test('settings_fx_override', async () => {
  const w = await web();
  kvSet(w.db, 'fx_usd_eur', { usdToEur: 0.93362, date: '2026-12-17', source: 'ECB', at: NOW }, NOW);
  assert.equal(getSettings(w.db).usdToEur, 0.93362);
  assert.equal((await w.post('/more/settings', { usdToEur: '0,95' })).status, 303);
  assert.equal(getSettings(w.db).usdToEur, 0.95, 'the fixed rate wins');
  assert.equal(rateSource(w.db).fixed, true);
  assert.equal((await w.post('/more/settings', { usdToEur: '0' })).status, 400, '0 refused');
  assert.equal(getSettings(w.db).usdToEur, 0.95);
  assert.equal((await w.post('/more/settings', { usdToEur: '' })).status, 303);
  assert.equal(getSettings(w.db).usdToEur, 0.93362, 'empty = the daily rate again');
  assert.equal(rateSource(w.db).fixed, false);
  // posting other fields leaves the override alone
  await w.post('/more/settings', { usdToEur: '0,9' });
  await w.post('/more/settings', { modelFast: 'gpt-6-luna' });
  assert.equal(getSettings(w.db).usdToEur, 0.9);
});

test('settings_shows_rate_date', async () => {
  const w = await web();
  let b = (await w.get('/more/settings')).body;
  assert.match(b, /1 \$ = 0,92 €<\/strong> <span class="muted small">\(типовий, поки ЄЦБ не відповів\)/);
  kvSet(w.db, 'fx_usd_eur', { usdToEur: 0.93362, date: '2026-12-17', source: 'ECB', at: NOW }, NOW);
  b = (await w.get('/more/settings')).body;
  assert.match(b, /1 \$ = 0,93362 €<\/strong> <span class="muted small">\(ЄЦБ, 17\.12\.2026\)/);
  assert.match(b, /name="usdToEur" type="text" value=""/, 'the override field is empty');
  await w.post('/more/settings', { usdToEur: '0,95' });
  b = (await w.get('/more/settings')).body;
  assert.match(b, /1 \$ = 0,95 €<\/strong> <span class="muted small">\(фіксований курс\)/);
});

test('config_elevenlabs_optional_placeholder_refused', () => {
  const base = { ...TEST_ENV, ABELINHA_FAKES: '' };
  assert.equal(loadConfig(base).elevenKey, null, 'absent = silent mode, the app starts');
  assert.equal(loadConfig({ ...base, ELEVENLABS_API_KEY: 'sk_3f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e' }).elevenKey?.startsWith('sk_3f9a'), true);
  const prod = { ...base, NODE_ENV: 'production', PUBLIC_ORIGIN: 'https://crm.abelinhafeliz.pt' };
  assert.throws(() => loadConfig({ ...prod, ELEVENLABS_API_KEY: 'your-elevenlabs-key-here-xxxx' }), ConfigError);
  assert.throws(() => loadConfig({ ...prod, ELEVENLABS_API_KEY: 'sk_xxxxxxxxxxxxxxxxxxxxxxxxxxxx' }), ConfigError);
  assert.throws(() => loadConfig({ ...base, ELEVENLABS_API_KEY: 'short' }), ConfigError);
  assert.throws(() => loadConfig({ ...base, ELEVENLABS_BASE_URL: 'http://api.elevenlabs.io' }), ConfigError);
  assert.equal(loadConfig(base).elevenBaseUrl, 'https://api.elevenlabs.io');
});

test('history_marks_voice_only', () => {
  const db = freshDb();
  const ctx = { now: NOW, today: '2026-12-11' };
  const nap = cakeId(db, 'napoleao-classico');
  const a = createOrder(db, { cakeId: nap, weightG: 1500, dueDate: '2026-12-20', dueTime: '15:00', clientName: 'Міра' }, ctx).id;
  const b = createOrder(db, { cakeId: nap, weightG: 1200, dueDate: '2026-12-20', dueTime: '16:00', clientName: 'Олена' }, ctx).id;
  markPrepaid(db, a, 2000, mustOrder(db, a).version, ctx);
  withVia('voice', () => stepStatus(db, a, 'in_work', mustOrder(db, a).version, ctx));
  const texts = orderEvents(db, a).map((e) => e.text);
  assert.equal(texts.length, 3);
  assert.equal(texts[0], 'створено вручну.');
  assert.match(texts[1], /^передоплату отримано: 20,00\s€\.$/, 'a hand change keeps its old text');
  assert.equal(texts[2], 'статус: У роботі — через Абелинью.');
  const { bakeId } = withVia('voice', () => mergeOrders(db, [a, b], ctx));
  assert.match(orderEvents(db, b).at(-1)!.text, /^обʼєднано в один торт \(випічка #\d+\) — через Абелинью\.$/);
  assert.match(bakeEvents(db, bakeId).at(-1)!.text, / — через Абелинью\.$/);
  // after the voice call the marker is gone, also when the call threw
  assert.throws(() => withVia('voice', () => stepStatus(db, a, 'ready', 0, ctx)));
  stepStatus(db, a, 'ready', mustOrder(db, a).version, ctx);
  assert.equal(orderEvents(db, a).at(-1)!.text, 'статус: Готово.');
});
