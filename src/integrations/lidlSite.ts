// Public lidl.pt product search (spec §2): the HTML search page, parsed from its product tiles (`data-grid-data` JSON).
// Probed 2026-12-11: /q/search?q= is allowed by robots.txt, the JSON API answers 401; images live under https://www.lidl.pt/assets/.
// Polite: one request per second across both processes (a slot in SQLite), a generic User-Agent, no cookies, only product words.
import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import type { DB } from '../db/index.ts';

export const LIDL_ORIGIN = 'https://www.lidl.pt';
export const USER_AGENT = 'Mozilla/5.0 (compatible; AbelinhaCRM/1.0; product photo lookup)';
export const MIN_GAP_MS = 1000;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_CANDIDATES = 6;

/** `plusId`: a Lidl Plus catalog product (its image lives on the Lidl Plus CDN, its url is a lidl.pt search link). */
export interface LidlCandidate { title: string; url: string; image: string; pack: string | null; plusId?: string; priceCents?: number | null; /** as the Lidl Plus catalogue names it; '' = it names none */ brand?: string }
export type LidlFailure = 'http' | 'blocked' | 'layout' | 'network' | 'image';
export class LidlSiteError extends Error {
  name = 'LidlSiteError';
  constructor(public reason: LidlFailure, message: string) { super(message); }
}
export interface Clock { now(): number; sleep(ms: number): Promise<void> }
export const realClock: Clock = { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

// ---------- matching (pure)

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const words = (s: string) => fold(s).replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
const SIZE = /^\d+([.,]\d+)?(g|gr|grs|kg|ml|cl|dl|l|lt|un|und|uni|unid|x|pack)?$/;
const GRADES = new Set(['xl', 'xs', 'cl', 'kg', 'un', 'emb', 'pct', 'pack']);

/** Search words from a Portuguese receipt name: «MANTEIGA S/SAL 250G» → «manteiga sem sal», «OVOS L 10UN» → «ovos». */
export function searchQuery(receiptName: string): string {
  const expanded = receiptName.replace(/\bS\s*\/\s*/gi, 'sem ').replace(/\bC\s*\/\s*/gi, 'com ').replace(/\bP\s*\/\s*/gi, 'para ');
  const w = words(expanded).filter((t) => !SIZE.test(t) && !/^\d+x\d+/.test(t) && t.length > 1 && !GRADES.has(t));
  return w.slice(0, 4).join(' ');
}

function hasWord(titleWords: string[], w: string): boolean {
  // a receipt abbreviation («FERMENT» → «fermento») or a short plural; never a long glued receipt word («MagrosIogLíq» ≠ «magro»)
  return titleWords.some((t) => t === w || (w.length >= 5 && w.length <= t.length + 3 && t.startsWith(w.slice(0, 5))) || (t.length >= 5 && w.startsWith(t) && w.length - t.length <= 3));
}

/** Candidates whose title holds the head word (the first search word), best share of the other words first; then the rest in Lidl's order. */
export function rankCandidates(query: string, cands: LidlCandidate[]): { ranked: LidlCandidate[]; best: LidlCandidate | null } {
  const q = words(query);
  if (!q.length) return { ranked: cands.slice(0, MAX_CANDIDATES), best: null };
  const scored = cands.map((c, i) => {
    const tw = words(c.title);
    const head = hasWord(tw, q[0]);
    const hits = q.filter((w) => hasWord(tw, w)).length;
    // density: «Banana Rainforest Alliance» before «GERBER Organic Puffs Cereais Banana», «Limão Nacional» before «Freeway Ice Tea Limão»
    return { c, i, head, share: hits / q.length, dense: hits / Math.max(tw.length, 1) };
  });
  const good = scored.filter((x) => x.head).sort((a, b) => b.share - a.share || b.dense - a.dense || a.i - b.i);
  const rest = scored.filter((x) => !x.head);
  return { ranked: [...good, ...rest].map((x) => x.c).slice(0, MAX_CANDIDATES), best: good[0]?.c ?? null };
}

/** Product tiles of a lidl.pt search page. A page without the results section means the layout changed. */
export function parseSearch(htmlText: string): LidlCandidate[] {
  if (!/id="search-results"/.test(htmlText)) throw new LidlSiteError('layout', 'lidl_layout');
  const out: LidlCandidate[] = [];
  for (const m of htmlText.matchAll(/data-grid-data="([^"]*)"/g)) {
    // every tile is untrusted: one odd tile is skipped, it never breaks the search (review F2)
    try {
      const c = tile(JSON.parse(unescapeAttr(m[1])) as unknown);
      if (c && !out.some((x) => x.url === c.url)) out.push(c);
    } catch { /* skip the tile */ }
  }
  return out;
}
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);
function tile(raw: unknown): LidlCandidate | null {
  const d = obj(raw);
  if (!d) return null;
  const title = (str(d.fullTitle) ?? str(d.title) ?? '').replace(/^\s*-\s*/, '').trim();
  const url = absolute(str(d.canonicalUrl));
  const image = absolute(str(d.image));
  if (!title || !url || !image) return null;
  const u = new URL(url); const i = new URL(image);
  if (!isLidlHost(u.hostname) || !u.pathname.startsWith('/p/') || !isLidlAsset(i)) return null;
  const pack = str(obj(obj(d.price)?.packaging)?.text);
  return { title: title.slice(0, 120), url, image, pack: pack ? pack.slice(0, 40) : null };
}
/** A lidl.pt product image: https, a lidl.pt host, under /assets/. */
export function isLidlAsset(u: URL): boolean { return u.protocol === 'https:' && isLidlHost(u.hostname) && u.pathname.startsWith('/assets/') && !u.username && !u.password; }
function unescapeAttr(s: string): string {
  return s.replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');
}
function absolute(u: string | null): string | null {
  if (!u) return null;
  try { const x = new URL(u, LIDL_ORIGIN); return x.protocol === 'https:' ? x.toString() : null; } catch { return null; }
}
export function isLidlHost(h: string): boolean { return h === 'lidl.pt' || h.endsWith('.lidl.pt'); }

/** PNG, JPEG or WebP by their first bytes; anything else is refused. */
export function sniffImage(b: Buffer): 'png' | 'jpg' | 'webp' | null {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.length >= 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return null;
}

// ---------- network

/**
 * One outbound request per `gapMs` per kv key, shared by the web and worker processes through SQLite:
 * claims the next free slot (≥ gapMs after the previous one) and waits for it. Returns the wait in ms.
 */
export async function claimSlot(db: DB, kvKey: string, clock: Clock, gapMs = MIN_GAP_MS): Promise<number> {
  const now = clock.now();
  const at = db.transaction(() => {
    const r = db.prepare('SELECT value FROM kv WHERE key = ?').get(kvKey) as { value: string } | undefined;
    const last = r ? Number(JSON.parse(r.value)) : -Infinity;
    const next = Math.max(now, last + gapMs);
    db.prepare('INSERT INTO kv(key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').run(kvKey, JSON.stringify(next), now);
    return next;
  }).immediate();
  if (at > now) await clock.sleep(at - now);
  return Math.max(0, at - now);
}

export class LidlSite {
  constructor(private db: DB, private fetchFn: typeof fetch = fetch, private clock: Clock = realClock, private resolve: (host: string) => Promise<string[]> = dnsResolve) {}

  /** Claims the next free slot ≥ 1 s after the previous request (shared by web and worker through SQLite), then waits for it. */
  async slot(): Promise<void> { await claimSlot(this.db, 'lidl_site_slot', this.clock); }

  private async get(url: string, accept: string): Promise<Response> {
    await this.slot();
    try {
      return await this.fetchFn(url, { method: 'GET', redirect: 'error', credentials: 'omit', headers: { 'User-Agent': USER_AGENT, Accept: accept, 'Accept-Language': 'pt-PT,pt;q=0.9' }, signal: AbortSignal.timeout(20_000) });
    } catch (e) { throw new LidlSiteError('network', `lidl_network:${(e as Error).name}`); }
  }

  async search(query: string): Promise<LidlCandidate[]> {
    const r = await this.get(`${LIDL_ORIGIN}/q/search?q=${encodeURIComponent(query)}`, 'text/html');
    if (r.status === 403 || r.status === 429) throw new LidlSiteError('blocked', `lidl_${r.status}`);
    if (r.status !== 200) throw new LidlSiteError('http', `lidl_${r.status}`);
    let text: string;
    try { text = (await readCapped(r, 4 * 1024 * 1024)).toString('utf8'); } catch { throw new LidlSiteError('layout', 'lidl_page_too_big'); }
    return parseSearch(text);
  }

  /** Downloads an image (review F4): https only, no redirects, streamed and cut off past 5 MB, PNG/JPEG/WebP by magic bytes.
   *  lidl.pt: only `/assets/…`. `lidlPlus`: only the Lidl CDN hosts, never an IP literal or a host that resolves to a private address. */
  async image(url: string, o: { lidlPlus?: boolean } = {}): Promise<{ bytes: Buffer; ext: 'png' | 'jpg' | 'webp' }> {
    let u: URL;
    try { u = new URL(url); } catch { throw new LidlSiteError('image', 'image_url'); }
    if (u.protocol !== 'https:') throw new LidlSiteError('image', 'image_not_https');
    if (u.username || u.password || (u.port && u.port !== '443')) throw new LidlSiteError('image', 'image_host');
    let r: Response;
    if (isLidlAsset(u)) r = await this.get(u.toString(), 'image/*');
    else if (o.lidlPlus && isLidlPlusHost(u.hostname)) {
      await this.publicHost(u.hostname);
      try { r = await this.fetchFn(u.toString(), { method: 'GET', redirect: 'error', credentials: 'omit', headers: { 'User-Agent': USER_AGENT, Accept: 'image/*' }, signal: AbortSignal.timeout(20_000) }); }
      catch (e) { throw new LidlSiteError('image', `image_network:${(e as Error).name}`); }
    } else throw new LidlSiteError('image', 'image_host');
    if (r.status !== 200) throw new LidlSiteError('image', `image_${r.status}`);
    const len = Number(r.headers.get('content-length') ?? 0);
    if (len > MAX_IMAGE_BYTES) { await r.body?.cancel().catch(() => {}); throw new LidlSiteError('image', 'image_too_big'); }
    const bytes = await readCapped(r, MAX_IMAGE_BYTES);
    const ext = sniffImage(bytes);
    if (!ext) throw new LidlSiteError('image', 'image_type');
    return { bytes, ext };
  }

  private async publicHost(host: string): Promise<void> {
    let addrs: string[];
    try { addrs = await this.resolve(host); } catch { throw new LidlSiteError('image', 'image_dns'); }
    if (!addrs.length || addrs.some(isPrivateIp)) throw new LidlSiteError('image', 'image_private_host');
  }
}

/** Reads a body up to `max` bytes and aborts the download as soon as it goes past. */
export async function readCapped(r: Response, max: number): Promise<Buffer> {
  if (!r.body) return Buffer.alloc(0);
  const reader = r.body.getReader();
  const parts: Uint8Array[] = []; let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) { await reader.cancel().catch(() => {}); throw new LidlSiteError('image', 'image_too_big'); }
    parts.push(value);
  }
  return Buffer.concat(parts);
}

/** Lidl Plus receipt images: Lidl's own domains only. */
export const LIDL_PLUS_IMAGE_DOMAINS = ['lidl.com', 'lidlplus.com', 'lidl.net', 'lidl.pt', 'lidl.de', 'cdn.schwarz'];
export function isLidlPlusHost(h: string): boolean {
  if (isIP(h.replace(/^\[|\]$/g, ''))) return false;
  return LIDL_PLUS_IMAGE_DOMAINS.some((d) => h === d || h.endsWith(`.${d}`));
}
/** Loopback, private, link-local, CGNAT, unspecified and IPv4-mapped private addresses. */
export function isPrivateIp(a: string): boolean {
  const ip = a.toLowerCase().replace(/^\[|\]$/g, '');
  const v4 = /^(?:::ffff:)?(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip);
  if (v4) {
    const [x, y] = [Number(v4[1]), Number(v4[2])];
    return x === 0 || x === 10 || x === 127 || (x === 169 && y === 254) || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168)
      || (x === 100 && y >= 64 && y <= 127) || x >= 224;
  }
  if (isIP(ip) !== 6) return true;
  return ip === '::' || ip === '::1' || /^f[cd]/.test(ip) || /^fe[89ab]/.test(ip) || ip.startsWith('::ffff:');
}
async function dnsResolve(host: string): Promise<string[]> {
  return (await lookup(host, { all: true, verbatim: true })).map((x) => x.address);
}
