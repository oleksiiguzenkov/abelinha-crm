import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zonedToUtc, localDate, localTime, untilSunday, minusOneMonth } from '../src/lib/time.ts';
import { eur, parseEur } from '../src/lib/money.ts';
import { loadConfig, ConfigError } from '../src/config.ts';
import { encrypt, decrypt, deriveKey } from '../src/lib/crypto.ts';
import { openDb, migrate } from '../src/db/index.ts';
import { getSettings, saveSettings, DEFAULTS } from '../src/domain/settings.ts';
import { TEST_ENV } from './helpers.ts';
import { canonicalPhone } from '../src/lib/phone.ts';

// crypto.test: A82
test('secrets_encrypted_at_rest', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abel-'));
  const file = path.join(dir, 'db.sqlite');
  const db = openDb(file);
  const key = deriveKey(TEST_ENV.APP_SECRET_KEY, 'secrets');
  const box = encrypt('TG-SESSION-PLAINTEXT-TOKEN', key);
  db.prepare("INSERT INTO channels(id, session_enc) VALUES ('telegram', ?)").run(box);
  db.pragma('wal_checkpoint(TRUNCATE)');
  db.close();
  const bytes = fs.readFileSync(file).toString('latin1');
  assert.ok(!bytes.includes('TG-SESSION-PLAINTEXT-TOKEN'));
  assert.equal(decrypt(box, key), 'TG-SESSION-PLAINTEXT-TOKEN');
  assert.throws(() => decrypt(box, deriveKey('another-secret-another-secret-123', 'secrets')));
  fs.rmSync(dir, { recursive: true });
});
