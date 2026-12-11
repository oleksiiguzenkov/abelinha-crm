// Lidl Plus e-receipts (unofficial API; open owner fact O2). Imports go through receipts.createDraft -> applyReceipt (A56).
import type { DB } from '../db/index.ts';
import { createDraft, type DraftLine } from '../domain/receipts.ts';
import { kvSet, secretGet, secretSet } from '../domain/kv.ts';
import { notify } from '../domain/notify.ts';
import { log, errCode } from '../lib/log.ts';
import { claimSlot, realClock, type Clock } from './lidlSite.ts';

export class LidlAuthError extends Error { name = 'LidlAuthError'; }
/** A request to Lidl Plus that never got an answer (network failure or timeout). */
export class LidlNetworkError extends Error { name = 'LidlNetworkError'; }

export const LIDL_TIMEOUT_MS = 10_000;
export const LIDL_PLUS_SLOT = 'lidl_plus_slot';
/**
 * The one transport for every Lidl Plus request (token, receipts, shopping list), in the web and the worker:
 * at most one request per second through the shared SQLite slot, and a timeout (spec §5, review F3).
 */
export function pacedFetch(db: DB, fetchFn: typeof fetch = fetch, clock: Clock = realClock, timeoutMs = LIDL_TIMEOUT_MS): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    await claimSlot(db, LIDL_PLUS_SLOT, clock);
    try { return await fetchFn(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) }); }
    catch (e) { throw new LidlNetworkError(`lidl_network:${(e as Error).name}`); }
  }) as typeof fetch;
}

export interface LidlTicket { id: string; date: string; lines: { name: string; priceCents: number; packQty: number | null; baseUnit: 'g' | 'ml' | 'pcs' | null; photoUrl: string | null }[]; totalCents: number | null }
export interface LidlSource { tickets(): Promise<LidlTicket[]> }

const UA_HEADERS = { 'App-Version': '16.0.0', 'Operating-System': 'iOs', App: 'com.lidl.eci.lidl.plus', 'Accept-Language': 'PT' };

export const LIDL_TOKEN_URL = 'https://accounts.lidl.com/connect/token';
const ACCESS = 'lidl_access_token';
/** A cached access token is used until this long before it expires. */
export const ACCESS_MARGIN_MS = 60_000;
const inflight = new WeakMap<DB, Promise<string>>();

/**
 * The one place that turns the stored refresh token into an access token, for the receipts sync and the shopping list (A20).
 * The access token is cached (encrypted) and shared by the web and worker processes, so they rarely refresh at all;
 * the refresh token rotates, so a refused refresh first checks whether another process already rotated it (DR5).
 */
export async function lidlAccessToken(db: DB, key: Buffer, fetchFn: typeof fetch = fetch, now = Date.now()): Promise<string> {
  const cached = readAccess(db, key, now);
  if (cached) return cached;
  const running = inflight.get(db);
  if (running) return running;
  const p = refreshAccess(db, key, fetchFn, now, false).finally(() => inflight.delete(db));
  inflight.set(db, p);
  return p;
}
function readAccess(db: DB, key: Buffer, now: number): string | null {
  const raw = secretGet(db, key, ACCESS);
  if (!raw) return null;
  try { const c = JSON.parse(raw) as { token: string; exp: number }; return c.exp - ACCESS_MARGIN_MS > now ? c.token : null; } catch { return null; }
}
async function refreshAccess(db: DB, key: Buffer, fetchFn: typeof fetch, now: number, retried: boolean): Promise<string> {
  const refresh = secretGet(db, key, 'lidl_refresh_token');
  if (!refresh) throw new LidlAuthError('no_token');
  const r = await fetchFn(LIDL_TOKEN_URL, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Basic ' + Buffer.from('LidlPlusNativeClient:secret').toString('base64') },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh }).toString(),
  });
  if (r.status === 400 || r.status === 401) {
    // another process may have rotated the token meanwhile: use its access token, or its new refresh token once
    const shared = readAccess(db, key, now);
    if (shared) return shared;
    const again = secretGet(db, key, 'lidl_refresh_token');
    if (!retried && again && again !== refresh) return refreshAccess(db, key, fetchFn, now, true);
    throw new LidlAuthError('expired');
  }
  if (!r.ok) throw new Error(`lidl_${r.status}`);
  const j = (await r.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
  if (!j.access_token) throw new Error('lidl_bad_token');
  if (j.refresh_token) secretSet(db, key, 'lidl_refresh_token', j.refresh_token, now);
  const ttl = typeof j.expires_in === 'number' && j.expires_in > 0 ? j.expires_in * 1000 : 300_000;
  secretSet(db, key, ACCESS, JSON.stringify({ token: j.access_token, exp: now + ttl }), now);
  return j.access_token;
}
/** Forget the cached access token (a new refresh token was saved, or the server refused the cached one). */
export function dropAccessToken(db: DB, key: Buffer): void { secretSet(db, key, ACCESS, null); }

/** HTTP client modelled on the community lidl-plus client; endpoints unverified (O2). */
export class LidlPlusHttp implements LidlSource {
  private fetchFn: typeof fetch;
  constructor(private db: DB, private key: Buffer, fetchFn: typeof fetch = fetch, private clock: Clock = realClock, timeoutMs = LIDL_TIMEOUT_MS) {
    this.fetchFn = pacedFetch(db, fetchFn, clock, timeoutMs);
  }
  async tickets(): Promise<LidlTicket[]> {
    const url = 'https://tickets.lidlplus.com/api/v2/PT/tickets?pageNumber=1&onlyFavorite=false';
    let h = { ...UA_HEADERS, Authorization: `Bearer ${await lidlAccessToken(this.db, this.key, this.fetchFn, this.clock.now())}` };
    let list = await this.fetchFn(url, { headers: h });
    if (list.status === 401) { // a cached token the server no longer takes: refresh once
      dropAccessToken(this.db, this.key);
      h = { ...UA_HEADERS, Authorization: `Bearer ${await lidlAccessToken(this.db, this.key, this.fetchFn, this.clock.now())}` };
      list = await this.fetchFn(url, { headers: h });
    }
    if (list.status === 401) throw new LidlAuthError('expired');
    const lj = (await list.json()) as { items?: { id: string; date: string }[] };
    const out: LidlTicket[] = [];
    for (const it of (lj.items ?? []).slice(0, 20)) {
      const d = await this.fetchFn(`https://tickets.lidlplus.com/api/v2/PT/tickets/${encodeURIComponent(it.id)}`, { headers: h });
      if (!d.ok) continue;
      const dj = (await d.json()) as { date?: string; totalAmount?: string; itemsLine?: { name: string; originalAmount?: string; currentUnitPrice?: string; quantity?: string; imageUrl?: string }[] };
      out.push({
        id: it.id, date: (dj.date ?? it.date).slice(0, 10), totalCents: dj.totalAmount ? Math.round(parseFloat(dj.totalAmount.replace(',', '.')) * 100) : null,
        lines: (dj.itemsLine ?? []).map((l) => ({ name: l.name, priceCents: Math.round(parseFloat(String(l.originalAmount ?? l.currentUnitPrice ?? '0').replace(',', '.')) * 100), packQty: null, baseUnit: null, photoUrl: l.imageUrl ?? null })),
      });
    }
    return out;
  }
}

/** Pull new tickets as drafts. An expired token shows "увійти знову"; manual prices keep working. */
export async function syncLidl(db: DB, src: LidlSource, now: number): Promise<{ drafts: number; error?: string }> {
  try {
    const tickets = await src.tickets();
    let drafts = 0;
    for (const t of tickets) {
      const lines: DraftLine[] = t.lines.map((l) => ({ raw: l.name, name: l.name, priceCents: l.priceCents, packQty: l.packQty, baseUnit: l.baseUnit, isIngredient: true, productId: null, photoUrl: l.photoUrl }));
      if (createDraft(db, { source: 'lidlplus', externalId: `lidl:${t.id}`, store: 'Lidl', date: t.date, totalCents: t.totalCents, lines }, now)) drafts++;
    }
    kvSet(db, 'lidl', { status: 'ok', lastSync: now, lastTicket: tickets[0]?.date ?? null }, now);
    return { drafts };
  } catch (e) {
    const expired = e instanceof LidlAuthError;
    kvSet(db, 'lidl', { status: expired ? 'expired' : 'error', lastSync: now }, now);
    if (expired) notify(db, { dedupe: `lidl_expired:${new Date(now).toISOString().slice(0, 10)}`, kind: 'lidl', title: 'Lidl Plus: увійдіть знову', body: 'Ручні ціни й завантаження чеків працюють далі.', link: '/prices' }, now);
    log('lidl_sync_failed', { err: errCode(e) });
    return { drafts: 0, error: expired ? 'expired' : 'error' };
  }
}
