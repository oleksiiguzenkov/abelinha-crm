// Messages belong to orders (plan T2): linking on create / change / payment, handled on reject, migration, erasure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { freshDb, NOW, TODAY, cakeId } from './helpers.ts';
import { talk, AGREE } from './chatkit.ts';
import { runChat, proposalInput, getProposal, confirmProposal, rejectProposal, applyChange, acceptPaid } from '../src/domain/proposals.ts';
import { FakeAi } from '../src/ai/client.ts';
import { createOrder, getOrder, deleteOrder, cancelOrder, orderToInput } from '../src/domain/orders.ts';
import { linkMessage, unlinkMessage, windowMessages } from '../src/domain/messageLinks.ts';
import { eraseChat, exportClient, reapplyLedger } from '../src/domain/privacy.ts';
import { MIGRATIONS } from '../src/db/migrations.ts';
import { DomainError } from '../src/domain/catalog.ts';
import type { DB } from '../src/db/index.ts';

const links = (db: DB, chatId: number) => (db.prepare('SELECT id, order_id, handled FROM messages WHERE chat_id = ? ORDER BY id').all(chatId) as { id: number; order_id: number | null; handled: number }[]);
const ctx = { now: NOW, today: TODAY };
const confirm = (db: DB, pid: number, token = 't1') => confirmProposal(db, pid, proposalInput(db, getProposal(db, pid)!), { ...ctx, formToken: token, expectedPriceCents: null });

test('ingest_no_autolink', async () => {
  const db = freshDb(); const ai = new FakeAi(db, () => NOW);
  const chatId = talk(db, 'whatsapp', AGREE);
  const pid = (await runChat(db, ai, chatId, { now: NOW }))!;
  const { orderId } = confirm(db, pid);
  talk(db, 'whatsapp', [['in', 'Obrigada! Posso pagar amanhã?']]);
  const last = links(db, chatId).at(-1)!;
  assert.equal(last.order_id, null, 'a new message stays free even with an open order');
  assert.equal(getOrder(db, orderId)!.status, 'new');
});

test('confirm_links_up_to_anchor', async () => {
  const db = freshDb(); const ai = new FakeAi(db, () => NOW);
  const chatId = talk(db, 'whatsapp', AGREE);
  const pid = (await runChat(db, ai, chatId, { now: NOW }))!;
  const anchor = getProposal(db, pid)!.anchor_message_id!;
  // a message after the anchor, and one the owner linked to another order meanwhile
  talk(db, 'whatsapp', [['in', 'E uma vela, por favor']]);
  const other = createOrder(db, { cakeId: cakeId(db, 'kyivskiy'), weightG: 1000, dueDate: '2026-12-24', dueTime: '10:00', chatId }, ctx).id;
  db.prepare('UPDATE messages SET order_id = NULL WHERE chat_id = ?').run(chatId);
  const first = links(db, chatId)[0].id;
  linkMessage(db, chatId, first, other);
  const { orderId } = confirm(db, pid);
  const l = links(db, chatId);
  assert.equal(l[0].order_id, other, 'the owner\'s own link is kept');
  for (const m of l.slice(1)) assert.equal(m.order_id, m.id <= anchor ? orderId : null, `message ${m.id}`);
  // the same confirm again (double click) is one order and changes nothing
  assert.equal(confirm(db, pid).orderId, orderId);
});

test('manual_order_links_existing', () => {
  const db = freshDb();
  const chatId = talk(db, 'whatsapp', AGREE);
  const id = createOrder(db, { cakeId: cakeId(db, 'fraisier'), weightG: 2000, dueDate: '2026-12-20', dueTime: '15:00', chatId }, ctx).id;
  assert.deepEqual(links(db, chatId).map((m) => m.order_id), [id, id]);
  talk(db, 'whatsapp', [['in', 'Obrigada!']]);
  assert.equal(links(db, chatId).at(-1)!.order_id, null);
});

test('change_and_paid_link', async () => {
  const db = freshDb(); const ai = new FakeAi(db, () => NOW);
  const chatId = talk(db, 'whatsapp', AGREE);
  const { orderId } = confirm(db, (await runChat(db, ai, chatId, { now: NOW }))!);
  talk(db, 'whatsapp', [['in', 'Podemos mudar para 3 kg em vez de 2?'], ['out', 'Claro, combinado']]);
  const cid = (await runChat(db, ai, chatId, { now: NOW }))!;
  assert.equal(getProposal(db, cid)!.kind, 'change');
  assert.equal(getProposal(db, cid)!.order_id, orderId, 'the change refers to the open order given as context');
  const o = getOrder(db, orderId)!;
  applyChange(db, cid, { ...orderToInput(o), weightG: 3000 }, o.version, ctx);
  assert.ok(links(db, chatId).every((m) => m.order_id === orderId), 'the change conversation joins the order');
  talk(db, 'whatsapp', [['in', 'Paguei agora por MB Way']]);
  const pp = (await runChat(db, ai, chatId, { now: NOW }))!;
  assert.equal(getProposal(db, pp)!.kind, 'paid');
  assert.equal(windowMessages(db, chatId).length, 1);
  assert.equal(acceptPaid(db, pp, NOW), orderId);
  assert.equal(getProposal(db, pp)!.status, 'accepted');
  assert.equal(windowMessages(db, chatId).length, 0, 'the payment message joins the order');
  assert.equal(acceptPaid(db, pp, NOW), orderId, 'a second press is harmless');
  rejectProposal(db, cid, NOW); // a decided change stays decided
});

test('delete_order_unlinks', () => {
  const db = freshDb();
  const chatId = talk(db, 'whatsapp', AGREE);
  const id = createOrder(db, { cakeId: cakeId(db, 'fraisier'), weightG: 2000, dueDate: '2026-12-20', dueTime: '15:00', chatId }, ctx).id;
  deleteOrder(db, id, getOrder(db, id)!.version);
  assert.ok(links(db, chatId).every((m) => m.order_id === null));
  assert.equal(windowMessages(db, chatId).length, 2, 'back in the window');
});

test('cancel_keeps_links', () => {
  const db = freshDb();
  const chatId = talk(db, 'whatsapp', AGREE);
  const id = createOrder(db, { cakeId: cakeId(db, 'fraisier'), weightG: 2000, dueDate: '2026-12-20', dueTime: '15:00', chatId }, ctx).id;
  cancelOrder(db, id, { kind: 'keep' }, getOrder(db, id)!.version, ctx);
  assert.ok(links(db, chatId).every((m) => m.order_id === id));
});

test('reject_marks_handled', async () => {
  const db = freshDb(); const ai = new FakeAi(db, () => NOW);
  const chatId = talk(db, 'whatsapp', AGREE);
  const pid = (await runChat(db, ai, chatId, { now: NOW }))!;
  rejectProposal(db, pid, NOW);
  assert.ok(links(db, chatId).every((m) => m.handled === 1 && m.order_id === null));
  const n = ai.calls.length;
  assert.equal(await runChat(db, ai, chatId, { now: NOW, force: true }), null);
  assert.equal(ai.calls.length, n, 'nothing left to look at');
  talk(db, 'whatsapp', [['in', 'Olá de novo, bolo de chocolate?']]);
  await runChat(db, ai, chatId, { now: NOW });
  const seen = (ai.calls.at(-1)!.input as { lines: { text: string }[] }).lines.map((l) => l.text);
  assert.deepEqual(seen, ['Olá de novo, bolo de chocolate?'], 'only the later message');
});

test('manual_link_unlink', () => {
  const db = freshDb();
  const chatId = talk(db, 'whatsapp', AGREE);
  const otherChat = talk(db, 'telegram', [['in', 'Olá bolo']], { chat: 'x' });
  const id = createOrder(db, { cakeId: cakeId(db, 'fraisier'), weightG: 2000, dueDate: '2026-12-20', dueTime: '15:00', chatId }, ctx).id;
  const foreign = createOrder(db, { cakeId: cakeId(db, 'fraisier'), weightG: 2000, dueDate: '2026-12-20', dueTime: '15:00', chatId: otherChat }, ctx).id;
  const m = links(db, chatId)[1];
  unlinkMessage(db, chatId, m.id);
  assert.equal(links(db, chatId)[1].order_id, null);
  assert.ok((db.prepare('SELECT ai_checked_upto a FROM chats WHERE id = ?').get(chatId) as { a: number }).a < m.id, 'the AI looks again');
  assert.throws(() => linkMessage(db, chatId, m.id, foreign), (e) => e instanceof DomainError && e.status === 400);
  const otherMsg = links(db, otherChat)[0].id;
  assert.throws(() => linkMessage(db, chatId, otherMsg, id), (e) => e instanceof DomainError && e.status === 404);
  linkMessage(db, chatId, m.id, id);
  assert.equal(links(db, chatId)[1].order_id, id);
});

test('migration_relinks_existing', () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  for (let i = 0; i < 11; i++) db.exec(MIGRATIONS[i]);
  db.pragma('user_version = 11');
  db.exec("INSERT INTO channels(id) VALUES ('whatsapp'); INSERT INTO chats(id, channel, external_id) VALUES (1, 'whatsapp', 'a');");
  const mk = (id: number, created: number) => db.prepare(`INSERT INTO orders(id, chat_id, cake_name, unit, unit_price_cents, due_date, due_time, status, created_at, updated_at) VALUES (?,1,'Торт','kg',1000,'2026-12-20','10:00','new',?,?)`).run(id, created, created);
  mk(10, 1000); mk(20, 2000);
  const msg = (id: number, at: number, orderId: number | null) => db.prepare("INSERT INTO messages(id, chat_id, external_id, direction, text, sent_at, order_id) VALUES (?,1,?,'in','t',?,?)").run(id, `e${id}`, at, orderId);
  msg(1, 500, null); msg(2, 1000, 10); msg(3, 1500, 10); msg(4, 2500, 20);
  for (let i = 11; i < MIGRATIONS.length; i++) db.exec(MIGRATIONS[i]);
  const rows = db.prepare('SELECT id, order_id FROM messages ORDER BY id').all() as { id: number; order_id: number | null }[];
  assert.deepEqual(rows.map((r) => r.order_id), [10, 10, 20, null], 'up to each order\'s creation; after the last order free; old auto-links undone');
  assert.equal((db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name = 'cooking_ticks'").get() as { n: number }).n, 0, 'ticks dropped');
});

test('erase_clears_new_data', async () => {
  const db = freshDb(); const ai = new FakeAi(db, () => NOW);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abl-'));
  const p = { mediaDir: path.join(dir, 'media'), ledger: path.join(dir, 'erasures.jsonl') };
  const chatId = talk(db, 'whatsapp', [...AGREE, ['in', 'Thank you!']]);
  db.prepare("UPDATE messages SET translation_uk = 'Дякую!', lang = 'en', handled = 1 WHERE chat_id = ?").run(chatId);
  db.prepare(`UPDATE chats SET jev_last = '{"agreed":0.9}', gate_skipped_on = ? WHERE id = ?`).run(TODAY, chatId);
  eraseChat(db, chatId, p, NOW);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM messages WHERE chat_id = ?').get(chatId) as { n: number }).n, 0);
  assert.deepEqual(db.prepare('SELECT jev_last, gate_skipped_on FROM chats WHERE id = ?').get(chatId), { jev_last: null, gate_skipped_on: null });
  // a restore brings the rows back; re-applying the ledger erases them again
  db.prepare("UPDATE chats SET erased = 0, jev_last = '{}', gate_skipped_on = ? WHERE id = ?").run(TODAY, chatId);
  db.prepare("INSERT INTO messages(chat_id, external_id, direction, text, sent_at, translation_uk) VALUES (?, 'r1', 'in', 'Hi', ?, 'Привіт')").run(chatId, NOW);
  reapplyLedger(db, p);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM messages WHERE chat_id = ?').get(chatId) as { n: number }).n, 0);
  assert.deepEqual(db.prepare('SELECT jev_last, gate_skipped_on FROM chats WHERE id = ?').get(chatId), { jev_last: null, gate_skipped_on: null });
  void ai;
});

test('export_includes_translation', () => {
  const db = freshDb();
  const chatId = talk(db, 'whatsapp', AGREE);
  const id = createOrder(db, { cakeId: cakeId(db, 'fraisier'), weightG: 2000, dueDate: '2026-12-20', dueTime: '15:00', chatId }, ctx).id;
  db.prepare("UPDATE messages SET translation_uk = 'Вітаю! Хотіла б фрезьє' WHERE chat_id = ? AND direction = 'in'").run(chatId);
  const clientId = getOrder(db, id)!.client_id!;
  const e = exportClient(db, clientId) as { chats: { messages: { translation_uk: string | null; order_id: number | null }[] }[] };
  const m = e.chats[0].messages[0];
  assert.equal(m.translation_uk, 'Вітаю! Хотіла б фрезьє');
  assert.equal(m.order_id, id);
});
