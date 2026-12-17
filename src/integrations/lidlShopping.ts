// Lidl Plus «Lista de compras» (unofficial API, open fact O1). Shapes from the community Home Assistant client,
// PR Przemko92/home-assistant-lidlplus#5 at f7638e5 (api.py, todo.py, coordinator.py, extras.py).
// Every request: the shared access token (lidlPlus.ts), at most one per second across processes, 10 s timeout.
import type { DB } from '../db/index.ts';
import { lidlAccessToken, dropAccessToken, pacedFetch, LidlAuthError, LidlNetworkError, LIDL_TIMEOUT_MS, LIDL_PLUS_SLOT } from './lidlPlus.ts';
import { realClock, isLidlPlusHost, type Clock, type LidlCandidate } from './lidlSite.ts';
import { wallOf, pad } from '../lib/time.ts';

export { LIDL_TIMEOUT_MS, LIDL_PLUS_SLOT };
export const SHOPPING_BASE = 'https://shopping-list.lidlplus.com/api';
export const STORES_BASE = 'https://stores.lidlplus.com/api';
export const CATALOG_BASE = 'https://product-catalog.lidlplus.com/api/app/v1';
export const COUNTRY = 'PT';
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
/** A shop as people know it; `key` (PT0516) is Lidl's internal code and is never shown on a page. */
export interface LidlStore { key: string; name: string; address: string; city: string }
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

/**
 * A shopping-list item shown as the app's own product card (photo, pack, price), shaped like the items the app itself
 * adds from its search (read from the owner's list 2026-12-14: «MIMOSA Leite com Chocolate 4x200ml, Qty. 5»).
 * Null when the product has no usable id, title or Lidl CDN image — the caller then sends a plain text item.
 */
export function catalogListItem(p: Record<string, unknown> | null, id: string, quantity: number, stamp: string): LidlItem | null {
  if (!p || typeof p.id !== 'string' || !/^[\w.-]{1,64}$/.test(p.id) || typeof p.title !== 'string' || !p.title.trim()) return null;
  const first = Array.isArray(p.imageUrls) ? p.imageUrls.find((u) => typeof u === 'string') : undefined;
  let img: URL; try { img = new URL(String(first)); } catch { return null; }
  if (img.protocol !== 'https:' || !isLidlPlusHost(img.hostname)) return null;
  img.searchParams.delete('im');
  const base = img.toString();
  const size = (n: number) => ({ url: `${base}${base.includes('?') ? '&' : '?'}im=Resize%3d(${n})` });
  const pr = obj(p.price) ?? {};
  const notes = (Array.isArray(pr.annotations) ? pr.annotations : []).filter((a): a is string => typeof a === 'string');
  const price = typeof pr.price === 'number' ? pr.price : null;
  return {
    id, productSource: 'SHOPPINGLIST_SEARCH', type: 'ProductCatalog', productId: p.id,
    title: p.title.trim().slice(0, 120), brand: typeof p.brand === 'string' ? p.brand.slice(0, 60) : '',
    packaging: notes.find((a) => !a.includes('=')) ?? '',
    ...(price !== null ? { price: { price, deposit: 0, priceWithoutDeposit: typeof pr.priceWithoutDeposit === 'number' ? pr.priceWithoutDeposit : price, currency: 'EUR',
      ...(notes.some((a) => a.includes('=')) ? { basePrice: notes.find((a) => a.includes('='))!, basePriceWithoutDeposit: notes.find((a) => a.includes('='))! } : {}) } } : {}),
    images: { thumbnail: size(144), medium: size(384), big: size(1125), original: { url: base }, aiGenerated: false },
    country: COUNTRY, quantity, isChecked: false, lastUpdate: stamp,
  };
}

/** A Lidl pack text («2kg», «3x11g», «Emb. 125 g», «12Stk.», «1 un = 2.29» is not a pack) → amount in the CRM base unit. */
/** Grams and millilitres stand for each other, 1 ml = 1 g (owner 2026-12-17: orange juice counted in grams got no Lidl price). Pieces never do. */
export const sameMeasure = (a: string | null | undefined, b: string | null | undefined) => a === b || (['g', 'ml'].includes(a ?? '') && ['g', 'ml'].includes(b ?? ''));
export function packFromText(s: string | null | undefined): { unit: 'g' | 'ml' | 'pcs'; qty: number } | null {
  // «1.000 g»: a Portuguese thousands dot (review 133430 L1)
  const t = String(s ?? '').trim().replace(/^emb\.?\s*/i, '').replace(/^(\d{1,3})\.(\d{3})(?!\d)/, '$1$2');
  const m = /^(?:(\d+)\s*x\s*)?(\d+(?:[.,]\d+)?)\s*(kg|g|gr|ml|cl|l|lt|un|und|uds|unid|stk|pcs|pc)\.?$/i.exec(t);
  if (!m) return null;
  const n = Number(m[1] || 1) * Number(m[2].replace(',', '.'));
  if (!Number.isFinite(n) || n <= 0 || n > 100_000) return null;
  const u = m[3].toLowerCase();
  if (u === 'kg') return { unit: 'g', qty: n * 1000 };
  if (u === 'g' || u === 'gr') return { unit: 'g', qty: n };
  if (u === 'l' || u === 'lt') return { unit: 'ml', qty: n * 1000 };
  if (u === 'cl') return { unit: 'ml', qty: n * 10 };
  if (u === 'ml') return { unit: 'ml', qty: n };
  return { unit: 'pcs', qty: n };
}
/** Price and pack text of a catalog product (catalogProduct): price in cents (0 < p < 10 000 €), the first annotation without «=». */
export function detailPrice(p: Record<string, unknown> | null): { priceCents: number | null; pack: string | null } | null {
  if (!p) return null;
  const pr = obj(p.price) ?? {};
  const notes = (Array.isArray(pr.annotations) ? pr.annotations : []).filter((a): a is string => typeof a === 'string');
  const price = typeof pr.price === 'number' && Number.isFinite(pr.price) && pr.price > 0 && pr.price < 10000 ? Math.round(pr.price * 100) : null;
  return { priceCents: price, pack: notes.find((a) => !a.includes('='))?.slice(0, 40) ?? null };
}

/** Catalog results → photo candidates: groceries, an https image, 768 px (sharp in the big view) instead of the 144 px thumbnail. */
export function parseCatalog(v: unknown): LidlCandidate[] {
  const out: LidlCandidate[] = [];
  for (const raw of Array.isArray(v) ? v : []) {
    const o = obj(raw);
    if (!o || typeof o.id !== 'string' || !o.id || typeof o.title !== 'string' || !o.title.trim() || typeof o.imageUrl !== 'string') continue;
    // groceries only: «Food» and fresh «FruitsAndVegetables» (probed 2026-12-13); never «NonFood» (air fresheners, detergent shelves)
    if (typeof o.productLine === 'string' && o.productLine !== 'Food' && o.productLine !== 'FruitsAndVegetables') continue;
    let img: URL;
    try { img = new URL(o.imageUrl); } catch { continue; }
    if (img.protocol !== 'https:' || !isLidlPlusHost(img.hostname)) continue;
    const im = img.searchParams.get('im');
    if (im && /^Resize=\(\d+\)$/.test(im)) img.searchParams.set('im', 'Resize=(768)');
    const brand = typeof o.brand === 'string' ? o.brand.trim() : '';
    const title = `${brand && !o.title.toLowerCase().includes(brand.toLowerCase()) ? brand + ' ' : ''}${o.title.trim()}`.slice(0, 120);
    const subs = Array.isArray(o.subtitles) ? o.subtitles.filter((s): s is string => typeof s === 'string') : [];
    const pack = subs.find((s) => !s.includes('=')) ?? null;
    const priceCents = typeof o.price === 'number' && Number.isFinite(o.price) && o.price > 0 && o.price < 10000 ? Math.round(o.price * 100) : null;
    out.push({ title, url: `https://www.lidl.pt/q/search?q=${encodeURIComponent(title)}#lp-${encodeURIComponent(o.id)}`, image: img.toString(), pack: pack ? pack.slice(0, 40) : null, plusId: o.id.slice(0, 64), priceCents, brand: brand.slice(0, 60) });
    if (out.length >= 12) break;
  }
  return out;
}

/** The public shop directory → shops a person can pick: named, with a usable key, no Lidl test shops; by name. */
export function parseStores(v: unknown): LidlStore[] {
  const text = (x: unknown) => (typeof x === 'string' ? x.replace(/\s+/g, ' ').trim().slice(0, 120) : '');
  const out = new Map<string, LidlStore>();
  for (const o of (Array.isArray(v) ? v : []).map(obj)) {
    if (!o || o.isTest === true || typeof o.storeKey !== 'string' || !/^[A-Z]{2}[A-Z0-9]{1,14}$/.test(o.storeKey)) continue;
    const name = text(o.name);
    if (!name || name === o.storeKey) continue;
    out.set(o.storeKey, { key: o.storeKey, name, address: text(o.address), city: [text(o.postalCode), text(o.locality)].filter(Boolean).join(' ') });
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt'));
}

export interface LidlShoppingOpts { fetchFn?: typeof fetch; clock?: Clock; timeoutMs?: number }

export class LidlShoppingApi {
  private clock: Clock; private transport: typeof fetch;
  constructor(private db: DB, private key: Buffer, o: LidlShoppingOpts = {}) {
    this.clock = o.clock ?? realClock;
    this.transport = pacedFetch(db, o.fetchFn ?? fetch, this.clock, o.timeoutMs ?? LIDL_TIMEOUT_MS);
  }

  /** The shared paced, time-limited transport (lidlPlus.ts); a network failure or timeout is a 'network' error. */
  private paced = (async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    try { return await this.transport(url, init); }
    catch (e) { if (e instanceof LidlNetworkError) throw new LidlShoppingError('network', e.message); throw e; }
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

  /**
   * The store's assortment search, as in the app (hakimarun/lidl-plus-api LIDL_PLUS_API.md L633; probed 2026-12-13:
   * Accept-Language must be two letters). Food lines only, at most 6; each as a photo candidate with its Lidl Plus id.
   */
  /** One catalog product by its id (probed 2026-12-14): what a «ProductCatalog» list item needs. Null when Lidl has no such product. */
  async catalogProduct(storeId: string, id: string, date: string): Promise<Record<string, unknown> | null> {
    try {
      return obj(await this.call('GET', `${CATALOG_BASE}/${COUNTRY}/store/${encodeURIComponent(storeId)}/products/${encodeURIComponent(id)}?date=${date}`, { 'Accept-Language': 'pt' }));
    } catch (e) { if (e instanceof LidlShoppingError && e.kind === 'not_found') return null; throw e; }
  }

  async catalogSearch(storeId: string, q: string, date: string): Promise<LidlCandidate[]> {
    const r = obj(await this.call('GET', `${CATALOG_BASE}/${COUNTRY}/store/${encodeURIComponent(storeId)}/search?q=${encodeURIComponent(q)}&date=${date}`, { 'Accept-Language': 'pt' }));
    return parseCatalog(r?.results);
  }

  /** Every Lidl shop in Portugal with its name and address: a public list, no login (probed 2026-12-16: /v1/PT/{size}, size at most 500, 305 shops). */
  async stores(): Promise<LidlStore[]> {
    const r = await this.paced(`${STORES_BASE}/v1/${COUNTRY}/500`, { headers: APP_HEADERS });
    if (!r.ok) throw new LidlShoppingError('api', `lidl_${r.status}`);
    let body: unknown;
    try { body = await r.json(); } catch { throw new LidlShoppingError('api', 'lidl_bad_json'); }
    const stores = parseStores(body);
    if (!stores.length) throw new LidlShoppingError('api', 'lidl_no_stores');
    return stores;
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
   * Empty items downloads the list. `deleted` removes items (todo.py:186-196); the caller passes only items the CRM
   * created and that are not ticked in the app (owner decision O4).
   */
  async sync(listId: string, storeId: string, items: LidlItem[], itemIds: string[], deleted: { itemId: string; lastUpdate: string }[] = []): Promise<LidlListState> {
    const r = await this.call('PATCH', `${SHOPPING_BASE}/v5/lists/${encodeURIComponent(listId)}`, { 'Store-Id': storeId },
      { items, list: { itemIds, deletedItems: deleted } });
    return parseListState(r);
  }

  /**
   * Removes one item the caller itself created (todo.py:186-196). Used only by the deploy probe
   * (scripts/lidl-shopping-probe.ts) to clean up its own test item; the send never deletes (spec §4).
   */
  async removeOwnTestItem(listId: string, storeId: string, itemId: string, lastUpdate: string): Promise<LidlListState> {
    const current = await this.sync(listId, storeId, [], []);
    return this.sync(listId, storeId, [], current.itemIds.filter((id) => id !== itemId), [{ itemId, lastUpdate }]);
  }
}
