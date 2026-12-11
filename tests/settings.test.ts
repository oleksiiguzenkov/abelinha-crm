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

// settings.test: A104, A105
test('defaults', () => {
  const s = getSettings(openDb(':memory:'));
  assert.equal(s.ovenPreheatKwh, 0.3); assert.equal(s.ovenKwhPerHour, 0.9); assert.equal(s.tariffEurPerKwh, 0.207);
  assert.deepEqual(s.packaging.map((p) => p.priceCents), [200, 400, 800]);
  assert.equal(s.decorMinCents, 1500); assert.equal(s.prepayPct, 50); assert.equal(s.weightPushTime, '20:00');
  assert.equal(s.weeklyNormKg, 12); assert.equal(s.aiBudgetEur, 15); assert.equal(s.staleDays, 60);
});
test('settings_apply_live', () => {
  const db = openDb(':memory:');
  saveSettings(db, { prepayPct: 40 });
  assert.equal(getSettings(db).prepayPct, 40);
  assert.throws(() => saveSettings(db, { prepayPct: 140 }));
  assert.equal(getSettings(db).prepayPct, 40);
  assert.equal(DEFAULTS.prepayPct, 50);
});
