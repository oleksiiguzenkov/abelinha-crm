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
  anthropicKey: string;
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
  return {
    env: mode,
    port: Number(env.PORT ?? 3000),
    host: env.HOST ?? '0.0.0.0',
    dataDir: path.resolve(env.DATA_DIR ?? 'data'),
    publicOrigin,
    appSecret,
    sessionSecret,
    anthropicKey: need(env, 'ANTHROPIC_API_KEY', 20),
    telegramApiId: apiId,
    telegramApiHash: need(env, 'TELEGRAM_API_HASH', 16),
    sttApiKey: need(env, 'STT_API_KEY', 16),
    sttBaseUrl: env.STT_BASE_URL ?? 'https://api.groq.com/openai/v1',
    sttModel: env.STT_MODEL ?? 'whisper-large-v3',
    vapidPublic: need(env, 'VAPID_PUBLIC_KEY', 40),
    vapidPrivate: need(env, 'VAPID_PRIVATE_KEY', 20),
    vapidSubject: need(env, 'VAPID_SUBJECT'),
    instagramAppSecret: env.INSTAGRAM_APP_SECRET?.trim() || null,
    instagramVerifyToken: env.INSTAGRAM_VERIFY_TOKEN?.trim() || null,
    trustedProxies: (env.TRUSTED_PROXIES ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    backupTarget: env.BACKUP_TARGET?.trim() || null,
    fakes,
  };
}
