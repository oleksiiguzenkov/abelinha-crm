// Jev (TypeSafe AI "System One" decision model) as the cheap «договорились?» gate in front of OpenAI extraction.
// REST shape from https://docs.typesafe.ai (api/system-one.md, primitives/noul.md, api/errors.md, models.md), read 2026-12-12.
// Only api.typesafe.ai is ever called. Nothing here logs the key or the chat text.
import type { DB } from '../db/index.ts';
import { recordUsage } from './budget.ts';
import { getSettings } from '../domain/settings.ts';
import { kvGet, kvSet } from '../domain/kv.ts';

export const JEV_URL = 'https://api.typesafe.ai/v1/systemone';
export const JEV_MODEL = 'jev-latest';
export const JEV_TIMEOUT_MS = 5000;
/** Back-off after 429/529 when the answer carries no retry-after (builder's call, plan O3). */
export const JEV_DEFAULT_PAUSE_MS = 60_000;
/** A huge retry-after never pauses Jev for longer than this (run 20261212-225149, low finding). */
export const JEV_MAX_PAUSE_MS = 3_600_000;

export interface GateScores { agreed: number; changeOrPaid: number; model: string; inputTokens: number }
export interface JevClient {
  gate(state: string): Promise<GateScores>;
  /** One harmless request for «Перевірити ключ». */
  check(): Promise<void>;
}

export class JevError extends Error {
  name = 'JevError';
  constructor(public code: string, public retryAfterMs: number | null = null) { super(code); }
}

/** One noul per question, phrased so a high value means yes (noul.md). */
export function gateQuestions() {
  return {
    agreed: {
      type: 'noul',
      instructions: 'Did the customer and the baker agree on a specific cake order (which cake, and a date or time)?',
      criteria: {
        true: 'Both sides confirmed a concrete order: the product and when it is needed are settled and the baker accepted.',
        false: 'Only questions, prices or ideas so far; nothing concrete was accepted by both sides.',
      },
    },
    change_or_paid: {
      type: 'noul',
      instructions: 'Does the customer change an already agreed order, or say that she has paid?',
      criteria: {
        true: 'The customer asks to change weight, date, time, decoration or packaging of an existing order, or reports a payment or transfer.',
        false: 'No change to an existing order and no mention of a payment.',
      },
    },
  };
}

interface JevAnswer { model?: string; answers?: Record<string, { type?: string; noul?: unknown }>; usage?: { input_tokens?: unknown } }

function retryAfterMs(h: string | null, now: number): number | null {
  if (!h) return null;
  const v = h.trim();
  // Delay-seconds form: only a plain non-negative number counts; anything else numeric-looking is malformed.
  if (/^[+-]?[\d.]/.test(v)) {
    const s = Number(v);
    return Number.isFinite(s) && s > 0 ? Math.round(s * 1000) : null;
  }
  // HTTP-date form: a date in the past or now is useless, so the default pause applies.
  const t = Date.parse(v);
  return Number.isFinite(t) && t > now ? t - now : null;
}

export interface JevStatus { status: 'ok' | 'error'; at: number; err?: string }
export function jevStatus(db: DB): JevStatus | null { return kvGet<JevStatus | null>(db, 'jev', null); }
/** One status, not one warning per failure: the last outcome replaces the previous one. */
export function setJevStatus(db: DB, s: JevStatus): void { kvSet(db, 'jev', s, s.at); }
export function jevPausedUntil(db: DB): number { return kvGet<number>(db, 'jev_pause_until', 0); }

export class JevHttp implements JevClient {
  constructor(private db: DB, private key: string, private now: () => number, private fetchFn: typeof fetch = fetch, private timeoutMs = JEV_TIMEOUT_MS) {}

  private async post(state: string, questions: object): Promise<JevAnswer> {
    let r: Response;
    try {
      r = await this.fetchFn(JEV_URL, {
        method: 'POST', headers: { Authorization: `Bearer ${this.key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: JEV_MODEL, state, questions }), signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new JevError(e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError') ? 'jev_timeout' : 'jev_network');
    }
    if (r.status === 429 || r.status === 529) {
      const ms = Math.min(retryAfterMs(r.headers.get('retry-after'), this.now()) ?? JEV_DEFAULT_PAUSE_MS, JEV_MAX_PAUSE_MS);
      kvSet(this.db, 'jev_pause_until', this.now() + ms, this.now());
      throw new JevError(`jev_http_${r.status}`, ms);
    }
    if (!r.ok) throw new JevError(`jev_http_${r.status}`);
    try { return (await r.json()) as JevAnswer; } catch { throw new JevError('jev_bad_json'); }
  }

  async gate(state: string): Promise<GateScores> {
    if (this.now() < jevPausedUntil(this.db)) throw new JevError('jev_paused');
    const j = await this.post(state, gateQuestions());
    const val = (k: string) => {
      const v = j.answers?.[k]?.noul;
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) throw new JevError('jev_bad_answer');
      return v;
    };
    const scores = { agreed: val('agreed'), changeOrPaid: val('change_or_paid') };
    const inputTokens = typeof j.usage?.input_tokens === 'number' && j.usage.input_tokens >= 0 ? Math.round(j.usage.input_tokens) : 0;
    const model = typeof j.model === 'string' ? j.model.slice(0, 40) : JEV_MODEL;
    this.charge(model, inputTokens);
    return { ...scores, model, inputTokens };
  }

  async check(): Promise<void> {
    const j = await this.post('Hello, is the bakery open today?', { greeting: { type: 'noul', instructions: 'Is this message a greeting?' } });
    const v = j.answers?.greeting?.noul;
    if (typeof v !== 'number') throw new JevError('jev_bad_answer');
    const inputTokens = typeof j.usage?.input_tokens === 'number' ? Math.round(j.usage.input_tokens) : 0;
    this.charge(typeof j.model === 'string' ? j.model.slice(0, 40) : JEV_MODEL, inputTokens);
  }

  /** Input tokens × the editable $/M price × the USD→EUR rate; output is free (models.md). */
  private charge(model: string, inputTokens: number) {
    const s = getSettings(this.db);
    const micro = Math.round((inputTokens * s.jevUsdPerMTok / 1e6) * s.usdToEur * 1e6);
    recordUsage(this.db, { task: 'gate', model, inputTokens, outputTokens: 0, costMicroEur: micro }, this.now());
  }
}
