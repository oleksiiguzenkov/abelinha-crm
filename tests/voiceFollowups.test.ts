// Абелінья follow-ups (plan 2026-12-18-voice-followups): real history deletion, the safety sweep of her own phrases only,
// paid-only library voices refused, the reply draft without a pick-up time. A1–A16.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { NOW } from './helpers.ts';
import { vweb, shop, type VK } from './voicekit.ts';
import { saveSettings, getSettings } from '../src/domain/settings.ts';
import { kvGet } from '../src/domain/kv.ts';
import {
  cleanupPass, sweepHistory, speak, ElevenLabs, fakeEleven, FAKE_PREMADE, TEST_PHRASE, ABSENT_AFTER_MS, SPOKEN_KEEP_MS,
  type VoiceCandidate, type FakeHistoryItem,
} from '../src/voice/speech.ts';
import { setLogSink } from '../src/lib/log.ts';
import { SYS_REPLY } from '../src/ai/openai.ts';

const KEY = 'sk_3f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e';
const VOICE = 'acctvoice1';
async function speaking(): Promise<VK> {
  const w = await vweb({ env: { ELEVENLABS_API_KEY: KEY } });
  saveSettings(w.db, { voiceId: VOICE, voiceName: 'Олена' });
  shop(w.db);
  return w;
}
const fake = (w: VK) => w.app.voice.fakeEleven!;
const el = (w: VK) => w.app.voice.eleven;
const say = (w: VK, dialog: string, turn: string) =>
  w.app.inject({ method: 'POST', url: '/voice/say', headers: { cookie: w.cookie, origin: 'http://localhost:3999', 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams({ dialog, turn }).toString() });
const queue = (w: VK) => w.db.prepare('SELECT * FROM tts_cleanup ORDER BY id').all() as { id: number; history_item_id: string | null; request_id: string | null; attempts: number; next_at: number }[];
const spokenRows = (w: VK) => w.db.prepare('SELECT * FROM tts_spoken ORDER BY id').all() as Record<string, unknown>[];
const ids = (xs: { history_item_id: string }[]) => xs.map((x) => x.history_item_id).sort();
async function logged<T>(fn: (lines: string[]) => Promise<T>): Promise<T> {
  const lines: string[] = []; setLogSink((l) => lines.push(l));
  try { return await fn(lines); } finally { setLogSink(() => {}); }
}
/** one reply of hers, spoken while ElevenLabs does not list it yet; the queue row is dropped (as if the old code had
 *  counted the 404 as done) and the item then appears: exactly the production state of 2026-12-18 */
async function missedItem(w: VK, text = 'Записала передоплату 20 €'): Promise<FakeHistoryItem> {
  fake(w).lagging = true;
  const audio = await speak(w.db, el(w), text, () => NOW);
  assert.ok(audio);
  fake(w).lagging = false;
  w.db.prepare('DELETE FROM tts_cleanup').run();
  fake(w).settle();
  return fake(w).history.at(-1)!;
}

test('followup_delete_now_ok', async () => {
  await logged(async (lines) => {
    const w = await speaking();
    const r = await w.turn('команда', { kind: 'outside' });
    assert.equal((await say(w, r.dialog, r.turn)).statusCode, 200);
    assert.deepEqual(fake(w).history, [], 'gone from ElevenLabs');
    assert.deepEqual(queue(w), []);
    assert.ok(lines.some((l) => l.includes('tts_delete') && l.includes('"code":"deleted"') && l.includes('"kind":"now"')));
  });
});

test('followup_404_then_appears', async () => {
  await logged(async (lines) => {
    const w = await speaking();
    fake(w).lagging = true;
    const r = await w.turn('команда', { kind: 'outside' });
    assert.equal((await say(w, r.dialog, r.turn)).statusCode, 200);
    // DELETE answered 404 and the list did not show it: not done, queued
    assert.ok(fake(w).requests.some((x) => x.method === 'DELETE' && x.path === '/v1/history/hist1'));
    assert.equal(fake(w).pending.length, 1);
    const q = queue(w);
    assert.equal(q.length, 1);
    assert.deepEqual([q[0].history_item_id, q[0].request_id], ['hist1', 'req1']);
    assert.ok(lines.some((l) => l.includes('"code":"not_yet"')));
    // the item appears; the worker deletes it
    fake(w).lagging = false; fake(w).settle();
    assert.equal(fake(w).history.length, 1);
    assert.equal(await cleanupPass(w.db, el(w), NOW + 120_000), 1);
    assert.deepEqual(fake(w).history, []);
    assert.deepEqual(queue(w), []);
  });
});

test('followup_absent_after_10min_boundary', async () => {
  const w = await speaking();
  fake(w).lagging = true;
  await speak(w.db, el(w), 'Добре', () => NOW);
  const x = { historyItemId: 'hist1', requestId: 'req1', voiceId: VOICE, since: NOW };
  assert.equal(await el(w).deleteHistory({ ...x, now: NOW + ABSENT_AFTER_MS - 1000 }), 'not_yet', '9 min 59 s: may still appear');
  assert.equal(await el(w).deleteHistory({ ...x, now: NOW + ABSENT_AFTER_MS }), 'absent', 'exactly 10 min');
  assert.equal(await el(w).deleteHistory({ ...x, now: NOW + ABSENT_AFTER_MS + 1000 }), 'absent', '10 min 1 s');
  // through the worker: kept before, removed at exactly 10 min
  assert.equal(queue(w).length, 1);
  await cleanupPass(w.db, el(w), NOW + ABSENT_AFTER_MS - 1000);
  assert.equal(queue(w).length, 1); assert.equal(queue(w)[0].attempts, 1);
  w.db.prepare('UPDATE tts_cleanup SET next_at = 0').run();
  assert.equal(await cleanupPass(w.db, el(w), NOW + ABSENT_AFTER_MS), 1);
  assert.deepEqual(queue(w), []);
});

test('followup_wrong_header_id', async () => {
  const w = await speaking();
  fake(w).wrongHeaderId = true;
  await speak(w.db, el(w), 'Добре', () => NOW);
  const del = fake(w).requests.filter((x) => x.method === 'DELETE').map((x) => x.path);
  assert.deepEqual(del, ['/v1/history/other1', '/v1/history/hist1'], 'the header id 404s, the item is found by its request id');
  assert.deepEqual(fake(w).history, []);
  assert.deepEqual(queue(w), []);
});

test('followup_sweep_age_boundary', async () => {
  const w = await speaking();
  const item = await missedItem(w);
  const t0 = item.date_unix * 1000;
  assert.equal(await sweepHistory(w.db, el(w), t0 + 119_000), 0); assert.equal(fake(w).history.length, 1, '119 s: kept');
  assert.equal(await sweepHistory(w.db, el(w), t0 + 120_000), 0); assert.equal(fake(w).history.length, 1, '120 s: kept (older than 2 min only)');
  assert.equal(await sweepHistory(w.db, el(w), t0 + 121_000), 1); assert.deepEqual(fake(w).history, [], '121 s: deleted');
  // through the worker too
  await missedItem(w);
  assert.equal(await cleanupPass(w.db, el(w), NOW + 10 * 60_000), 1);
  assert.deepEqual(fake(w).history, []);
});

test('followup_sweep_only_hers', async () => {
  const w = await speaking();
  const text = 'Записала передоплату 20 €';
  const a = await missedItem(w, text);
  const e = await missedItem(w, text); // the same phrase twice
  const old = Math.floor(NOW / 1000);
  const others: FakeHistoryItem[] = [
    { history_item_id: 'vidB', request_id: 'rB', voice_id: 'premadejessica', text, date_unix: old, source: 'TTS' }, // same text, other voice
    { history_item_id: 'vidC', request_id: 'rC', voice_id: VOICE, text: 'Сцена 1. Привіт, це наша пекарня', date_unix: old, source: 'TTS' }, // the video
    { history_item_id: 'vidD', request_id: 'rD', voice_id: VOICE, text, date_unix: old, source: 'STS' }, // not text-to-speech
    { history_item_id: 'vidE', request_id: 'rE', voice_id: VOICE, text: `${text} `, date_unix: old, source: 'TTS' }, // not exactly her text
  ];
  fake(w).history.push(...others);
  assert.equal(await sweepHistory(w.db, el(w), NOW + 10 * 60_000), 2);
  assert.deepEqual(ids(fake(w).history), ids(others), 'only her two items went');
  assert.ok(!fake(w).history.some((x) => x.history_item_id === a.history_item_id || x.history_item_id === e.history_item_id));
  const deleted = fake(w).requests.filter((x) => x.method === 'DELETE').map((x) => x.path.split('/').pop());
  for (const o of others) assert.ok(!deleted.includes(o.history_item_id), `${o.history_item_id} never asked to delete`);
});

test('followup_hash_retention_boundary', async () => {
  const w = await speaking();
  const text = 'Добре, записала';
  await missedItem(w, text);
  const rows = spokenRows(w);
  assert.equal(rows.length, 1);
  assert.deepEqual(Object.keys(rows[0]).sort(), ['at', 'hash', 'history_item_id', 'id', 'request_id', 'voice_id']);
  const hash = String(rows[0].hash);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.notEqual(hash, createHash('sha256').update(text).digest('hex'), 'a keyed HMAC, not a plain hash anyone can guess');
  assert.ok(!JSON.stringify(rows).includes(text));
  // 23 h 59 m 59 s: still used
  assert.equal(await sweepHistory(w.db, el(w), NOW + SPOKEN_KEEP_MS - 1000), 1);
  // exactly 24 h: pruned, a new item with the same text is no longer recognised
  const again: FakeHistoryItem = { history_item_id: 'late', request_id: 'rl', voice_id: VOICE, text, date_unix: Math.floor(NOW / 1000), source: 'TTS' };
  fake(w).history.push(again);
  await cleanupPass(w.db, el(w), NOW + SPOKEN_KEEP_MS);
  assert.equal(spokenRows(w).length, 0, 'pruned at 24 h');
  assert.equal(await sweepHistory(w.db, el(w), NOW + SPOKEN_KEEP_MS), 0);
  assert.deepEqual(ids(fake(w).history), ['late']);
  // 24 h 1 s: pruned too
  w.db.prepare('INSERT INTO tts_spoken(hash, voice_id, at) VALUES (?,?,?)').run(hash, VOICE, NOW);
  await cleanupPass(w.db, el(w), NOW + SPOKEN_KEEP_MS + 1000);
  assert.equal(spokenRows(w).length, 0);
});

test('followup_no_hash_key_no_sweep', async () => {
  const w = await speaking();
  const fe = fakeEleven(() => NOW);
  const bare = new ElevenLabs(w.db, KEY, 'https://api.elevenlabs.io', () => NOW, fe.fetch);
  assert.equal(bare.hashing, false);
  fe.state.lagging = true;
  assert.ok(await speak(w.db, bare, 'Добре', () => NOW));
  assert.equal(spokenRows(w).length, 0, 'nothing remembered without a key');
  w.db.prepare('DELETE FROM tts_cleanup').run();
  fe.state.settle();
  const before = fe.state.requests.length;
  assert.equal(await sweepHistory(w.db, bare, NOW + 10 * 60_000), 0);
  assert.equal(fe.state.history.length, 1);
  assert.equal(fe.state.requests.length, before, 'the sweep does not even list');
});

test('followup_down_deletes_nothing', async () => {
  const w = await speaking();
  const foreign: FakeHistoryItem = { history_item_id: 'vid1', request_id: 'rv', voice_id: 'premadejessica', text: 'Відео', date_unix: Math.floor(NOW / 1000), source: 'TTS' };
  fake(w).history.push(foreign);
  fake(w).historyStatus = 503;
  await speak(w.db, el(w), 'Добре', () => NOW);
  assert.equal(queue(w).length, 1);
  assert.equal(await cleanupPass(w.db, el(w), NOW + 120_000), 0);
  assert.equal(queue(w)[0].attempts, 1);
  assert.equal(fake(w).history.length, 2, 'nothing deleted while ElevenLabs is down');
  fake(w).historyStatus = 0;
  w.db.prepare('UPDATE tts_cleanup SET next_at = 0').run();
  assert.equal(await cleanupPass(w.db, el(w), NOW + 240_000), 1);
  assert.deepEqual(ids(fake(w).history), ['vid1']);
});

test('followup_history_denied', async () => {
  await logged(async (lines) => {
    const w = await speaking();
    fake(w).historyStatus = 401;
    const r = await w.turn('команда', { kind: 'outside' });
    const a = await say(w, r.dialog, r.turn);
    assert.equal(a.statusCode, 200, 'speech keeps working'); assert.equal(a.headers['content-type'], 'audio/mpeg');
    const denied = () => lines.filter((l) => l.includes('tts_history_denied')).length;
    assert.equal(denied(), 1);
    assert.match((await w.get('/more/settings')).body, /Ключ ElevenLabs не має дозволу на історію/);
    await cleanupPass(w.db, el(w), NOW + 3_599_000);
    assert.equal(denied(), 1, '59 min 59 s: not logged again');
    w.db.prepare('UPDATE tts_cleanup SET next_at = 0').run();
    await cleanupPass(w.db, el(w), NOW + 3_600_000);
    assert.equal(denied(), 2, '60 min: logged again');
    fake(w).historyStatus = 0;
    w.db.prepare('UPDATE tts_cleanup SET next_at = 0').run();
    assert.equal(await cleanupPass(w.db, el(w), NOW + 3_700_000), 1);
    assert.ok(!(await w.get('/more/settings')).body.includes('не має дозволу на історію'), 'the note goes after a deletion works');
  });
});

test('followup_logs_no_text', async () => {
  await logged(async (lines) => {
    const w = await speaking();
    const r = await w.turn('команда', { kind: 'outside' });
    await say(w, r.dialog, r.turn);
    fake(w).lagging = true; await say(w, r.dialog, r.turn); fake(w).lagging = false;
    fake(w).wrongHeaderId = true; await say(w, r.dialog, r.turn); fake(w).wrongHeaderId = false;
    await missedItem(w, r.say);
    await cleanupPass(w.db, el(w), NOW + ABSENT_AFTER_MS);
    fake(w).historyStatus = 403; await say(w, r.dialog, r.turn);
    const all = lines.join('\n');
    assert.ok(!all.includes(r.say), 'no reply text in logs');
    for (const o of ['deleted', 'not_yet']) assert.ok(all.includes(`"code":"${o}"`), o);
    assert.ok(lines.filter((l) => l.includes('tts_delete')).every((l) => /"code":"(deleted|absent|not_yet|error)"/.test(l)));
  });
});

test('followup_candidates_premade_first', async () => {
  const w = await speaking();
  fake(w).premade = FAKE_PREMADE.map((x) => ({ ...x }));
  assert.equal((await w.post('/more/voice/voices', {})).location, '/more/settings?t=saved#voice');
  const list = kvGet<VoiceCandidate[]>(w.db, 'voice_candidates', []);
  assert.deepEqual(list.map((c) => [c.name, c.kind]), [['Jessica', 'premade'], ['Олена', 'library'], ['Софія', 'library'], ['Марія', 'library']], 'male premade left out');
  assert.ok(fake(w).requests.some((x) => x.path.startsWith('/v2/voices?') && x.path.includes('category=premade')));
  const page = (await w.get('/more/settings')).body;
  assert.match(page, /Голоси з бібліотеки ElevenLabs працюють лише на платному тарифі/);
  const ul = page.slice(page.indexOf('voice-cands'));
  assert.ok(ul.indexOf('Jessica') >= 0 && ul.indexOf('Jessica') < ul.indexOf('Олена'), 'premade first');
  assert.match(page, /Стандартний голос/);
  // no premade voices: the library ones still come
  const w2 = await speaking();
  const realFetch = fake(w2);
  realFetch.premade = [];
  assert.equal((await w2.post('/more/voice/voices', {})).location, '/more/settings?t=saved#voice');
  assert.deepEqual(kvGet<VoiceCandidate[]>(w2.db, 'voice_candidates', []).map((c) => c.name), ['Олена', 'Софія', 'Марія']);
  // an escaped name stays escaped
  fake(w).voices[0].name = '<b>x</b>';
  await w.post('/more/voice/voices', {});
  assert.ok(!(await w.get('/more/settings')).body.includes('<b>x</b>'));
});

test('followup_pick_paid_refused', async () => {
  const w = await speaking();
  fake(w).freePlan = true;
  await w.post('/more/voice/voices', {});
  const before = getSettings(w.db);
  for (let i = 0; i < 2; i++) { // the same form twice
    assert.equal((await w.post('/more/voice/pick', { pick: '1' })).location, '/more/settings?t=voice_paid#voice');
  }
  const s = getSettings(w.db);
  assert.deepEqual([s.voiceId, s.voiceName, s.voiceSource], [before.voiceId, before.voiceName, before.voiceSource], 'not saved');
  const tts = fake(w).requests.filter((x) => x.method === 'POST' && x.path.startsWith('/v1/text-to-speech/acctlibvoice2'));
  assert.equal(tts.length, 2);
  const said = JSON.parse(tts[0].body).text as string;
  assert.equal(said, TEST_PHRASE); assert.ok([...said].length <= 20);
  assert.match((await w.get('/more/settings?t=voice_paid')).body, /працює лише на платному тарифі — його не збережено/);
  // an index that is not in the list changes nothing
  assert.equal((await w.post('/more/voice/pick', { pick: '9' })).location, '/more/settings#voice');
  assert.equal(getSettings(w.db).voiceId, before.voiceId);
});

test('followup_pick_premade_ok', async () => {
  const w = await speaking();
  fake(w).freePlan = true;
  fake(w).premade = FAKE_PREMADE.map((x) => ({ ...x }));
  await w.post('/more/voice/voices', {});
  assert.equal((await w.post('/more/voice/pick', { pick: '0' })).location, '/more/settings?t=voice_picked#voice');
  const s = getSettings(w.db);
  assert.deepEqual([s.voiceId, s.voiceName, s.voiceSource], ['premadejessica', 'Jessica', 'premadejessica']);
  assert.ok(!fake(w).requests.some((x) => x.path.startsWith('/v1/voices/add/')), 'a premade voice is not added');
  const tts = fake(w).requests.filter((x) => x.method === 'POST' && x.path.startsWith('/v1/text-to-speech/premadejessica'));
  assert.equal(tts.length, 1); assert.equal(JSON.parse(tts[0].body).text, TEST_PHRASE);
  assert.deepEqual(fake(w).history, [], 'the test phrase is deleted too');
  assert.deepEqual(queue(w), []);
});

test('followup_silent_paid_note', async () => {
  const w = await speaking();
  fake(w).freePlan = true; // her saved voice «acctvoice1» is a library voice
  const r = await w.turn('команда', { kind: 'outside' });
  assert.ok(r.say, 'the text is shown');
  assert.equal((await say(w, r.dialog, r.turn)).statusCode, 204, 'silent');
  const note = /Абелінья мовчить: обраний голос потребує платного тарифу ElevenLabs — оберіть інший/;
  assert.match((await w.get('/more/settings')).body, note);
  // a successful reply clears it
  fake(w).freePlan = false;
  assert.equal((await say(w, r.dialog, r.turn)).statusCode, 200);
  assert.doesNotMatch((await w.get('/more/settings')).body, note);
  // again silent; another (premade) voice picked → the note is gone
  fake(w).freePlan = true;
  await say(w, r.dialog, r.turn);
  assert.match((await w.get('/more/settings')).body, note);
  fake(w).premade = FAKE_PREMADE.map((x) => ({ ...x }));
  await w.post('/more/voice/voices', {});
  await w.post('/more/voice/pick', { pick: '0' });
  assert.doesNotMatch((await w.get('/more/settings')).body, note);
  assert.equal((await say(w, r.dialog, r.turn)).statusCode, 200, 'she speaks with the premade voice');
});

test('followup_reply_prompt_no_time', () => {
  assert.match(SYS_REPLY, /the cake they want, the weight and the pick-up day/);
  assert.doesNotMatch(SYS_REPLY, /day and time/);
  assert.doesNotMatch(SYS_REPLY, /\bhour\b/i);
  // the only mention of a time is the ban
  const times = SYS_REPLY.match(/[^.;]*\btime\b[^.;]*/g) ?? [];
  assert.deepEqual(times.map((x) => x.trim()), ['orders have a day only: never ask for, suggest or confirm a pick-up time']);
});

// review 1, F1: one phrase removes at most one item, and only one made right when she said it
test('followup_sweep_one_to_one', async () => {
  const w = await speaking();
  const text = 'Готово.';
  const sec = (ms: number) => Math.floor(ms / 1000);
  // P1: she says it at NOW and her item goes at once; the other project made the same text in the same voice 60 s before
  const older: FakeHistoryItem = { history_item_id: 'vidOld', request_id: 'rOld', voice_id: VOICE, text, date_unix: sec(NOW - 60_000), source: 'TTS' };
  fake(w).history.push(older);
  assert.ok(await speak(w.db, el(w), text, () => NOW));
  assert.deepEqual(ids(fake(w).history), ['vidOld'], 'hers went at once');
  assert.equal(spokenRows(w).length, 0, 'the immediate deletion used her phrase up');
  assert.equal(await sweepHistory(w.db, el(w), NOW + 10 * 60_000), 0);
  assert.deepEqual(ids(fake(w).history), ['vidOld'], 'the older item of the other project stays');
  // P2: she said it once (missed by the queue), it is swept; the other project makes it again 60 min later
  const mine = await missedItem(w, text);
  assert.equal(await sweepHistory(w.db, el(w), NOW + 10 * 60_000), 1);
  assert.ok(!fake(w).history.some((x) => x.history_item_id === mine.history_item_id));
  assert.equal(spokenRows(w).length, 0, 'the sweep used her phrase up');
  const later: FakeHistoryItem = { history_item_id: 'vidLater', request_id: 'rLater', voice_id: VOICE, text, date_unix: sec(NOW + 60 * 60_000), source: 'TTS' };
  fake(w).history.push(later);
  assert.equal(await sweepHistory(w.db, el(w), NOW + 2 * 3600_000), 0);
  assert.deepEqual(ids(fake(w).history), ['vidLater', 'vidOld']);
  // the same phrase twice → exactly two deleted, even with a third copy of the other project inside the window
  const w2 = await speaking();
  await missedItem(w2, text); await missedItem(w2, text);
  const third: FakeHistoryItem = { history_item_id: 'vidNear', request_id: 'rNear', voice_id: VOICE, text, date_unix: sec(NOW + 30_000), source: 'TTS' };
  fake(w2).history.push(third);
  assert.equal(await sweepHistory(w2.db, el(w2), NOW + 10 * 60_000), 2);
  assert.deepEqual(ids(fake(w2).history), ['vidNear']);
  assert.equal(await sweepHistory(w2.db, el(w2), NOW + 20 * 60_000), 0, 'nothing left to match');
  // window edges: 5 s before she started is still hers, 6 s before is not; 120 s after is, 121 s after is not
  for (const [off, hers] of [[-5_000, true], [-6_000, false], [120_000, true], [121_000, false]] as [number, boolean][]) {
    const w3 = await speaking();
    w3.db.prepare('INSERT INTO tts_spoken(hash, voice_id, at) VALUES (?,?,?)').run(el(w3).hash(text), VOICE, NOW);
    fake(w3).history.push({ history_item_id: 'edge', request_id: 'rEdge', voice_id: VOICE, text, date_unix: sec(NOW + off), source: 'TTS' });
    assert.equal(await sweepHistory(w3.db, el(w3), NOW + 30 * 60_000), hers ? 1 : 0, `offset ${off} ms`);
  }
});

test('followup_queue_retry_uses_phrase_up', async () => {
  const w = await speaking();
  const text = 'Добре, записала';
  fake(w).lagging = true;
  await speak(w.db, el(w), text, () => NOW);
  fake(w).lagging = false; fake(w).settle();
  assert.equal(spokenRows(w).length, 1);
  assert.equal(await sweepHistory(w.db, el(w), NOW + 10 * 60_000), 0, 'a queued generation is left to the queue');
  w.db.prepare('UPDATE tts_cleanup SET next_at = 0').run();
  w.db.prepare("UPDATE kv SET value = ? WHERE key = 'tts_sweep_at'").run(String(NOW + 10 * 60_000));
  assert.equal(await cleanupPass(w.db, el(w), NOW + 11 * 60_000), 1);
  assert.equal(spokenRows(w).length, 0, 'the retry used the phrase up');
  fake(w).history.push({ history_item_id: 'other', request_id: 'ro', voice_id: VOICE, text, date_unix: Math.floor(NOW / 1000), source: 'TTS' });
  assert.equal(await sweepHistory(w.db, el(w), NOW + 20 * 60_000), 0);
  assert.deepEqual(ids(fake(w).history), ['other']);
});

// review 1, F3
test('followup_pick_index_strict', async () => {
  const w = await speaking();
  await w.post('/more/voice/voices', {});
  const before = getSettings(w.db).voiceId;
  for (const pick of ['', ' 1', '1.0', '-1', '100', 'abc']) assert.equal((await w.post('/more/voice/pick', { pick })).status, 400, JSON.stringify(pick));
  // a repeated field counts as its last value everywhere in the app (body()); an empty last value is refused too
  const arr = await w.app.inject({ method: 'POST', url: '/more/voice/pick', headers: { cookie: w.cookie, origin: 'http://localhost:3999', 'content-type': 'application/json' }, payload: JSON.stringify({ pick: [''] }) });
  assert.equal(arr.statusCode, 400);
  assert.equal(getSettings(w.db).voiceId, before, 'nothing saved');
  assert.ok(!fake(w).requests.some((x) => x.path.startsWith('/v1/text-to-speech/')), 'no test phrase spoken');
  assert.equal((await w.post('/more/voice/pick', { pick: '1' })).location, '/more/settings?t=voice_picked#voice');
});
