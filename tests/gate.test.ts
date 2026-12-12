// The Jev gate inside runChat (plan T2): routing, window, failures, safety net, privacy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NOW, TODAY } from './helpers.ts';
import { talk, AGREE } from './chatkit.ts';
import { runChat, recheckGated, getProposal, jevState } from '../src/domain/proposals.ts';
import { FakeAi } from '../src/ai/client.ts';
import { JevHttp, jevStatus } from '../src/ai/jev.ts';
import { fakeJev } from '../src/ai/jevFake.ts';
import { saveSettings } from '../src/domain/settings.ts';
import { setHidden } from '../src/domain/sync.ts';
import { createOrder } from '../src/domain/orders.ts';
import { cakeId } from './helpers.ts';
import { setLogSink } from '../src/lib/log.ts';
import type { DB } from '../src/db/index.ts';

const setup = () => {
  const db = freshDb(); const ai = new FakeAi(db, () => NOW); const f = fakeJev();
  const jev = new JevHttp(db, f.state.key, () => NOW, f.fetch);
  return { db, ai, f, jev };
};
const agreements = (ai: FakeAi) => ai.calls.filter((c) => c.task === 'proposal' || c.task === 'history').length;

test('gate_off_without_key', async () => {
  const db = freshDb(); const ai = new FakeAi(db, () => NOW);
  const chatId = talk(db, 'whatsapp', AGREE);
  const pid = await runChat(db, ai, chatId, { now: NOW, jev: null });
  assert.ok(pid, 'OpenAI decides alone and proposes');
  assert.equal(agreements(ai), 1);
  assert.equal(getProposal(db, pid!)!.confidence, null, 'no gate, no confidence');
  assert.equal(jevStatus(db), null);
});

test('jev_state_minimised', async () => {
  const { db, ai, f, jev } = setup();
  const chatId = talk(db, 'whatsapp', AGREE, { title: 'Ana Silva +351 912 345 678' });
  db.prepare("UPDATE chats SET phone = '+351912345678', handle = '@ana.s' WHERE id = ?").run(chatId);
  createOrder(db, { cakeId: cakeId(db, 'kyivskiy'), weightG: 1000, dueDate: '2026-12-24', dueTime: '10:00', clientName: 'Ana Silva' }, { now: NOW, today: TODAY });
  await runChat(db, ai, chatId, { now: NOW, jev });
  const st = f.state.requests[0].body.state as string;
  const ls = st.split('\n');
  assert.match(ls[0], /^(Відкриті замовлення|Відкритих замовлень немає)/);
  assert.match(ls[1], /^\[2026-12-11 \d{2}:\d{2}\] клієнт: Olá! Queria um fraisier/);
  assert.match(ls[2], /^\[2026-12-11 \d{2}:\d{2}\] ми: Combinado!/);
  for (const pii of ['Ana', 'Silva', '912', '+351', '@ana']) assert.ok(!st.includes(pii), `no ${pii} in the state`);
  // voice transcripts go in; deleted messages do not
  const m = jevState([{ id: 1, chat_id: chatId, external_id: 'x', direction: 'in', sender: 'Ana', text: '', media_kind: 'voice', media_path: null, transcript: 'quero bolo', sent_at: NOW, edited_at: null, deleted_at: null, order_id: null, backfill: 0, handled: 0, translation_uk: null, lang: null }], []);
  assert.match(m, /клієнт:  \[голосове: quero bolo\]/);
});

test('window_30_boundary', async () => {
  for (const [n, sent] of [[29, 29], [30, 30], [31, 30]]) {
    const { db, ai, f, jev } = setup();
    const lines: ['in' | 'out', string][] = [];
    for (let i = 0; i < n - 1; i++) lines.push(['in', `mensagem ${i} bolo`]);
    lines.push(['out', 'Combinado!']);
    const chatId = talk(db, 'whatsapp', lines, { chat: `c${n}` });
    await runChat(db, ai, chatId, { now: NOW, jev });
    const st = f.state.requests[0].body.state as string;
    assert.equal(st.split('\n').length - 1, sent, `${n} unlinked → ${sent} sent to Jev`);
    const call = ai.calls.find((c) => c.task === 'proposal')!.input as { lines: unknown[] };
    assert.equal(call.lines.length, sent, 'OpenAI gets the same window');
    if (n === 31) assert.ok(!st.includes('mensagem 0 '), 'the oldest drops out');
  }
});

test('window_empty_skips_both', async () => {
  const { db, ai, f, jev } = setup();
  const chatId = talk(db, 'whatsapp', AGREE);
  db.prepare('UPDATE messages SET handled = 1 WHERE chat_id = ?').run(chatId);
  assert.equal(await runChat(db, ai, chatId, { now: NOW, jev }), null);
  assert.equal(f.state.requests.length, 0); assert.equal(agreements(ai), 0);
  assert.equal(await runChat(db, ai, chatId, { now: NOW, jev, force: true }), null, 'forced: still nothing to look at');
  assert.equal(agreements(ai), 0);
});

test('gate_threshold_boundaries', async () => {
  const cases: [number, number, boolean][] = [[0.34, 0.34, false], [0.35, 0.1, true], [0.36, 0.1, true], [0.1, 0.35, true], [0.1, 0.34, false]];
  for (const [agreed, cop, runs] of cases) {
    const { db, ai, f, jev } = setup();
    f.state.fixed = { agreed, change_or_paid: cop };
    const chatId = talk(db, 'whatsapp', AGREE);
    const pid = await runChat(db, ai, chatId, { now: NOW, jev });
    assert.equal(agreements(ai), runs ? 1 : 0, `agreed ${agreed} / change ${cop} → OpenAI ${runs ? 'runs' : 'skipped'}`);
    const chat = db.prepare('SELECT jev_last, gate_skipped_on FROM chats WHERE id = ?').get(chatId) as { jev_last: string; gate_skipped_on: string | null };
    assert.equal(JSON.parse(chat.jev_last).routed, runs);
    assert.equal(chat.gate_skipped_on, runs ? null : TODAY);
    if (runs && agreed >= 0.35) assert.equal(getProposal(db, pid!)!.confidence, agreed, 'the routing score is stored');
  }
  // the threshold is read on every update (no restart)
  const { db, ai, f, jev } = setup();
  f.state.fixed = { agreed: 0.2, change_or_paid: 0.1 };
  saveSettings(db, { jevThreshold: 0.2 });
  await runChat(db, ai, talk(db, 'whatsapp', AGREE), { now: NOW, jev });
  assert.equal(agreements(ai), 1, '0,2 ≥ 0,2 after the owner lowered it');
});

test('gate_failure_routes_to_openai', async () => {
  setLogSink(() => {});
  for (const step of [{ status: 500 }, { status: 401 }, { status: 200, body: { answers: {} } }]) {
    const { db, ai, f, jev } = setup();
    f.state.script.push(step as never);
    const pid = await runChat(db, ai, talk(db, 'whatsapp', AGREE), { now: NOW, jev });
    assert.ok(pid, `${JSON.stringify(step)}: OpenAI ran instead`);
    assert.equal(jevStatus(db)!.status, 'error');
  }
  const { db, ai, f, jev } = setup();
  f.state.script.push({ status: 429, retryAfter: '30' });
  await runChat(db, ai, talk(db, 'whatsapp', AGREE, { chat: 'a' }), { now: NOW, jev });
  await runChat(db, ai, talk(db, 'whatsapp', AGREE, { chat: 'b' }), { now: NOW + 1000, jev });
  assert.equal(f.state.requests.length, 1, 'paused: the second chat is not sent to Jev');
  assert.equal(agreements(ai), 2, 'both went to OpenAI');
  assert.equal(jevStatus(db)!.err, 'jev_http_429', 'one status: the pause does not overwrite it');
});

test('daily_safety_net', async () => {
  const { db, ai, f, jev } = setup();
  f.state.fixed = { agreed: 0.1, change_or_paid: 0.1 };
  const gated = talk(db, 'whatsapp', AGREE, { chat: 'g' });
  const other = talk(db, 'whatsapp', [['in', 'Olá, bolo?']], { chat: 'o' });
  await runChat(db, ai, gated, { now: NOW, jev });
  assert.equal(agreements(ai), 0);
  db.prepare('UPDATE chats SET ai_checked_upto = 999999 WHERE id = ?').run(other);
  assert.equal(await recheckGated(db, ai, { now: NOW }), 1, 'only the gated chat');
  assert.equal(agreements(ai), 1);
  assert.equal((ai.calls.find((c) => c.task === 'proposal')!.input as { lines: { text: string }[] }).lines.length, 2);
  assert.ok(db.prepare("SELECT 1 FROM proposals WHERE chat_id = ? AND kind = 'new'").get(gated), 'the missed order is found');
  assert.equal((db.prepare('SELECT gate_skipped_on g FROM chats WHERE id = ?').get(gated) as { g: string | null }).g, null);
  assert.equal(await recheckGated(db, ai, { now: NOW }), 0, 'once');
});

test('history_not_gated', async () => {
  const { db, ai, f, jev } = setup();
  const chatId = talk(db, 'whatsapp', AGREE, { backfill: true });
  const pid = await runChat(db, ai, chatId, { now: NOW, jev });
  assert.equal(f.state.requests.length, 0, 'backfill is not sent to Jev');
  assert.equal(getProposal(db, pid!)!.kind, 'maybe_existing');
});

test('hidden_chat_never_sent', async () => {
  const { db, ai, f, jev } = setup();
  const chatId = talk(db, 'whatsapp', [...AGREE, ['in', 'Thank you so much for the cake']]);
  setHidden(db, chatId, true);
  assert.equal(await runChat(db, ai, chatId, { now: NOW, jev }), null);
  assert.equal(await runChat(db, ai, chatId, { now: NOW, jev, force: true }), null);
  const { translateIncoming } = await import('../src/domain/translate.ts');
  await translateIncoming(db, ai);
  assert.equal(f.state.requests.length, 0); assert.equal(ai.calls.length, 0, 'no OpenAI call of any kind');
});

void ({} as DB);
