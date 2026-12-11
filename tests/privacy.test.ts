import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { freshDb, NOW, TODAY, cakeId } from './helpers.ts';
import { msg, talk, AGREE } from './chatkit.ts';
import { ingest } from '../src/domain/sync.ts';
import { clientForChat } from '../src/domain/clients.ts';
import { createOrder, addReference, getOrder } from '../src/domain/orders.ts';
import { eraseClient, exportClient, unmarkErased } from '../src/domain/privacy.ts';
import { monthTotals } from '../src/domain/analytics.ts';
import { setLogSink, log } from '../src/lib/log.ts';
import { runChat } from '../src/domain/proposals.ts';
import { queueSend, processOutbox } from '../src/domain/outbox.ts';
import { FakeAi } from '../src/ai/client.ts';
import { FakeAdapter } from '../src/channels/adapters.ts';
import { channelInfo, setAdapter } from '../src/channels/registry.ts';
import { getSettings } from '../src/domain/settings.ts';

function setup() {
  const db = freshDb();
  const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abel-priv-'));
  const paths = { mediaDir, ledger: path.join(mediaDir, '..', `ledger-${process.pid}-${Math.random()}.jsonl`) };
  ingest(db, 'whatsapp', msg({ chatExternalId: 'wa-joana', chatTitle: 'Joana Pereira', phone: '+351912345678', text: 'Queria um bolo de 2 kg para a Marta', mediaKind: 'photo', media: { data: Buffer.from('JPG'), ext: 'jpg' } }), { now: NOW, mediaDir });
  const chatId = (db.prepare("SELECT id FROM chats WHERE external_id = 'wa-joana'").get() as { id: number }).id;
  const client = clientForChat(db, chatId, NOW);
  const order = createOrder(db, { cakeId: cakeId(db, 'medovyk-chay'), weightG: 2000, dueDate: '2026-12-20', dueTime: '12:00', chatId, recipient: 'Marta Pereira', notes: 'alergia a nozes' }, { now: NOW, today: TODAY }).id;
  fs.mkdirSync(path.join(mediaDir, 'orders'), { recursive: true });
  fs.writeFileSync(path.join(mediaDir, 'orders', 'ref.jpg'), 'REF');
  addReference(db, order, 'orders/ref.jpg', NOW);
  return { db, mediaDir, paths, chatId, client, order };
}

test('erase_client', () => {
  const s = setup();
  try {
    const before = monthTotals(s.db, '2026-12');
    const media = (s.db.prepare('SELECT media_path FROM messages').get() as { media_path: string }).media_path;
    eraseClient(s.db, s.client, s.paths, NOW);
    assert.equal((s.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE chat_id = ?').get(s.chatId) as { n: number }).n, 0);
    assert.equal(fs.existsSync(path.join(s.mediaDir, media)), false);
    assert.equal(fs.existsSync(path.join(s.mediaDir, 'orders', 'ref.jpg')), false);
    const chat = s.db.prepare('SELECT erased, title, phone, client_id FROM chats WHERE id = ?').get(s.chatId);
    assert.deepEqual(chat, { erased: 1, title: 'стерто', phone: null, client_id: null });
    const o = getOrder(s.db, s.order)!;
    assert.deepEqual([o.client_id, o.recipient, o.notes, o.reference_media, o.anonymized], [null, '', '', '[]', 1]);
    assert.deepEqual(monthTotals(s.db, '2026-12'), before, 'the anonymised order stays in totals');
    // sync stores nothing new until the mark is lifted
    assert.equal(ingest(s.db, 'whatsapp', msg({ chatExternalId: 'wa-joana', text: 'Olá de novo' }), { now: NOW }), 'skipped_erased');
    unmarkErased(s.db, s.chatId);
    assert.equal(ingest(s.db, 'whatsapp', msg({ chatExternalId: 'wa-joana', text: 'Olá de novo' }), { now: NOW }), 'inserted');
    const dump = JSON.stringify(s.db.prepare('SELECT * FROM orders').all()) + JSON.stringify(s.db.prepare('SELECT * FROM order_events').all()) + JSON.stringify(s.db.prepare('SELECT * FROM notifications').all());
    assert.equal(/Joana|Marta|nozes|912345678/.test(dump), false);
    assert.equal(/Joana|912345678/.test(fs.readFileSync(s.paths.ledger, 'utf8')), false);
  } finally { fs.rmSync(s.mediaDir, { recursive: true, force: true }); fs.rmSync(s.paths.ledger, { force: true }); }
});

test('logs_redacted', async () => {
  const lines: string[] = [];
  setLogSink((l) => lines.push(l));
  try {
    const db = freshDb();
    const ai = new FakeAi(db, () => NOW);
    const wa = new FakeAdapter(channelInfo('whatsapp')); setAdapter(wa); wa.fail = true;
    db.prepare("UPDATE channels SET status = 'connected' WHERE id = 'whatsapp'").run();
    ingest(db, 'whatsapp', msg({ chatExternalId: '351912345678@s.whatsapp.net', chatTitle: 'Joana Pereira', phone: '+351 912 345 678', text: 'bolo de 2 kg segredo' }), { now: NOW });
    const chatId = talk(db, 'whatsapp', AGREE, { chat: '351912345678@s.whatsapp.net', title: 'Joana Pereira' });
    await runChat(db, ai, chatId, { now: NOW });
    queueSend(db, chatId, 'Olá Joana, o seu bolo segredo', NOW, getSettings(db));
    await processOutbox(db, () => NOW);
    log('probe', { phone: '+351912345678', text: 'segredo', name: 'Joana', id: 7, err: 'call +351 912 345 678 now' });
    const out = lines.join('\n');
    assert.ok(lines.length >= 2);
    for (const secret of ['Joana', 'segredo', '912345678', '912 345 678', 'fraisier']) assert.equal(out.includes(secret), false, secret);
    assert.match(out, /"id":7/);
  } finally { setLogSink(() => {}); }
});

test('export_client', () => {
  const s = setup();
  try {
    const e = exportClient(s.db, s.client);
    const j = JSON.parse(JSON.stringify(e)) as { client: { name: string }; chats: { channel: string; phone: string; messages: { text: string }[] }[]; orders: { id: number; recipient: string }[] };
    assert.equal(j.client.name, 'Joana Pereira');
    assert.equal(j.chats[0].channel, 'whatsapp');
    assert.equal(j.chats[0].phone, '+351912345678');
    assert.match(j.chats[0].messages[0].text, /bolo de 2 kg/);
    assert.deepEqual(j.orders.map((o) => [o.id, o.recipient]), [[s.order, 'Marta Pereira']]);
    assert.throws(() => exportClient(s.db, 99999), /не знайдено/);
  } finally { fs.rmSync(s.mediaDir, { recursive: true, force: true }); }
});
