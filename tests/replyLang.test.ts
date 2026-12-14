// Reply language from the client's latest messages, Ukrainian translations of incoming messages, dictation (plan T4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NOW } from './helpers.ts';
import { web, ORIGIN } from './webkit.ts';
import { talk } from './chatkit.ts';
import { draftReply, voiceReply } from '../src/domain/reply.ts';
import { translateIncoming } from '../src/domain/translate.ts';
import { FakeAi } from '../src/ai/client.ts';
import { ingest, setHidden } from '../src/domain/sync.ts';
import { eraseChat } from '../src/domain/privacy.ts';
import type { DB } from '../src/db/index.ts';

const tr = (db: DB, chatId: number) => db.prepare("SELECT text, lang, translation_uk t FROM messages WHERE chat_id = ? AND direction = 'in' ORDER BY id").all(chatId) as { text: string; lang: string | null; t: string | null }[];
const calls = (ai: FakeAi, task: string) => ai.calls.filter((c) => c.task === task).length;

test('incoming_translation_once', async () => {
  const w = await web();
  const chatId = talk(w.db, 'whatsapp', [['in', 'Olá! Queria um bolo para sábado'], ['in', 'Добрий день, торт на суботу'], ['in', 'Здравствуйте, вы сделаете торт?'], ['in', '<b>Hi</b> there'], ['out', 'Combinado!']]);
  await translateIncoming(w.db, w.ai);
  const rows = tr(w.db, chatId);
  assert.deepEqual(rows.map((r) => r.t), ['[uk] Olá! Queria um bolo para sábado', null, null, '[uk] <b>Hi</b> there']);
  assert.deepEqual(rows.map((r) => r.lang), ['pt', 'uk', 'ru', 'en']);
  assert.equal(calls(w.ai, 'translate'), 3, 'Ukrainian and Russian are never sent; the owner\'s Portuguese reply is');
  // the owner's own reply gets its Ukrainian too (owner 2026-12-14)
  assert.equal((w.db.prepare("SELECT translation_uk t FROM messages WHERE chat_id = ? AND direction = 'out'").get(chatId) as { t: string }).t, '[uk] Combinado!');
  await translateIncoming(w.db, w.ai);
  assert.equal(calls(w.ai, 'translate'), 3, 'stored: not translated again');
  const page = await w.get(`/chats/${chatId}`);
  assert.match(page.body, /<p class="tr" lang="uk">Переклад: \[uk\] Olá! Queria um bolo para sábado<\/p>/);
  assert.match(page.body, /Переклад: \[uk\] &lt;b&gt;Hi&lt;\/b&gt; there/, 'escaped');
  assert.equal((page.body.match(/class="tr"/g) ?? []).length, 3);
  // an edit clears and re-makes the translation
  const ext = (w.db.prepare("SELECT external_id e FROM messages WHERE chat_id = ? AND text LIKE 'Olá!%'").get(chatId) as { e: string }).e;
  ingest(w.db, 'whatsapp', { chatExternalId: 'chat-ana', chatTitle: 'Ana Silva', externalId: ext, direction: 'in', text: 'Olá! Queria dois bolos', sentAt: NOW, editedAt: NOW }, { now: NOW });
  assert.equal(tr(w.db, chatId)[0].t, null);
  await translateIncoming(w.db, w.ai);
  assert.equal(tr(w.db, chatId)[0].t, '[uk] Olá! Queria dois bolos');
  // a model that says "Ukrainian" is believed (no translation stored)
  const db = freshDb(); const ai = new FakeAi(db, () => NOW);
  ai.translateIn = async () => ({ lang: 'uk', ukOrRu: true, uk: '' });
  const c2 = talk(db, 'whatsapp', [['in', 'Pryvit, khochu tort, bolo']], { chat: 'x' });
  await translateIncoming(db, ai);
  assert.deepEqual(tr(db, c2).map((r) => [r.lang, r.t]), [['uk', null]]);
  void ORIGIN;
});

test('translation_privacy_and_cost', async () => {
  const db = freshDb(); const ai = new FakeAi(db, () => NOW);
  const shown = talk(db, 'whatsapp', [['in', 'Hello, a cake for Saturday please']], { chat: 'a' });
  const hidden = talk(db, 'whatsapp', [['in', 'Hello, a cake for my party please']], { chat: 'b' });
  const erased = talk(db, 'whatsapp', [['in', 'Hello, cake order please']], { chat: 'c' });
  const friend = talk(db, 'whatsapp', [['in', 'See you tonight at the beach']], { chat: 'd' });
  setHidden(db, hidden, true);
  eraseChat(db, erased, { mediaDir: '/nonexistent-media', ledger: '/tmp/abelinha-test-ledger-' + process.pid + '.jsonl' }, NOW);
  await translateIncoming(db, ai);
  const sent = ai.calls.filter((c) => c.task === 'translate').map((c) => c.input);
  assert.deepEqual(sent, ['Hello, a cake for Saturday please'], 'hidden, erased and never-flagged chats are not sent');
  assert.equal(tr(db, hidden)[0].t, null); assert.equal(tr(db, friend)[0].t, null);
  const row = db.prepare("SELECT task, cost_microeur c FROM ai_usage WHERE task = 'translate'").get() as { task: string; c: number };
  assert.ok(row && row.c > 0, 'the cost counts in the AI budget');
  void shown;
});

test('reply_lang_auto_latest', async () => {
  const db = freshDb(); const ai = new FakeAi(db, () => NOW);
  // an earlier English conversation, our reply, then Portuguese: the latest wins; the sticky chat.lang does not decide
  const chatId = talk(db, 'whatsapp', [['in', 'Hi! Could I order a cake?'], ['out', 'Sure!'], ['in', 'Olá, afinal queria para sábado'], ['in', 'Obrigada']]);
  db.prepare("UPDATE chats SET lang = 'en' WHERE id = ?").run(chatId);
  const a = await draftReply(db, ai, chatId, {});
  assert.equal(a.lang, 'pt'); assert.equal(a.auto, true); assert.match(a.text, /^Olá/);
  assert.equal((ai.calls.at(-1)!.input as { lang: string }).lang, 'auto', 'the model is asked for the client\'s latest language');
  const picked = await draftReply(db, ai, chatId, { lang: 'en' });
  assert.equal(picked.lang, 'en'); assert.equal(picked.auto, false); assert.match(picked.text, /^Hello/);
  assert.equal((await draftReply(db, ai, chatId, { lang: 'x"; drop' })).lang, 'pt', 'a bad code falls back to auto');
  // the page: «Як у клієнта (авто)» is the default choice
  const w = await web();
  const c = talk(w.db, 'whatsapp', [['in', 'Olá, um bolo por favor']], { chat: 'p' });
  const page = await w.get(`/chats/${c}`);
  assert.match(page.body, /<input type="radio" name="lang" value="auto" checked[^>]*><span><span class="auto-long">Як у клієнта \(авто\)<\/span><span class="auto-short" aria-hidden="true">Авто<\/span>\u00a0· PT/);
  const d = await w.post(`/chats/${c}/draft`, { tone: 'normal', lang: 'auto', variant: '1' });
  assert.match(d.body, /value="auto" checked/, 'auto stays chosen after the draft');
  assert.match(d.body, /Olá! Obrigada/);
  const m = await w.post(`/chats/${c}/draft`, { tone: 'normal', lang: 'en', variant: '1' });
  assert.match(m.body, /value="en" checked/, 'a manual pick stays for that draft');
  assert.match(m.body, /Hello! Thank you/);
});

test('draft_uk_translation_rule', async () => {
  const w = await web();
  const pt = talk(w.db, 'whatsapp', [['in', 'Olá, um bolo por favor']], { chat: 'pt' });
  const d = await w.post(`/chats/${pt}/draft`, { tone: 'normal', lang: 'auto', variant: '1' });
  assert.match(d.body, /Що отримає клієнт — українською<\/span><p data-uk-text>Вітаю! Дякую/);
  const uk = talk(w.db, 'whatsapp', [['in', 'Добрий день, хочу торт на суботу']], { chat: 'uk' });
  const u = await w.post(`/chats/${uk}/draft`, { tone: 'normal', lang: 'auto', variant: '1' });
  assert.match(u.body, /Вітаю! Дякую за повідомлення/, 'the draft itself is Ukrainian');
  assert.doesNotMatch(u.body, /Що отримає клієнт — українською/, 'no translation of a Ukrainian draft');
});

test('dictation_any_language', async () => {
  const db = freshDb(); const ai = new FakeAi(db, () => NOW);
  const chatId = talk(db, 'whatsapp', [['in', 'Hi, is the cake ready?'], ['out', 'Yes'], ['in', 'Olá, o bolo fica pronto?']]);
  const r = await voiceReply(db, ai, chatId, Buffer.from('webm-audio'), 'audio/webm');
  const stt = ai.calls.filter((c) => c.task === 'stt');
  assert.equal(stt.at(-1)!.input, undefined, 'no language is forced: auto-detect');
  assert.equal(r.transcript, 'Дякую, торт буде готовий у суботу');
  assert.equal(r.lang, 'pt', 'into the client\'s latest language');
  assert.equal(r.text, '[pt] Дякую, торт буде готовий у суботу');
  assert.equal(r.uk, r.transcript, 'Ukrainian back-translation');
  const fr = await voiceReply(db, ai, chatId, Buffer.from('webm-audio'), 'audio/webm', 'fr');
  assert.equal(fr.lang, 'fr');
  // the chat page: the mic sits beside «Згенерувати відповідь», labelled for any language
  const w = await web();
  const c = talk(w.db, 'whatsapp', [['in', 'Olá, um bolo por favor']], { chat: 'p' });
  const page = await w.get(`/chats/${c}`);
  assert.match(page.body, /Згенерувати відповідь<\/button>\s*<button type="button" class="btn mic dictate" data-action="record" aria-label="Надиктувати відповідь будь-якою мовою"/);
  assert.match(page.body, /<input type="hidden" name="lang" value="auto">/, 'the voice form follows the reply language choice');
});

test('reply_draft_gets_menu_prices_and_booked_days', async () => {
  const { shopFacts } = await import('../src/domain/reply.ts');
  const w = await web();
  const f = shopFacts(w.db, Date.UTC(2026, 11, 14, 12));
  assert.match(f.today, /^2026-12-14 Monday$/);
  assert.ok(f.menu.length > 0, 'the menu goes to the draft');
  assert.match(f.menu[0], /€\/(kg|un)$/);
  assert.equal(typeof f.prepayPct, 'number');
  // nothing about clients: only cakes, prices and kg per day
  assert.doesNotMatch(JSON.stringify(f), /@|\+351/);
});

test('edited_draft_back_to_ukrainian', async () => {
  const w = await web();
  const c = talk(w.db, 'whatsapp', [['in', 'Olá, um bolo por favor']], { chat: 'uk1' });
  const d = await w.post(`/chats/${c}/draft`, { tone: 'normal', lang: 'auto', variant: '1' });
  // the Ukrainian sits under the reply field, after the send button
  assert.ok(d.body.indexOf('class="iconbtn send"') < d.body.indexOf('class="draftuk"'), 'translation under the field');
  assert.match(d.body, /Що отримає клієнт — українською/);
  const r = await w.post(`/chats/${c}/uk`, { text: 'Fica 35 €' });
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(r.body).uk, 'Fica 35 €');
  assert.equal((await w.post(`/chats/${c}/uk`, { text: 'x'.repeat(4001) })).status, 400);
  w.db.prepare('UPDATE chats SET hidden = 1 WHERE id = ?').run(c);
  assert.equal((await w.post(`/chats/${c}/uk`, { text: 'Fica 35 €' })).status, 409, 'a hidden chat never goes to AI');
  assert.equal((await w.post('/chats/999999/uk', { text: 'a' })).status, 404);
});
