// «Схоже в Lidl» on the form of a photographed product (owner 2026-12-16): free goods from the connected Lidl Plus catalogue, without AI.
// Plain word rules choose them: the catalogue's brand must be on the pack, and at least one more word of the title too.
import type { DB } from '../db/index.ts';
import { packFromText, sameMeasure } from '../integrations/lidlShopping.ts';
import type { LidlCandidate } from '../integrations/lidlSite.ts';
import { loadShot, noSize, packOf, saveNotes, FORM_FIELDS, type FormValues, type Reading, type Unit } from './photoProduct.ts';
import { hold } from './photoSearch.ts';
import { log, errCode } from '../lib/log.ts';
import { num } from '../lib/money.ts';

export const MAX_LIDL = 4;
const FILLER = new Set(['a', 'o', 'as', 'os', 'e', 'de', 'da', 'do', 'das', 'dos', 'em', 'no', 'na', 'com', 'sem', 'para', 'por', 'ao', 'un', 'kg', 'g', 'ml', 'l', 'cl']);
const words = (s: string) => noSize(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
/** «bolachas» = «bolacha» */
const stem = (w: string) => w.length > 3 ? w.replace(/s$/, '') : w;
const telling = (s: string) => words(s).filter((w) => w.length > 1 && !FILLER.has(w) && !/^\d+$/.test(w)).map(stem);

/** One word spelt in two languages («Griego» on the pack, «Grego» in Lidl): 5 letters or more, at most one letter different. */
export function near(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length > b.length) [a, b] = [b, a];
  if (a.length < 5 || b.length - a.length > 1) return false;
  let i = 0; while (i < a.length && a[i] === b[i]) i++;
  return a.length === b.length ? a.slice(i + 1) === b.slice(i + 1) : a.slice(i) === b.slice(i + 1);
}
/** The words of the kind in the photo's name that a title has too (the brand's own words do not count). */
const matched = (namePt: string, c: LidlCandidate): { words: string[]; of: number } => {
  const brand = telling(c.brand ?? ''); const read = [...new Set(telling(namePt))].filter((w) => !brand.includes(w));
  const kind = telling(c.title).filter((w) => !brand.includes(w)); return { words: read.filter((w) => kind.some((k) => near(w, k))), of: read.length };
};
/** At most four of the catalogue's answers: best word overlap first, then the size in her hand, then the catalogue's order. */
export function pickLidl(namePt: string, hand: { unit: Unit; pack: number } | null, found: LidlCandidate[]): LidlCandidate[] {
  const read = new Set(telling(namePt)); const all = new Set(words(namePt).map(stem));
  const scored = found.map((c, i) => {
    const brand = telling(c.brand ?? '');
    if (!brand.length || !brand.every((w) => read.has(w))) return null;
    const hits = matched(namePt, c).words.length; if (!hits) return null;
    const size = packFromText(c.pack);
    // «sem Sal» before «com Sal»: the small words count only between equals
    return { c, i, hits, inHand: hand && size && size.unit === hand.unit && size.qty === hand.pack ? 1 : 0, small: words(c.title).filter((w) => all.has(stem(w))).length };
  }).filter((x) => x !== null);
  return scored.sort((a, b) => b.hits - a.hits || b.inHand - a.inHand || b.small - a.small || a.i - b.i).slice(0, MAX_LIDL).map((x) => x.c);
}
/** The photo's words without the size; then the same without the last telling word, which is usually the label's own («Futuro»). */
export function lidlQueries(namePt: string): string[] {
  const w = noSize(namePt).replace(/[^\p{L}\p{N}\s'-]+/gu, ' ').split(/\s+/).filter(Boolean); if (!w.length) return [];
  const last = w.findLastIndex((x) => telling(x).length > 0);
  const short = w.slice(0, last); while (short.length && !telling(short[short.length - 1]).length) short.pop();
  return [w.join(' '), ...(telling(short.join(' ')).length > 1 ? [short.join(' ')] : [])].map((q) => q.slice(0, 80));
}
/** The best answer shares a single word with a longer name («Morango» of «Estilo Griego com Fruta Morango»): two shorter questions about
 *  the same brand, with the label's last word, and with Lidl's own word for the goods before it («Milbona Iogurte Morango»). */
export function weakQueries(namePt: string, best: LidlCandidate): string[] {
  const m = matched(namePt, best); if (m.words.length > 1 || m.of < 2) return [];
  const own = telling(best.brand ?? ''); const last = noSize(namePt).split(/[^\p{L}\p{N}'-]+/u).filter((w) => telling(w).length && !own.includes(telling(w)[0])).at(-1);
  const noun = best.title.split(/\s+/).find((w) => telling(w).length && !own.includes(telling(w)[0]));
  return last ? [...new Set([`${best.brand} ${last}`, `${best.brand} ${noun} ${last}`])].map((q) => q.slice(0, 80)) : [];
}
/** The photo named a product: a receipt, an unread photo and goods sold by weight have no card. */
export const lidlAsks = (r: Reading) => r.status === 'ok' && !r.loose && telling(r.namePt).length > 1;

export interface LidlCardDeps { db: DB; mediaDir: string; plus?: (q: string) => Promise<LidlCandidate[]>; limitMs?: number }
const jobs = new Map<string, Promise<void>>();
/** Looks once per snapshot and keeps the cards in its notes. Not connected, too slow or failing: nothing is kept and nothing is said. */
export function findLidlCards(d: LidlCardDeps, file: string): Promise<void> {
  const live = jobs.get(file); if (live) return live;
  const s = loadShot(d.mediaDir, file); if (!s || s.lidl || !d.plus || !lidlAsks(s.reading)) return Promise.resolve();
  const r = s.reading; const hand = r.unit && r.pack ? { unit: r.unit, pack: r.pack } : null; const plus = d.plus;
  const p = (async () => {
    const run = { late: false, cards: null as LidlCandidate[] | null };
    await hold((async () => {
      let got: LidlCandidate[] = []; let all: LidlCandidate[] = [];
      for (const q of lidlQueries(r.namePt)) { if (run.late || got.length) break; all = await plus(q); got = pickLidl(r.namePt, hand, all); }
      run.cards = got;
      for (const q of got.length ? weakQueries(r.namePt, got[0]) : []) { if (run.late) break; all = [...all, ...(await plus(q)).filter((c) => !all.some((x) => x.plusId === c.plusId))]; run.cards = pickLidl(r.namePt, hand, all); }
    })().catch((e) => log('lidl_cards_failed', { err: errCode(e) })), d.limitMs ?? 10_000);
    run.late = true;
    const now = run.cards && loadShot(d.mediaDir, file); if (now) saveNotes(d.mediaDir, file, { ...now, lidl: run.cards! });
  })().finally(() => jobs.delete(file));
  jobs.set(file, p); return p;
}

const isLidl = (store: string) => store.trim().toLowerCase() === 'lidl';
export interface Taken { v: FormValues; /** the values of `v` that came from the card */ net: Partial<FormValues>; /** why the card's price is not in the form */ left: 'typed' | 'photo' | 'pack' | 'shop' | 'none' | null }
/** The form as it stood without the card: what the photo or the stored product says comes back. */
export function withoutNet(from: FormValues, net: Partial<FormValues>, read: Partial<FormValues>, stored?: FormValues): FormValues {
  return Object.fromEntries(FORM_FIELDS.map((k) => [k, net[k] && from[k] === net[k] ? (stored ?? read)[k] ?? '' : from[k]])) as unknown as FormValues;
}
const euros = (cents: number) => (cents / 100).toFixed(2).replace('.', ',');
/** A tapped Lidl card → unit, pack, price and shop, only where she has not typed and no tag was read; a price never lands beside a
 *  pack it is not for. `held` = fields a price tag has just said. */
export function takeCard(from: FormValues, net: Partial<FormValues>, read: Partial<FormValues>, c: LidlCandidate, stored?: FormValues, held: readonly (keyof FormValues)[] = []): Taken {
  const base = withoutNet(from, net, read, stored); const has = (k: keyof FormValues) => !!base[k].trim();
  const photo = (k: keyof FormValues) => has(k) && base[k] === read[k];
  const hers = (k: keyof FormValues) => held.includes(k) || (has(k) && !photo(k) && !(stored && base[k].trim() === stored[k].trim()));
  const keepPrice = hers('price') || photo('price');
  const v = { ...base }; const pk = packFromText(c.pack); const price = c.priceCents ? euros(c.priceCents) : '';
  const same = !!pk && base.unit === pk.unit && packOf(base.pack) === pk.qty;
  // another shop, said by the tag or picked by her: Lidl's price is not that shop's
  const elsewhere = hers('store') && !isLidl(base.store);
  // a listed product keeps its unit (recipes count in it), and its pack when the card brings no price for the other one
  if (pk && !same && !hers('pack') && !hers('unit') && !(keepPrice && has('pack')) && !(stored && (stored.unit !== pk.unit || !price || elsewhere))) { v.unit = pk.unit; v.pack = num(pk.qty, pk.qty % 1 ? 2 : 0); }
  else if (pk && !has('pack') && (base.unit === pk.unit || !has('unit')) && !held.includes('pack')) { v.unit = pk.unit; v.pack = num(pk.qty, pk.qty % 1 ? 2 : 0); }
  const fits = !pk || (v.unit === pk.unit && packOf(v.pack) === pk.qty);
  const left: Taken['left'] = keepPrice ? (price && price !== base.price ? (photo('price') ? 'photo' : 'typed') : null) : !price ? 'none' : elsewhere ? 'shop' : !fits ? 'pack' : null;
  const taken = !keepPrice && !!price && fits && !elsewhere; // also when it equals the stored price: from now on it is Lidl's
  if (taken) v.price = price;
  if (!hers('store') && !(photo('store') && photo('price')) && (!stored || taken)) v.store = 'Lidl';
  return { v, net: Object.fromEntries(FORM_FIELDS.filter((k) => v[k] !== base[k] || (k === 'price' && taken)).map((k) => [k, v[k]])), left };
}
/** The same card again after a price tag: only what still stood in the posted form as the card's. A field she emptied or changed stays
 *  as it is now (`now` = the form with the tag read) until she taps a card herself. */
export function keepCard(posted: FormValues, net: Partial<FormValues>, now: FormValues, t: Taken): Taken {
  const stood = FORM_FIELDS.filter((k) => !!net[k] && posted[k] === net[k]); const v = { ...now }; const kept: Partial<FormValues> = {};
  // a price never comes back beside a pack it is not for; the other fields stay where she left them
  for (const k of stood) { v[k] = t.v[k] || (k === 'price' ? '' : posted[k]); if (v[k] && (t.net[k] === v[k] || v[k] === net[k])) kept[k] = v[k]; }
  return { v, net: kept, left: (t.left === 'pack' && !v.pack.trim()) || (t.left === 'shop' && !stood.includes('price')) ? null : t.left };
}
/** Where a price with its pack may come from. */
export interface Source { kind: 'tag' | 'own' | 'card' | 'photo' | 'before'; /** lower-case spellings of its shop; null = the shop is not known, it fits any */ shops: string[] | null;
  unit: string; pack: string; price: string; /** the line when it returns */ say: string; /** the line when another pack stands in the form */ other: string }
/** `gone` = what the app did with the price before: '1:shop' = emptied it for that shop, a source's name = put that source's price there, '' = nothing */
export interface Settled { v: FormValues; net: Partial<FormValues>; gone: string; /** whose price stands in the form now */ from: Source['kind'] | 'none' | 'hers'; line: string }
/** The one decision which source the price, pack and unit come from. A price the app put into the form (a card's, a price tag's, the product's own, the photo's)
 *  stands only with its own shop and pack; else the first source of the chosen shop takes its place, all three values together. What she
 *  typed, changed or emptied stays, and no price lands beside a pack it is not for. `typed` = she is typing the pack or unit right now. `line` says what happened, for the shop chosen now.
 *  public/app.js has the same function for the page; the test `price_source_table` runs both on every case. */
export function settlePrice(v: FormValues, net: Partial<FormValues>, gone: string, sources: Source[], typed = false): Settled {
  const shop = v.store.trim(); const at = shop.toLowerCase(); const size = ['unit', 'pack'] as const; const amount = (s: string) => Number(s.replace(/\s/g, '').replace(',', '.'));
  const here = (s: Source) => !s.shops || s.shops.includes(at); const same = (k: 'unit' | 'pack', s: Source) => (k === 'unit' ? sameMeasure(v.unit, s.unit) : amount(v.pack) === amount(s.pack)); const fit = (s: Source) => !s.pack || size.every((k) => same(k, s));
  const put = v.price.trim() ? sources.find((s) => s.kind === gone && s.price === v.price) : undefined;
  const now = net.price && v.price === net.price ? 'card' : put ? put.kind : gone.startsWith('1') && !v.price.trim() ? 'none' : 'hers';
  const head = shop ? `Обрано магазин ${shop}, ` : 'Магазин не обрано, ';
  if (now === 'hers') return { v, net, gone: '', from: 'hers', line: '' };
  const stands = now === 'card' ? at === 'lidl' : !!put && here(put); const cur = now === 'card' ? sources.find((s) => s.kind === 'card') : put;
  if (stands && (!cur || !v.pack.trim() || fit(cur))) return { v, net, gone: now === 'card' ? '' : gone, from: now, line: now === 'card' ? 'Ціна з Lidl.' : now === 'tag' ? 'Ціна з цінника.' : head + cur!.say };
  // the same shop: only the pack or unit can have changed, and that was her; a price she has seen empty here stays so until she types a fitting pack
  const still = gone === `1:${at}` && now === 'none'; const hold = typed || still || stands;
  const can = [...sources.filter((s) => s.price && s.shops?.includes(at)), ...sources.filter((s) => s.price && !s.shops)];
  const to = (hold ? can.find(fit) ?? (stands ? cur : undefined) : undefined) ?? can[0] ?? sources.find((s) => s.kind === 'own' && here(s));
  const free = (k: 'unit' | 'pack') => !hold && (v[k] === net[k] || sources.some((s) => s.kind !== 'card' && s[k] === v[k])); // it came from the card, or the product or the photo says it
  const fits = !!to && (fit(to) || size.every((k) => same(k, to) || free(k)));
  const next = { ...v }; const { price: _left, ...rest } = net; const kept: Partial<FormValues> = rest;
  if (to && fits && !fit(to)) for (const k of size) { next[k] = to[k]; if (to.kind === 'card') kept[k] = to[k]; else delete kept[k]; }
  next.price = to && fits && (typed || !still) ? to.price : ''; if (to?.kind === 'card' && next.price) kept.price = to.price;
  const from = next.price ? to!.kind : 'none';
  const line = from === 'card' ? 'Ціна з Lidl.' : head + (from !== 'none' ? to!.say : to?.price && !fits ? to.other : at === 'lidl' ? 'ціну ще не вписано.' : now === 'card' || now === 'none' ? 'тому ціну з Lidl прибрано.' : 'тому попередню ціну прибрано.');
  return { v: next, net: kept, gone: from === 'none' ? `1:${at}` : from === 'card' ? '' : from, from, line };
}
/** Whose price stands in the form once the card's was taken out of it (`back` = who gave the price that came back, none = the field is empty now). */
export const putBack = (posted: FormValues, net: Partial<FormValues>, price: string, back: string, gone: string): string => net.price && posted.price === net.price ? (price.trim() ? back : '1') : gone;
/** Empty, and the app did not empty it: she did, so no known price comes back by itself. */
export const sheEmptied = (posted: FormValues, gone: string): boolean => !posted.price.trim() && !gone.startsWith('1');
/** May the saved product be linked to this Lidl product (its price is refreshed from there)? */
export function sameAsCard(p: { store: string; unit: string | undefined; pack: number }, c: LidlCandidate): boolean {
  const pk = packFromText(c.pack); return p.store === 'Lidl' && (!pk || (pk.unit === p.unit && pk.qty === p.pack));
}
