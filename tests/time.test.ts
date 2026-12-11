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

// time.test: A64
test('dst_spring_autumn', () => {
  assert.equal(new Date(zonedToUtc('2027-03-28', '20:00')).toISOString(), '2027-03-28T19:00:00.000Z');
  assert.equal(new Date(zonedToUtc('2027-10-31', '20:00')).toISOString(), '2027-10-31T20:00:00.000Z');
  assert.equal(localDate(zonedToUtc('2027-03-28', '20:00')), '2027-03-28');
});
test('gap_and_overlap', () => {
  // 01:30 does not exist on 2027-03-28 in Lisbon: moves forward to 02:30 WEST (= 01:30Z)
  const gap = zonedToUtc('2027-03-28', '01:30');
  assert.equal(new Date(gap).toISOString(), '2027-03-28T01:30:00.000Z');
  assert.equal(localTime(gap), '02:30');
  // 01:30 happens twice on 2027-10-31: the earlier instant (WEST, 00:30Z)
  assert.equal(new Date(zonedToUtc('2027-10-31', '01:30')).toISOString(), '2027-10-31T00:30:00.000Z');
});
test('until_sunday_and_month', () => {
  assert.equal(untilSunday('2026-12-11'), '2026-12-13');
  assert.equal(untilSunday('2026-12-13'), '2026-12-13');
  assert.equal(minusOneMonth('2026-03-31'), '2026-02-28');
});
