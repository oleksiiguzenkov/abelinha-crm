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
  for (const url of ['/chats', `/chats/${chat}`]) assert.match((await w.get(url)).body, new RegExp(`data-live="${s0.replace(/\./g, '\\.')}"`));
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
