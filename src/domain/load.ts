// Weekly load norm (A29): warning only, never a refusal. Week = Monday..Sunday, Lisbon dates.
import type { DB } from '../db/index.ts';
import { addDays, weekStart } from '../lib/time.ts';
import { getSettings, type Settings } from './settings.ts';

export function weekLoad(db: DB, date: string, settings?: Settings): { from: string; to: string; grams: number; over: boolean } {
  const s = settings ?? getSettings(db);
  const from = weekStart(date); const to = addDays(from, 6);
  const r = db.prepare(`SELECT COALESCE(SUM(COALESCE(real_weight_g, weight_g)), 0) AS g FROM orders
    WHERE unit = 'kg' AND status != 'cancelled' AND due_date BETWEEN ? AND ?`).get(from, to) as { g: number };
  return { from, to, grams: r.g, over: r.g > Math.round(s.weeklyNormKg * 1000) };
}
