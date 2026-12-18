// Daily USD→EUR rate from the ECB reference rates (spec 2026-12-18, decision 13). The ECB file gives EUR→USD
// (<Cube currency='USD' rate='1.0711'/>, https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml, read 2026-12-18);
// usdToEur = 1 / rate. Published ~16:00 CET on TARGET working days: a day without a new file keeps the last rate.
// Past AI costs are stored in micro-euro per row and are never recomputed.
import type { DB } from '../db/index.ts';
import { kvSet } from './kv.ts';
import { FX_KEY, type FxRate } from './settings.ts';
import { isValidDate } from '../lib/time.ts';
import { log, errCode } from '../lib/log.ts';

export const ECB_URL = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';
/** a usdToEur outside this range is a broken answer, not a rate */
export const FX_MIN = 0.3;
export const FX_MAX = 3;

export function parseEcb(xml: string): { usdToEur: number; date: string } | null {
  const date = /<Cube\s+time=['"](\d{4}-\d{2}-\d{2})['"]/.exec(xml)?.[1];
  const usd = /<Cube\s+currency=['"]USD['"]\s+rate=['"]([0-9]+(?:\.[0-9]+)?)['"]/.exec(xml)?.[1];
  if (!date || !isValidDate(date) || !usd) return null;
  const eurUsd = Number(usd);
  if (!(eurUsd > 0)) return null;
  const usdToEur = Math.round((1 / eurUsd) * 1e6) / 1e6;
  if (!(usdToEur >= FX_MIN && usdToEur <= FX_MAX)) return null;
  return { usdToEur, date };
}

/** Fetch and store; on any failure the last stored rate stays and `fx_failed` is logged. */
export async function refreshFx(db: DB, now: number, fetchFn: typeof fetch = fetch): Promise<boolean> {
  try {
    const r = await fetchFn(ECB_URL, { signal: AbortSignal.timeout(20_000), headers: { accept: 'application/xml' } });
    if (!r.ok) throw new Error(`ecb_http_${r.status}`);
    const p = parseEcb((await r.text()).slice(0, 200_000));
    if (!p) throw new Error('ecb_unreadable');
    const v: FxRate = { usdToEur: p.usdToEur, date: p.date, source: 'ECB', at: now };
    kvSet(db, FX_KEY, v, now);
    return true;
  } catch (e) {
    log('fx_failed', { err: errCode(e) });
    return false;
  }
}
