// AI spend ledger (A46–A48): warns at 80% and 100%, never stops.
import type { DB } from '../db/index.ts';
import { localDate, monthOf } from '../lib/time.ts';
import { getSettings } from '../domain/settings.ts';
import { notify } from '../domain/notify.ts';
import { eur } from '../lib/money.ts';

/** USD per million tokens (input, output), from the Anthropic price list cached 2026-11-03. */
export const PRICES: Record<string, [number, number]> = {
  'claude-haiku-5-5': [0.10, 0.50],
  'claude-sonnet-5-5': [2, 10],
  'claude-opus-5-5': [4, 20],
};
export const USD_TO_EUR = 0.86;

export type Task = 'filter' | 'proposal' | 'reply' | 'translate' | 'receipt' | 'import' | 'history' | 'stt';

export function costMicroEur(model: string, inTok: number, outTok: number): number {
  const [pi, po] = PRICES[model] ?? PRICES['claude-opus-5-5'];
  return Math.round(((inTok * pi + outTok * po) / 1e6) * USD_TO_EUR * 1e6);
}

export function recordUsage(db: DB, u: { task: Task; model: string; inputTokens: number; outputTokens: number; costMicroEur?: number; oneOff?: boolean }, now: number): void {
  const cost = u.costMicroEur ?? costMicroEur(u.model, u.inputTokens, u.outputTokens);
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
