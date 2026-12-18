// AI spend ledger (A46–A48): warns at 80% and 100%, never stops.
import type { DB } from '../db/index.ts';
import { localDate, monthOf } from '../lib/time.ts';
import { getSettings } from '../domain/settings.ts';
import { notify } from '../domain/notify.ts';
import { eur } from '../lib/money.ts';

/** USD per million tokens [input, cached input, output], from https://developers.openai.com/api/docs/pricing (read 2026-12-11, standard tier, ≤ 272K context). */
export const PRICES: Record<string, [number, number, number]> = {
  'gpt-6-luna': [0.10, 0.01, 0.50],
  'gpt-6.1-terra': [1.00, 0.05, 5.00],
  'gpt-6-sol': [2.00, 0.20, 10.00],
  'gpt-6.1-sol': [2.00, 0.10, 10.00],
  'gpt-6.2-sol': [2.00, 0.10, 10.00],
  'gpt-6.2-astra': [8.00, 0.40, 40.00],
  'gpt-6-astra': [10.00, 1.00, 50.00],
  'gpt-5.6-luna': [0.20, 0.02, 1.20],
  'gpt-5.6-terra': [2.00, 0.20, 12.00],
  'gpt-5.4-mini': [0.75, 0.075, 4.50],
  'gpt-5.4-nano': [0.20, 0.02, 1.25],
  'gpt-4.1-mini': [0.40, 0.10, 1.60],
  'gpt-4o-mini': [0.15, 0.075, 0.60],
};
/** An unknown model (the owner may type any id in Settings) is charged at the dearest known rate: the warning comes early, never late. */
const DEAREST = Object.values(PRICES).reduce((a, b) => (b[0] + b[2] > a[0] + a[2] ? b : a));

/** 'import': no longer recorded (the ChatGPT import is gone since 2026-12-17); its old rows still count in the month they were spent. */
export type Task = 'filter' | 'proposal' | 'reply' | 'translate' | 'receipt' | 'import' | 'history' | 'stt' | 'gate' | 'websearch' | 'photo' | 'voice' | 'tts';

export function costMicroEur(model: string, inTok: number, outTok: number, usdToEur: number, cachedTok = 0): number {
  const [pi, pc, po] = PRICES[model] ?? DEAREST;
  const cached = Math.min(Math.max(0, cachedTok), inTok);
  return Math.round((((inTok - cached) * pi + cached * pc + outTok * po) / 1e6) * usdToEur * 1e6);
}

export function recordUsage(db: DB, u: { task: Task; model: string; inputTokens: number; outputTokens: number; cachedTokens?: number; costMicroEur?: number; oneOff?: boolean }, now: number): void {
  const cost = u.costMicroEur ?? costMicroEur(u.model, u.inputTokens, u.outputTokens, getSettings(db).usdToEur, u.cachedTokens ?? 0);
  const month = monthOf(localDate(now));
  db.prepare('INSERT INTO ai_usage(at, month, task, model, input_tokens, output_tokens, cost_microeur, one_off) VALUES (?,?,?,?,?,?,?,?)')
    .run(now, month, u.task, u.model, u.inputTokens, u.outputTokens, cost, u.oneOff ? 1 : 0);
  checkThresholds(db, month, now);
}

export interface BudgetState { month: string; spentCents: number; regularCents: number; oneOffCents: number; budgetCents: number; pct: number; level: 'ok' | 'warn80' | 'over100'; overCents: number }

export function budgetState(db: DB, now: number): BudgetState {
  const month = monthOf(localDate(now));
  const r = db.prepare('SELECT COALESCE(SUM(cost_microeur),0) AS t, COALESCE(SUM(CASE WHEN one_off = 1 THEN cost_microeur ELSE 0 END),0) AS o FROM ai_usage WHERE month = ?').get(month) as { t: number; o: number };
  const budgetMicro = getSettings(db).aiBudgetEur * 1e6;
  const pct = budgetMicro > 0 ? (r.t / budgetMicro) * 100 : 0;
  return {
    month, spentCents: Math.round(r.t / 1e4), oneOffCents: Math.round(r.o / 1e4), regularCents: Math.round((r.t - r.o) / 1e4),
    budgetCents: Math.round(budgetMicro / 1e4), pct,
    level: r.t >= budgetMicro ? 'over100' : r.t * 100 >= budgetMicro * 80 ? 'warn80' : 'ok',
    overCents: Math.max(0, Math.round((r.t - budgetMicro) / 1e4)),
  };
}

function checkThresholds(db: DB, month: string, now: number) {
  const s = budgetState(db, now);
  if (s.level === 'warn80' || s.level === 'over100') {
    notify(db, { dedupe: `budget80:${month}`, kind: 'budget', title: 'ШІ: витрачено 80% місячного бюджету', body: `${eur(s.spentCents)} з ${eur(s.budgetCents)}. Нічого не зупиняється.`, link: '/more#ai' }, now);
  }
  if (s.level === 'over100') {
    notify(db, { dedupe: `budget100:${month}`, kind: 'budget', title: 'ШІ: бюджет вичерпано', body: `${eur(s.spentCents)} з ${eur(s.budgetCents)}. ШІ працює далі, перевищення видно в налаштуваннях.`, link: '/more#ai' }, now);
  }
}
