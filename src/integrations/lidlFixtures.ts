// Fakes mode and tests only: answers lidl.pt requests from the recorded pages in tests/fixtures/lidl (never the network).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../tests/fixtures/lidl');
/** A valid 1×1 PNG, used as every product image. */
export const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

export interface FixtureLog { urls: string[]; headers: Record<string, string>[] }

/** Picks the recorded page by the first search word; any other query gets the filler page lidl.pt answers with. */
export function fixtureFetch(log: FixtureLog = { urls: [], headers: [] }): typeof fetch {
  return (async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    log.urls.push(url.toString()); log.headers.push({ ...(init.headers as Record<string, string>) });
    if (url.pathname.startsWith('/assets/') || url.hostname.endsWith('.cdn.schwarz')) return new Response(new Uint8Array(TINY_PNG), { status: 200, headers: { 'Content-Type': 'image/png', 'Content-Length': String(TINY_PNG.length) } });
    if (url.pathname === '/q/search') {
      const q = (url.searchParams.get('q') ?? '').toLowerCase();
      const file = ['manteiga', 'farinha', 'ovos'].find((k) => q.startsWith(k)) ?? 'filler';
      return new Response(fs.readFileSync(path.join(DIR, `${file}.html`), 'utf8'), { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
}
