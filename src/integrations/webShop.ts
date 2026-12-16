// A product photo from any online shop (owner 2026-12-14: «нет в Лидле — найди описание и изображения в интернете»).
// The AI names the shop's product page; the photo comes from that page's og:image, else the AI's image URL.
// Every request: https only, a public host (never an IP literal or a private address, re-checked on each redirect),
// at most 3 redirects, 15 s, size-capped; an image must be PNG/JPEG/WebP by its magic bytes.
import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { isPrivateIp, readCapped, sniffImage } from './lidlSite.ts';

export const WEB_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36';
export const MAX_PAGE_BYTES = 3 * 1024 * 1024;
export const MAX_WEB_IMAGE_BYTES = 8 * 1024 * 1024;
export class WebShopError extends Error { name = 'WebShopError'; }
export type Resolve = (host: string) => Promise<string[]>;
const dnsResolve: Resolve = async (h) => (await lookup(h, { all: true, verbatim: true })).map((x) => x.address);

/** A URL the server may fetch: https, port 443, no credentials, a host name (not an IP) that resolves only to public addresses. */
export async function publicUrl(raw: string, resolve: Resolve = dnsResolve): Promise<URL> {
  let u: URL;
  try { u = new URL(raw); } catch { throw new WebShopError('web_url'); }
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) throw new WebShopError('web_url');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!host.includes('.') || isIP(host)) throw new WebShopError('web_host');
  let addrs: string[];
  try { addrs = await resolve(host); } catch { throw new WebShopError('web_dns'); }
  if (!addrs.length || addrs.some(isPrivateIp)) throw new WebShopError('web_private_host');
  return u;
}

export async function safeGet(raw: string, accept: string, max: number, o: { fetchFn?: typeof fetch; resolve?: Resolve; /** asked before every request, redirects too */ allow?: (u: URL, hop: number) => boolean } = {}): Promise<{ bytes: Buffer; url: string }> {
  const f = o.fetchFn ?? fetch;
  let url = raw;
  for (let hop = 0; hop <= 3; hop++) {
    const u = await publicUrl(url, o.resolve);
    if (o.allow && !o.allow(u, hop)) throw new WebShopError('web_not_allowed');
    let r: Response;
    try { r = await f(u.toString(), { method: 'GET', redirect: 'manual', credentials: 'omit', headers: { 'User-Agent': WEB_UA, Accept: accept, 'Accept-Language': 'pt-PT,pt;q=0.9' }, signal: AbortSignal.timeout(15_000) }); }
    catch (e) { throw new WebShopError(`web_network:${(e as Error).name}`); }
    if (r.status >= 300 && r.status < 400) {
      const loc = r.headers.get('location'); await r.body?.cancel().catch(() => {});
      if (!loc) throw new WebShopError('web_redirect');
      url = new URL(loc, u).toString(); continue;
    }
    if (r.status !== 200) { await r.body?.cancel().catch(() => {}); throw new WebShopError(`web_${r.status}`); }
    if (Number(r.headers.get('content-length') ?? 0) > max) { await r.body?.cancel().catch(() => {}); throw new WebShopError('web_too_big'); }
    try { return { bytes: await readCapped(r, max), url: u.toString() }; } catch { throw new WebShopError('web_too_big'); }
  }
  throw new WebShopError('web_redirects');
}

/** A shop's search or listing page: its robots.txt forbids robots there, so the server never asks for one.
 *  `image`: the address a product page names as its picture; there «q» is the picture's quality, so only the path counts. */
export function isSearchPage(u: URL, image = false): boolean {
  return /(^|[/_-])(search|catalogsearch|pesquisa|pesquisar|procura|procurar|busca|buscar|resultados)([/_.-]|$)/i.test(u.pathname) || (!image && [...u.searchParams.keys()].some((k) => /^(q|query|s|search|search_query|text|keyword|term|pesquisa)$/i.test(k)));
}

/** og:image / twitter:image / image_src of a product page, absolute; null when none. */
export function pageImage(htmlText: string, base: string): string | null {
  const metas = htmlText.match(/<(?:meta|link)\b[^>]*>/gi) ?? [];
  for (const want of ['og:image:secure_url', 'og:image', 'twitter:image', 'image_src']) {
    for (const m of metas) {
      const key = /\b(?:property|name|rel)\s*=\s*["']([^"']+)["']/i.exec(m)?.[1]?.toLowerCase();
      if (key !== want) continue;
      const v = /\b(?:content|href)\s*=\s*["']([^"']+)["']/i.exec(m)?.[1];
      if (!v) continue;
      try { const u = new URL(v.replace(/&amp;/g, '&'), base); if (u.protocol === 'https:') return u.toString(); } catch { /* next */ }
    }
  }
  return null;
}

/** The product photo: each candidate in turn (the shop's page, the AI's image URL, other pages of the same product);
 *  a page gives its og:image, an image is taken as it is. Null when none downloads (a shop may refuse robots). */
export async function productPhoto(productUrl: string, imageUrl: string, o: { fetchFn?: typeof fetch; resolve?: Resolve; more?: string[]; allow?: (u: URL, image: boolean) => boolean } = {}): Promise<{ bytes: Buffer; ext: 'png' | 'jpg' | 'webp' } | null> {
  const queue = [productUrl, imageUrl, ...(o.more ?? []).slice(0, 3)].filter((u, i, a) => u && a.indexOf(u) === i);
  const seen = new Set<string>(); const named = new Set<string>();
  for (let i = 0; i < queue.length && i < 8; i++) {
    const u = queue[i]; if (seen.has(u)) continue; seen.add(u);
    try {
      const got = await safeGet(u, 'image/webp,image/png,image/jpeg,text/html;q=0.9,*/*;q=0.5', MAX_WEB_IMAGE_BYTES,
        // a picture's address that sends on to something without a picture's name is judged as a page again
        { ...o, allow: o.allow && ((x, hop) => o.allow!(x, named.has(u) && (hop === 0 || /\.(png|jpe?g|webp)$/i.test(x.pathname)))) });
      const ext = sniffImage(got.bytes);
      if (ext) return { bytes: got.bytes, ext };
      const img = pageImage(got.bytes.subarray(0, MAX_PAGE_BYTES).toString('utf8'), got.url);
      if (img && !seen.has(img)) { named.add(img); queue.splice(i + 1, 0, img); } // the page's photo is tried next
    } catch { /* next candidate */ }
  }
  return null;
}

/** Tests and fakes mode: one shop (shop.example.pt) whose product page names its photo in og:image. Nothing leaves the process. */
export function fakeWebShop(png: Buffer): { fetchFn: typeof fetch; resolve: Resolve; urls: string[] } {
  const urls: string[] = [];
  const fetchFn = (async (input: string | URL | Request) => {
    const u = new URL(String(input)); urls.push(u.toString());
    if (u.hostname === 'brand.example.com') return new Response('<meta property="og:image" content="https://shop.example.pt/img/brand.png">', { status: 200 });
    if (u.hostname !== 'shop.example.pt') return new Response('', { status: 404 });
    if (u.pathname === '/w2') return new Response('<html><head><meta property="og:image" content="/img/w2.png"></head><body>W2</body></html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    if (u.pathname === '/quality') return new Response('<meta property="og:image" content="/img/royal.png?w=600&amp;q=80">', { status: 200 });
    if (/^\/p\d+$/.test(u.pathname)) return new Response(`<meta property="og:image" content="/img${u.pathname}.png">`, { status: 200 });
    if (u.pathname.startsWith('/slow/')) { await new Promise((ok) => setTimeout(ok, 1500)); return new Response(`<meta property="og:image" content="/img/slow.png">`, { status: 200 }); }
    if (u.pathname === '/moved') return new Response('', { status: 302, headers: { location: 'https://shop.example.pt/pesquisa?q=royal' } });
    if (u.pathname.startsWith('/img/')) return new Response(new Uint8Array(png), { status: 200, headers: { 'Content-Type': 'image/png', 'Content-Length': String(png.length) } });
    return new Response('', { status: 404 });
  }) as typeof fetch;
  return { fetchFn, resolve: async () => ['93.184.216.34'], urls };
}
