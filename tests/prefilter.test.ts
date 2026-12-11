import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NOW } from './helpers.ts';
import { talk } from './chatkit.ts';
import { prefilterHit } from '../src/domain/prefilter.ts';
import { runChat } from '../src/domain/proposals.ts';
import { FakeAi } from '../src/ai/client.ts';

test('family_chat_stays_local', async () => {
  const family = ['Olá filha, jantamos juntas hoje?', 'Привіт, як справи? Цілую', 'Hi mum, see you tonight', 'Beijinhos, até logo'];
  for (const t of family) assert.equal(prefilterHit(t), false, t);
  const db = freshDb();
  const ai = new FakeAi(db, () => NOW);
  const chatId = talk(db, 'whatsapp', family.map((t) => ['in', t] as ['in', string]), { chat: 'mae', title: 'Mãe' });
  await runChat(db, ai, chatId, { now: NOW });
  assert.equal(ai.calls.length, 0, 'family chat never reaches the AI');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM ai_usage').get() as { n: number }).n, 0);
});

test('order_words_pass', async () => {
  for (const t of ['bolo de 2 kg para sábado', 'Quanto custa um bolo?', 'Хочу торт на суботу', 'How much is a 1.5 kg cake?', '20/12 às 15h', '45 €', 'para 20 de dezembro']) {
    assert.equal(prefilterHit(t), true, t);
  }
  const db = freshDb();
  const ai = new FakeAi(db, () => NOW);
  const chatId = talk(db, 'whatsapp', [['in', 'bolo de 2 kg para sábado']], { chat: 'cli' });
  await runChat(db, ai, chatId, { now: NOW });
  assert.equal(ai.calls.filter((c) => c.task === 'proposal').length, 1);
});
