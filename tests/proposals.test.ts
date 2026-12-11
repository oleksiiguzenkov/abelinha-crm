import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NOW, TODAY, cakeId } from './helpers.ts';
import { talk, AGREE } from './chatkit.ts';
import { runChat, proposalInput, getProposal, confirmProposal, snoozeProposal, rejectProposal, applyChange } from '../src/domain/proposals.ts';
import { FakeAi } from '../src/ai/client.ts';
import { getOrder, closeOrder, previewQuote } from '../src/domain/orders.ts';
import { setCakeArchived } from '../src/domain/catalog.ts';
import { registerChannel, setAdapter } from '../src/channels/registry.ts';
import { FakeAdapter } from '../src/channels/adapters.ts';
import type { DB } from '../src/db/index.ts';

const n = (db: DB, sql: string, ...a: unknown[]) => (db.prepare(sql).get(...a) as { n: number }).n;

async function agreed(db: DB, ai: FakeAi) {
  const chatId = talk(db, 'whatsapp', AGREE);
  const pid = await runChat(db, ai, chatId, { now: NOW });
  assert.ok(pid, 'a proposal is created');
  return { chatId, pid: pid! };
}
function confirm(db: DB, pid: number, token = 'tok-1') {
  return confirmProposal(db, pid, proposalInput(db, getProposal(db, pid)!), { now: NOW, today: TODAY, formToken: token, expectedPriceCents: null });
}

test('confirm_creates_and_links', async () => {
  const db = freshDb(); const ai = new FakeAi(db, () => NOW);
  const { chatId, pid } = await agreed(db, ai);
  const p = getProposal(db, pid)!;
  assert.equal(p.kind, 'new');
  const input = proposalInput(db, p);
  assert.equal(input.cakeId, cakeId(db, 'fraisier'));
  assert.equal(input.weightG, 2000);
  assert.equal(input.dueDate, '2026-12-20');
  assert.equal(input.dueTime, '15:00');
  assert.equal(input.packagingCents, 400);
  const r = confirm(db, pid);
  const o = getOrder(db, r.orderId)!;
  assert.equal(o.chat_id, chatId);
  assert.equal(o.source, 'ai');
  assert.equal(o.channel, 'whatsapp');
  assert.equal(o.weight_g, 2000);
  assert.equal(n(db, 'SELECT COUNT(*) AS n FROM messages WHERE chat_id = ? AND order_id = ?', chatId, r.orderId), 2);
  assert.equal(getProposal(db, pid)!.status, 'accepted');
  assert.ok(o.client_id, 'a client is attached from the chat');
});

test('double_confirm_one_order', async () => {
  const db = freshDb(); const ai = new FakeAi(db, () => NOW);
  const { pid } = await agreed(db, ai);
  const a = confirm(db, pid, 'tok-same');
  const b = confirm(db, pid, 'tok-same');
  const c = confirm(db, pid, 'tok-other-tab');
  assert.equal(a.orderId, b.orderId);
  assert.equal(a.orderId, c.orderId);
  assert.equal(b.existed, true);
  assert.equal(n(db, 'SELECT COUNT(*) AS n FROM orders'), 1);
});

test('linked_chat_only_changes', async () => {
  const db = freshDb(); const ai = new FakeAi(db, () => NOW);
  const { pid } = await agreed(db, ai);
  confirm(db, pid);
  talk(db, 'whatsapp', [['in', 'Obrigada! Até dia 20'], ['out', 'Combinado, obrigada!']]);
  const chatId = getProposal(db, pid)!.chat_id;
  assert.equal(await runChat(db, ai, chatId, { now: NOW }), null, 'restating the same agreement proposes nothing');
  talk(db, 'whatsapp', [['in', 'Podemos mudar para 3 kg em vez de 2?'], ['out', 'Claro, combinado']]);
  const cid = await runChat(db, ai, chatId, { now: NOW });
  assert.ok(cid);
  assert.equal(getProposal(db, cid!)!.kind, 'change');
  assert.equal(n(db, "SELECT COUNT(*) AS n FROM proposals WHERE kind = 'new'"), 1);
  assert.equal(n(db, 'SELECT COUNT(*) AS n FROM orders'), 1);
});

test('second_agreement_flagged', async () => {
  const db = freshDb(); const ai = new FakeAi(db, () => NOW);
  const { chatId, pid } = await agreed(db, ai);
  confirm(db, pid);
  talk(db, 'whatsapp', [['in', 'Queria mais um fraisier de 1 kg para 2027-01-10'], ['out', 'Combinado!']]);
  const p2 = await runChat(db, ai, chatId, { now: NOW });
  assert.ok(p2);
  const p = getProposal(db, p2!)!;
  assert.equal(p.kind, 'new');
  assert.equal(p.another, 1);
  assert.equal(proposalInput(db, p).dueDate, '2027-01-10');
});

test('snooze_until_new_message', async () => {
  const db = freshDb(); const ai = new FakeAi(db, () => NOW);
  const { chatId, pid } = await agreed(db, ai);
  snoozeProposal(db, pid, NOW);
  assert.equal(getProposal(db, pid)!.status, 'snoozed');
  await runChat(db, ai, chatId, { now: NOW });
  assert.equal(getProposal(db, pid)!.status, 'snoozed', 'no new message: stays hidden');
  talk(db, 'whatsapp', [['in', 'Então fica para dia 20?']]);
  await runChat(db, ai, chatId, { now: NOW });
  assert.equal(getProposal(db, pid)!.status, 'open', 'a newer message shows it again');
  assert.equal(n(db, 'SELECT COUNT(*) AS n FROM proposals'), 1);
});

test('reject_stores_negative_example', async () => {
  const db = freshDb(); const ai = new FakeAi(db, () => NOW);
  const { chatId, pid } = await agreed(db, ai);
  rejectProposal(db, pid, NOW);
  assert.equal(getProposal(db, pid)!.status, 'rejected');
  const neg = db.prepare('SELECT fingerprint, excerpt FROM negative_examples').all() as { fingerprint: string; excerpt: string }[];
  assert.equal(neg.length, 1);
  assert.match(neg[0].excerpt, /fraisier de 2 kg/);
  talk(db, 'whatsapp', [['in', 'Olá! Queria um fraisier de 2 kg para 2026-12-20 às 15:00'], ['out', 'Combinado!']]);
  assert.equal(await runChat(db, ai, chatId, { now: NOW }), null);
  assert.equal(n(db, 'SELECT COUNT(*) AS n FROM proposals'), 1);
  const last = ai.calls.filter((c) => c.task === 'proposal').at(-1)!.input as { negatives: string[] };
  assert.ok(last.negatives.some((x) => /fraisier de 2 kg/.test(x)), 'the negative example goes into the prompt');
});

test('history_import_no_proposals', async () => {
  const db = freshDb(); const ai = new FakeAi(db, () => NOW);
  const past = talk(db, 'telegram', [['in', 'Queria um fraisier de 2 kg para 2026-11-30'], ['out', 'Combinado']], { chat: 'old', backfill: true, at: NOW - 5 * 86400_000 });
  const future = talk(db, 'telegram', [['in', 'Queria um fraisier de 2 kg para 2026-12-24'], ['out', 'Combinado']], { chat: 'fut', backfill: true, at: NOW - 5 * 86400_000 });
  assert.equal(await runChat(db, ai, past, { now: NOW }), null);
  const m = await runChat(db, ai, future, { now: NOW });
  assert.ok(m);
  assert.equal(getProposal(db, m!)!.kind, 'maybe_existing');
  assert.equal(n(db, "SELECT COUNT(*) AS n FROM proposals WHERE kind = 'new'"), 0);
  assert.equal(n(db, 'SELECT COUNT(*) AS n FROM orders'), 0);
  assert.equal(ai.calls.every((c) => c.task === 'history'), true);
});

async function withChange(db: DB, ai: FakeAi) {
  const { chatId, pid } = await agreed(db, ai);
  const orderId = confirm(db, pid).orderId;
  talk(db, 'whatsapp', [['in', 'Podemos mudar para 3 kg em vez de 2?'], ['out', 'Claro, combinado']]);
  const cid = (await runChat(db, ai, chatId, { now: NOW }))!;
  return { chatId, orderId, cid };
}

test('change_apply_writes_event', async () => {
  const db = freshDb(); const ai = new FakeAi(db, () => NOW);
  const { orderId, cid } = await withChange(db, ai);
  const before = getOrder(db, orderId)!;
  const eventsBefore = n(db, "SELECT COUNT(*) AS n FROM order_events WHERE order_id = ? AND kind = 'changed'", orderId);
  applyChange(db, cid, { weightG: 3000 }, before.version, { now: NOW, today: TODAY });
  const after = getOrder(db, orderId)!;
  assert.equal(after.weight_g, 3000);
  assert.equal(after.version, before.version + 1);
  assert.equal(n(db, "SELECT COUNT(*) AS n FROM order_events WHERE order_id = ? AND kind = 'changed'", orderId), eventsBefore + 1);
  const ev = db.prepare("SELECT text, before_json, after_json FROM order_events WHERE order_id = ? AND kind = 'changed' ORDER BY id DESC LIMIT 1").get(orderId) as { text: string; before_json: string; after_json: string };
  assert.match(ev.text, /зміна з чату/);
  assert.match(ev.before_json, /2000/);
  assert.match(ev.after_json, /3000/);
  assert.equal(getProposal(db, cid)!.status, 'accepted');
  // applying twice is refused, nothing changes
  assert.throws(() => applyChange(db, cid, { weightG: 4000 }, after.version, { now: NOW, today: TODAY }), /оброблено|proposal_closed/);
  assert.equal(getOrder(db, orderId)!.weight_g, 3000);
  // a stale version is refused
  const { cid: cid2 } = await (async () => { talk(db, 'whatsapp', [['in', 'Desculpe, mudar para 2,5 kg em vez de 3?'], ['out', 'Claro']]); return { cid: (await runChat(db, ai, getOrder(db, orderId)!.chat_id!, { now: NOW }))! }; })();
  assert.throws(() => applyChange(db, cid2, { weightG: 2500 }, before.version, { now: NOW, today: TODAY }), /іншому пристрої|stale/);
  assert.equal(getOrder(db, orderId)!.weight_g, 3000);
});

test('change_never_autosends', async () => {
  const db = freshDb(); const ai = new FakeAi(db, () => NOW);
  const wa = new FakeAdapter({ id: 'whatsapp', label: 'WhatsApp', short: 'WA', color: '#1F8A4C' });
  registerChannel(wa.info, wa); setAdapter(wa);
  const { orderId, cid } = await withChange(db, ai);
  applyChange(db, cid, { weightG: 3000 }, getOrder(db, orderId)!.version, { now: NOW, today: TODAY });
  assert.equal(n(db, 'SELECT COUNT(*) AS n FROM outbox'), 0);
  assert.equal(wa.sent.length, 0);
  assert.equal(ai.calls.some((c) => c.task === 'reply'), false);
});

test('change_after_close_note_only', async () => {
  const db = freshDb(); const ai = new FakeAi(db, () => NOW);
  const { chatId, pid } = await agreed(db, ai);
  const orderId = confirm(db, pid).orderId;
  closeOrder(db, orderId, { realWeightG: 2100, method: 'mbway' }, getOrder(db, orderId)!.version, { now: NOW, today: TODAY });
  talk(db, 'whatsapp', [['in', 'Podemos mudar para 3 kg em vez de 2?'], ['out', 'Claro, combinado']]);
  assert.equal(await runChat(db, ai, chatId, { now: NOW }), null);
  assert.equal(n(db, "SELECT COUNT(*) AS n FROM proposals WHERE kind = 'change'"), 0);
  const note = db.prepare("SELECT text FROM order_events WHERE order_id = ? AND kind = 'note'").get(orderId) as { text: string };
  assert.match(note.text, /після закриття/);
  assert.equal(getOrder(db, orderId)!.real_weight_g, 2100);
});

test('confirm_revalidates', async () => {
  const db = freshDb(); const ai = new FakeAi(db, () => NOW);
  const { pid } = await agreed(db, ai);
  const input = proposalInput(db, getProposal(db, pid)!);
  const shown = previewQuote(db, input).priceCents;
  // price changed between preview and confirm
  db.prepare('UPDATE cakes SET price_cents = price_cents + 500 WHERE id = ?').run(input.cakeId);
  assert.throws(() => confirmProposal(db, pid, input, { now: NOW, today: TODAY, formToken: 't-a', expectedPriceCents: shown }), (e: { status?: number }) => e.status === 409);
  assert.equal(n(db, 'SELECT COUNT(*) AS n FROM orders'), 0);
  assert.equal(getProposal(db, pid)!.status, 'open');
  // cake archived between preview and confirm
  setCakeArchived(db, input.cakeId, true);
  assert.throws(() => confirmProposal(db, pid, input, { now: NOW, today: TODAY, formToken: 't-b', expectedPriceCents: null }), (e: { status?: number }) => e.status === 409);
  assert.equal(n(db, 'SELECT COUNT(*) AS n FROM orders'), 0);
  assert.equal(getProposal(db, pid)!.status, 'open');
});

test('slice_request_adds_to_sale', async () => {
  const { createSliceBake, bakeLines } = await import('../src/domain/bakes.ts');
  const { acceptSliceRequest } = await import('../src/domain/proposals.ts');
  const db = freshDb(); const ai = new FakeAi(db, () => NOW);
  const cake = cakeId(db, 'napoleao-classico');
  // no active sale: a slice request proposes nothing
  const c0 = talk(db, 'telegram', [['in', 'Olá! Queria 3 fatias do bolo napoleão']], { chat: 'c0', title: 'Zé' });
  assert.equal(await runChat(db, ai, c0, { now: NOW }), null);
  const sale = createSliceBake(db, { cakeId: cake, weightG: 2400, dueDate: '2026-12-19', dueTime: '12:00' }, { now: NOW, today: TODAY });
  const chatId = talk(db, 'whatsapp', [['in', 'Olá! Queria 3 fatias do bolo napoleão, por favor']]);
  const pid = await runChat(db, ai, chatId, { now: NOW });
  const p = getProposal(db, pid!)!;
  assert.equal(p.kind, 'slice', '«додати до розпродажу», not a new cake');
  assert.equal(p.bake_id, sale);
  assert.equal(n(db, "SELECT COUNT(*) n FROM proposals WHERE kind = 'new'"), 0);
  assert.equal(n(db, 'SELECT COUNT(*) n FROM orders'), 0, 'nothing created before the owner confirms');
  const r = acceptSliceRequest(db, pid!, { now: NOW, today: TODAY });
  const again = acceptSliceRequest(db, pid!, { now: NOW, today: TODAY });
  assert.equal(again.orderId, r.orderId, 'double accept → one line');
  const lines = bakeLines(db, sale);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].slices, 3); assert.equal(lines[0].chat_id, chatId); assert.equal(lines[0].channel, 'whatsapp');
});

test('group_slice_requests', async () => {
  const { createSliceBake, bakeLines } = await import('../src/domain/bakes.ts');
  const { sliceRequests, acceptAllSliceRequests } = await import('../src/domain/proposals.ts');
  const db = freshDb(); const ai = new FakeAi(db, () => NOW);
  const sale = createSliceBake(db, { cakeId: cakeId(db, 'napoleao-classico'), weightG: 2400, dueDate: '2026-12-19', dueTime: '12:00' }, { now: NOW, today: TODAY });
  const a = talk(db, 'whatsapp', [['in', 'Olá, 2 fatias do bolo para mim']], { chat: 'a', title: 'Rita' });
  const b = talk(db, 'telegram', [['in', 'Добрий день, 4 шматочки торта, будь ласка']], { chat: 'b', title: 'Оля' });
  await runChat(db, ai, a, { now: NOW }); await runChat(db, ai, b, { now: NOW });
  const found = sliceRequests(db, sale);
  assert.equal(found.length, 2, '«ШІ знайшов у чатах ще 2 запити»');
  assert.deepEqual(found.map((f) => f.slices), [2, 4]);
  const r = acceptAllSliceRequests(db, sale, { now: NOW, today: TODAY });
  assert.equal(r.added, 2);
  assert.deepEqual(bakeLines(db, sale).map((o) => [o.channel, o.slices]), [['whatsapp', 2], ['telegram', 4]]);
  assert.equal(sliceRequests(db, sale).length, 0);
});
