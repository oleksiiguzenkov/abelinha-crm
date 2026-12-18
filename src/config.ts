// Fails closed (S1): the app refuses to start without real secrets.
import path from 'node:path';

export interface Config {
  env: 'production' | 'development' | 'test';
  port: number;
  host: string;
  dataDir: string;
  publicOrigin: string;
  appSecret: string;
  sessionSecret: string;
  openaiKey: string;
  openaiBaseUrl: string;
  telegramApiId: number;
  telegramApiHash: string;
  sttApiKey: string;
  sttBaseUrl: string;
  sttModel: string;
  vapidPublic: string;
  vapidPrivate: string;
  vapidSubject: string;
  instagramAppSecret: string | null;
  instagramVerifyToken: string | null;
  trustedProxies: string[];
  backupTarget: string | null;
  /** Jev decision-model gate (optional): without it OpenAI decides alone */
  typesafeKey: string | null;
  /** ElevenLabs (Абелинья's voice), optional: without it she answers in text only */
  elevenKey: string | null;
  elevenBaseUrl: string;
  fakes: boolean;
}

export class ConfigError extends Error { name = 'ConfigError'; }

const PLACEHOLDER = /^(change[-_ ]?me|changeme|example|placeholder|secret|password|test|todo|xxx+|your[-_].*|<.*>|\.\.\.|0+|1234.*)$/i;

function need(env: NodeJS.ProcessEnv, key: string, minLen = 1): string {
  const v = (env[key] ?? '').trim();
  if (!v) throw new ConfigError(`${key} is required`);
  if (PLACEHOLDER.test(v) || /change[-_ ]?me|example\.com|placeholder/i.test(v)) throw new ConfigError(`${key} has a placeholder value`);
  if (v.length < minLen) throw new ConfigError(`${key} is too short (min ${minLen})`);
  return v;
}

/** An API key that is still a template after its `sk-` prefix (sk-xxxx…, sk-your-key-here, sk-proj-REPLACE_ME…) — refused in production (review F5). */
export function placeholderApiKey(v: string): boolean {
  // OpenAI keys start «sk-», ElevenLabs keys «sk_» (review 1 F5)
  const body = v.replace(/^sk[-_](?:proj-|svcacct-|admin-)?/i, '');
  // «api-key» is not here: real keys may start with it (TypeSafe «apikey…», deploy 2026-12-18); it is checked for ElevenLabs only
  return /x{4,}|your|replace|key[-_ ]?here|goes[-_ ]?here|change[-_ ]?me|placeholder|example|dummy|<|>|\.\.\./i.test(body) || /^[0_-]*$/.test(body);
}
/** ElevenLabs keys are «sk_» + hex, so a body naming «api key» is a template there (review 1 F5). */
function placeholderElevenKey(v: string): boolean {
  return placeholderApiKey(v) || /api[-_ ]?key/i.test(v.replace(/^sk_/i, ''));
}
function apiKey(env: NodeJS.ProcessEnv, key: string, minLen: number, mode: Config['env']): string {
  const v = need(env, key, minLen);
  if (mode === 'production' && placeholderApiKey(v)) throw new ConfigError(`${key} has a placeholder value`);
  return v;
}

/** Optional TYPESAFE_API_KEY: absent → gate off; present → no placeholder in production. */
function typesafeKey(env: NodeJS.ProcessEnv, mode: Config['env']): string | null {
  const v = (env.TYPESAFE_API_KEY ?? '').trim();
  if (!v) return null;
  if (/\s/.test(v) || v.length < 16) throw new ConfigError('TYPESAFE_API_KEY looks incomplete');
  if (mode === 'production' && (PLACEHOLDER.test(v) || placeholderApiKey(v) || /change[-_ ]?me|placeholder/i.test(v))) throw new ConfigError('TYPESAFE_API_KEY has a placeholder value');
  return v;
}

/** Optional ELEVENLABS_API_KEY: absent → silent mode, never a startup failure; a placeholder is refused in production (S1). */
function elevenKey(env: NodeJS.ProcessEnv, mode: Config['env']): string | null {
  const v = (env.ELEVENLABS_API_KEY ?? '').trim();
  if (!v) return null;
  if (/\s/.test(v) || v.length < 20) throw new ConfigError('ELEVENLABS_API_KEY looks incomplete');
  if (mode === 'production' && (PLACEHOLDER.test(v) || placeholderElevenKey(v) || /change[-_ ]?me|placeholder/i.test(v))) throw new ConfigError('ELEVENLABS_API_KEY has a placeholder value');
  return v;
}

function baseUrl(env: NodeJS.ProcessEnv, key: string, def: string): string {
  const v = (env[key] ?? '').trim().replace(/\/+$/, '');
  if (!v) return def;
  if (!/^https:\/\/[^\s/]+(\/\S*)?$/.test(v)) throw new ConfigError(`${key} must be an https URL`);
  return v;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const mode = (env.NODE_ENV === 'test' ? 'test' : env.NODE_ENV === 'development' ? 'development' : 'production') as Config['env'];
  const fakes = env.ABELINHA_FAKES === '1';
  if (fakes && mode !== 'test') throw new ConfigError('ABELINHA_FAKES is allowed only with NODE_ENV=test');
  const appSecret = need(env, 'APP_SECRET_KEY', 32);
  const sessionSecret = need(env, 'SESSION_SECRET', 32);
  if (appSecret === sessionSecret) throw new ConfigError('APP_SECRET_KEY and SESSION_SECRET must differ');
  const apiId = Number(need(env, 'TELEGRAM_API_ID'));
  if (!Number.isInteger(apiId) || apiId <= 0) throw new ConfigError('TELEGRAM_API_ID must be a positive integer');
  const publicOrigin = need(env, 'PUBLIC_ORIGIN');
  if (!/^https?:\/\/[^/]+$/.test(publicOrigin)) throw new ConfigError('PUBLIC_ORIGIN must be an origin like https://crm.abelinhafeliz.pt');
  if (mode === 'production' && !publicOrigin.startsWith('https://')) throw new ConfigError('PUBLIC_ORIGIN must be https in production');
  const openaiKey = apiKey(env, 'OPENAI_API_KEY', 20, mode);
  return {
    env: mode,
    port: Number(env.PORT ?? 3000),
    host: env.HOST ?? '0.0.0.0',
    dataDir: path.resolve(env.DATA_DIR ?? 'data'),
    publicOrigin,
    appSecret,
    sessionSecret,
    openaiKey,
    openaiBaseUrl: baseUrl(env, 'OPENAI_BASE_URL', 'https://api.openai.com/v1'),
    telegramApiId: apiId,
    telegramApiHash: need(env, 'TELEGRAM_API_HASH', 16),
    // one key covers speech-to-text too; STT_* stay as optional overrides for another OpenAI-compatible endpoint
    sttApiKey: env.STT_API_KEY?.trim() ? apiKey(env, 'STT_API_KEY', 16, mode) : openaiKey,
    sttBaseUrl: baseUrl(env, 'STT_BASE_URL', 'https://api.openai.com/v1'),
    sttModel: env.STT_MODEL?.trim() || 'gpt-transcribe',
    vapidPublic: need(env, 'VAPID_PUBLIC_KEY', 40),
    vapidPrivate: need(env, 'VAPID_PRIVATE_KEY', 20),
    vapidSubject: need(env, 'VAPID_SUBJECT'),
    instagramAppSecret: env.INSTAGRAM_APP_SECRET?.trim() || null,
    instagramVerifyToken: env.INSTAGRAM_VERIFY_TOKEN?.trim() || null,
    trustedProxies: (env.TRUSTED_PROXIES ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    backupTarget: env.BACKUP_TARGET?.trim() || null,
    typesafeKey: typesafeKey(env, mode),
    elevenKey: elevenKey(env, mode),
    elevenBaseUrl: baseUrl(env, 'ELEVENLABS_BASE_URL', 'https://api.elevenlabs.io'),
    fakes,
  };
}
