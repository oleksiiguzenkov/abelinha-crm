import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { freshDb, NOW, TODAY } from './helpers.ts';
import { msg, talk, AGREE } from './chatkit.ts';
import { ingest, backfillCutoff, setHidden, markChannelLost, markChannelConnected, chatById } from '../src/domain/sync.ts';
import { runChat, proposalInput, getProposal, confirmProposal } from '../src/domain/proposals.ts';
import { draftReply } from '../src/domain/reply.ts';
import { FakeAi } from '../src/ai/client.ts';
import { getOrder } from '../src/domain/orders.ts';
import { zonedToUtc } from '../src/lib/time.ts';

const count = (db: ReturnType<typeof freshDb>, sql: string, ...a: unknown[]) => (db.prepare(sql).get(...a) as { n: number }).n;

test('idempotent_ingest', () => {
  const db = freshDb();
  const m = msg({ externalId: 'tg-1', text: 'Olá' });
  assert.equal(ingest(db, 'telegram', m, { now: NOW }), 'inserted');
  assert.equal(ingest(db, 'telegram', m, { now: NOW }), 'duplicate');
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM messages'), 1);
  // same external id in another channel is another message
  assert.equal(ingest(db, 'whatsapp', m, { now: NOW }), 'inserted');
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM messages'), 2);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM chats'), 2);
});

test('edit_delete_reflected', () => {
  const db = freshDb();
  ingest(db, 'telegram', msg({ externalId: 'e1', text: 'bolo 2 kg' }), { now: NOW });
  ingest(db, 'telegram', msg({ externalId: 'e2', text: 'para sábado' }), { now: NOW });
  assert.equal(ingest(db, 'telegram', msg({ externalId: 'e1', text: 'bolo 3 kg', editedAt: NOW + 5 }), { now: NOW }), 'updated');
  assert.equal(ingest(db, 'telegram', msg({ externalId: 'e2', text: '', deleted: true }), { now: NOW + 9 }), 'updated');
  const rows = db.prepare('SELECT external_id, text, edited_at, deleted_at FROM messages ORDER BY external_id').all() as { external_id: string; text: string; edited_at: number | null; deleted_at: number | null }[];
  assert.deepEqual(rows[0], { external_id: 'e1', text: 'bolo 3 kg', edited_at: NOW + 5, deleted_at: null });
  assert.equal(rows[1].deleted_at, NOW + 9);
  // a replayed delete changes nothing
  assert.equal(ingest(db, 'telegram', msg({ externalId: 'e2', text: '', deleted: true }), { now: NOW + 99 }), 'duplicate');
});

test('edited_message_flags_order', async () => {
  const db = freshDb();
  const ai = new FakeAi(db, () => NOW);
  const chatId = talk(db, 'whatsapp', AGREE);
  const pid = (await runChat(db, ai, chatId, { now: NOW }))!;
  const r = confirmProposal(db, pid, proposalInput(db, getProposal(db, pid)!), { now: NOW, today: TODAY, formToken: 'tok-e', expectedPriceCents: null });
  const before = getOrder(db, r.orderId)!;
  const first = db.prepare('SELECT external_id, order_id FROM messages WHERE chat_id = ? ORDER BY id LIMIT 1').get(chatId) as { external_id: string; order_id: number };
  assert.equal(first.order_id, r.orderId);
  ingest(db, 'whatsapp', msg({ externalId: first.external_id, text: 'Afinal 5 kg', editedAt: NOW + 1000 }), { now: NOW + 1000 });
  const after = getOrder(db, r.orderId)!;
  assert.equal(after.message_flag, 'повідомлення змінено');
  assert.equal(after.weight_g, before.weight_g);
  assert.equal(after.version, before.version);
  assert.equal(after.due_date, before.due_date);
});

test('hidden_chat_never_to_ai', async () => {
  const db = freshDb();
  const ai = new FakeAi(db, () => NOW);
  const chatId = talk(db, 'telegram', AGREE);
  assert.equal(chatById(db, chatId)!.prefilter_hit, 1);
  setHidden(db, chatId, true);
  assert.equal(await runChat(db, ai, chatId, { now: NOW }), null);
  await assert.rejects(draftReply(db, ai, chatId, {}), /chat_hidden|Прихований/);
  assert.equal(ai.calls.length, 0);
  // new messages in a hidden chat stay local too
  talk(db, 'telegram', [['in', 'bolo de 3 kg?'], ['out', 'ok']]);
  await runChat(db, ai, chatId, { now: NOW });
  assert.equal(ai.calls.length, 0);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM proposals'), 0);
});

test('session_lost_banner_push', () => {
  const db = freshDb();
  db.prepare("UPDATE channels SET status = 'connected', connected_at = ? WHERE id = 'whatsapp'").run(NOW - 86400_000);
  markChannelLost(db, 'whatsapp', NOW, 'logged out');
  markChannelLost(db, 'whatsapp', NOW + 60_000, 'logged out again');
  const ch = db.prepare("SELECT status, lost_at FROM channels WHERE id = 'whatsapp'").get() as { status: string; lost_at: number };
  assert.equal(ch.status, 'lost');
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM notifications WHERE kind = 'channel_lost' AND channel = 'whatsapp'"), 1);
  const n = db.prepare("SELECT title FROM notifications WHERE kind = 'channel_lost'").get() as { title: string };
  assert.match(n.title, /WhatsApp/);
  // re-link backfills from the moment the session was lost
  const { backfillFrom } = markChannelConnected(db, 'whatsapp', NOW + 3600_000);
  assert.equal(backfillFrom, NOW);
  assert.equal((db.prepare("SELECT status FROM channels WHERE id = 'whatsapp'").get() as { status: string }).status, 'connected');
});

test('backfill_one_month_boundary', () => {
  const db = freshDb();
  const cutoff = backfillCutoff(NOW);
  assert.equal(cutoff, zonedToUtc('2026-11-11', '12:00'));
  assert.equal(ingest(db, 'telegram', msg({ externalId: 'b1', sentAt: cutoff }), { now: NOW, backfill: true }), 'inserted');
  assert.equal(ingest(db, 'telegram', msg({ externalId: 'b2', sentAt: cutoff - 60_000 }), { now: NOW, backfill: true }), 'skipped_old');
  assert.equal(ingest(db, 'telegram', msg({ externalId: 'b3', sentAt: cutoff + 60_000 }), { now: NOW, backfill: true }), 'inserted');
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM messages'), 2);
  // backfilled messages do not count as unread
  assert.equal(count(db, 'SELECT unread AS n FROM chats LIMIT 1'), 0);
});

test('voice_transcribed_only_when_allowed', async () => {
  const db = freshDb();
  const ai = new FakeAi(db, () => NOW);
  const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abel-media-'));
  try {
    const voice = { data: Buffer.from('OggS fake'), ext: 'ogg' };
    ingest(db, 'telegram', msg({ chatExternalId: 'client', text: 'Queria um bolo de 2 kg' }), { now: NOW, mediaDir });
    ingest(db, 'telegram', msg({ chatExternalId: 'client', text: '', mediaKind: 'voice', media: voice }), { now: NOW, mediaDir });
    ingest(db, 'telegram', msg({ chatExternalId: 'family', chatTitle: 'Mãe', text: 'Olá filha, jantamos juntas?' }), { now: NOW, mediaDir });
    ingest(db, 'telegram', msg({ chatExternalId: 'family', chatTitle: 'Mãe', text: '', mediaKind: 'voice', media: voice }), { now: NOW, mediaDir });
    const id = (ext: string) => (db.prepare('SELECT id FROM chats WHERE external_id = ?').get(ext) as { id: number }).id;
    await runChat(db, ai, id('client'), { now: NOW, mediaDir });
    await runChat(db, ai, id('family'), { now: NOW, mediaDir });
    const tr = (ext: string) => (db.prepare("SELECT m.transcript AS t FROM messages m JOIN chats c ON c.id = m.chat_id WHERE c.external_id = ? AND m.media_kind = 'voice'").get(ext) as { t: string | null }).t;
    assert.equal(tr('client'), 'Queria um bolo de 2 kg');
    assert.equal(tr('family'), null);
    assert.equal(ai.calls.filter((c) => c.task === 'stt').length, 1);
    assert.equal(ai.calls.filter((c) => c.task === 'proposal').length, 1);
    // the voice file is stored owner-only
    const mp = (db.prepare("SELECT media_path FROM messages WHERE media_kind = 'voice' LIMIT 1").get() as { media_path: string }).media_path;
    assert.equal(fs.statSync(path.join(mediaDir, mp)).mode & 0o777, 0o600);
  } finally { fs.rmSync(mediaDir, { recursive: true, force: true }); }
});
