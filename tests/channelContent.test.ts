// Empty bubbles and nameless chats (owner 2026-12-14: «что за пиздец с Вотсап-сообщениями»).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { waContent, waChatKind, tgContent } from '../src/channels/live.ts';
import { initials } from '../src/web/ui.ts';
import { freshDb, NOW } from './helpers.ts';
import { ingest } from '../src/domain/sync.ts';

test('whatsapp_content_unwraps_labels_and_skips_events', () => {
  assert.deepEqual(waContent({ conversation: 'Olá' }), { text: 'Olá', kind: null });
  assert.deepEqual(waContent({ ephemeralMessage: { message: { extendedTextMessage: { text: 'some' } } } }), { text: 'some', kind: null });
  assert.deepEqual(waContent({ viewOnceMessageV2: { message: { imageMessage: { caption: 'foto' } } } }), { text: 'foto', kind: 'photo' });
  assert.deepEqual(waContent({ audioMessage: {} }), { text: '', kind: 'voice' });
  assert.equal(waContent({ stickerMessage: {} })!.text, '[Стікер]');
  assert.equal(waContent({ videoMessage: { caption: 'bolo' } })!.text, '[Відео] bolo');
  assert.equal(waContent({ documentWithCaptionMessage: { message: { documentMessage: { fileName: 'menu.pdf', caption: 'ver' } } } })!.text, '[Документ: menu.pdf] ver');
  assert.equal(waContent({ locationMessage: {} })!.text, '[Геолокація]');
  for (const ev of [{ reactionMessage: { text: '👍' } }, { protocolMessage: { type: 3 } }, { senderKeyDistributionMessage: {} }, { messageContextInfo: {} }, {}, null])
    assert.equal(waContent(ev), null, JSON.stringify(ev));
});

test('whatsapp_chat_kinds', () => {
  assert.equal(waChatKind('351912345678@s.whatsapp.net'), 'private');
  assert.equal(waChatKind('123456789@lid'), 'private');
  assert.equal(waChatKind('1203630@g.us'), 'group');
  assert.equal(waChatKind('120363@newsletter'), 'skip');
  assert.equal(waChatKind('status@broadcast'), 'skip');
  assert.equal(waChatKind(''), 'skip');
});

test('telegram_content_labels', () => {
  assert.deepEqual(tgContent({ message: 'Olá' }), { text: 'Olá', kind: null });
  assert.equal(tgContent({ message: '', sticker: {} })!.text, '[Стікер]');
  assert.equal(tgContent({ message: 'veja', video: {} })!.text, '[Відео] veja');
  assert.deepEqual(tgContent({ message: '', voice: {} }), { text: '', kind: 'voice' });
  assert.equal(tgContent({ message: '' }), null);
});

test('initials_never_cut_an_emoji', () => {
  assert.equal(initials('Left4Portugal 🇵🇹'), 'L');
  assert.equal(initials('Женечка ❤️'), 'Ж');
  assert.equal(initials('Ana Ribeiro'), 'AR');
  assert.equal(initials('🎂'), '?');
  assert.equal(initials(''), '?');
  assert.ok(!initials('Left4Portugal 🇵🇹').includes('�'));
});

test('nameless_chat_shows_its_number_then_its_name', () => {
  const db = freshDb();
  const base = { chatExternalId: '351932020640@s.whatsapp.net', isGroup: false, direction: 'in' as const, text: 'Olá', sentAt: NOW, phone: '+351932020640' };
  ingest(db, 'whatsapp', { ...base, chatTitle: '', externalId: 'a1' }, { now: NOW });
  const t = () => (db.prepare("SELECT title FROM chats WHERE external_id = ?").get(base.chatExternalId) as { title: string }).title;
  assert.equal(t(), '+351932020640');
  ingest(db, 'whatsapp', { ...base, chatTitle: 'Rita', externalId: 'a2' }, { now: NOW });
  assert.equal(t(), 'Rita');
  // a message without a name keeps the name
  ingest(db, 'whatsapp', { ...base, chatTitle: '', externalId: 'a3' }, { now: NOW });
  assert.equal(t(), 'Rita');
});
