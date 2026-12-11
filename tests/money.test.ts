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

// money.test: A96
test('format', () => {
  assert.equal(eur(123450), '1 234,50 €');
  assert.equal(eur(9435), '94,35 €');
  assert.equal(eur(-2590), '−25,90 €');
  assert.equal(parseEur('12,5'), 1250);
  assert.equal(parseEur('1 234,50 €'), 123450);
  assert.equal(parseEur('abc'), null);
  assert.equal(canonicalPhone('912 345 678'), '+351912345678');
  assert.equal(canonicalPhone('+351 912-345-678'), '+351912345678');
});
