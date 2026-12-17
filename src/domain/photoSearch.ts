// «Знайти фото в інтернеті» (owner 2026-12-16): an ordinary picture search on her tap, and the found picture instead of a poor snapshot.
// What was found waits with the snapshot (its notes, photoProduct.ts) or, for a listed product without one, for a day in
// media/lidl-cache/find-<id>.json: a reload, a return or the same words again spend no search. Cards are named by their place in a
// search («2.5» = the sixth card of the second search), never by an address; a taken picture is downloaded once, by the server.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { DB } from '../db/index.ts';
import { kvGet, kvSet } from './kv.ts';
import { clean, loadShot, saveNotes, waitingDir, SHOT, WAITING, type Reading } from './photoProduct.ts';
import { preparePhoto, MAX_OWN_BYTES } from './productPhotos.ts';
import { ptNameFor } from './receipts.ts';
import type { Product } from './catalog.ts';
import type { AiClient } from '../ai/client.ts';
import { ptTerm } from './lidlSearch.ts';
import { ImageSearchError, MIN_SIDE, type FoundImage, type ImageSearch, type ImageSearchFailure } from '../integrations/imageSearch.ts';
import { safeGet, type Resolve } from '../integrations/webShop.ts';
import type { LidlSite } from '../integrations/lidlSite.ts';
import { imageSize } from '../lib/imageMeta.ts';
import { log, errCode } from '../lib/log.ts';

export interface Found {
  state: 'running' | 'found' | 'none' | 'failed'; why?: ImageSearchFailure;
  /** the number of the search: a card of an earlier one cannot be taken by mistake */
  tries: number; q: string; at: number; items: FoundImage[];
}
export interface Kept { found?: Found; /** downloaded pictures by card; null = this card has no usable picture */ pics: Record<string, string | null> }

export const KEPT_MS = 24 * 3600_000;
export const QUERY_MAX = 150;
/** Whose photo is looked for: a waiting snapshot's file name, or «p<id>» for a listed product. */
export const productHolder = (id: number) => `p${id}`;
const productOf = (of: string) => Number(/^p(\d{1,9})$/.exec(of)?.[1] ?? 0);
const file = (mediaDir: string, of: string) => path.join(waitingDir(mediaDir), `find-${productOf(of)}.json`);

/** What is kept for this photo; undefined = the snapshot itself is gone. */
function load(mediaDir: string, of: string): Kept | undefined {
  if (SHOT.test(of)) { const s = loadShot(mediaDir, of); return s ? s.photos ?? { pics: {} } : undefined; }
  try { return JSON.parse(fs.readFileSync(file(mediaDir, of), 'utf8')) as Kept; } catch { return { pics: {} }; }
}
function change(mediaDir: string, of: string, f: (k: Kept) => Kept): void {
  if (SHOT.test(of)) { const s = loadShot(mediaDir, of); if (s) saveNotes(mediaDir, of, { ...s, photos: f(s.photos ?? { pics: {} }) }); return; }
  fs.mkdirSync(waitingDir(mediaDir), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file(mediaDir, of), JSON.stringify(f(load(mediaDir, of)!)), { mode: 0o600 });
}
/** A listed product's kept search and its unused pictures go (a snapshot's go with the snapshot: dropShot). */
export function dropKept(mediaDir: string, of: string): void {
  if (!productOf(of)) return;
  for (const f of Object.values(load(mediaDir, of)!.pics)) if (f && WAITING.test(f)) fs.rmSync(path.join(waitingDir(mediaDir), f), { force: true });
  fs.rmSync(file(mediaDir, of), { force: true });
}

/** The words of the first search; she can correct them on the page. */
export const queryFor = (name: string) => { const n = clean(name, QUERY_MAX - 9); return n ? `${n} Portugal` : ''; };
export const shotQuery = (r: Reading, typed: string) => queryFor(r.namePt || r.name || typed);
/** A listed product is found as it stands in a shop, not as a berry on its bush (owner 2026-12-17): its name from a receipt or Lidl, else
 *  the Portuguese word of the Lidl search (the same kept translation), with the shop words. */
export async function productQuery(db: DB, ai: AiClient, p: Product, now: number, limitMs = 6000): Promise<string> {
  const seen = ptNameFor(db, p.id, p.store); if (seen) return queryFor(seen);
  // a slow translation never holds the search back: it goes on by itself and is kept for the next one
  let pt = ''; await hold(ptTerm(db, ai, p.name, now).then((w) => { pt = w; }).catch((e) => log('photo_words_failed', { err: errCode(e) })), limitMs);
  const n = clean(pt || p.name, QUERY_MAX - 22); return n ? `${n} supermercado Portugal` : '';
}

export interface PhotoSearchDeps { db: DB; mediaDir: string; now: () => number; images: ImageSearch | null; web?: { fetchFn?: typeof fetch; resolve?: Resolve }; lidl: LidlSite; limitMs?: number }
const jobs = new Map<string, Promise<void>>();
/** `mine` = the job still counts: its product was not deleted meanwhile (forgetProduct). */
const job = (id: string, run: (mine: () => boolean) => Promise<void>) => {
  const p: Promise<void> = run(() => jobs.get(id) === p).catch((e) => log('photo_search_lost', { err: errCode(e) })).finally(() => { if (jobs.get(id) === p) jobs.delete(id); });
  jobs.set(id, p); return p;
};
/** A deleted product: its kept search goes, and one still running writes nothing. The database gives the same id to the next product. */
export function forgetProduct(mediaDir: string, id: number): void {
  const of = productHolder(id); for (const k of [...jobs.keys()]) if (k === of || k.startsWith(`${of}:`)) jobs.delete(k);
  dropKept(mediaDir, of);
}
/** A search older than the product was for a deleted one that had this id. */
const bornAt = (db: DB, id: number) => (db.prepare('SELECT created_at FROM products WHERE id = ?').get(id) as { created_at: number } | undefined)?.created_at ?? Infinity;
/** What she can see now. A search that a restart cut off counts as failed; a listed product's result lives for a day. */
export function foundFor(d: Pick<PhotoSearchDeps, 'db' | 'mediaDir' | 'now'>, of: string): Found | undefined {
  const f = load(d.mediaDir, of)?.found; const id = productOf(of);
  if (!f || (id && (d.now() - f.at >= KEPT_MS || f.at < bornAt(d.db, id)))) return undefined;
  return f.state === 'running' && !jobs.has(of) ? { ...f, state: 'failed', why: 'failed' } : f;
}
/** Is a search going on now? Resolves when it is over. */
export const searching = (of: string): Promise<void> => jobs.get(of) ?? Promise.resolve();

/** The last word of the service, for «Підключення». */
export interface SearchState { status: 'ok' | 'key' | 'quota'; at: number }
export const searchState = (db: DB) => kvGet<SearchState | null>(db, 'photo_search', null);
export const noteSearchState = (db: DB, status: SearchState['status'], now: number) => kvSet(db, 'photo_search', { status, at: now } satisfies SearchState, now);

/** One tap = one request: a second tap joins the running search, and the same words again give the kept answer. */
export function searchPhotos(d: PhotoSearchDeps & { images: ImageSearch }, of: string, words: string): Promise<void> {
  const live = jobs.get(of); if (live) return live;
  const kept = load(d.mediaDir, of); const q = clean(words, QUERY_MAX); if (!kept || !q) return Promise.resolve();
  const was = foundFor(d, of); if (was?.q === q && was.state !== 'failed') return Promise.resolve();
  const run: Found = { state: 'running', tries: (kept.found?.tries ?? 0) + 1, q, at: d.now(), items: [] };
  change(d.mediaDir, of, (k) => ({ ...k, found: run }));
  return job(of, async (mine) => {
    let got: Found;
    try {
      const items = (await d.images.search(q, AbortSignal.timeout(d.limitMs ?? 30_000))).map((x) => ({ ...x, site: clean(x.site, 40), title: clean(x.title, 120) }));
      got = { ...run, state: items.length ? 'found' : 'none', items }; noteSearchState(d.db, 'ok', d.now());
    } catch (e) {
      const why = e instanceof ImageSearchError ? e.why : 'failed'; got = { ...run, state: 'failed', why };
      log('photo_search_failed', { code: why }); if (why === 'key' || why === 'quota') noteSearchState(d.db, why, d.now());
    }
    if (mine()) change(d.mediaDir, of, (k) => ({ ...k, found: got }));
  });
}

/** The card she tapped: «2.5» of the pictures found, «l0» of the Lidl cards. */
export type Card = { key: string; image?: FoundImage; lidl?: string };
export function cardAt(d: Pick<PhotoSearchDeps, 'db' | 'mediaDir' | 'now'>, of: string, key: string): Card | null {
  const l = /^l([0-3])$/.exec(key); if (l) { const c = SHOT.test(of) ? loadShot(d.mediaDir, of)?.lidl?.[Number(l[1])] : undefined; return c ? { key, lidl: c.image } : null; }
  const m = /^(\d{1,4})\.(\d{1,2})$/.exec(key); const f = m && foundFor(d, of); const image = f && f.state === 'found' && f.tries === Number(m[1]) ? f.items[Number(m[2])] : undefined;
  return image ? { key, image } : null;
}
/** Downloads the picture of a card, once. The file's name, or null when it has no usable picture. */
export async function takePicture(d: PhotoSearchDeps, of: string, card: Card): Promise<string | null> {
  const id = `${of}:${card.key}`;
  const known = () => load(d.mediaDir, of)?.pics[card.key];
  await (jobs.get(id) ?? (known() !== undefined ? null : job(id, async (mine) => {
    let name: string | null = null;
    try {
      const bytes = card.lidl ? (await d.lidl.image(card.lidl, { lidlPlus: true })).bytes
        : (await safeGet(card.image!.full, 'image/webp,image/png,image/jpeg;q=0.9', MAX_OWN_BYTES, d.web)).bytes;
      const img = await preparePhoto(bytes); const size = imageSize(img.bytes);
      if (!card.lidl && (!size || Math.max(size.w, size.h) < MIN_SIDE)) throw new Error('tiny');
      if (!mine() || !load(d.mediaDir, of)) return; // saved or cleaned up meanwhile
      name = `web-${randomUUID()}.${img.ext}`; fs.mkdirSync(waitingDir(d.mediaDir), { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(waitingDir(d.mediaDir), name), img.bytes, { mode: 0o600 });
    } catch (e) { log('photo_take_failed', { err: errCode(e) }); if (card.lidl) return; /* Lidl's hiccup: the next tap tries again */ }
    if (mine()) change(d.mediaDir, of, (k) => ({ ...k, pics: { ...k.pics, [card.key]: name } }));
  })));
  return known() ?? null;
}
/** Cards whose picture turned out to be unusable. */
export const unusable = (mediaDir: string, of: string) => Object.entries(load(mediaDir, of)?.pics ?? {}).filter(([, v]) => v === null).map(([k]) => k);
/** The picture that stands in the form (field `photo_pick`): only one downloaded for this very photo. */
export function takenPicture(mediaDir: string, of: string, name: string | undefined): { key: string; path: string; name: string } | null {
  if (!name || !WAITING.test(name)) return null;
  const hit = Object.entries(load(mediaDir, of)?.pics ?? {}).find(([, v]) => v === name); const p = path.join(waitingDir(mediaDir), name);
  return hit && fs.existsSync(p) ? { key: hit[0], path: p, name } : null;
}
/** At most ms: the job goes on by itself after that. */
export async function hold(p: Promise<unknown>, ms: number): Promise<void> {
  let t: NodeJS.Timeout | undefined;
  await Promise.race([p, new Promise<void>((ok) => { t = setTimeout(ok, ms); })]); clearTimeout(t);
}
