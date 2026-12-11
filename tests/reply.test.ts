import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NOW } from './helpers.ts';
import { talk } from './chatkit.ts';
import { draftReply, voiceReply, clientLang, detectLang } from '../src/domain/reply.ts';
import { FakeAi } from '../src/ai/client.ts';

const outbox = (db: ReturnType<typeof freshDb>) => (db.prepare('SELECT COUNT(*) AS n FROM outbox').get() as { n: number }).n;

test('reply_language_and_translation', async () => {
  const db = freshDb(); const ai = new FakeAi(db, () => NOW);
  const pt = talk(db, 'whatsapp', [['in', 'Olá, queria encomendar um bolo para sábado']], { chat: 'pt' });
  const en = talk(db, 'telegram', [['in', 'Hi! Could I order a cake for Saturday?']], { chat: 'en' });
  assert.equal(clientLang(db, pt), 'pt');
  assert.equal(clientLang(db, en), 'en');
  assert.equal(detectLang('Привіт, хочу торт'), 'uk');

  const a = await draftReply(db, ai, pt, {});
  assert.equal(a.lang, 'pt');
  assert.match(a.text, /^Olá/);
  assert.match(a.uk, /^Вітаю/);
  const b = await draftReply(db, ai, en, {});
  assert.equal(b.lang, 'en');
  assert.match(b.text, /^Hello/);
  // the language is selectable
  const c = await draftReply(db, ai, pt, { lang: 'en' });
  assert.equal(c.lang, 'en');
  assert.match(c.text, /^Hello/);
  // tone and "Інший варіант" give a different draft, each with its translation
  const warm = await draftReply(db, ai, pt, { tone: 'warmer' });
  const short = await draftReply(db, ai, pt, { tone: 'shorter' });
  const v2 = await draftReply(db, ai, pt, { variant: 2 });
  assert.notEqual(warm.text, a.text); assert.notEqual(short.text, a.text); assert.notEqual(v2.text, a.text);
  for (const d of [warm, short, v2]) assert.ok(d.uk.length > 0);
  const req = ai.calls.filter((x) => x.task === 'reply').at(-1)!.input as { lang: string; variant: number };
  assert.equal(req.variant, 2);
  // a bad language code falls back to the client's language
  assert.equal((await draftReply(db, ai, pt, { lang: 'x"; drop' })).lang, 'pt');
  // drafting never sends
  assert.equal(outbox(db), 0);
});

test('voice_reply_flow', async () => {
  const db = freshDb(); const ai = new FakeAi(db, () => NOW);
  const pt = talk(db, 'whatsapp', [['in', 'Olá, o bolo fica pronto?']], { chat: 'pt' });
  const r = await voiceReply(db, ai, pt, Buffer.from('webm-audio'), 'audio/webm');
  assert.equal(r.transcript, 'Дякую, торт буде готовий у суботу');
  assert.equal(r.lang, 'pt');
  assert.equal(r.text, '[pt] Дякую, торт буде готовий у суботу');
  assert.equal(r.uk, r.transcript);
  const fr = await voiceReply(db, ai, pt, Buffer.from('webm-audio'), 'audio/webm', 'fr');
  assert.equal(fr.lang, 'fr');
  assert.match(fr.text, /^\[fr\]/);
  const stt = ai.calls.filter((c) => c.task === 'stt');
  assert.equal(stt.length, 2);
  assert.equal(stt[0].input, 'uk', 'the owner speaks Ukrainian');
  assert.equal(outbox(db), 0);
});

test('announcement_draft_only', async () => {
  const { createSliceBake } = await import('../src/domain/bakes.ts');
  const { draftAnnouncement } = await import('../src/domain/reply.ts');
  const db = freshDb(); const ai = new FakeAi(db, () => NOW);
  const cake = (db.prepare("SELECT id FROM cakes WHERE slug = 'napoleao-classico'").get() as { id: number }).id;
  const sale = createSliceBake(db, { cakeId: cake, weightG: 2400, dueDate: '2026-12-19', dueTime: '12:00', dueTimeEnd: '18:00' }, { now: NOW, today: '2026-12-11' });
  const d = await draftAnnouncement(db, ai, sale, '2026-12-11');
  assert.match(d.uk, /шматочк/); assert.match(d.pt, /fatia/); assert.match(d.en, /slice/);
  assert.match(d.pt, /7,00 €/); assert.match(d.uk, /12:00–18:00/);
  assert.equal((db.prepare('SELECT COUNT(*) n FROM outbox').get() as { n: number }).n, 0, 'drafting never sends');
  await assert.rejects(draftAnnouncement(db, ai, sale, '2026-12-20'));
});
