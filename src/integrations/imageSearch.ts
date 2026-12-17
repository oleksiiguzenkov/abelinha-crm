// Ordinary picture search for a product's photo (owner 2026-12-16: «ИИ для распознания - да, для поиска - нет»). The rest of the CRM
// knows only the ImageSearch interface, so another service can take the place of SerpApi (Google Images): its request, answer and
// error formats were read in its documentation on 2026-12-16. The key travels in the address of the request: that address is never
// put into an error or a log line.
import zlib from 'node:zlib';
import { readCapped } from './lidlSite.ts';

export interface FoundImage { thumbnail: string; full: string; site: string; title: string }
/** key = refused; quota = the month's searches are used up; busy = too many in this hour; failed = anything that may pass */
export type ImageSearchFailure = 'key' | 'quota' | 'busy' | 'failed';
export class ImageSearchError extends Error { name = 'ImageSearchError'; constructor(public readonly why: ImageSearchFailure) { super(`image_search_${why}`); } }
export interface ImageSearch {
  search(q: string, signal?: AbortSignal): Promise<FoundImage[]>;
  /** Is the key good? Free, not counted as a search. `left` = searches left this month, when the service says it. */
  check(signal?: AbortSignal): Promise<{ left: number | null }>;
}

const BASE = 'https://serpapi.com';
const MAX_ANSWER = 5 * 1024 * 1024;
export const MAX_CARDS = 12;
/** A smaller picture (its longest side) is no better than her own photo. */
export const MIN_SIDE = 300;

const https = (v: unknown): string => {
  if (typeof v !== 'string' || v.length > 2000) return '';
  try { const u = new URL(v); return u.protocol === 'https:' && !u.username && !u.password ? u.toString() : ''; } catch { return ''; }
};
/** The service's answer → at most 12 pictures: goods on sale first, else in its order; anything unusable is left out. */
export function parseImages(v: unknown): FoundImage[] {
  const list = (v as { images_results?: unknown } | null)?.images_results; const out: FoundImage[] = []; const seen = new Set<string>();
  const sold = (x: unknown) => Number((x as { is_product?: unknown } | null)?.is_product === true);
  for (const raw of Array.isArray(list) ? [...list].sort((a, b) => sold(b) - sold(a)) : []) {
    if (!raw || typeof raw !== 'object') continue;
    const o = raw as Record<string, unknown>; const thumbnail = https(o.thumbnail); const full = https(o.original);
    const side = Math.max(Number(o.original_width) || 0, Number(o.original_height) || 0);
    if (!thumbnail || !full || seen.has(full) || (side > 0 && side < MIN_SIDE)) continue;
    seen.add(full);
    const site = (typeof o.source === 'string' && o.source.trim()) || new URL(https(o.link) || full).hostname.replace(/^www\./, '');
    out.push({ thumbnail, full, site, title: typeof o.title === 'string' ? o.title : '' });
    if (out.length >= MAX_CARDS) break;
  }
  return out;
}

export class SerpApiImages implements ImageSearch {
  constructor(private readonly key: string, private readonly fetchFn: typeof fetch = fetch) {}
  private async get(path: string, params: Record<string, string>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    let r: Response; let d: unknown = null;
    try {
      r = await this.fetchFn(`${BASE}${path}?${new URLSearchParams({ ...params, api_key: this.key })}`, { headers: { Accept: 'application/json' }, redirect: 'error', signal });
      const bytes = await readCapped(r, MAX_ANSWER);
      try { d = JSON.parse(bytes.toString('utf8')); } catch { /* judged by the status */ }
    } catch { throw new ImageSearchError('failed'); }
    const said = d && typeof d === 'object' && typeof (d as { error?: unknown }).error === 'string' ? (d as { error: string }).error : '';
    if (r.status === 401 || r.status === 403) throw new ImageSearchError('key');
    if (r.status === 429) throw new ImageSearchError(/run out/i.test(said) ? 'quota' : 'busy');
    if (r.status !== 200 || !d || typeof d !== 'object') throw new ImageSearchError('failed');
    return d as Record<string, unknown>;
  }
  async search(q: string, signal?: AbortSignal): Promise<FoundImage[]> {
    const d = await this.get('/search', { engine: 'google_images', q, gl: 'pt', hl: 'pt', safe: 'active' }, signal);
    // an empty answer is a 200 that says «Google hasn't returned any results for this query.»
    if (!Array.isArray(d.images_results) && typeof d.error === 'string' && !/any results/i.test(d.error)) throw new ImageSearchError('failed');
    return parseImages(d);
  }
  async check(signal?: AbortSignal): Promise<{ left: number | null }> {
    const d = await this.get('/account.json', {}, signal);
    return { left: typeof d.total_searches_left === 'number' ? d.total_searches_left : null };
  }
}

// ---------- tests and fakes mode: nothing leaves the process
export const FAKE_KEY = 'fake-photo-search-key-0001';
export interface FakeImagesState { key: string; left: number; mode: 'ok' | 'quota' | 'busy' | '500' | 'neterr' | 'hang'; delayMs: number; urls: string[]; results: Record<string, unknown>[] }
const item = (name: string, site: string, over: Record<string, unknown> = {}) => ({ title: `${name} — foto`, source: site, link: `https://${site.toLowerCase().replace(/\W+/g, '')}.example.pt/x`, thumbnail: `https://img.example.pt/t/${name}.png`, original: `https://img.example.pt/f/${name}.png`, original_width: 600, original_height: 600, ...over });
const SITES = ['Continente', 'Auchan', 'Royal', 'Pingo Doce', 'El Corte Inglés', 'Mercado da Virtude', 'Made in Market', 'Garrafeira', 'Amazon.es', 'Intermarché', 'Dott', 'Celeiro', 'Glovo', 'Apolónia'];
export function fakeImages(): { fetch: typeof fetch; state: FakeImagesState } {
  const state: FakeImagesState = { key: FAKE_KEY, left: 250, mode: 'ok', delayMs: 0, urls: [], results: SITES.map((s, i) => item(String(i + 1), s)) };
  const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
  const f = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const u = new URL(String(input)); state.urls.push(u.toString());
    if (state.mode === 'neterr') throw new TypeError(`fetch failed ${u}`);
    if (state.mode === 'hang') return new Promise<Response>((_ok, no) => { const t = setInterval(() => {}, 1000); init.signal?.addEventListener('abort', () => { clearInterval(t); no(new Error('aborted')); }); });
    if (state.mode === '500') return json(503, { error: 'down' });
    if (u.searchParams.get('api_key') !== state.key) return json(401, { error: 'Invalid API key. Your API key should be here: https://serpapi.com/manage-api-key' });
    if (u.pathname === '/account.json') return json(200, { account_email: 'someone@example.com', total_searches_left: state.left });
    if (state.delayMs) await new Promise((ok) => setTimeout(ok, state.delayMs));
    if (state.mode === 'quota') return json(429, { error: 'Your account has run out of searches.' });
    if (state.mode === 'busy') return json(429, { error: 'You have exceeded the hourly throughput limit.' });
    state.left--;
    if (/nada/i.test(u.searchParams.get('q') ?? '') || !state.results.length) return json(200, { search_metadata: { status: 'Success' }, error: "Google hasn't returned any results for this query." });
    return json(200, { search_metadata: { status: 'Success' }, images_results: state.results });
  }) as typeof fetch;
  return { fetch: f, state };
}
/** A one-colour PNG with a band on top, so that two of them can be told apart. */
export function solidPng(w: number, h: number, [r, g, b]: [number, number, number]): Buffer {
  const line = (c: number[]) => Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, Buffer.from(c))]);
  const rows = Buffer.concat(Array.from({ length: h }, (_x, y) => line(y < h / 5 ? [250, 244, 232] : [r, g, b])));
  const chunk = (type: string, data: Buffer) => { const body = Buffer.concat([Buffer.from(type, 'latin1'), data]); const out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(zlib.crc32(body) >>> 0, body.length + 4); return out; };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
