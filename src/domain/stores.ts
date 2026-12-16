// One shop, one spelling (owner 2026-12-16: «тут магазин надо вбивать руками и жена наплодит 77 Лидлов, написанных по разному»).
// Every write of a shop name goes through storeFor(); the form offers storeChoices() to pick from.
// Two shops are the same only by the whole name or a whole leading brand word: no part of a word counts and nothing is guessed.
import type { DB } from '../db/index.ts';

/** The stored spelling, then how else it is written: Cyrillic, legal and older names. Spaces, case, accents and punctuation do not matter. */
const KNOWN: [string, ...string[]][] = [
  ['Lidl', 'лідл', 'лидл', 'лідль', 'лидль'],
  ['Continente', 'modelo continente', 'континенте', 'континенті', 'континент'],
  ['Pingo Doce', 'пінгу доси', 'пінгу досі', 'пінгу досе', 'пінго досе', 'пінго доси', 'пінго доче', 'пинго досе', 'пинго доси', 'пингу досе', 'пингу доси', 'пинго доче'],
  ['Auchan', 'ашан'],
  ['ALDI', 'алді', 'альді', 'алди', 'альди'],
  ['Mercadona', 'irmadona', 'меркадона'],
  ['Intermarché', 'inter marché', 'інтермарше', 'интермарше'],
  ['Minipreço', 'mini preço', 'мініпресо', 'минипресо', 'мініпрецо', 'минипрецо'],
  ['El Corte Inglés', 'corte ingles', 'ель корте інглес', 'эль корте инглес'],
  ['Makro', 'макро'],
];
const COMMON = KNOWN.map(([name]) => name);
export const STORE_MAX = 40;

/** Lower-case words; accents go from Latin letters only («й» and «ї» are letters, not accents). */
const words = (s: string) => s.normalize('NFD').toLowerCase().replace(/([a-z])[̀-ͯ]+/g, '$1').normalize('NFC').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const BRANDS = KNOWN.flatMap(([name, ...also]) => [name, ...also].map((a) => ({ name, words: words(a), key: words(a).join('') })));
const KIND = new Set(['supermercado', 'supermercados', 'hipermercado', 'hipermercados', 'супермаркет', 'гіпермаркет', 'гипермаркет', 'магазин', 'loja', 'lojas', 'mercado', 'minimercado', 'крамниця']);
const LEGAL = new Set(['lda', 'limitada', 'sa', 'unipessoal', 'sl', 'slu', 'ltd', 'тов', 'ооо']);

const bare = (name: string) => name.trim().replace(/^(https?:\/\/)?(www\.)?/i, '');
/** A common shop in any of its spellings, also with a branch after it («Lidl Setúbal», «Continente Online», «lidl.pt»); null = not one of them. */
function commonStore(name: string): string | null {
  let w = words(bare(name)); if (w.length > 1 && KIND.has(w[0])) w = w.slice(1);
  // «Al di Là» is not ALDI and «Mercado Na Praça» is not Mercadona: words are joined only for the whole name; split names are listed in KNOWN
  return BRANDS.find((b) => w[0] === b.key || w.join('') === b.key || b.words.every((x, i) => w[i] === x))?.name ?? null;
}
/** What two spellings of one shop have in common: «Partyval, Lda.» and «party val» → «partyval». A web ending is part of the name:
 *  Amazon.es and Amazon.com are two shops, and so is «.sa» there no legal tail. */
function storeKey(name: string): string {
  const n = bare(name); const w = words(n); if (/^\S+\.(sa|sl|ltd)$/i.test(n)) return w.join('');
  while (w.length > 1) { if (LEGAL.has(w[w.length - 1])) w.pop(); else if (w.length > 2 && w.slice(-2).join(' ') === 's a') w.splice(-2); else break; }
  return w.join('');
}
/** A common shop's one spelling; any other name as it is. */
export function canonicalStore(name: string): string { return commonStore(name) ?? name; }

/** The one spelling a shop is stored under: the common shop it is, else the spelling the CRM already has, else the name as typed. */
export function storeFor(db: DB, name: string): string {
  const typed = name.replace(/\s+/g, ' ').trim(); const common = commonStore(typed); if (common || !typed) return common ?? '';
  const key = storeKey(typed); if (!key) return typed;
  const has = db.prepare('SELECT name FROM stores UNION ALL SELECT store FROM (SELECT DISTINCT store FROM products) UNION ALL SELECT store FROM (SELECT DISTINCT store FROM receipts)').all() as { name: string }[];
  return has.find((s) => storeKey(s.name) === key)?.name ?? typed;
}
/** The shops to pick from: hers by how often they are used, then the common ones she has not used yet, each once. */
export function storeChoices(db: DB): string[] {
  const n = new Map<string, number>();
  const add = (name: string, k: number) => { const s = storeFor(db, name); if (s) n.set(s, (n.get(s) ?? 0) + k); };
  for (const r of db.prepare('SELECT store, COUNT(*) AS n FROM products GROUP BY store UNION ALL SELECT store, COUNT(*) AS n FROM receipts GROUP BY store').all() as { store: string; n: number }[]) add(r.store, r.n);
  const used = [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'pt')).map(([s]) => s);
  for (const s of db.prepare('SELECT name FROM stores ORDER BY name COLLATE NOCASE').all() as { name: string }[]) add(s.name, 0);
  return [...new Set([...used, ...[...n.keys()].filter((s) => !COMMON.includes(s)), ...COMMON])];
}

/** The picker's «Інший магазин…»: the name is in the field beside it (`store_new`). */
export const OTHER_STORE = '+';
/** A posted form with the picked or typed shop in `store`. */
export function withStore<T extends Record<string, string>>(b: T): T { return b.store === OTHER_STORE ? { ...b, store: (b.store_new ?? '').trim(), store_other: '1' } : b; }
