// Request-level protections (A75–A79, A83, A84).
import net from 'node:net';

/** TRUSTED_PROXIES entries: exact addresses or CIDR ranges (e.g. the Docker network the proxy sits in). */
export function isTrusted(ip: string, trusted: string[]): boolean {
  if (!ip || !net.isIP(ip)) return false;
  for (const t of trusted) {
    const slash = t.indexOf('/');
    if (slash < 0) { if (normIp(t) === ip) return true; continue; }
    const base = t.slice(0, slash); const prefix = t.slice(slash + 1);
    if (!/^\d{1,3}$/.test(prefix)) continue; // '' or junk must not become /0
    const bits = Number(prefix);
    const fam = net.isIPv4(base) ? 'ipv4' : net.isIPv6(base) ? 'ipv6' : null;
    if (!fam || !Number.isInteger(bits) || bits < 0 || bits > (fam === 'ipv4' ? 32 : 128)) continue;
    if ((fam === 'ipv4') !== net.isIPv4(ip)) continue;
    const bl = new net.BlockList(); bl.addSubnet(base, bits, fam);
    if (bl.check(ip, fam)) return true;
  }
  return false;
}

/** Client IP: X-Forwarded-For is trusted only when the TCP peer is a configured proxy (A84). */
export function clientIp(remote: string | undefined, xff: string | string[] | undefined, trusted: string[]): string {
  const peer = normIp(remote ?? '');
  if (!xff || !isTrusted(peer, trusted)) return peer;
  const hops = (Array.isArray(xff) ? xff.join(',') : xff).split(',').map((s) => normIp(s.trim())).filter(Boolean);
  for (let i = hops.length - 1; i >= 0; i--) {
    if (!net.isIP(hops[i])) return peer; // a non-address hop: don't trust the header at all
    if (!isTrusted(hops[i], trusted)) return hops[i];
  }
  return peer;
}
function normIp(ip: string): string { return ip.startsWith('::ffff:') && net.isIPv4(ip.slice(7)) ? ip.slice(7) : ip; }

/** Rate-limit bucket: the address for IPv4, the /64 for IPv6 (A74). */
export function netOf(ip: string): string {
  if (net.isIPv6(ip)) {
    const full = expandV6(ip);
    return full.split(':').slice(0, 4).join(':') + '::/64';
  }
  return ip;
}
function expandV6(ip: string): string {
  const [head, tail = ''] = ip.split('::');
  const h = head ? head.split(':') : []; const t = tail ? tail.split(':') : [];
  const fill = ip.includes('::') ? Array(8 - h.length - t.length).fill('0') : [];
  return [...h, ...fill, ...t].map((p) => p.padStart(4, '0').toLowerCase()).join(':');
}

/** CSRF (A75): state-changing requests must come from our own origin. */
export function csrfOk(method: string, headers: Record<string, string | string[] | undefined>, origin: string): boolean {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;
  const site = headers['sec-fetch-site'];
  const o = headers.origin;
  if (o !== undefined && o !== origin) return false; // includes "null"
  if (site !== undefined && site !== 'same-origin') return false;
  return o !== undefined || site !== undefined;
}

/** The one outside frame is YouTube's privacy-enhanced player (recipe videos); no outside script is ever allowed. */
export function securityHeaders(https: boolean): Record<string, string> {
  const h: Record<string, string> = {
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob: https:; media-src 'self' blob:; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; frame-src https://www.youtube-nocookie.com; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; worker-src 'self'; manifest-src 'self'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': 'microphone=(self), camera=(self), geolocation=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
  };
  if (https) h['Strict-Transport-Security'] = 'max-age=31536000';
  return h;
}

export type Sniffed = 'jpeg' | 'png' | 'webp' | 'heic' | 'pdf' | 'json' | 'webm' | 'ogg' | 'mp4' | 'wav';
/** Content sniffing by magic bytes; the client's Content-Type is never trusted (A83). */
export function sniff(b: Buffer): Sniffed | null {
  if (b.length < 4) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WAVE') return 'wav';
  if (b.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (b.subarray(0, 4).toString('latin1') === 'OggS') return 'ogg';
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'webm';
  if (b.subarray(4, 8).toString('latin1') === 'ftyp') {
    const brand = b.subarray(8, 12).toString('latin1');
    return /^(heic|heix|hevc|mif1|msf1|heim|heis)$/.test(brand) ? 'heic' : 'mp4';
  }
  const start = b.subarray(0, 64).toString('utf8').trimStart();
  if (start.startsWith('[') || start.startsWith('{')) return 'json';
  return null;
}
export const MIME: Record<Sniffed, string> = {
  jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', pdf: 'application/pdf', json: 'application/json',
  webm: 'audio/webm', ogg: 'audio/ogg', mp4: 'audio/mp4', wav: 'audio/wav',
};
export const IMAGE_OR_PDF: Sniffed[] = ['jpeg', 'png', 'webp', 'heic', 'pdf'];
export const IMAGES: Sniffed[] = ['jpeg', 'png', 'webp', 'heic'];
export const AUDIO: Sniffed[] = ['webm', 'ogg', 'mp4', 'wav'];

/** Only local paths are accepted as a post-login target (open-redirect guard). */
export function safeNext(next: unknown): string {
  const s = typeof next === 'string' ? next : '';
  return /^\/(?![/\\])[\w\-./?=&%#]*$/.test(s) && !s.startsWith('/login') ? s : '/';
}
