// «Новий продукт» search (owner 2026-12-13: «пишет название на украинском или русском и ставит пробел… поиск по Лидлу на
// португальском… список подходящих товаров»): the typed name → a Portuguese shelf term (OpenAI, cached) → the Lidl Plus catalog.
import type { DB } from '../db/index.ts';
import type { AiClient } from '../ai/client.ts';
import type { LidlCandidate } from '../integrations/lidlSite.ts';
import { kvGet, kvSet } from './kv.ts';
import { log, errCode } from '../lib/log.ts';

export interface LidlSearchResult { pt: string; items: LidlCandidate[] }
export type LidlSearchError = 'not_connected' | 'failed' | 'empty';

/** The words worth searching: letters, digits, spaces; at most 60 characters. */
export function cleanName(s: string): string {
  return s.normalize('NFC').replace(/[^\p{L}\p{N}%\s'’-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
}
const CYR = /\p{Script=Cyrillic}/u;

/** The Portuguese term: Cyrillic goes through the model once per name (kv cache); anything else is searched as typed. */
export async function ptTerm(db: DB, ai: AiClient, name: string, now: number): Promise<string> {
  const n = cleanName(name).toLowerCase();
  if (!n || !CYR.test(n)) return n;
  const cache = kvGet<Record<string, string>>(db, 'grocery_pt', {});
  if (cache[n]) return cache[n];
  const pt = cleanName((await ai.groceryPt(n)).pt).toLowerCase().slice(0, 40);
  if (CYR.test(pt)) return ''; // the model kept Cyrillic: nothing Lidl can find (review 084522 L2)
  if (pt) {
    const keys = Object.keys(cache);
    if (keys.length >= 500) delete cache[keys[0]];
    kvSet(db, 'grocery_pt', { ...cache, [n]: pt }, now);
  }
  return pt;
}

export async function lidlSearchByName(db: DB, ai: AiClient, plus: ((q: string) => Promise<LidlCandidate[]>) | undefined, name: string, now: number): Promise<LidlSearchResult | LidlSearchError> {
  if (!plus) return 'not_connected';
  if (cleanName(name).length < 2) return 'empty';
  try {
    const pt = await ptTerm(db, ai, name, now);
    if (!pt) return 'empty';
    return { pt, items: await plus(pt) };
  } catch (e) { log('lidl_name_search_failed', { err: errCode(e) }); return 'failed'; }
}

/** A Ukrainian name for a picked Lidl product when the name field was left empty (owner 2026-12-14 Desktop/6.png:
 *  «название уже найденного товара нужно вводить руками?»): the searched word whose Portuguese term is in the title, else the title. */
export function ukNameFor(db: DB, title: string, searched?: string): string {
  const q = cleanName(String(searched ?? '')).slice(0, 60);
  if (q.length >= 2 && CYR.test(q)) return q.charAt(0).toLocaleUpperCase('uk') + q.slice(1); // the word the owner searched (review 094453 F3)
  const t = ` ${title.toLowerCase()} `;
  const cache = kvGet<Record<string, string>>(db, 'grocery_pt', {});
  const hit = Object.entries(cache).filter(([, pt]) => pt && t.includes(` ${pt} `)).sort((a, b) => b[1].length - a[1].length)[0];
  const n = hit ? hit[0] : title;
  return n.charAt(0).toLocaleUpperCase('uk') + n.slice(1);
}
