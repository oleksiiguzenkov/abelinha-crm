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

// db.test: A103
test('migrations_idempotent', () => {
  const db = openDb(':memory:');
  assert.equal(migrate(db), 0);
  assert.ok((db.pragma('user_version', { simple: true }) as number) >= 1);
});

test('phone_never_plus_zero', () => {
  assert.equal(canonicalPhone('0123456789'), null);
  assert.equal(canonicalPhone('+0 351 912 345 678'), null);
  assert.equal(canonicalPhone('000351912345678'), null);
  assert.equal(canonicalPhone('912345678'), '+351912345678');
  assert.equal(canonicalPhone('00351 912 345 678'), '+351912345678');
  assert.equal(canonicalPhone('+44 7700 900123'), '+447700900123');
});
