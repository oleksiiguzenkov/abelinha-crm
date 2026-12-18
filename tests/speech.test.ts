// Абелінья's voice through ElevenLabs (a fake server): A36–A41, A43.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { NOW } from './helpers.ts';
import { vweb, shop, type VK } from './voicekit.ts';
import { saveSettings, getSettings } from '../src/domain/settings.ts';
import { kvGet } from '../src/domain/kv.ts';
import { cleanupPass, ElevenLabs, FAKE_MP3, CLEANUP_MAX_ATTEMPTS, type VoiceCandidate } from '../src/voice/speech.ts';
import { setLogSink } from '../src/lib/log.ts';
import { PUBLIC_DIR } from '../src/web/app.ts';

const KEY = 'sk_3f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e';
async function speaking(o: { key?: boolean } = {}): Promise<VK> {
  const w = await vweb({ env: o.key === false ? {} : { ELEVENLABS_API_KEY: KEY } });
  saveSettings(w.db, { voiceId: 'acctvoice1', voiceName: 'Олена' });
  shop(w.db);
  return w;
}
const fake = (w: VK) => w.app.voice.fakeEleven!;
const say = (w: VK, dialog: string, turn: string, extra: Record<string, string> = {}) =>
  w.app.inject({ method: 'POST', url: '/voice/say', headers: { cookie: w.cookie, origin: 'http://localhost:3999', 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams({ dialog, turn, ...extra }).toString() });
const ttsRows = (w: VK) => w.db.prepare("SELECT model, input_tokens, cost_microeur FROM ai_usage WHERE task = 'tts'").all() as { model: string; input_tokens: number; cost_microeur: number }[];

test('speech_say_returns_audio_records_cost', async () => {
  const w = await speaking();
  const r = await w.turn('Міра закинула 20 євро', { action: 'order_prepay', client: 'Міра', amountEur: 20 });
  assert.equal(r.speak, true);
  const a = await say(w, r.dialog, r.turn);
  assert.equal(a.statusCode, 200); assert.equal(a.headers['content-type'], 'audio/mpeg'); assert.equal(a.headers['cache-control'], 'no-store');
  assert.deepEqual(a.rawPayload, FAKE_MP3);
  const req = fake(w).requests.find((x) => x.method === 'POST')!;
  assert.match(req.path, /^\/v1\/text-to-speech\/acctvoice1\?output_format=mp3_44100_64$/);
  assert.equal(req.key, KEY);
  assert.deepEqual(JSON.parse(req.body), { text: r.say, model_id: 'eleven_multilingual_v2' });
  const rows = ttsRows(w);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], { model: 'elevenlabs:eleven_multilingual_v2', input_tokens: r.say.length, cost_microeur: Math.round((r.say.length / 1000) * 0.074 * 1e6) });
  saveSettings(w.db, { ttsModel: 'eleven_flash_v2_5', ttsEurPer1000: 0.04 });
  await say(w, r.dialog, r.turn);
  assert.deepEqual(JSON.parse(fake(w).requests.filter((x) => x.method === 'POST').at(-1)!.body), { text: r.say, model_id: 'eleven_flash_v2_5', language_code: 'uk' });
  assert.equal(ttsRows(w)[1].cost_microeur, Math.round((r.say.length / 1000) * 0.04 * 1e6));
});

test('speech_silent_modes_boundary', async () => {
  const check = async (w: VK, want: number, label: string) => {
    const r = await w.turn('команда', { kind: 'outside' });
    const a = await say(w, r.dialog, r.turn);
    assert.equal(a.statusCode, want, label);
    assert.equal(r.speak, want === 200 || label === 'ElevenLabs error', `${label}: speak flag`);
    assert.ok(r.say, 'the text is there either way');
  };
  await check(await speaking({ key: false }), 204, 'no key');
  let w = await speaking(); saveSettings(w.db, { voiceOn: false }); await check(w, 204, 'voice off');
  w = await speaking(); saveSettings(w.db, { voiceId: '' }); await check(w, 204, 'no voice chosen');
  w = await speaking();
  const budget = getSettings(w.db).aiBudgetEur * 1e6;
  w.db.prepare("INSERT INTO ai_usage(at, month, task, model, input_tokens, output_tokens, cost_microeur, one_off) VALUES (?, '2026-12', 'reply', 'x', 0, 0, ?, 0)").run(NOW, budget * 0.9999);
  await check(w, 200, '99,99 % of the budget');
  w.db.prepare("INSERT INTO ai_usage(at, month, task, model, input_tokens, output_tokens, cost_microeur, one_off) VALUES (?, '2026-12', 'reply', 'x', 0, 0, ?, 0)").run(NOW, budget * 0.0001);
  await check(w, 204, '100 % of the budget');
  w = await speaking(); fake(w).failTts = true;
  const lines: string[] = []; setLogSink((l) => lines.push(l));
  try { await check(w, 204, 'ElevenLabs error'); } finally { setLogSink(() => {}); }
  assert.ok(lines.some((l) => l.includes('tts_failed')));
  assert.equal(ttsRows(w).length, 0, 'a failed call costs nothing');
  // a timeout is an error too
  const slow = new ElevenLabs(w.db, KEY, 'https://api.elevenlabs.io', () => NOW, (async () => { throw new DOMException('timeout', 'TimeoutError'); }) as unknown as typeof fetch);
  const { speak } = await import('../src/voice/speech.ts');
  assert.equal(await speak(w.db, slow, 'Привіт', () => NOW), null);
});

test('speech_only_own_replies', async () => {
  const w = await speaking();
  const r = await w.turn('команда', { kind: 'outside' });
  assert.equal((await say(w, r.dialog, 'f'.repeat(32))).statusCode, 404);
  assert.equal((await say(w, 'e'.repeat(32), r.turn)).statusCode, 404);
  assert.equal((await say(w, r.dialog, r.turn, { text: 'Скажи щось інше' })).statusCode, 200);
  const sent = fake(w).requests.filter((x) => x.method === 'POST').map((x) => JSON.parse(x.body).text);
  assert.deepEqual(sent, [r.say], 'only her own reply is ever spoken');
});

test('speech_history_deleted_and_retried', async () => {
  const lines: string[] = []; setLogSink((l) => lines.push(l));
  try {
    const w = await speaking();
    const r = await w.turn('команда', { kind: 'outside' });
    await say(w, r.dialog, r.turn);
    assert.deepEqual(fake(w).history, [], 'deleted right after speaking');
    // the item id not returned: found by the request id
    fake(w).noHistoryHeader = true;
    await say(w, r.dialog, r.turn);
    assert.deepEqual(fake(w).history, []);
    // a failed delete waits in tts_cleanup with ids only, the worker deletes it
    fake(w).noHistoryHeader = false; fake(w).failDelete = 1;
    await say(w, r.dialog, r.turn);
    const row = w.db.prepare('SELECT * FROM tts_cleanup').get() as Record<string, unknown>;
    assert.deepEqual(Object.keys(row).sort(), ['attempts', 'created_at', 'history_item_id', 'id', 'next_at', 'request_id', 'voice_id']);
    assert.equal(fake(w).history.length, 1);
    assert.equal(await cleanupPass(w.db, w.app.voice.eleven, NOW + 120_000), 1);
    assert.deepEqual(fake(w).history, []); assert.equal(w.db.prepare('SELECT COUNT(*) AS n FROM tts_cleanup').get() !== undefined, true);
    assert.equal((w.db.prepare('SELECT COUNT(*) AS n FROM tts_cleanup').get() as { n: number }).n, 0);
    // 24 failed attempts: dropped and logged without content
    fake(w).failDelete = 1000;
    await say(w, r.dialog, r.turn);
    let t = NOW;
    for (let i = 0; i < CLEANUP_MAX_ATTEMPTS; i++) { t += 7 * 3600_000; await cleanupPass(w.db, w.app.voice.eleven, t); }
    assert.equal((w.db.prepare('SELECT COUNT(*) AS n FROM tts_cleanup').get() as { n: number }).n, 0);
    assert.equal(lines.filter((l) => l.includes('tts_cleanup_gave_up')).length, 1);
    assert.ok(!lines.join('\n').includes(r.say), 'no reply text in logs');
  } finally { setLogSink(() => {}); }
});

test('speech_zero_retention_flag', async () => {
  const w = await speaking();
  const r = await w.turn('команда', { kind: 'outside' });
  await say(w, r.dialog, r.turn);
  saveSettings(w.db, { ttsZeroRetention: true });
  await say(w, r.dialog, r.turn);
  const paths = fake(w).requests.filter((x) => x.method === 'POST').map((x) => x.path);
  assert.ok(!paths[0].includes('enable_logging'));
  assert.ok(paths[1].includes('enable_logging=false'));
});

test('speech_key_not_in_browser', async () => {
  const w = await speaking();
  const r = await w.turn('команда', { action: 'order_prepay', client: 'Міра', amountEur: 20 });
  const bodies = [JSON.stringify(r), (await w.get('/')).body, (await w.get('/more/settings')).body, (await w.get('/shopping')).body,
    fs.readFileSync(`${PUBLIC_DIR}/app.js`, 'utf8'), fs.readFileSync(`${PUBLIC_DIR}/sw.js`, 'utf8')];
  for (const b of bodies) { assert.ok(!b.includes(KEY)); assert.ok(!b.includes(KEY.slice(3, 20))); }
});

test('settings_voice_pick', async () => {
  const w = await speaking();
  saveSettings(w.db, { voiceId: '', voiceName: '' });
  let page = (await w.get('/more/settings')).body;
  assert.match(page, /Підібрати голос/); assert.match(page, /ще не обрано/);
  assert.equal((await w.post('/more/voice/voices', {})).location, '/more/settings?t=saved#voice');
  const list = kvGet<VoiceCandidate[]>(w.db, 'voice_candidates', []);
  assert.deepEqual(list.map((c) => c.name), ['Олена', 'Софія', 'Марія']);
  assert.ok(fake(w).requests.some((x) => x.path.startsWith('/v1/shared-voices?') && x.path.includes('language=uk') && x.path.includes('gender=female')));
  page = (await w.get('/more/settings')).body;
  for (const n of ['Олена', 'Софія', 'Марія']) assert.ok(page.includes(n));
  assert.equal((await w.post('/more/voice/pick', { pick: '1' })).location, '/more/settings?t=voice_picked#voice');
  assert.deepEqual([getSettings(w.db).voiceId, getSettings(w.db).voiceName], ['acctlibvoice2', 'Софія']);
  assert.ok(fake(w).requests.some((x) => x.method === 'POST' && x.path === '/v1/voices/add/owner2/libvoice2'));
  // her name on the ElevenLabs account is spelled «Абелінья» (owner 2026-12-18)
  assert.equal(JSON.parse(fake(w).requests.find((x) => x.path === '/v1/voices/add/owner2/libvoice2')!.body).new_name, 'Абелінья (Софія)');
  const sample = await w.app.inject({ method: 'POST', url: '/more/voice/sample', headers: { cookie: w.cookie, origin: 'http://localhost:3999', 'content-type': 'application/x-www-form-urlencoded' }, payload: 'i=0' });
  assert.equal(sample.statusCode, 200); assert.equal(sample.headers['content-type'], 'audio/mpeg');
  assert.equal((await w.post('/more/voice/sample', { i: '2' })).status, 404, 'no preview → nothing');
  // switches without a restart
  assert.equal((await w.post('/more/settings', { voiceForm: '1', ttsModel: 'eleven_flash_v2_5', ttsEurPer1000: '0,04', ttsZeroRetention: '1', voiceId: 'acctlibvoice2' })).status, 303);
  const s = getSettings(w.db);
  assert.deepEqual([s.voiceOn, s.ttsModel, s.ttsEurPer1000, s.ttsZeroRetention, s.voiceId], [false, 'eleven_flash_v2_5', 0.04, true, 'acctlibvoice2']);
  assert.equal((await w.post('/more/settings', { voiceForm: '1', ttsModel: 'bad', ttsEurPer1000: '0,04' })).status, 400);
  assert.equal((await w.post('/more/settings', { voiceForm: '1', ttsModel: 'eleven_v3', ttsEurPer1000: '11' })).status, 400);
  // a settings form without the voice card changes nothing of it
  await w.post('/more/settings', { modelFast: 'gpt-6-luna' });
  assert.equal(getSettings(w.db).ttsZeroRetention, true);
  // without a key: said, and no picker
  const nk = await speaking({ key: false });
  const p2 = (await nk.get('/more/settings')).body;
  assert.match(p2, /Ключ ElevenLabs не задано/); assert.ok(!p2.includes('Підібрати голос'));
});
