import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NOW, TODAY, cakeId, closeAll } from './helpers.ts';
import { talk } from './chatkit.ts';
import { channelInfo, channels, registerChannel, unregisterChannel, ensureChannels, instagramPolicy, HOUR, DAY, setAdapter } from '../src/channels/registry.ts';
import { humanSend, FakeAdapter, verifyInstagramSignature, parseInstagramWebhook } from '../src/channels/adapters.ts';
import { getSettings } from '../src/domain/settings.ts';
import { queueSend, processOutbox } from '../src/domain/outbox.ts';
import { otherChats } from '../src/domain/sync.ts';
import { clientForChat, mergeClients } from '../src/domain/clients.ts';
import { createOrder } from '../src/domain/orders.ts';
import { analytics } from '../src/domain/analytics.ts';
import { channelTag } from '../src/web/ui.ts';
import { createHmac } from 'node:crypto';

test('channel_colours', () => {
  assert.deepEqual(['telegram', 'whatsapp', 'instagram'].map((c) => [channelInfo(c).label, channelInfo(c).color]),
    [['Telegram', '#2B7BB9'], ['WhatsApp', '#1F8A4C'], ['Instagram', '#C13584']]);
  for (const id of ['telegram', 'whatsapp', 'instagram']) {
    const tag = channelTag(id).s;
    assert.ok(tag.includes(channelInfo(id).color), `${id} colour`);
    assert.ok(tag.includes(`>${channelInfo(id).label}`), `${id} name is written next to the colour`);
  }
  assert.match(channelTag(null).s, /Вручну/);
});

test('fake_channel_plugs_in', () => {
  const viber = { id: 'viber', label: 'Viber', short: 'VB', color: '#7360F2' };
  registerChannel(viber, new FakeAdapter(viber));
  try {
    const db = freshDb();
    ensureChannels(db);
    assert.ok(channels().some((c) => c.id === 'viber'));
    const chatId = talk(db, 'viber', [['in', 'Olá, bolo de 2 kg?']], { chat: 'vb-1' });
    const id = createOrder(db, { cakeId: cakeId(db, 'medovyk-chay'), weightG: 2000, dueDate: '2026-12-15', dueTime: '12:00', chatId }, { now: NOW, today: TODAY }).id;
    assert.equal((db.prepare('SELECT channel FROM orders WHERE id = ?').get(id) as { channel: string }).channel, 'viber');
    closeAll(db);
    const a = analytics(db, 'month', TODAY);
    const row = a.chans.find((c) => c.channel === 'viber');
    assert.ok(row, 'analytics iterate the registry');
    assert.equal(row!.orders, 1);
    assert.match(channelTag('viber').s, /Viber/);
  } finally { unregisterChannel('viber'); }
  assert.equal(channels().some((c) => c.id === 'viber'), false);
});

test('instagram_window_boundaries', () => {
  const s = getSettings(freshDb());
  const at = (ms: number) => instagramPolicy({ last_inbound_at: NOW - ms }, NOW, s);
  const a = at(24 * HOUR - 1000);
  assert.deepEqual([a.allowed, a.tag, a.remainingMs], [true, undefined, 1000]);
  const b = at(24 * HOUR);
  assert.deepEqual([b.allowed, b.tag], [true, 'HUMAN_AGENT']);
  assert.equal(b.remainingMs, 6 * DAY);
  const c = at(7 * DAY - 1000);
  assert.deepEqual([c.allowed, c.tag, c.remainingMs], [true, 'HUMAN_AGENT', 1000]);
  const d = at(7 * DAY);
  assert.equal(d.allowed, false);
  assert.match(d.reason!, /закрите/);
  assert.equal(instagramPolicy({ last_inbound_at: null }, NOW, s).allowed, false);

  // the outbox follows the same policy and stores the tag
  const db = freshDb();
  db.prepare("UPDATE channels SET status = 'connected' WHERE id = 'instagram'").run();
  const chat = talk(db, 'instagram', [['in', 'Olá']], { chat: 'ig-1', at: NOW - 2 * DAY - 10_000 });
  const id = queueSend(db, chat, 'Olá! Sim, fazemos.', NOW, s);
  assert.equal((db.prepare('SELECT tag FROM outbox WHERE id = ?').get(id) as { tag: string }).tag, 'HUMAN_AGENT');
  assert.throws(() => queueSend(db, chat, 'Olá', NOW + 6 * DAY, s), /закрите/);
});

test('instagram_closed_offers_other_channel', () => {
  const db = freshDb();
  const ig = talk(db, 'instagram', [['in', 'Vi o vosso bolo no Instagram!']], { chat: 'ig-b', title: 'beatriz.lopes', at: NOW - 8 * DAY });
  const wa = talk(db, 'whatsapp', [['in', 'Olá, é a Beatriz']], { chat: 'wa-b', title: 'Beatriz Lopes' });
  assert.deepEqual(otherChats(db, ig), [], 'unknown until the chats belong to one client');
  mergeClients(db, clientForChat(db, wa, NOW), clientForChat(db, ig, NOW));
  const others = otherChats(db, ig);
  assert.deepEqual(others.map((c) => [c.id, c.channel]), [[wa, 'whatsapp']]);
  assert.equal(instagramPolicy({ last_inbound_at: NOW - 8 * DAY }, NOW, getSettings(db)).allowed, false);
});

test('whatsapp_human_delay', async () => {
  const s = getSettings(freshDb());
  const log: string[] = [];
  const sock = {
    async sendPresenceUpdate(t: 'composing' | 'paused') { log.push(t); },
    async sendMessage(_j: string, c: { text: string }) { log.push(`send:${c.text}`); return { key: { id: 'WA1' } }; },
  };
  const slept: number[] = [];
  const sleep = async (ms: number) => { slept.push(ms); };
  const lo = await humanSend(sock, 'jid', 'Olá', s, sleep, () => 0);
  const hi = await humanSend(sock, 'jid', 'Até já', s, sleep, () => 1);
  assert.deepEqual([lo.delayMs, hi.delayMs], [1000, 3000]);
  assert.deepEqual(slept, [1000, 3000]);
  assert.deepEqual(log, ['composing', 'paused', 'send:Olá', 'composing', 'paused', 'send:Até já']);
  assert.equal(lo.externalId, 'WA1');
  // one press = one queued message for one chat; the outbox has no multi-recipient path
  const db = freshDb();
  db.prepare("UPDATE channels SET status = 'connected' WHERE id = 'whatsapp'").run();
  const wa = new FakeAdapter(channelInfo('whatsapp')); setAdapter(wa);
  const chat = talk(db, 'whatsapp', [['in', 'Olá']], { chat: 'wa-1' });
  queueSend(db, chat, 'Olá!', NOW, s);
  assert.equal(await processOutbox(db, () => NOW), 1);
  assert.equal(await processOutbox(db, () => NOW), 0, 'a sent row is never re-sent');
  assert.deepEqual(wa.sent.map((x) => x.text), ['Olá!']);
  assert.equal(queueSend.length, 5);
});

test('instagram_webhook_parse_and_signature_unit', () => {
  const body = Buffer.from(JSON.stringify({ object: 'instagram', entry: [{ id: 'ME', messaging: [{ sender: { id: 'U1' }, recipient: { id: 'ME' }, timestamp: NOW, message: { mid: 'mid.1', text: 'Olá' } }] }] }));
  const sig = 'sha256=' + createHmac('sha256', 'secret').update(body).digest('hex');
  assert.equal(verifyInstagramSignature(body, sig, 'secret'), true);
  assert.equal(verifyInstagramSignature(body, sig, 'other'), false);
  assert.equal(verifyInstagramSignature(body, undefined, 'secret'), false);
  assert.equal(verifyInstagramSignature(Buffer.concat([body, Buffer.from(' ')]), sig, 'secret'), false);
  const msgs = parseInstagramWebhook(JSON.parse(body.toString()), 'ME');
  assert.deepEqual(msgs.map((m) => [m.chatExternalId, m.direction, m.text]), [['U1', 'in', 'Olá']]);
});

test('send_requires_user_post', async () => {
  const { web } = await import('./webkit.ts');
  const { talk } = await import('./chatkit.ts');
  const { processOutbox } = await import('../src/domain/outbox.ts');
  const w = await web();
  const chatId = talk(w.db, 'whatsapp', [['in', 'Olá, queria um bolo']]);
  // no session → refused, nothing queued
  const anon = await w.post(`/chats/${chatId}/send`, { text: 'Olá!' }, { cookie: '' });
  assert.equal(anon.status, 401);
  // cross-site → refused
  assert.equal((await w.post(`/chats/${chatId}/send`, { text: 'Olá!' }, { origin: 'https://evil.example' })).status, 403);
  // generating a draft never sends
  const d = await w.post(`/chats/${chatId}/draft`, { tone: 'normal', lang: 'pt' });
  assert.equal(d.status, 200); assert.match(d.body, /Olá! Obrigada/);
  const n = () => (w.db.prepare('SELECT COUNT(*) AS n FROM outbox WHERE kind = ?').get('chat') as { n: number }).n;
  assert.equal(n(), 0);
  assert.equal(w.fakes.whatsapp.sent.length, 0);
  const ok = await w.post(`/chats/${chatId}/send`, { text: 'Olá! Obrigada' });
  assert.equal(ok.status, 303);
  await processOutbox(w.db, () => Date.now());
  assert.equal(n(), 1); assert.deepEqual(w.fakes.whatsapp.sent.map((s) => s.text), ['Olá! Obrigada']);
});

test('instagram_webhook_signature', async () => {
  const { web } = await import('./webkit.ts');
  const { createHmac } = await import('node:crypto');
  const { TEST_ENV } = await import('./helpers.ts');
  const w = await web({ login: false });
  const payload = JSON.stringify({ object: 'instagram', entry: [{ id: 'own', messaging: [{ sender: { id: 'u1' }, recipient: { id: 'own' }, timestamp: Date.now(), message: { mid: 'm1', text: 'Olá' } }] }] });
  const count = () => (w.db.prepare('SELECT COUNT(*) AS n FROM messages').get() as { n: number }).n;
  const bad = await w.app.inject({ method: 'POST', url: '/webhooks/instagram', headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=' + '0'.repeat(64) }, payload });
  assert.equal(bad.statusCode, 401); assert.equal(count(), 0, 'nothing stored');
  const none = await w.app.inject({ method: 'POST', url: '/webhooks/instagram', headers: { 'content-type': 'application/json' }, payload });
  assert.equal(none.statusCode, 401); assert.equal(count(), 0);
  const sig = 'sha256=' + createHmac('sha256', TEST_ENV.INSTAGRAM_APP_SECRET).update(payload).digest('hex');
  const good = await w.app.inject({ method: 'POST', url: '/webhooks/instagram', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig }, payload });
  assert.equal(good.statusCode, 200); assert.equal(count(), 1);
  const verify = await w.app.inject({ method: 'GET', url: `/webhooks/instagram?hub.mode=subscribe&hub.verify_token=${TEST_ENV.INSTAGRAM_VERIFY_TOKEN}&hub.challenge=42` });
  assert.equal(verify.body, '42');
  const wrong = await w.app.inject({ method: 'GET', url: '/webhooks/instagram?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=42' });
  assert.equal(wrong.statusCode, 403);
});
