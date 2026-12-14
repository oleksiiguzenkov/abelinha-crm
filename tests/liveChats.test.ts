// Chats update by themselves (owner 2026-12-14: «Ответ ушел, а тут на экране его нет»).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { web } from './webkit.ts';
import { talk } from './chatkit.ts';
import { NOW } from './helpers.ts';

test('chat_stamp_moves_and_queued_reply_shows', async () => {
  const w = await web();
  const chat = talk(w.db, 'telegram', [['in', 'Olá, queria um bolo']]);
  const stamp = async () => { const r = await w.get('/chats/stamp'); assert.equal(r.status, 200); assert.equal(r.headers['cache-control'], 'no-store'); return JSON.parse(r.body).s as string; };
  const s0 = await stamp();
  for (const url of ['/chats', `/chats/${chat}`]) assert.match((await w.get(url)).body, new RegExp(`data-live-stamp="${s0.replace(/\./g, '\\.')}"`));
  // a reply queued from the CRM shows at once as «надсилається…»
  w.db.prepare("INSERT INTO outbox(kind, channel, chat_id, text, status, created_at) VALUES ('chat', 'telegram', ?, 'Bom dia! Claro.', 'pending', ?)").run(chat, NOW);
  const s1 = await stamp(); assert.notEqual(s1, s0);
  let page = (await w.get(`/chats/${chat}`)).body;
  assert.match(page, /class="msg out pending"[^]*Bom dia! Claro\.[^]*надсилається…/);
  // failed: says so
  w.db.prepare("UPDATE outbox SET status = 'failed' WHERE chat_id = ?").run(chat);
  assert.notEqual(await stamp(), s1);
  assert.match((await w.get(`/chats/${chat}`)).body, /не надіслано/);
  // a new message (from the phone, or the sent reply) moves the stamp
  const s2 = await stamp();
  talk(w.db, 'telegram', [['out', 'Respondi do telemóvel']], { chat: 'tg-chat-x' });
  assert.notEqual(await stamp(), s2);
  // no session: no stamp
  const anon = await w.app.inject({ method: 'GET', url: '/chats/stamp' });
  assert.notEqual(anon.statusCode, 200);
});

test('reply_language_chips_only_pt_en_fr', async () => {
  const w = await web();
  const chat = talk(w.db, 'whatsapp', [['in', 'Olá']]);
  const page = (await w.get(`/chats/${chat}`)).body;
  const values = [...page.matchAll(/name="lang"[^>]*value="([a-z]+)"|value="([a-z]+)"[^>]*name="lang"/g)].map((m) => m[1] ?? m[2]);
  assert.deepEqual([...new Set(values)], ['auto', 'pt', 'en', 'fr']);
});

test('connected_channel_card_shows_facts', async () => {
  const w = await web();
  talk(w.db, 'telegram', [['in', 'Olá']]);
  const page = (await w.get('/more/connections')).body;
  const tg = page.slice(page.indexOf('id="telegram"'), page.indexOf('id="whatsapp"'));
  assert.match(tg, /<dt>Чатів<\/dt><dd class="num">1<\/dd>/);
  assert.match(tg, /Останнє повідомлення/);
  assert.match(tg, /href="\/chats\?channel=telegram">Відкрити чати/);
  assert.match(tg, /class="conn-off"[^]*Відключити/);
});

test('hide_chat_from_the_list_and_back', async () => {
  const w = await web();
  const chat = talk(w.db, 'telegram', [['in', 'Канал новин']], { chat: 'tg-news', title: 'Новини' });
  let list = (await w.get('/chats?channel=telegram')).body;
  assert.match(list, new RegExp(`action="/chats/${chat}/hide"[^]*?name="hidden" value="1"[^]*?name="back" value="/chats\\?channel=telegram"`));
  const r = await w.post(`/chats/${chat}/hide`, { hidden: '1', back: '/chats?channel=telegram' });
  assert.equal(r.location, '/chats?channel=telegram&t=hidden');
  assert.equal((w.db.prepare('SELECT hidden FROM chats WHERE id = ?').get(chat) as { hidden: number }).hidden, 1);
  list = (await w.get('/chats?channel=telegram')).body;
  assert.doesNotMatch(list, /Новини/);
  const hiddenList = (await w.get('/chats?hidden=1')).body;
  assert.match(hiddenList, /Новини/); assert.match(hiddenList, /aria-label="Показати чат «Новини»"/);
  await w.post(`/chats/${chat}/hide`, { hidden: '0', back: '/chats?hidden=1' });
  assert.equal((w.db.prepare('SELECT hidden FROM chats WHERE id = ?').get(chat) as { hidden: number }).hidden, 0);
  // an outside address is never a redirect target
  const evil = await w.post(`/chats/${chat}/hide`, { hidden: '1', back: 'https://evil.example/chats' });
  assert.equal(evil.location, '/chats?t=hidden');
  const evil2 = await w.post(`/chats/${chat}/hide`, { hidden: '1', back: '//evil.example' });
  assert.equal(evil2.location, '/chats?t=hidden');
});

test('new_incoming_message_pushes_who_and_what', async () => {
  const { ingest } = await import('../src/domain/sync.ts');
  const { sendPending } = await import('../src/jobs/push.ts');
  const w = await web();
  const now = Date.now();
  const msg = (id: string, text: string, o: Partial<{ sentAt: number; direction: 'in' | 'out'; mediaKind: string; chat: string; title: string }> = {}) =>
    ({ chatExternalId: o.chat ?? 'p1', chatTitle: o.title ?? 'Rita Silva', externalId: id, direction: o.direction ?? 'in', text, sentAt: o.sentAt ?? now, ...(o.mediaKind ? { mediaKind: o.mediaKind } : {}) }) as never;
  ingest(w.db, 'whatsapp', msg('m1', 'Olá! Queria um bolo para sábado'), { now });
  ingest(w.db, 'whatsapp', msg('m2', '', { mediaKind: 'photo' }), { now });
  ingest(w.db, 'whatsapp', msg('m3', 'a minha resposta', { direction: 'out' }), { now });
  ingest(w.db, 'whatsapp', msg('m4', 'antiga', { sentAt: now - 3600_000 }), { now });
  ingest(w.db, 'whatsapp', msg('m5', 'backfill'), { now, backfill: true });
  ingest(w.db, 'telegram', msg('h1', 'канал', { chat: 'hid', title: 'Hidden' }), { now });
  w.db.prepare("UPDATE chats SET hidden = 1 WHERE external_id = 'hid'").run();
  ingest(w.db, 'telegram', msg('h2', 'ще канал', { chat: 'hid', title: 'Hidden' }), { now });
  const rows = w.db.prepare("SELECT title, body, link FROM notifications WHERE kind = 'message' ORDER BY id").all() as { title: string; body: string; link: string }[];
  assert.deepEqual(rows.map((r) => [r.title, r.body]), [['Rita Silva · WhatsApp', 'Olá! Queria um bolo para sábado'], ['Rita Silva · WhatsApp', '📷 Фото'], ['Hidden · Telegram', 'канал']]);
  // opening a chat (GET) changes nothing (review F1); message pushes never add to the in-app bell
  const chat = rows[0].link;
  const before = w.db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE read_at IS NULL').get();
  await w.get(chat);
  assert.deepEqual(w.db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE read_at IS NULL').get(), before);
  assert.equal((w.db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE kind = 'message' AND read_at IS NULL").get() as { n: number }).n, 0);
  // the hidden chat's push was queued before hiding: it is dropped, not sent (review F4)
  const sent: string[] = [];
  w.db.prepare("INSERT INTO push_subscriptions(endpoint, p256dh, auth, created_at) VALUES ('https://push.example/x','k','a',0)").run();
  await sendPending(w.db, async (_s, p) => { sent.push(p); return 201; });
  assert.equal(sent.length, 2, 'the two Rita pushes go out, the hidden chat one does not');
  assert.ok(sent.every((p) => JSON.parse(p).tag === JSON.parse(p).link));
  assert.ok(!sent.some((p) => /канал/.test(p)));
  assert.equal((w.db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE pushed = 0').get() as { n: number }).n, 0);
});

test('erase_chat_1_keeps_notifications_of_chat_10', async () => {
  const { eraseChat } = await import('../src/domain/privacy.ts');
  const w = await web();
  for (const l of ['/chats/1', '/chats/1?x=1', '/chats/10', '/chats/15'])
    w.db.prepare("INSERT INTO notifications(dedupe, kind, title, body, link, created_at) VALUES (?, 'message', 't', 'b', ?, 0)").run(`d${l}`, l);
  w.db.prepare("INSERT OR IGNORE INTO chats(id, channel, external_id, title) VALUES (1, 'telegram', 'e1', 'x')").run();
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abl-'));
  eraseChat(w.db, 1, { mediaDir: path.join(dir, 'media'), ledger: path.join(dir, 'erasures.jsonl') }, Date.now());
  const left = (w.db.prepare("SELECT link FROM notifications WHERE dedupe LIKE 'd/%' ORDER BY link").all() as { link: string }[]).map((r) => r.link);
  assert.deepEqual(left, ['/chats/10', '/chats/15']);
});

test('order_proposal_under_the_messages_and_in_the_live_stamp', async () => {
  const { runChat } = await import('../src/domain/proposals.ts');
  const { AGREE } = await import('./chatkit.ts');
  const w = await web();
  const chat = talk(w.db, 'whatsapp', AGREE);
  const before = JSON.parse((await w.get('/chats/stamp')).body).s;
  const pid = await runChat(w.db, w.ai, chat, { now: NOW });
  assert.ok(pid, 'the fake AI proposes an order');
  const after = JSON.parse((await w.get('/chats/stamp')).body).s;
  assert.notEqual(after, before, 'a new proposal changes the stamp, so the open chat reloads');
  const page = (await w.get(`/chats/${chat}`)).body;
  const iMsgs = page.indexOf('<ol class="msgs"'); const iCard = page.indexOf('ШІ знайшов домовленість'); const iForm = page.indexOf('id="composer"');
  assert.ok(iCard > 0, 'the card is on the page');
  assert.ok(iMsgs < iCard && iCard < iForm, 'the proposal card sits between the messages and the reply field');
});
