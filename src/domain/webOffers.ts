// The photographed product in online shops (owner 2026-12-16: «найти товар в интернете и взять оттуда все его реквизиты»).
// The search runs on the server, once per snapshot: its result is kept in the snapshot's notes (photoProduct.ts) and leaves with
// them, so a reload or a locked phone neither loses it nor pays again. What goes into the form is worked out here from the values
// that stand in it at that moment: typed values and a photographed price always stay, an unknown size is never guessed.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { DB } from '../db/index.ts';
import type { AiClient, WebOffersT } from '../ai/client.ts';
import { clean, cents, key, knownStore, packSize, packOf, loadShot, saveNotes, shotBytes, waitingDir, FORM_FIELDS, SHOT, type FormValues, type Reading, type Shot, type Unit } from './photoProduct.ts';
import { preparePhoto } from './productPhotos.ts';
import { isSearchPage, productPhoto, type Resolve } from '../integrations/webShop.ts';
import { stripMetadata } from '../lib/imageMeta.ts';
import { num } from '../lib/money.ts';
import { log, errCode } from '../lib/log.ts';

export interface WebOffer { unit: Unit; pack: number; priceCents: number | null; store: string; url: string }
export interface WebFound {
  state: 'running' | 'found' | 'none' | 'failed';
  /** which search this is: «Шукати ще раз» repeats only the one it was pressed on */
  tries: number;
  name: string; namePt: string; offers: WebOffer[];
  /** the size the search saw printed on the pack */
  size: { unit: Unit; pack: number } | null;
  /** pages that show the product, for its picture */
  pages: string[];
  /** downloaded pictures by offer position (-1 = the product in general); null = none could be had */
  pics: Record<string, string | null>;
}
const NOTHING = { name: '', namePt: '', offers: [], size: null, pages: [], pics: {} };
export const MAX_ROWS = 6;
const BIG = /continente|auchan|pingo doce|lidl|mercadona|intermarch|el corte ingl|aldi/i;

/** Plain words: citations and links the search puts into its texts are cut out. */
const plain = (s: string, n: number) => clean(s.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\(?\bhttps?:\/\/[^\s)]+\)?/gi, ' '), n);
/** «Розпушувач Royal 113 г» → «Розпушувач Royal»: the size has its own field. */
const noSize = (s: string) => s.replace(/[\s,(–-]*(?:\d+\s*[xх×]\s*)?\d+(?:[.,]\d+)?\s*(?:г|гр|кг|мл|л|шт|g|gr|kg|ml|cl|l|un)\.?\)?(?![\p{L}\p{N}])/giu, '').trim();
/** A shop page she can open: https, a real host name, no tracking tail. */
export function pageUrl(raw: string): string {
  let u: URL; try { u = new URL(raw.trim()); } catch { return ''; }
  if (u.protocol !== 'https:' || u.username || u.password || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname) || raw.length > 2000) return '';
  for (const k of [...u.searchParams.keys()]) if (/^utm_/i.test(k)) u.searchParams.delete(k);
  return u.toString();
}

/** The search's answer → checked offers, in the order they are shown. */
export function offersFrom(db: DB, a: WebOffersT, tries = 1): WebFound {
  if (!a.found) return { ...NOTHING, state: 'none', tries };
  const one = (o: WebOffersT['offers'][number] | undefined): WebOffer | null => {
    const pack = o ? packSize(o.packQty) : null; const url = o ? pageUrl(o.productUrl) : '';
    return o && pack && url ? { unit: o.unit, pack, priceCents: cents(o.priceEur), store: knownStore(db, plain(o.store, 40)) || new URL(url).hostname.replace(/^www\./, '').slice(0, 40), url } : null;
  };
  const all = a.offers.slice(0, 30).map(one).filter((o) => o !== null);
  const same = (x: WebOffer, y: WebOffer) => x.unit === y.unit && x.pack === y.pack && key(x.store) === key(y.store);
  // twice the same row: the one with a price stays; two different prices both stay, because nothing says which is right
  const offers = all.filter((o, i) => !all.some((p, j) => j !== i && same(o, p) && (o.priceCents === null ? p.priceCents !== null || j < i : p.priceCents === o.priceCents && j < i))).sort(byRow);
  const hand = one(a.offers[a.likely ?? -1]);
  const name = noSize(plain(a.nameUk, 120)); const namePt = noSize(plain(a.namePt, 120));
  if (!offers.length && !name && !namePt) return { ...NOTHING, state: 'none', tries };
  return { state: 'found', tries, name, namePt, offers, size: hand && { unit: hand.unit, pack: hand.pack }, pages: [...new Set(a.photoPages.slice(0, 10).map(pageUrl).filter(Boolean))].slice(0, 3), pics: {} };
}
const UNITS = ['g', 'ml', 'pcs'];
const small = (o: WebOffer) => (BIG.test(o.store) ? 0 : 1);
const price = (o: WebOffer) => o.priceCents ?? Infinity;
const byShop = (a: WebOffer, b: WebOffer) => small(a) - small(b) || (price(a) === price(b) ? 0 : price(a) - price(b));
/** By size, big supermarkets before small shops, then by price. */
const byRow = (a: WebOffer, b: WebOffer) => UNITS.indexOf(a.unit) - UNITS.indexOf(b.unit) || a.pack - b.pack || byShop(a, b);
const sizeOf = (o: WebOffer) => `${o.pack} ${o.unit}`;
/** At most six of the offers at these positions: every size keeps its best row first, then the best of the rest. */
function rowsOf(offers: WebOffer[], at: number[]): number[] {
  const best = [...at].sort((a, b) => Number(offers[a].priceCents === null) - Number(offers[b].priceCents === null) || byShop(offers[a], offers[b]) || a - b);
  const firsts = best.filter((x, i) => best.findIndex((y) => sizeOf(offers[y]) === sizeOf(offers[x])) === i);
  return [...firsts, ...best.filter((x) => !firsts.includes(x))].slice(0, MAX_ROWS).sort((a, b) => a - b);
}

export interface WebFill {
  v: FormValues;
  /** the values of `v` that came from the internet */
  net: Partial<FormValues>;
  /** found values she deleted: they stay away until she taps a row */
  gone: Partial<FormValues>;
  /** the offer in the form, by position; null = not settled, she taps one of `rows` */
  choice: number | null;
  /** the same, but null while the shop of that offer was left out: the row is then not ticked */
  mark: number | null;
  rows: number[];
  /** the offer had another price, but the one in the form stays: her own or the photographed one */
  kept: 'typed' | 'photo' | null;
  /** offers exist, but none of the known size */
  otherSizes: boolean;
  /** whose picture to offer: an offer's position, -1 = the product in general, null = none yet */
  pic: number | null;
}
export const offerValues = (o: WebOffer) => ({ unit: o.unit as string, pack: num(o.pack, o.pack % 1 ? 2 : 0), price: o.priceCents === null ? '' : (o.priceCents / 100).toFixed(2).replace('.', ','), store: o.store });

/** The form as it stood without the internet. Size and price were empty before it filled them; a name or shop read on the photo, or a stored value, comes back. */
export function withoutNet(from: FormValues, net: Partial<FormValues>, read: Partial<FormValues>, stored?: FormValues): FormValues {
  const was = (k: keyof FormValues) => stored ? stored[k] : k === 'name' || k === 'store' ? read[k] ?? '' : '';
  return Object.fromEntries(FORM_FIELDS.map((k) => [k, net[k] && from[k] === net[k] ? was(k) : from[k]])) as unknown as FormValues;
}
/** The photo of a listed product shows its price (owner 2026-12-16: the shop's photo is offered there too, the price stays). */
export const photoOnly = (r: Reading | undefined, stored: FormValues | undefined) => !!stored && !!r && r.priceCents !== null;
/** The found product into the form as it stands. `from` = the form's values, `net` = which of them the internet filled before,
 *  `want` = the ticked row, `pick` = she has tapped it just now, `stored` = the product's saved values when it is in the list already. */
export function webFill(from: FormValues, net: Partial<FormValues>, s: Pick<Shot, 'read'> & Partial<Pick<Shot, 'reading'>>, web: WebFound, want: number | null, stored?: FormValues, pick = false): WebFill {
  // what stands there without the internet: typed, photographed or stored
  const base = withoutNet(from, net, s.read, stored);
  const photographed = (k: keyof FormValues) => !!base[k].trim() && base[k] === s.read[k];
  const untouched = (k: keyof FormValues) => !base[k].trim() || (!!stored && base[k].trim() === stored[k].trim() && !(k === 'price' && photographed(k)));
  const deleted = FORM_FIELDS.filter((k) => !pick && !from[k].trim() && !!(net[k] || s.read[k] || stored?.[k]));
  const gone = Object.fromEntries(deleted.filter((k) => net[k]).map((k) => [k, net[k]]));
  const size = packOf(base.pack);
  const fits = web.offers.map((_o, i) => i).filter((i) => (!base.unit || web.offers[i].unit === base.unit) && (size === null || web.offers[i].pack === size));
  const hand = !base.pack.trim() && web.size && fits.some((i) => web.offers[i].unit === web.size!.unit && web.offers[i].pack === web.size!.pack) ? web.size : null;
  let left = hand ? fits.filter((i) => web.offers[i].unit === hand.unit && web.offers[i].pack === hand.pack) : fits;
  const inShop = base.store.trim() ? left.filter((i) => key(web.offers[i].store) === key(base.store)) : [];
  // a shop that was typed or photographed: another shop's offer is never taken by itself
  if (inShop.length || (base.store.trim() && !untouched('store'))) left = inShop;
  // a listed product whose price is in the photo: that price is the answer, the search only brings the shop's photo
  if (photoOnly(s.reading, stored)) return { v: { ...from }, net: {}, gone: {}, choice: null, mark: null, rows: [], kept: null, otherSizes: false, pic: inShop[0] ?? fits[0] ?? (web.pages.length ? -1 : null) };
  const rows = rowsOf(web.offers, fits);
  const tapped = want !== null && rows.includes(want);
  const choice = tapped ? want : (size !== null || hand) && left.length === 1 ? left[0] : null;

  const v = { ...base }; let mark = choice; let kept: WebFill['kept'] = null;
  if (choice !== null) {
    const o = web.offers[choice]; const ov = offerValues(o);
    if (!base.unit) v.unit = ov.unit;
    if (!base.pack.trim()) v.pack = ov.pack;
    const takesPrice = !!ov.price && untouched('price');
    if (takesPrice) v.price = ov.price;
    else if (ov.price && ov.price !== base.price) kept = photographed('price') ? 'photo' : 'typed';
    // the shop goes with its price: beside a photographed or typed price only her own tap names the shop
    if (stored ? takesPrice && untouched('store') : untouched('store') ? tapped || untouched('price') : tapped && photographed('store') && untouched('price')) v.store = ov.store;
    else if (!tapped && untouched('store') && !stored) mark = null;
  } else if (hand) { if (!base.unit) v.unit = hand.unit; v.pack = offerValues({ ...web.offers[0], ...hand }).pack; }
  else if (size !== null && !base.unit && fits.length && fits.every((i) => web.offers[i].unit === web.offers[fits[0]].unit)) v.unit = web.offers[fits[0]].unit;
  if (!stored && web.name && (untouched('name') || photographed('name'))) v.name = web.name;
  for (const k of deleted) v[k] = '';

  const open = stored ? untouched('price') : !base.unit || !base.pack.trim() || untouched('price') || untouched('store');
  const list = open && (rows.length > 1 || (rows.length === 1 && choice === null)) ? rows : [];
  return { v, net: Object.fromEntries(FORM_FIELDS.filter((k) => v[k] !== base[k]).map((k) => [k, v[k]])), gone, choice, mark, rows: list, kept, otherSizes: !fits.length && web.offers.length > 0,
    pic: choice ?? (list.length ? null : fits[0] ?? (web.pages.length ? -1 : null)) };
}

// ---------- the search, once per snapshot
/** The photo named a product: a receipt, an unread photo and goods sold by weight are not searched for. */
export const searchable = (r: Reading) => r.status === 'ok' && !r.loose && !!(r.name || r.namePt);
export interface SearchDeps { db: DB; ai: AiClient; mediaDir: string; web?: { fetchFn?: typeof fetch; resolve?: Resolve }; limitMs?: number }
const jobs = new Map<string, Promise<void>>();
const TURN: Record<number, 90 | 180 | 270> = { 3: 180, 4: 180, 5: 90, 6: 90, 7: 270, 8: 270 };
const put = (mediaDir: string, file: string, change: (w: WebFound | undefined) => WebFound) => { const s = loadShot(mediaDir, file); if (s) saveNotes(mediaDir, file, { ...s, web: change(s.web) }); };
const job = (id: string, run: () => Promise<void>) => {
  const p = run().catch((e) => log('web_offers_lost', { err: errCode(e) })).finally(() => jobs.delete(id));
  jobs.set(id, p); return p;
};
/** What is known now. A search that a restart cut off counts as failed: only «Шукати ще раз» pays for another. */
export function foundFor(mediaDir: string, file: string | undefined): WebFound | undefined {
  const w = file ? loadShot(mediaDir, file)?.web : undefined;
  return w?.state === 'running' && !jobs.has(file!) ? { ...w, state: 'failed' } : w;
}
/** Starts the search unless there is one already; `again` = the number of the search to repeat. Resolves when it is over. */
export function searchOffers(d: SearchDeps, file: string, again: number | null = null): Promise<void> {
  const live = jobs.get(file); if (live) return live;
  const s = loadShot(d.mediaDir, file); const was = foundFor(d.mediaDir, file);
  if (!s || (was && !(was.tries === again && (was.state === 'failed' || was.state === 'none')))) return Promise.resolve();
  const bytes = shotBytes(d.mediaDir, file); if (!bytes) return Promise.resolve();
  const tries = (was?.tries ?? 0) + 1; const r = s.reading;
  const running: WebFound = { ...NOTHING, state: 'running', tries };
  put(d.mediaDir, file, () => running);
  return job(file, async () => {
    const ctl = new AbortController(); let timer: NodeJS.Timeout | undefined; let got: WebFound = { ...running, state: 'failed' };
    const limit = new Promise<never>((_ok, no) => { timer = setTimeout(() => { ctl.abort(); no(new Error('web_time_limit')); }, d.limitMs ?? 90_000); });
    try {
      const ext = path.extname(file).slice(1);
      const read = JSON.stringify({ name: r.name, namePt: r.namePt, size: r.pack && r.unit ? `${r.pack} ${r.unit}` : 'not visible', shop: r.store || 'not visible' });
      got = offersFrom(d.db, await Promise.race([limit, d.ai.webOffers(bytes, ext === 'jpg' ? 'image/jpeg' : `image/${ext}`, { read, turn: TURN[stripMetadata(bytes).orientation] ?? 0, signal: ctl.signal })]), tries);
    } catch (e) { log('web_offers_failed', { err: errCode(e) }); }
    finally { clearTimeout(timer); }
    put(d.mediaDir, file, () => got);
  });
}
/** The shop's picture for an offer, downloaded once; only pages the search returned are asked for. */
export function offerPicture(d: SearchDeps, file: string, at: number): Promise<void> {
  const id = `${file}:${at}`; const live = jobs.get(id); if (live) return live;
  const w = foundFor(d.mediaDir, file);
  if (w?.state !== 'found' || String(at) in w.pics || !(at === -1 ? w.pages.length : w.offers[at])) return Promise.resolve();
  return job(id, async () => {
    const got = await productPhoto(w.offers[at]?.url ?? '', '', { ...(d.web ?? {}), more: w.pages, allow: (u, image) => !isSearchPage(u, image) });
    // through the same gate as her own photos; a broken picture is no picture
    const img = got && await preparePhoto(got.bytes).catch(() => null);
    if (!loadShot(d.mediaDir, file)) return; // saved or cleaned up meanwhile
    const name = img && `web-${randomUUID()}.${img.ext}`;
    if (img) fs.writeFileSync(path.join(waitingDir(d.mediaDir), name!), img.bytes, { mode: 0o600 });
    put(d.mediaDir, file, (x) => ({ ...(x ?? w), pics: { ...(x ?? w).pics, [at]: name } }));
  });
}
/** A position posted by the browser: a whole number, -1 or more; else null. */
export const position = (s: string | undefined) => (/^(-1|\d{1,2})$/.test(s ?? '') ? Number(s) : null);
/** The shop's picture she took instead of her own, by position; null when there is no such picture. */
export function takenPicture(mediaDir: string, file: string | undefined, at: string | undefined): { at: number; name: string } | null {
  const i = position(at); const name = i === null || !file || !SHOT.test(file) ? null : foundFor(mediaDir, file)?.pics[i];
  return name && fs.existsSync(path.join(waitingDir(mediaDir), name)) ? { at: i!, name } : null;
}
/** At most ms: the job goes on by itself after that. */
export async function hold(p: Promise<void>, ms: number): Promise<void> {
  let t: NodeJS.Timeout | undefined;
  await Promise.race([p, new Promise<void>((ok) => { t = setTimeout(ok, ms); })]); clearTimeout(t);
}
