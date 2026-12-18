// The record of processing and the client notices name ElevenLabs (A61, DR1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('docs_name_elevenlabs_processor', () => {
  const op = fs.readFileSync('OPERATOR.md', 'utf8');
  const record = op.slice(op.indexOf('## 3. Record of processing'), op.indexOf('## 4.'));
  const recipients = record.split('\n').find((l) => l.startsWith('| Recipients / processors'))!;
  assert.match(recipients, /ElevenLabs \(Абелинья's voice/);
  assert.match(recipients, /receives the text of Абелинья's spoken replies, which can hold client names, amounts and dates/);
  assert.match(recipients, /We store no audio and no transcripts/);
  assert.match(recipients, /deletes the ElevenLabs history item/);
  assert.match(record.split('\n').find((l) => l.startsWith('| Transfers outside the EU'))!, /ElevenLabs \(USA\)/);
  const notices = op.slice(op.indexOf('## 4. Privacy notice'), op.indexOf('## 6.'));
  assert.match(notices, /Privacidade — Abelinha Feliz\.[^\n]*ElevenLabs \(EUA/);
  assert.match(notices, /Privacy — Abelinha Feliz\.[^\n]*ElevenLabs \(USA/);
  assert.match(notices, /processors that run the service:[^\n]*ElevenLabs/);
  assert.match(fs.readFileSync('README.md', 'utf8'), /\| `ELEVENLABS_API_KEY` \| no \|/);
});
