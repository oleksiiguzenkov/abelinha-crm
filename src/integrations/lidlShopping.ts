// Lidl Plus «Lista de compras» (unofficial API, open fact O1). Shapes from the community Home Assistant client,
// PR Przemko92/home-assistant-lidlplus#5 at f7638e5 (api.py, todo.py, coordinator.py, extras.py).
// Every request: the shared access token (lidlPlus.ts), at most one per second across processes, 10 s timeout.
import type { DB } from '../db/index.ts';
import { lidlAccessToken, dropAccessToken, LidlAuthError } from './lidlPlus.ts';
import { claimSlot, realClock, type Clock } from './lidlSite.ts';
import { wallOf, pad } from '../lib/time.ts';

export const SHOPPING_BASE = 'https://shopping-list.lidlplus.com/api';
export const STORES_BASE = 'https://stores.lidlplus.com/api';
export const COUNTRY = 'PT';
export const LIDL_TIMEOUT_MS = 10_000;
export const LIDL_PLUS_SLOT = 'lidl_plus_slot';
/** The app's own headers (api.py:242-250, const.py:21-28). */
export const APP_HEADERS: Record<string, string> = {
  'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
  App: 'com.lidl.eci.lidlplus', 'App-Version': '17.11.6', 'Operating-System': 'Android', 'OS-Version': '14',
  'Accept-Language': 'pt', Accept: 'application/json',
};

export type LidlFailKind = 'auth' | 'network' | 'api' | 'not_found';
export class LidlShoppingError extends Error {
  name = 'LidlShoppingError';
  constructor(public kind: LidlFailKind, message: string) { super(message); }
}
export interface LidlList { id: string; title: string; itemsCount: number }
export interface LidlItem { id: string; type?: string; title?: string; quantity?: number; isChecked?: boolean; lastUpdate?: string; [k: string]: unknown }
export interface LidlListState { items: LidlItem[]; itemIds: string[] }

/** `lastUpdate` as the app writes it: Lisbon wall time, no zone, milliseconds (todo.py:61-67). */
export function lidlStamp(ms: number): string {
  const w = wallOf(ms);
  return `${w.y}-${pad(w.m)}-${pad(w.d)}T${pad(w.hh)}:${pad(w.mm)}:${pad(w.ss)}.${pad(((ms % 1000) + 1000) % 1000, 3)}`;
}

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);

/** The answer of a sync call, items in the list's order (extras.py:564-574). */
export function parseListState(v: unknown): LidlListState {
  const o = obj(v) ?? {};
  const items = (Array.isArray(o.items) ? o.items : []).map(obj).filter((i): i is Record<string, unknown> => !!i && typeof i.id === 'string' && i.id !== '') as LidlItem[];
  const order = obj(o.list)?.itemIds;
  if (Array.isArray(order) && order.length) {
    const pos = new Map(order.map((id, i) => [String(id), i]));
    items.sort((a, b) => (pos.get(a.id) ?? pos.size) - (pos.get(b.id) ?? pos.size));
  }
  return { items, itemIds: items.map((i) => i.id) };
}

export interface LidlShoppingOpts { fetchFn?: typeof fetch; clock?: Clock; timeoutMs?: number }

export class LidlShoppingApi {
  private fetchFn: typeof fetch; private clock: Clock; private timeoutMs: number;
  constructor(private db: DB, private key: Buffer, o: LidlShoppingOpts = {}) {
    this.fetchFn = o.fetchFn ?? fetch; this.clock = o.clock ?? realClock; this.timeoutMs = o.timeoutMs ?? LIDL_TIMEOUT_MS;
  }

  /** Paced and time-limited; a network failure or timeout is a 'network' error. */
  private paced = (async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    await claimSlot(this.db, LIDL_PLUS_SLOT, this.clock);
    try { return await this.fetchFn(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs) }); }
    catch (e) { throw new LidlShoppingError('network', `lidl_network:${(e as Error).name}`); }
  }) as typeof fetch;

  private async token(): Promise<string> {
    try { return await lidlAccessToken(this.db, this.key, this.paced, this.clock.now()); }
    catch (e) {
      if (e instanceof LidlAuthError) throw new LidlShoppingError('auth', e.message);
      if (e instanceof LidlShoppingError) throw e;
      throw new LidlShoppingError('api', (e as Error).message || 'lidl_token');
    }
  }

  private async call(method: string, url: string, extra: Record<string, string>, body?: unknown): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      const t = await this.token();
      const headers: Record<string, string> = { ...APP_HEADERS, Authorization: `Bearer ${t}`, Country: COUNTRY, ...extra };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const r = await this.paced(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      if (r.status === 401) { // the cached token may be stale: refresh once (api.py:264-277)
        dropAccessToken(this.db, this.key);
        if (attempt === 0) continue;
        throw new LidlShoppingError('auth', 'unauthorized');
      }
      if (r.status === 404) throw new LidlShoppingError('not_found', 'lidl_404');
      if (r.status === 204) return null;
      if (!r.ok) throw new LidlShoppingError('api', `lidl_${r.status}`);
      try { return await r.json(); } catch (e) {
        if ((e as Error).name === 'TimeoutError' || (e as Error).name === 'AbortError') throw new LidlShoppingError('network', 'lidl_network:timeout');
        throw new LidlShoppingError('api', 'lidl_bad_json');
      }
    }
  }

  /** GET /v4/lists → the owner's lists (api.py:471-479). */
  async lists(): Promise<LidlList[]> {
    const r = obj(await this.call('GET', `${SHOPPING_BASE}/v4/lists`, {}));
    return (Array.isArray(r?.lists) ? r.lists : []).map(obj).filter((l): l is Record<string, unknown> => !!l && typeof l.id === 'string' && l.id !== '')
      .map((l) => ({ id: String(l.id), title: typeof l.title === 'string' && l.title.trim() ? l.title.trim().slice(0, 80) : 'Lista de compras', itemsCount: typeof l.itemsCount === 'number' ? l.itemsCount : 0 }));
  }

  /** The store chosen in the app («O meu Lidl»), e.g. PT1234 (api.py:434-443); null when none. */
  async favoriteStore(): Promise<string | null> {
    try {
      const r = obj(await this.call('GET', `${STORES_BASE}/v1/users/me/favorite/${COUNTRY}`, {}));
      return typeof r?.storeKey === 'string' && r.storeKey ? r.storeKey : null;
    } catch (e) { if (e instanceof LidlShoppingError && e.kind === 'not_found') return null; throw e; }
  }

  /**
   * PATCH /v5/lists/{id} (api.py:481-508): `items` are the changed items, `itemIds` the list's full order after the change.
   * Empty items downloads the list. Never sends deletions (spec §4).
   */
  async sync(listId: string, storeId: string, items: LidlItem[], itemIds: string[]): Promise<LidlListState> {
    const r = await this.call('PATCH', `${SHOPPING_BASE}/v5/lists/${encodeURIComponent(listId)}`, { 'Store-Id': storeId },
      { items, list: { itemIds, deletedItems: [] } });
    return parseListState(r);
  }

  /**
   * Removes one item the caller itself created (todo.py:186-196). Used only by the deploy probe
   * (scripts/lidl-shopping-probe.ts) to clean up its own test item; the send never deletes (spec §4).
   */
  async removeOwnTestItem(listId: string, storeId: string, itemId: string, lastUpdate: string): Promise<LidlListState> {
    const current = await this.sync(listId, storeId, [], []);
    const r = await this.call('PATCH', `${SHOPPING_BASE}/v5/lists/${encodeURIComponent(listId)}`, { 'Store-Id': storeId },
      { items: [], list: { itemIds: current.itemIds.filter((id) => id !== itemId), deletedItems: [{ itemId, lastUpdate }] } });
    return parseListState(r);
  }
}
