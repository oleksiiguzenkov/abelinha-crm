import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NOW, TODAY, TEST_ENV } from './helpers.ts';
import { msg } from './chatkit.ts';
import { openDb } from '../src/db/index.ts';
import { ensureChannels } from '../src/channels/registry.ts';
import { seedCatalog } from '../src/domain/catalog.ts';
import { ingest } from '../src/domain/sync.ts';
import { clientForChat } from '../src/domain/clients.ts';
import { createBackup, pruneBackups, restoreBackup, uploadBackup, backupName } from '../src/jobs/maintenance.ts';
import { eraseClient, reapplyLedger } from '../src/domain/privacy.ts';
import { deriveKey } from '../src/lib/crypto.ts';
import { addDays } from '../src/lib/time.ts';

const key = deriveKey(TEST_ENV.APP_SECRET_KEY, 'backup');
const mode = (p: string) => fs.statSync(p).mode & 0o777;

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abel-bk-'));
  const dataDir = path.join(dir, 'data');
  const db = openDb(path.join(dataDir, 'abelinha.sqlite'));
  ensureChannels(db); seedCatalog(db, NOW);
  const mediaDir = path.join(dataDir, 'media');
  ingest(db, 'whatsapp', msg({ chatExternalId: '351912345678@s.whatsapp.net', chatTitle: 'Joana Pereira', phone: '+351912345678', text: 'Queria um bolo de 2 kg', mediaKind: 'photo', media: { data: Buffer.from('JPEG-DATA'), ext: 'jpg' } }), { now: NOW, mediaDir });
  const chatId = (db.prepare('SELECT id FROM chats').get() as { id: number }).id;
  const client = clientForChat(db, chatId, NOW);
  return { dir, dataDir, db, mediaDir, chatId, client, paths: { mediaDir, ledger: path.join(dataDir, 'erasures.jsonl') } };
}

test('file_modes', async () => {
  const s = setup();
  try {
    assert.equal(mode(s.dataDir), 0o700);
    assert.equal(mode(path.join(s.dataDir, 'abelinha.sqlite')), 0o600);
    const media = (s.db.prepare('SELECT media_path FROM messages').get() as { media_path: string }).media_path;
    assert.equal(mode(path.join(s.mediaDir, media)), 0o600);
    assert.equal(mode(path.dirname(path.join(s.mediaDir, media))), 0o700);
    const file = await createBackup(s.db, s.dataDir, key, NOW);
    assert.equal(mode(file), 0o600);
    assert.equal(mode(path.dirname(file)), 0o700);
    eraseClient(s.db, s.client, s.paths, NOW);
    assert.equal(mode(s.paths.ledger), 0o600);
  } finally { s.db.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('encrypted_and_pruned', async () => {
  const s = setup();
  try {
    const file = await createBackup(s.db, s.dataDir, key, NOW);
    assert.equal(path.basename(file), backupName(TODAY));
    const raw = fs.readFileSync(file);
    for (const plain of ['SQLite format', 'Joana', 'JPEG-DATA', '912345678']) assert.equal(raw.includes(Buffer.from(plain)), false, plain);
    assert.throws(() => restoreBackup(file, path.join(s.dir, 'x'), deriveKey('another-secret-another-secret-123', 'backup')));
    const bdir = path.dirname(file);
    for (const d of [addDays(TODAY, -30), addDays(TODAY, -31), addDays(TODAY, -45)]) fs.writeFileSync(path.join(bdir, backupName(d)), 'x', { mode: 0o600 });
    fs.writeFileSync(path.join(bdir, 'notes.txt'), 'keep');
    assert.deepEqual(pruneBackups(s.dataDir, NOW).sort(), [backupName(addDays(TODAY, -31)), backupName(addDays(TODAY, -45))].sort());
    assert.deepEqual(fs.readdirSync(bdir).sort(), [backupName(addDays(TODAY, -30)), backupName(TODAY), 'notes.txt'].sort());
    // optional off-server copy: today's file and the ledger go up, the expired copy is deleted
    const calls: string[][] = [];
    await uploadBackup('u123@u123.your-storagebox.de:abelinha', file, s.paths.ledger, NOW, async (cmd, args) => { calls.push([cmd, ...args]); });
    assert.equal(calls[0][0], 'scp');
    assert.ok(calls[0].includes('23'));
    assert.ok(calls.at(-1)!.includes('-b'));
    assert.equal(calls.some((c) => c[0] === 'sftp'), true);
  } finally { s.db.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('restore_reapplies_erasure', async () => {
  const s = setup();
  try {
    const file = await createBackup(s.db, s.dataDir, key, NOW);
    eraseClient(s.db, s.client, s.paths, NOW + 1000);
    s.db.close();
    // disaster: restore yesterday's copy, which still holds the client
    restoreBackup(file, s.dataDir, key);
    const db = openDb(path.join(s.dataDir, 'abelinha.sqlite'));
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM clients').get() as { n: number }).n, 1, 'the backup still had the client');
    const media = (db.prepare('SELECT media_path FROM messages').get() as { media_path: string }).media_path;
    assert.ok(fs.existsSync(path.join(s.mediaDir, media)));
    assert.ok(reapplyLedger(db, s.paths) >= 1);
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM clients').get() as { n: number }).n, 0);
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM messages').get() as { n: number }).n, 0);
    const chat = db.prepare('SELECT erased, title, phone FROM chats').get() as { erased: number; title: string; phone: string | null };
    assert.deepEqual(chat, { erased: 1, title: 'стерто', phone: null });
    assert.equal(fs.existsSync(path.join(s.mediaDir, media)), false);
    const ledger = fs.readFileSync(s.paths.ledger, 'utf8');
    assert.equal(/Joana|912345678/.test(ledger), false, 'the ledger holds no personal data');
    db.close();
  } finally { fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('lidl_search_cache_not_in_backup', async () => {
  // review 092430 F1: media/lidl-cache holds refetchable Lidl pictures, never backed up
  const s = setup();
  try {
    fs.mkdirSync(path.join(s.mediaDir, 'lidl-cache'), { recursive: true });
    fs.writeFileSync(path.join(s.mediaDir, 'lidl-cache', 'abc.png'), 'PIC');
    const file = await createBackup(s.db, s.dataDir, key, NOW);
    const out = path.join(s.dir, 'restored');
    restoreBackup(file, out, key);
    assert.equal(fs.existsSync(path.join(out, 'media', 'lidl-cache')), false);
    const media = (s.db.prepare('SELECT media_path FROM messages').get() as { media_path: string }).media_path;
    assert.ok(fs.existsSync(path.join(out, 'media', media)), 'chat media still backed up');
  } finally { s.db.close(); fs.rmSync(s.dir, { recursive: true, force: true }); }
});
