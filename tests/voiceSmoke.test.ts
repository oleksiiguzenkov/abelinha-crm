// scripts/voice-smoke.ts (owner 2026-12-18): runs phrases through the real brain + routing, read-only. Here OpenAI is a stand-in
// fetch: it runs to the end, prints kind / action / reply for every phrase, and leaves the database file as it was.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { openDb } from '../src/db/index.ts';
import { EMPTY } from '../src/voice/types.ts';
import { NO_QUERY } from '../src/voice/free.ts';
import { smoke, PHRASES, DIALOGUE } from '../scripts/voice-smoke.ts';

test('voice smoke script is read-only', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-'));
  const file = path.join(dir, 'abelinha.db');
  openDb(file).close();
  const sum = () => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const before = sum();
  const bodies: string[] = [];
  const fetchFn = (async (_url: string, init: { body: string }) => {
    bodies.push(String(init.body));
    const data = init.body.includes('The owner asked') ? { ...NO_QUERY, answerable: true, status: 'closed', dateBy: 'closed' } : { ...EMPTY, kind: 'free' };
    return new Response(JSON.stringify({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(data) }] }], usage: { input_tokens: 10, output_tokens: 10 } }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  const lines = await smoke(file, { openaiKey: 'sk-test-0123456789abcdefghij', openaiBaseUrl: 'https://api.example.invalid/v1', sttApiKey: 'x', sttBaseUrl: 'https://api.example.invalid/v1', sttModel: 'm' }, { fetchFn, print: () => {} });
  const out = lines.join('\n');
  assert.equal(PHRASES.length, 21);
  assert.ok(PHRASES.some((p) => p.includes('червоного бархату')), 'the catalogue-synonym phrase (2026-12-18 17:10)');
  assert.ok(PHRASES.includes('Сьогодні отримала передоплату. Скільки вона складала?'));
  assert.equal((out.match(/^» /gm) ?? []).length, PHRASES.length + DIALOGUE.length);
  assert.match(out, /» Обіліня, що за торт ми сьогодні закрили\.\n {2}kind=free action=-/);
  assert.ok(!out.includes('ERROR'), out);
  assert.ok(bodies.some((b) => b.includes('що за торт ми сьогодні закрили') && !b.includes('Обіліня')), 'her name is stripped before the model');
  assert.equal(sum(), before, 'the database file is unchanged');
});
