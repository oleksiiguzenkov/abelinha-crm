// The client's language (spec 2026-12-18, «Мова: —»): the latest incoming message with a real code, across the client's
// chats; chats.lang and clients.lang kept in step; a start-up backfill; readable names on the client page. A18–A23.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NOW } from './helpers.ts';
import { talk } from './chatkit.ts';
import { web } from './webkit.ts';
import { FakeAi } from '../src/ai/client.ts';
import { translateIncoming } from '../src/domain/translate.ts';
import { clientForChat, mergeClients, getClient, backfillLangs, clientLangFromMessages, langName, syncLangs } from '../src/domain/clients.ts';
import { latestClientLang } from '../src/domain/reply.ts';
import type { DB } from '../src/db/index.ts';

const chatLang = (db: DB, id: number) => (db.prepare('SELECT lang FROM chats WHERE id = ?').get(id) as { lang: string | null }).lang;
const H = 3600_000;

test('client_lang_follows_latest_message', async () => {
  const db = freshDb();
  const ai = new FakeAi(db, () => NOW);
  const tg = talk(db, 'telegram', [['in', 'Добрый день, хотела бы торт']], { chat: 'tg-mira', title: 'Мира', at: NOW - 10 * H });
  const client = clientForChat(db, tg, NOW);
  assert.equal(getClient(db, client)!.lang, null, 'nothing detected yet');
  await translateIncoming(db, ai);
  assert.equal(chatLang(db, tg), 'ru');
  assert.equal(getClient(db, client)!.lang, 'ru');
  // she switches to Portuguese; an emoji-only message ('-') after it is ignored
  talk(db, 'telegram', [['in', 'Olá, queria um bolo para sábado'], ['in', '👍']], { chat: 'tg-mira', title: 'Мира', at: NOW - 5 * H });
  await translateIncoming(db, ai);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM messages WHERE lang = '-'").get() as { n: number }).n, 1);
  assert.equal(chatLang(db, tg), 'pt');
  assert.equal(getClient(db, client)!.lang, 'pt');
  // an outgoing message never counts
  talk(db, 'telegram', [['out', 'Добре, записала']], { chat: 'tg-mira', title: 'Мира', at: NOW - 4 * H });
  await translateIncoming(db, ai);
  assert.equal(getClient(db, client)!.lang, 'pt');
  // across chats: a later Ukrainian message on WhatsApp, after the merge, wins for the client; each chat keeps its own
  const wa = talk(db, 'whatsapp', [['in', 'Привіт, чи можна торт на суботу?']], { chat: 'wa-mira', title: 'Mira', at: NOW - 2 * H });
  const other = clientForChat(db, wa, NOW);
  await translateIncoming(db, ai);
  mergeClients(db, client, other);
  assert.equal(getClient(db, client)!.lang, 'uk');
  assert.equal(chatLang(db, tg), 'pt'); assert.equal(chatLang(db, wa), 'uk');
  assert.equal(clientLangFromMessages(db, client), 'uk');
});

test('client_lang_backfill_idempotent', () => {
  const db = freshDb();
  const a = talk(db, 'telegram', [['in', 'Olá']], { chat: 'tg-a', title: 'Ana', at: NOW - 3 * H });
  const b = talk(db, 'telegram', [['in', 'Hello']], { chat: 'tg-b', title: 'Bob', at: NOW - 3 * H });
  const gone = talk(db, 'telegram', [['in', 'Привет']], { chat: 'tg-c', title: 'Стерто', at: NOW - 3 * H });
  const ca = clientForChat(db, a, NOW);
  // production state: messages.lang known, chats.lang and clients.lang empty
  db.prepare("UPDATE messages SET lang = 'pt' WHERE chat_id = ?").run(a);
  db.prepare("UPDATE messages SET lang = '-' WHERE chat_id = ?").run(b);
  db.prepare("UPDATE messages SET lang = 'ru' WHERE chat_id = ?").run(gone);
  db.prepare('UPDATE chats SET erased = 1, lang = NULL WHERE id = ?').run(gone);
  db.prepare('UPDATE chats SET lang = NULL').run(); db.prepare('UPDATE clients SET lang = NULL').run();
  backfillLangs(db);
  const snap = () => JSON.stringify([db.prepare('SELECT id, lang FROM chats ORDER BY id').all(), db.prepare('SELECT id, lang FROM clients ORDER BY id').all()]);
  const first = snap();
  assert.equal(chatLang(db, a), 'pt'); assert.equal(getClient(db, ca)!.lang, 'pt');
  assert.equal(chatLang(db, b), null, "only '-': stays unknown");
  assert.equal(chatLang(db, gone), null, 'an erased chat stays without a language');
  backfillLangs(db);
  assert.equal(snap(), first, 'running it again changes nothing');
});

test('client_lang_erased_client_none', () => {
  const db = freshDb();
  const a = talk(db, 'telegram', [['in', 'Olá']], { chat: 'tg-e', title: 'Eva', at: NOW - H });
  const c = clientForChat(db, a, NOW);
  db.prepare("UPDATE messages SET lang = 'pt'").run();
  db.prepare('UPDATE clients SET erased_at = ?, lang = NULL WHERE id = ?').run(NOW, c);
  syncLangs(db, a); backfillLangs(db);
  assert.equal(getClient(db, c)!.lang, null);
  assert.equal(clientLangFromMessages(db, c), null);
});

test('client_lang_names', () => {
  assert.deepEqual(['pt', 'ru', 'uk', 'en', 'ja', null, '-', 'xyz'].map(langName), ['португальська', 'російська', 'українська', 'англійська', 'JA', '—', '—', '—']);
});

test('client_lang_on_client_page', async () => {
  const w = await web();
  const tg = talk(w.db, 'telegram', [['in', 'Добрый день, хотела бы торт']], { chat: 'tg-mira', title: 'Мира', at: NOW - H });
  const c = clientForChat(w.db, tg, NOW);
  const stat = async () => /<span class="label">Мова<\/span><strong class="word" lang="uk">([^<]*)<\/strong>/.exec((await w.get(`/clients/${c}`)).body)?.[1];
  assert.equal(await stat(), '—', 'not detected yet, never shown as a code');
  w.db.prepare("UPDATE messages SET lang = 'ru'").run();
  assert.equal(await stat(), 'російська', 'shown from the messages even before the columns are synced');
  syncLangs(w.db, tg);
  assert.equal(getClient(w.db, c)!.lang, 'ru');
  w.db.prepare("UPDATE messages SET lang = 'ja'").run(); syncLangs(w.db, tg);
  assert.equal(await stat(), 'JA');
  // a client who never wrote
  const silent = talk(w.db, 'telegram', [['out', 'Вітаю!']], { chat: 'tg-new', title: 'Нова', at: NOW - H });
  const c2 = clientForChat(w.db, silent, NOW);
  assert.equal(/<span class="label">Мова<\/span><strong class="word" lang="uk">([^<]*)<\/strong>/.exec((await w.get(`/clients/${c2}`)).body)?.[1], '—');
});

test('client_lang_auto_hint_uses_detected', () => {
  const db = freshDb();
  const id = talk(db, 'telegram', [['in', 'Bom dia, tem disponibilidade amanha?']], { chat: 'tg-p', title: 'Rita', at: NOW - H });
  assert.equal(latestClientLang(db, id), 'en', 'the local guess alone gets it wrong');
  db.prepare("UPDATE messages SET lang = 'pt'").run(); syncLangs(db, id);
  assert.equal(latestClientLang(db, id), 'pt');
  assert.equal(chatLang(db, id), 'pt');
});

// review 1, F2
test('client_lang_falls_back_when_coded_message_deleted', () => {
  const db = freshDb();
  const tg = talk(db, 'telegram', [['in', 'Добрый день']], { chat: 'tg-f2', title: 'Ліна', at: NOW - 3 * H });
  const wa = talk(db, 'whatsapp', [['in', 'Olá']], { chat: 'wa-f2', title: 'Lina', at: NOW - 5 * H });
  const c = clientForChat(db, tg, NOW);
  db.prepare('UPDATE chats SET client_id = ? WHERE id = ?').run(c, wa);
  db.prepare("UPDATE messages SET lang = 'ru' WHERE chat_id = ?").run(tg);
  db.prepare("UPDATE messages SET lang = 'pt' WHERE chat_id = ?").run(wa);
  syncLangs(db, tg); syncLangs(db, wa);
  assert.equal(getClient(db, c)!.lang, 'ru');
  db.prepare('UPDATE messages SET deleted_at = ? WHERE chat_id = ?').run(NOW, tg);
  syncLangs(db, tg);
  assert.equal(chatLang(db, tg), null, 'no coded message left in the chat');
  assert.equal(getClient(db, c)!.lang, 'pt', 'the client falls back to the other chat');
});
