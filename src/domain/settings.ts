// Business settings: editable in the UI, read on every use (no restart, A104).
import { z } from 'zod';
import type { DB } from '../db/index.ts';

const Packaging = z.object({ label: z.string().min(1).max(40), priceCents: z.number().int().min(0).max(100000), costCents: z.number().int().min(0).max(100000) });
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const SettingsSchema = z.object({
  packaging: z.array(Packaging).min(1).max(10),
  decorMinCents: z.number().int().min(0).max(100000),
  decorCostPct: z.number().min(0).max(100),
  prepayPct: z.number().min(0).max(100),
  ovenPreheatKwh: z.number().min(0).max(10),
  ovenKwhPerHour: z.number().min(0).max(10),
  tariffEurPerKwh: z.number().min(0).max(5),
  ovenClientMultiplier: z.number().min(0).max(20),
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
  sliceGDefault: z.number().int().min(50).max(1000),
  sliceContainerCents: z.number().int().min(0).max(10000),
  slicePrepayFull: z.boolean(),
  modelFast: z.string().trim().min(3).max(60).regex(/^[A-Za-z0-9._:-]+$/),
  modelSmart: z.string().trim().min(3).max(60).regex(/^[A-Za-z0-9._:-]+$/),
});
export type Settings = z.infer<typeof SettingsSchema>;

export const DEFAULTS: Settings = {
  packaging: [
    { label: 'Пакет', priceCents: 200, costCents: 60 },
    { label: 'Коробка', priceCents: 400, costCents: 140 },
    { label: 'Коробка велика', priceCents: 800, costCents: 300 },
  ],
  decorMinCents: 1500,
  decorCostPct: 30,
  prepayPct: 50,
  ovenPreheatKwh: 0.3,
  ovenKwhPerHour: 0.9,
  tariffEurPerKwh: 0.207,
  ovenClientMultiplier: 1,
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
  sliceGDefault: 200,
  sliceContainerCents: 30,
  slicePrepayFull: true,
  modelFast: 'gpt-6-luna',
  modelSmart: 'gpt-6.2-sol',
};

export function getSettings(db: DB): Settings {
  const rows = db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
  const s: Record<string, unknown> = { ...DEFAULTS };
  for (const r of rows) if (r.key in DEFAULTS) s[r.key] = JSON.parse(r.value);
  return s as Settings;
}

export function saveSettings(db: DB, patch: Partial<Settings>): Settings {
  const merged = SettingsSchema.parse({ ...getSettings(db), ...patch });
  if (merged.waDelayMaxMs < merged.waDelayMinMs) throw new z.ZodError([{ code: 'custom', path: ['waDelayMaxMs'], message: 'max < min', input: merged.waDelayMaxMs }]);
  const up = db.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  db.transaction(() => { for (const k of Object.keys(patch)) up.run(k, JSON.stringify((merged as Record<string, unknown>)[k])); })();
  return merged;
}
