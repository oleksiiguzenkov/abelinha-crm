// A hidden chat keeps nothing new, neither text nor files (owner 2026-12-17).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { freshDb, NOW, TEST_ENV } from './helpers.ts';
import { msg } from './chatkit.ts';
import { web } from './webkit.ts';
import { ingest, setHidden } from '../src/domain/sync.ts';
import { startTelegram, startWhatsApp, type LiveCtx } from '../src/channels/live.ts';
import { deriveKey, encrypt } from '../src/lib/crypto.ts';
import { loadConfig } from '../src/config.ts';

const tick = () => new Promise((r) => setTimeout(r, 30));

test('a hidden chat keeps nothing new; what it had stays; shown again, it stores from then on', () => {
  const db = freshDb();
  const texts = () => (db.prepare('SELECT text FROM messages ORDER BY id').all() as { text: string }[]).map((m) => m.text);
  ingest(db, 'telegram', msg({ externalId: 'a', text: 'before' }), { now: NOW });
  const id = (db.prepare('SELECT id FROM chats').get() as { id: number }).id;
  db.prepare('UPDATE chats SET unread = 0').run();
  setHidden(db, id, true);
  assert.equal(ingest(db, 'telegram', msg({ externalId: 'b', text: 'private' }), { now: NOW }), 'skipped_hidden');
  assert.equal(ingest(db, 'telegram', msg({ externalId: 'c', text: 'private' }), { now: NOW, backfill: true }), 'skipped_hidden');
  assert.equal(ingest(db, 'telegram', msg({ externalId: 'b', text: '', deleted: true }), { now: NOW }), 'skipped_unknown');
  assert.deepEqual(texts(), ['before']);
  assert.equal((db.prepare('SELECT unread FROM chats').get() as { unread: number }).unread, 0);
  // a message kept from before still follows its deletion
  assert.equal(ingest(db, 'telegram', msg({ externalId: 'a', text: '', deleted: true }), { now: NOW }), 'updated');
  setHidden(db, id, false);
  // a message skipped meanwhile and deleted by its sender now: no empty message, no unread mark, no push
  assert.equal(ingest(db, 'telegram', msg({ externalId: 'b', text: '', deleted: true }), { now: NOW }), 'skipped_unknown');
  assert.equal(ingest(db, 'telegram', msg({ chatExternalId: 'never-seen', externalId: 'z', text: '', deleted: true }), { now: NOW }), 'skipped_unknown');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM chats').get() as { n: number }).n, 1);
  assert.equal((db.prepare('SELECT unread FROM chats').get() as { unread: number }).unread, 0);
  assert.equal(ingest(db, 'telegram', msg({ externalId: 'd', text: 'after' }), { now: NOW }), 'inserted');
  assert.deepEqual(texts(), ['before', 'after']);
});

async function live(channel: 'telegram' | 'whatsapp') {
  const w = await web();
  const config = loadConfig({ ...TEST_ENV, DATA_DIR: w.dir });
  const key = deriveKey(config.appSecret, 'secrets');
  w.db.prepare('UPDATE channels SET session_enc = ? WHERE id = ?').run(encrypt(channel === 'telegram' ? 'S' : '{"creds":{"me":1},"keys":{}}', key), channel);
  const mediaDir = path.join(w.dir, 'media');
  const ctx: LiveCtx = { db: w.db, config, key, now: () => NOW, ingest: (c, m, backfill) => { ingest(w.db, c, m, { now: NOW, backfill, mediaDir }); },
    lost() {}, connected: () => ({ backfillFrom: 0 }), retitle() {}, forget() {} };
  const chat = (ext: string, hidden: number) => Number(w.db.prepare("INSERT INTO chats(channel, external_id, title, hidden) VALUES (?, ?, 'T', ?)").run(channel, ext, hidden).lastInsertRowid);
  const stored = () => w.db.prepare('SELECT chat_id, external_id, media_path IS NOT NULL AS file FROM messages ORDER BY id').all().map((r) => ({ ...(r as object) }));
  return { w, ctx, chat, stored, mediaDir };
}

test('telegram: photos of a hidden chat are not downloaded, live or while catching up', async () => {
  const k = await live('telegram');
  const hidden = k.chat('100', 1); const seen = k.chat('200', 0);
  k.w.db.prepare("INSERT INTO messages(chat_id, external_id, direction, text, sent_at) VALUES (?, '9', 'in', 'old', ?)").run(hidden, NOW);
  const downloads: string[] = []; let onMessage = async (_: any) => {};
  const photo = (chatId: string, id: number) => ({ className: 'Message', chatId, id, date: NOW / 1000, photo: {}, message: '', getChat: async () => user(chatId) });
  const user = (id: string) => ({ className: 'User', id, firstName: 'T' });
  const a = await startTelegram(k.ctx, async () => ({
    StringSession: class { save() { return 'S'; } }, NewMessage: class {},
    TelegramClient: class { session = { save: () => 'S' }; async start() {} async getMe() { return { id: 1 }; } async destroy() {}
      addEventHandler(f: any) { onMessage = f; } async getDialogs() { return ['100', '200'].map((id) => ({ id, entity: user(id) })); }
      async getMessages(e: any) { return [photo(e.id, 1), ...(e.id === '100' ? [{ ...photo(e.id, 9), photo: null, message: 'edited', editDate: NOW / 1000 }] : [])]; } async downloadMedia(m: any) { downloads.push(m.chatId); return Buffer.from('x'); } },
  }));
  await new Promise((r) => setTimeout(r, 500));
  await onMessage({ message: photo('100', 2) }); await onMessage({ message: photo('200', 2) });
  assert.deepEqual(downloads, ['200', '200']);
  // kept before the chat was hidden: an edit found while catching up is still applied
  assert.equal((k.w.db.prepare("SELECT text FROM messages WHERE external_id = '9'").get() as { text: string }).text, 'edited');
  k.w.db.prepare("DELETE FROM messages WHERE external_id = '9'").run();
  assert.deepEqual(k.stored(), [{ chat_id: seen, external_id: '1', file: 1 }, { chat_id: seen, external_id: '2', file: 1 }]);
  assert.equal(fs.existsSync(path.join(k.mediaDir, String(hidden))), false);
  a!.close!();
});

test('whatsapp: photos of a hidden chat are not downloaded', async () => {
  const k = await live('whatsapp');
  k.chat('351900000001@s.whatsapp.net', 1); const seen = k.chat('351900000002@s.whatsapp.net', 0);
  let downloads = 0; const ev = new EventEmitter();
  const a = await startWhatsApp(k.ctx, async () => ({
    default: () => ({ ev, end() {} }), initAuthCreds: () => ({}), BufferJSON: {}, DisconnectReason: { loggedOut: 401 }, Browsers: { ubuntu: () => [] },
    downloadMediaMessage: async () => { downloads++; return Buffer.from('x'); },
  }));
  const photo = (n: number) => ({ key: { remoteJid: `35190000000${n}@s.whatsapp.net`, id: `p${n}` }, messageTimestamp: NOW / 1000, message: { imageMessage: {} } });
  ev.emit('messages.upsert', { type: 'notify', messages: [photo(1), photo(2)] });
  await tick();
  assert.equal(downloads, 1);
  assert.deepEqual(k.stored(), [{ chat_id: seen, external_id: 'p2', file: 1 }]);
  a!.close!();
});

test('the hidden chat page says that nothing new is kept', async () => {
  const w = await web();
  const id = Number(w.db.prepare("INSERT INTO chats(channel, external_id, title, hidden) VALUES ('telegram', '1', 'T', 1)").run().lastInsertRowid);
  const page = (await w.get(`/chats/${id}`)).body;
  assert.match(page, /нові повідомлення не зберігаються/); assert.match(page, /Показати чат/);
  assert.match((await w.get('/chats?hidden=1')).body, new RegExp(`/chats/${id}"`));
});
