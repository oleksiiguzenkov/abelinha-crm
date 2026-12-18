// The record of processing and the client notices name ElevenLabs (A61, DR1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('docs_name_elevenlabs_processor', () => {
  const op = fs.readFileSync('OPERATOR.md', 'utf8');
  const record = op.slice(op.indexOf('## 3. Record of processing'), op.indexOf('## 4.'));
  const recipients = record.split('\n').find((l) => l.startsWith('| Recipients / processors'))!;
  assert.match(recipients, /ElevenLabs \(Абелінья's voice/);
  assert.match(recipients, /receives the text of Абелінья's spoken replies, which can hold client names, amounts and dates/);
  assert.match(recipients, /We store no audio and no transcripts/);
  assert.match(recipients, /deletes the ElevenLabs history item/);
  assert.match(record.split('\n').find((l) => l.startsWith('| Transfers outside the EU'))!, /ElevenLabs \(USA\)/);
  const notices = op.slice(op.indexOf('## 4. Privacy notice'), op.indexOf('## 6.'));
  assert.match(notices, /Privacidade — Abelinha Feliz\.[^\n]*ElevenLabs \(EUA/);
  assert.match(notices, /Privacy — Abelinha Feliz\.[^\n]*ElevenLabs \(USA/);
  assert.match(notices, /processors that run the service:[^\n]*ElevenLabs/);
  assert.match(fs.readFileSync('README.md', 'utf8'), /\| `ELEVENLABS_API_KEY` \| no \|/);
});

test('free questions documented', () => {
  const op = fs.readFileSync('OPERATOR.md', 'utf8');
  const recipients = op.split('\n').find((l) => l.startsWith('| Recipients / processors'))!;
  assert.match(recipients, /for free questions OpenAI gets only the owner's own words and today's date, never CRM data/);
  assert.match(op, /\*\*money received\*\*/);
  assert.match(op, /\*\*free questions\*\* about orders, payments, products and cakes/);
  assert.match(op, /chat messages are never read; nothing is changed/);
  assert.match(op, /Every order has a client/);
});
