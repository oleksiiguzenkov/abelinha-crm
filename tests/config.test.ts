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
  for (const key of ['APP_SECRET_KEY', 'SESSION_SECRET', 'OPENAI_API_KEY', 'TELEGRAM_API_ID', 'TELEGRAM_API_HASH', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'PUBLIC_ORIGIN']) {
    const env = { ...TEST_ENV }; delete env[key];
    assert.throws(() => loadConfig(env), ConfigError, key);
  }
  assert.throws(() => loadConfig({ ...TEST_ENV, APP_SECRET_KEY: 'change-me' }), ConfigError);
  assert.throws(() => loadConfig({ ...TEST_ENV, OPENAI_API_KEY: 'sk-proj-xxxx-changeme-placeholder' }), ConfigError);
  assert.throws(() => loadConfig({ ...TEST_ENV, SESSION_SECRET: 'short' }), ConfigError);
  assert.throws(() => loadConfig({ ...TEST_ENV, NODE_ENV: 'production' }), /FAKES/);
  assert.throws(() => loadConfig({ ...TEST_ENV, NODE_ENV: 'production', ABELINHA_FAKES: '' }), /https/);
});

test('openai_key_required_anthropic_not', () => {
  const env = { ...TEST_ENV }; delete env.OPENAI_API_KEY;
  assert.throws(() => loadConfig(env), /OPENAI_API_KEY is required/);
  assert.throws(() => loadConfig({ ...TEST_ENV, OPENAI_API_KEY: 'your-openai-key' }), /placeholder/);
  assert.throws(() => loadConfig({ ...TEST_ENV, OPENAI_API_KEY: 'sk-short' }), /too short/);
  const noOld = { ...TEST_ENV }; delete noOld.ANTHROPIC_API_KEY; delete noOld.STT_API_KEY;
  const c = loadConfig(noOld);
  assert.equal(c.openaiKey, TEST_ENV.OPENAI_API_KEY);
  assert.equal(c.sttApiKey, TEST_ENV.OPENAI_API_KEY, 'one key covers speech-to-text');
  assert.equal(c.sttBaseUrl, 'https://api.openai.com/v1'); assert.equal(c.sttModel, 'gpt-transcribe');
  assert.equal(c.openaiBaseUrl, 'https://api.openai.com/v1');
  assert.equal(loadConfig({ ...noOld, STT_BASE_URL: 'https://stt.example.org/v1/', STT_MODEL: 'whisper-1', STT_API_KEY: 'gsk_other_0123456789abcd' }).sttBaseUrl, 'https://stt.example.org/v1');
  assert.throws(() => loadConfig({ ...noOld, OPENAI_BASE_URL: 'http://api.openai.com/v1' }), /https/);
  assert.equal('anthropicKey' in c, false);
});

test('placeholder_openai_key_refused_in_production', () => {
  const prod = { ...TEST_ENV, NODE_ENV: 'production', ABELINHA_FAKES: '', PUBLIC_ORIGIN: 'https://crm.abelinhafeliz.pt' };
  assert.equal(loadConfig({ ...prod, OPENAI_API_KEY: 'sk-proj-Ab3dEf9hIjKlMnOpQrStUvWx0123' }).openaiKey, 'sk-proj-Ab3dEf9hIjKlMnOpQrStUvWx0123', 'a real-looking key starts');
  for (const k of ['sk-xxxxxxxxxxxxxxxxxxxxxxxx', 'sk-your-key-here-xxxxxxx', 'sk-proj-REPLACE_ME_0000000000', 'sk-proj-key-here-0123456789abc', 'sk-00000000000000000000000', 'sk-proj-<your key goes here>'])
    assert.throws(() => loadConfig({ ...prod, OPENAI_API_KEY: k }), (e: unknown) => e instanceof ConfigError && /OPENAI_API_KEY has a placeholder/.test(e.message), k);
  assert.throws(() => loadConfig({ ...prod, STT_API_KEY: 'sk-your-stt-key-xxxx' }), /STT_API_KEY has a placeholder/);
  // tests and development keep their obvious keys
  assert.doesNotThrow(() => loadConfig({ ...TEST_ENV, OPENAI_API_KEY: 'sk-proj-REPLACE_ME_0000000000' }));
});
