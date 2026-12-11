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

// config.test: A71
test('refuses_missing_or_placeholder', () => {
  assert.doesNotThrow(() => loadConfig(TEST_ENV));
  for (const key of ['APP_SECRET_KEY', 'SESSION_SECRET', 'ANTHROPIC_API_KEY', 'TELEGRAM_API_ID', 'TELEGRAM_API_HASH', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'STT_API_KEY', 'PUBLIC_ORIGIN']) {
    const env = { ...TEST_ENV }; delete env[key];
    assert.throws(() => loadConfig(env), ConfigError, key);
  }
  assert.throws(() => loadConfig({ ...TEST_ENV, APP_SECRET_KEY: 'change-me' }), ConfigError);
  assert.throws(() => loadConfig({ ...TEST_ENV, ANTHROPIC_API_KEY: 'sk-ant-xxxx-changeme-placeholder' }), ConfigError);
  assert.throws(() => loadConfig({ ...TEST_ENV, SESSION_SECRET: 'short' }), ConfigError);
  assert.throws(() => loadConfig({ ...TEST_ENV, NODE_ENV: 'production' }), /FAKES/);
  assert.throws(() => loadConfig({ ...TEST_ENV, NODE_ENV: 'production', ABELINHA_FAKES: '' }), /https/);
});
