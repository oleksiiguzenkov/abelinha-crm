import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { freshDb, NOW, TODAY, cakeId } from './helpers.ts';
import { msg } from './chatkit.ts';
import { ingest } from '../src/domain/sync.ts';
import { retention } from '../src/jobs/maintenance.ts';
import { recordUsage } from '../src/ai/budget.ts';
import { createOrder } from '../src/domain/orders.ts';
import { zonedToUtc } from '../src/lib/time.ts';

test('ai_usage_12_months', () => {
  const db = freshDb();
  const cut = zonedToUtc('2025-12-11', '12:00');
  for (const t of [cut - 1000, cut, cut + 1000, NOW]) recordUsage(db, { task: 'reply', model: 'claude-haiku-5-5', inputTokens: 1, outputTokens: 1 }, t);
  const r = retention(db, os.tmpdir(), NOW);
  assert.equal(r.aiUsage, 1);
  const left = (db.prepare('SELECT at FROM ai_usage ORDER BY at').all() as { at: number }[]).map((x) => x.at);
  assert.deepEqual(left, [cut, cut + 1000, NOW]);
});

test('messages_24_months', () => {
  const db = freshDb();
  const media = fs.mkdtempSync(path.join(os.tmpdir(), 'abel-ret-'));
  try {
    const cut = zonedToUtc('2024-12-11', '12:00');
    const photo = { data: Buffer.from('jpg'), ext: 'jpg' };
    ingest(db, 'telegram', msg({ chatExternalId: 'friend', externalId: 'f-old', sentAt: cut - 1000, mediaKind: 'photo', media: photo }), { now: cut, mediaDir: media });
    ingest(db, 'telegram', msg({ chatExternalId: 'friend', externalId: 'f-edge', sentAt: cut }), { now: cut });
    ingest(db, 'telegram', msg({ chatExternalId: 'friend', externalId: 'f-new', sentAt: NOW - 1000 }), { now: NOW });
    ingest(db, 'whatsapp', msg({ chatExternalId: 'client', externalId: 'c-old', sentAt: cut - 86400_000 }), { now: cut });
    const clientChat = (db.prepare("SELECT id FROM chats WHERE external_id = 'client'").get() as { id: number }).id;
    createOrder(db, { cakeId: cakeId(db, 'medovyk-chay'), weightG: 1000, dueDate: '2026-12-20', dueTime: '12:00', chatId: clientChat }, { now: NOW, today: TODAY });
    const oldMedia = (db.prepare("SELECT media_path FROM messages WHERE external_id = 'f-old'").get() as { media_path: string }).media_path;
    assert.ok(fs.existsSync(path.join(media, oldMedia)));
    const r = retention(db, media, NOW);
    assert.equal(r.messages, 1);
    const left = (db.prepare('SELECT external_id FROM messages ORDER BY external_id').all() as { external_id: string }[]).map((x) => x.external_id);
    assert.deepEqual(left, ['c-old', 'f-edge', 'f-new']);
    assert.equal(fs.existsSync(path.join(media, oldMedia)), false, 'the media file goes too');
  } finally { fs.rmSync(media, { recursive: true, force: true }); }
});
