// Business settings: editable in the UI, read on every use (no restart, A104).
import { z } from 'zod';
import type { DB } from '../db/index.ts';
import { kvGet } from './kv.ts';

const Packaging = z.object({ label: z.string().min(1).max(40), priceCents: z.number().int().min(0).max(100000), costCents: z.number().int().min(0).max(100000) });
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const SettingsSchema = z.object({
  packaging: z.array(Packaging).min(1).max(10),
  decorMinCents: z.number().int().min(0).max(100000),
  decorCostPct: z.number().min(0).max(100),
  prepayPct: z.number().min(0).max(100),
  weightPushTime: time,
  morningTime: time,
  remindToday: z.boolean(),
  remindPrepay: z.boolean(),
  remindAnniversary: z.boolean(),
  weeklyNormKg: z.number().min(0).max(500),
  aiBudgetEur: z.number().min(0).max(10000),
  staleDays: z.number().int().min(1).max(3650),
  priceRiseThresholdPct: z.number().min(0).max(100),
  igStandardHours: z.number().min(1).max(24 * 30),
  igHumanAgentDays: z.number().min(0).max(30),
  waDelayMinMs: z.number().int().min(0).max(20000),
  waDelayMaxMs: z.number().int().min(0).max(30000),
  sttUsdPerMin: z.number().min(0).max(1),
  usdToEur: z.number().gt(0).max(10),
  /** «Обʼєднати з #N» and «можна обʼєднати» for orders strictly lighter than this, in grams; 0 turns both off */
  mergeHintBelowG: z.number().int().min(0).max(1_000_000),
  modelFast: z.string().trim().min(3).max(60).regex(/^[A-Za-z0-9._:-]+$/),
  modelSmart: z.string().trim().min(3).max(60).regex(/^[A-Za-z0-9._:-]+$/),
  /** «Поріг Jev»: OpenAI runs when either gate score is ≥ this */
  jevThreshold: z.number().min(0).max(1),
  /** Jev price, USD per million input tokens (output is free) */
  jevUsdPerMTok: z.number().min(0).max(100),
  /** Абелінья speaks (ElevenLabs); off = text only */
  voiceOn: z.boolean(),
  /** the ElevenLabs voice in the owner's account; '' = none chosen yet (silent) */
  voiceId: z.string().trim().max(40).regex(/^[A-Za-z0-9]*$/),
  voiceName: z.string().trim().max(80),
  /** the library voice it was added from (marks «Обрано» in the list) */
  voiceSource: z.string().trim().max(40).regex(/^[A-Za-z0-9]*$/),
  ttsModel: z.enum(['eleven_multilingual_v2', 'eleven_flash_v2_5', 'eleven_v3']),
  /** € per 1000 spoken characters on the owner's plan */
  ttsEurPer1000: z.number().min(0).max(10),
  /** `enable_logging=false` (zero retention): only plans that allow it (Enterprise) */
  ttsZeroRetention: z.boolean(),
});
export type Settings = z.infer<typeof SettingsSchema>;

export const DEFAULTS: Settings = {
  packaging: [
    { label: 'Пакет', priceCents: 200, costCents: 60 },
    { label: 'Коробка', priceCents: 400, costCents: 140 },
    { label: 'Коробка велика', priceCents: 800, costCents: 300 },
  ],
  decorMinCents: 0, // owner 2026-12-13: no decor minimum by default (any price); settable in Налаштування
  decorCostPct: 30,
  prepayPct: 50,
  weightPushTime: '20:00',
  morningTime: '08:30',
  remindToday: true,
  remindPrepay: true,
  remindAnniversary: true,
  weeklyNormKg: 12,
  aiBudgetEur: 15,
  staleDays: 60,
  priceRiseThresholdPct: 5,
  igStandardHours: 24,
  igHumanAgentDays: 7,
  waDelayMinMs: 1000,
  waDelayMaxMs: 3000,
  sttUsdPerMin: 0.0045, // gpt-transcribe, developers.openai.com/api/docs/pricing (2026-12-11)
  usdToEur: 0.92, // ECB 2026-12-11: 1 EUR = 1.0820 USD
  mergeHintBelowG: 1000,
  modelFast: 'gpt-6-luna',
  modelSmart: 'gpt-6.2-sol',
  jevThreshold: 0.35, // low on purpose: real orders are not missed (spec 2026-12-11-jev-agreement-gate §4)
  jevUsdPerMTok: 0.042, // docs.typesafe.ai/models.md, read 2026-12-12
  voiceOn: true,
  voiceId: '',
  voiceName: '',
  voiceSource: '',
  ttsModel: 'eleven_multilingual_v2',
  ttsEurPer1000: 0.074, // $0.08 per 1000 characters (elevenlabs.io/pricing/api, read 2026-12-18) × 0.92
  ttsZeroRetention: false,
};

/** The daily ECB rate (src/domain/fx.ts) as stored in kv. */
export interface FxRate { usdToEur: number; date: string; source: 'ECB'; at: number }
export const FX_KEY = 'fx_usd_eur';

/** usdToEur: a stored `usdToEur` row is the owner's fixed rate; without it the daily ECB rate, before the first one the default. */
export function getSettings(db: DB): Settings {
  const rows = db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
  const s: Record<string, unknown> = { ...DEFAULTS };
  const fx = kvGet<FxRate | null>(db, FX_KEY, null);
  if (fx && fx.usdToEur > 0) s.usdToEur = fx.usdToEur;
  for (const r of rows) if (r.key in DEFAULTS) s[r.key] = JSON.parse(r.value);
  return s as Settings;
}

/** Where today's USD→EUR rate comes from (Налаштування shows it). */
export function rateSource(db: DB): { usdToEur: number; fixed: boolean; date: string | null } {
  const fixed = !!db.prepare("SELECT 1 FROM settings WHERE key = 'usdToEur'").get();
  const fx = kvGet<FxRate | null>(db, FX_KEY, null);
  return { usdToEur: getSettings(db).usdToEur, fixed, date: fixed ? null : fx?.date ?? null };
}

/** Back to the default / the daily value: the row is removed. */
export function clearSetting(db: DB, key: keyof Settings): void {
  db.prepare('DELETE FROM settings WHERE key = ?').run(key);
}

export function saveSettings(db: DB, patch: Partial<Settings>): Settings {
  const merged = SettingsSchema.parse({ ...getSettings(db), ...patch });
  if (merged.waDelayMaxMs < merged.waDelayMinMs) throw new z.ZodError([{ code: 'custom', path: ['waDelayMaxMs'], message: 'max < min', input: merged.waDelayMaxMs }]);
  const up = db.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  db.transaction(() => { for (const k of Object.keys(patch)) up.run(k, JSON.stringify((merged as Record<string, unknown>)[k])); })();
  return merged;
}
