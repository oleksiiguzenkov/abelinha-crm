// Product photos (spec §2): lidl.pt match → local file under media/products, owner's own photo always wins, «Без фото» sticks.
// States: none → lidl (match) → own (upload) / off («Без фото») → back to search only by «Знайти фото».
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { DB } from '../db/index.ts';
import { DomainError, getProduct, deleteProduct, type Product } from './catalog.ts';
import { ptNameFor } from './receipts.ts';
import { forgetProduct } from './photoSearch.ts';
import { kvGet, kvSet, secretGet } from './kv.ts';
import { lidlConfig, normalizeStoreId } from './lidlSend.ts';
import { packFromText, sameMeasure, detailPrice, LidlShoppingError, type LidlShoppingApi } from '../integrations/lidlShopping.ts';
import { localDate } from '../lib/time.ts';
import { LidlSite, LidlSiteError, rankCandidates, searchQuery, sniffImage, type LidlCandidate } from '../integrations/lidlSite.ts';
import { log } from '../lib/log.ts';
import { isHeic, heicToJpeg } from '../lib/heic.ts';
import { smallPath } from '../lib/smallPhoto.ts';
import { stripMetadata } from '../lib/imageMeta.ts';

export const NEGATIVE_CACHE_MS = 7 * 86400_000;
export const PAUSE_MS = 6 * 3600_000;
export const PER_PASS = 3;
export const MAX_OWN_BYTES = 8 * 1024 * 1024;
const PREFIX = '/media/products/';

/** `plus`: the Lidl Plus catalog search (only when Lidl Plus is connected); its matches come first, lidl.pt is the fallback. */
export interface PhotoDeps { db: DB; lidl: LidlSite; mediaDir: string; now: () => number; plus?: (q: string) => Promise<LidlCandidate[]>; plusPrice?: PlusPrice }
/** One Lidl Plus product's price and pack text by its id; null when Lidl has no such product. */
export type PlusPrice = (plusId: string) => Promise<{ priceCents: number | null; pack: string | null } | null>;

/** The Lidl Plus product detail for prices, or undefined while Lidl Plus is not connected. */
export function plusPricer(db: DB, api: LidlShoppingApi, key: Buffer, now: () => number): PlusPrice | undefined {
  if (!secretGet(db, key, 'lidl_refresh_token')) return undefined;
  return async (id) => {
    const store = lidlConfig(db).storeId ?? normalizeStoreId(await api.favoriteStore());
    if (!store) throw new Error('lidlplus_no_store');
    return detailPrice(await api.catalogProduct(store, id, localDate(now())));
  };
}

/** A product without a price takes the Lidl price and pack (owner 2026-12-14: «Где цены?»). Only when the pack is readable in the
 *  product's own unit (millilitres count as grams); a price already there (receipt, typed) is never replaced, and another shop's product never gets it. True when the price was set. */
export function fillPlusPrice(db: DB, id: number, priceCents: number | null | undefined, packText: string | null | undefined, now: number): boolean {
  const p = getProduct(db, id);
  const pk = packFromText(packText);
  if (!p || p.store !== 'Lidl' || p.price_cents !== null || !priceCents || !pk || !sameMeasure(pk.unit, p.base_unit)) return false;
  const day = localDate(now);
  return db.transaction(() => {
    const r = db.prepare('UPDATE products SET price_cents = ?, pack_qty = ?, price_date = ? WHERE id = ? AND price_cents IS NULL').run(priceCents, pk.qty, day, id);
    if (!r.changes) return false;
    db.prepare('INSERT INTO price_history(product_id, price_cents, pack_qty, store, purchased_at, created_at) VALUES (?,?,?,?,?,?)').run(id, priceCents, pk.qty, `${p.store} · Lidl Plus`, day, now);
    return true;
  })();
}

/** The Lidl Plus catalog search for photos, or undefined while Lidl Plus is not connected. Store: the chosen one, else «O meu Lidl». */
export function plusSearcher(db: DB, api: LidlShoppingApi, key: Buffer, now: () => number): PhotoDeps['plus'] {
  if (!secretGet(db, key, 'lidl_refresh_token')) return undefined;
  return async (q) => {
    const store = lidlConfig(db).storeId ?? normalizeStoreId(await api.favoriteStore());
    // no store yet: an error (the pass pauses Lidl Plus), never «nothing found» — the one-time check is not used up (review F2)
    if (!store) throw new Error('lidlplus_no_store');
    return api.catalogSearch(store, q, localDate(now()));
  };
}
export interface SiteStatus { status: 'ok' | 'error'; at: number; reason?: string; pausedUntil?: number }
export type FindResult = 'found' | 'none' | 'error';

export function siteStatus(db: DB): SiteStatus | null { return kvGet<SiteStatus | null>(db, 'lidl_site', null); }
export function candidatesOf(p: Product): LidlCandidate[] {
  try { return (JSON.parse(p.lidl_candidates || '[]') as LidlCandidate[]).slice(0, 6); } catch { return []; }
}
/** Only a downloaded file is ever shown: an external URL waits for the worker (no hotlinking). */
export function localPhoto(url: string | null | undefined): string | null { return url && url.startsWith(PREFIX) ? url : null; }

function mustProduct(db: DB, id: number): Product {
  const p = getProduct(db, id);
  if (!p) throw new DomainError('not_found', 'Продукт не знайдено', 404);
  return p;
}
export function removePhotoFile(mediaDir: string, url: string | null | undefined): void {
  if (!url || !url.startsWith(PREFIX)) return;
  const name = path.basename(url);
  try { fs.rmSync(path.join(mediaDir, 'products', name), { force: true }); fs.rmSync(smallPath(mediaDir, name), { force: true }); } catch { /* already gone */ }
}
function writePhoto(mediaDir: string, productId: number, bytes: Buffer, ext: string): string {
  const dir = path.join(mediaDir, 'products');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const name = `${productId}-${createHash('sha256').update(bytes).digest('hex').slice(0, 12)}-${randomUUID().slice(0, 8)}.${ext}`;
  fs.writeFileSync(path.join(dir, name), bytes, { mode: 0o600 });
  return PREFIX + name;
}

/** The search words for a product: its Lidl receipt name, else any receipt name, else its own name. */
export function queryFor(db: DB, p: Product): string {
  return searchQuery(ptNameFor(db, p.id, 'Lidl') ?? p.name);
}
export function isLidlProduct(db: DB, p: Product): boolean {
  if (p.store.toLowerCase() === 'lidl') return true;
  return !!db.prepare("SELECT 1 FROM product_names WHERE product_id = ? AND store = 'Lidl' COLLATE NOCASE LIMIT 1").get(p.id);
}

function siteFailed(d: PhotoDeps, e: LidlSiteError) {
  const now = d.now();
  kvSet(d.db, 'lidl_site', { status: 'error', at: now, reason: e.reason, pausedUntil: now + PAUSE_MS } satisfies SiteStatus, now);
  log('lidl_site_failed', { reason: e.reason, err: e.message });
}
function paused(d: PhotoDeps): boolean { const s = siteStatus(d.db); return !!s?.pausedUntil && s.pausedUntil > d.now(); }

/** Downloads the candidate's image and stores the match; an own photo stays the shown photo (only the Lidl match changes). */
async function applyMatch(d: PhotoDeps, id: number, c: LidlCandidate, cands: LidlCandidate[], linkOnly = false): Promise<void> {
  const before = mustProduct(d.db, id);
  const own = linkOnly || before.photo_source === 'own';
  const file = own ? null : await d.lidl.image(c.image, { lidlPlus: !!c.plusId }).then((img) => writePhoto(d.mediaDir, id, img.bytes, img.ext));
  let old: string | null = null;
  const done = d.db.transaction(() => {
    const p = getProduct(d.db, id);
    if (!p) return false;
    const keepOwn = linkOnly || p.photo_source === 'own';
    d.db.prepare('UPDATE products SET lidl_url = ?, lidl_title = ?, lidl_candidates = ?, lidl_checked_at = ?, photo_off = CASE WHEN ? THEN photo_off ELSE 0 END, lidl_plus_id = ? WHERE id = ?')
      .run(c.url, c.title, JSON.stringify(cands), d.now(), linkOnly ? 1 : 0, c.plusId ?? null, id);
    if (!keepOwn && file) {
      old = p.photo_url;
      d.db.prepare('UPDATE products SET photo_url = ?, photo_source = ? WHERE id = ?').run(file, c.plusId ? 'lidlplus' : 'lidl', id);
    }
    return true;
  }).immediate();
  if (done && c.plusId && !linkOnly) fillPlusPrice(d.db, id, c.priceCents, c.pack, d.now());
  if (!done || (file && mustOwnRace(d.db, id, file))) removePhotoFile(d.mediaDir, file);
  if (old && old !== file) removePhotoFile(d.mediaDir, old);
}
/** True when the downloaded file did not become the product photo (an own photo arrived meanwhile). */
function mustOwnRace(db: DB, id: number, file: string): boolean { return getProduct(db, id)?.photo_url !== file; }

/** Search lidl.pt for one product. `manual` = the owner pressed «Знайти фото» (clears «Без фото», ignores the pause and the 7-day cache). */
export async function findPhoto(d: PhotoDeps, id: number, o: { manual: boolean }): Promise<FindResult> {
  const p = mustProduct(d.db, id);
  if (!o.manual && (paused(d) || p.photo_off || p.photo_source === 'own')) return 'none';
  const plusOn = d.plus && (o.manual || (p.plus_checked_at == null && !retryHeld(d, p.id) && (kvGet<number | null>(d.db, 'lidl_plus_photo_pause', null) ?? 0) <= d.now()));
  if (plusOn && (await plusFind(d, p)) === 'found') return 'found';
  const q = queryFor(d.db, p);
  try {
    let cands: LidlCandidate[] = [];
    let best: LidlCandidate | null = null;
    if (q) {
      ({ ranked: cands, best } = rankCandidates(q, await d.lidl.search(q)));
      const head = q.split(' ')[0];
      if (!best && head !== q) ({ ranked: cands, best } = rankCandidates(head, await d.lidl.search(head)));
    }
    kvSet(d.db, 'lidl_site', { status: 'ok', at: d.now() } satisfies SiteStatus, d.now());
    if (best) { await applyMatch(d, id, best, cands); return 'found'; }
    d.db.prepare(`UPDATE products SET lidl_candidates = ?, lidl_checked_at = ?${o.manual ? ', photo_off = 0' : ''} WHERE id = ?`).run(JSON.stringify(cands), d.now(), id);
    return 'none';
  } catch (e) {
    if (!(e instanceof LidlSiteError)) throw e;
    if (e.reason === 'image') { log('lidl_image_failed', { product: id, err: e.message }); d.db.prepare('UPDATE products SET lidl_checked_at = ? WHERE id = ?').run(d.now(), id); }
    else siteFailed(d, e);
    return 'error';
  }
}

/** Image retries per product (kv): { id: [tries, notBefore] }; null clears. Returns the tries so far. */
function retryLater(d: PhotoDeps, id: number, at: number | null): number {
  const m = kvGet<Record<string, [number, number]>>(d.db, 'lidl_plus_photo_retry', {});
  const k = String(id);
  if (at === null) { if (m[k]) { delete m[k]; kvSet(d.db, 'lidl_plus_photo_retry', m, d.now()); } return 0; }
  const tries = (m[k]?.[0] ?? 0) + 1;
  m[k] = [tries, at];
  kvSet(d.db, 'lidl_plus_photo_retry', m, d.now());
  return tries;
}
const retryHeld = (d: PhotoDeps, id: number) => (kvGet<Record<string, [number, number]>>(d.db, 'lidl_plus_photo_retry', {})[String(id)]?.[1] ?? 0) > d.now();

/** Lidl Plus catalog search for one product by its Portuguese receipt name; marks it checked unless Lidl Plus failed. */
async function plusFind(d: PhotoDeps, p: Product): Promise<FindResult> {
  const pt = ptNameFor(d.db, p.id, 'Lidl');
  const q = pt ? searchQuery(pt) : '';
  const mark = () => d.db.prepare('UPDATE products SET plus_checked_at = ? WHERE id = ?').run(d.now(), p.id);
  if (!q || !d.plus) { mark(); return 'none'; }
  try {
    let { ranked, best } = rankCandidates(q, await d.plus(q));
    const head = q.split(' ')[0];
    if (!best && head !== q) ({ ranked, best } = rankCandidates(head, await d.plus(head)));
    if (!best) { mark(); return 'none'; }
    await applyMatch(d, p.id, best, ranked);
    mark(); retryLater(d, p.id, null);
    return 'found';
  } catch (e) {
    log('lidlplus_photo_failed', { product: p.id, err: (e as Error).message });
    // the image only (a CDN hiccup): not marked, the Lidl Plus check is retried after an hour and lidl.pt is not held back;
    // after 5 failed tries it counts as checked (review 232106 M1, 084522 H1)
    if (e instanceof LidlSiteError) { if (retryLater(d, p.id, d.now() + 3600_000) >= 5) mark(); return 'none'; }
    return 'error';
  }
}

/** A product picked from the Lidl Plus search on «Новий продукт»: its Portuguese name, Lidl Plus id and photo.
 *  `linkOnly`: a card taken on a snapshot's form; its photo, price and pack were already saved as the form showed them. */
export async function adoptPlusCandidate(d: PhotoDeps, id: number, c: LidlCandidate, linkOnly = false): Promise<void> {
  d.db.prepare(`INSERT INTO product_names(product_id, store, pt_name, last_seen) VALUES (?, 'Lidl', ?, NULL) ON CONFLICT DO NOTHING`).run(id, c.title.slice(0, 120));
  d.db.prepare('UPDATE products SET plus_checked_at = ? WHERE id = ?').run(d.now(), id);
  try { await applyMatch(d, id, c, [c], linkOnly); }
  catch (e) { log('lidlplus_adopt_photo_failed', { product: id, err: (e as Error).message }); d.db.prepare('UPDATE products SET plus_checked_at = NULL WHERE id = ?').run(id); }
}

/** «Це не той товар» → the owner picks one of the stored candidates; any other URL is refused and nothing changes. */
export async function chooseCandidate(d: PhotoDeps, id: number, url: string): Promise<void> {
  const p = mustProduct(d.db, id);
  const cands = candidatesOf(p);
  const c = cands.find((x) => x.url === url);
  if (!c) throw new DomainError('candidate', 'Цього товару немає в списку — знайдіть фото ще раз', 400, 'url');
  try { await applyMatch(d, id, c, cands); }
  catch (e) {
    if (e instanceof LidlSiteError) { if (e.reason !== 'image') siteFailed(d, e); throw new DomainError('lidl_down', 'lidl.pt не віддав фото — спробуйте пізніше', 503, 'url'); }
    throw e;
  }
}

/** «Без фото»: removes the photo and its file and keeps it off until «Знайти фото». */
export function setNoPhoto(d: Pick<PhotoDeps, 'db' | 'mediaDir'>, id: number): void {
  const p = mustProduct(d.db, id);
  d.db.prepare('UPDATE products SET photo_url = NULL, photo_source = NULL, photo_off = 1 WHERE id = ?').run(id);
  removePhotoFile(d.mediaDir, p.photo_url);
}

/** Deletes a product through the catalogue rules (refused while a recipe uses it), then its photo file. */
export function deleteProductWithPhoto(d: Pick<PhotoDeps, 'db' | 'mediaDir'>, id: number): void {
  const p = getProduct(d.db, id);
  deleteProduct(d.db, id);
  if (p) removePhotoFile(d.mediaDir, p.photo_url);
  forgetProduct(d.mediaDir, id);
}

export interface PreparedPhoto { bytes: Buffer; ext: 'png' | 'jpg' | 'webp'; orientation: number }
/** The one gate for every photo of her own (product card, shop snapshot, web find): size, HEIC → JPEG, type by content,
 *  and no place, camera or time data left in the file. */
export async function preparePhoto(upload: Buffer): Promise<PreparedPhoto> {
  if (!upload.length) throw new DomainError('photo', 'Оберіть фото', 400, 'photo');
  if (upload.length > MAX_OWN_BYTES) throw new DomainError('photo', 'Фото завелике — до 8 МБ', 413, 'photo');
  let bytes = upload;
  if (isHeic(upload)) {
    // iPhone photos: converted to JPEG before they are stored (spec §4)
    try { bytes = await heicToJpeg(upload); }
    catch { throw new DomainError('photo_heic', 'Не вдалося відкрити фото HEIC — збережіть його як JPG і спробуйте ще раз', 400, 'photo'); }
  }
  const ext = sniffImage(bytes);
  if (!ext) throw new DomainError('photo', 'Підходять фото JPG, PNG або WebP, а також HEIC з iPhone', 415, 'photo');
  try { return { ext, ...stripMetadata(bytes) }; }
  catch { throw new DomainError('photo_broken', 'Фото пошкоджене — зробіть його ще раз або оберіть інше', 400, 'photo'); }
}

/** The owner's own photo: always the shown photo. */
export async function saveOwnPhoto(d: Pick<PhotoDeps, 'db' | 'mediaDir'>, id: number, upload: Buffer): Promise<void> {
  mustProduct(d.db, id);
  storeOwnPhoto(d, id, await preparePhoto(upload));
}
/** A photo that went through preparePhoto already (a waiting snapshot). No size limit: that one is for uploads, and the JPEG
 *  the server makes from a HEIC can be larger than the file she sent. */
export function storeOwnPhoto(d: Pick<PhotoDeps, 'db' | 'mediaDir'>, id: number, { bytes, ext }: Pick<PreparedPhoto, 'bytes' | 'ext'>): void {
  const p = mustProduct(d.db, id);
  const file = writePhoto(d.mediaDir, id, bytes, ext);
  d.db.prepare("UPDATE products SET photo_url = ?, photo_source = 'own', photo_off = 0 WHERE id = ?").run(file, id);
  if (p.photo_url !== file) removePhotoFile(d.mediaDir, p.photo_url);
}

/** Products with a Lidl Plus id and no price: up to 3 a pass take the Lidl price, each tried at most once a day. False when Lidl Plus failed. */
async function pricePass(d: PhotoDeps, price: PlusPrice): Promise<boolean> {
  const tried = kvGet<Record<string, number>>(d.db, 'lidl_plus_price_tried', {});
  const due = (d.db.prepare('SELECT id, lidl_plus_id FROM products WHERE lidl_plus_id IS NOT NULL AND price_cents IS NULL ORDER BY id').all() as { id: number; lidl_plus_id: string }[])
    .filter((p) => (tried[String(p.id)] ?? 0) <= d.now() - 86400_000).slice(0, PER_PASS);
  if (!due.length) return true;
  let ok = true;
  for (const p of due) {
    // counted as tried before the call: one product Lidl refuses never blocks the others (review 133430 M1)
    tried[String(p.id)] = d.now();
    try {
      const r = await price(p.lidl_plus_id);
      if (r) fillPlusPrice(d.db, p.id, r.priceCents, r.pack, d.now());
    } catch (e) {
      log('lidlplus_price_failed', { product: p.id, err: (e as Error).message });
      if (e instanceof LidlShoppingError && e.kind === 'api') continue; // this product only (a 400/500 for one id)
      ok = false; break; // login, network, no store: Lidl Plus pauses
    }
  }
  kvSet(d.db, 'lidl_plus_price_tried', tried, d.now());
  return ok;
}

/** Worker pass: localise external photos (Lidl Plus), then match up to 3 Lidl products without a photo. Never throws. */
export async function photoPass(d: PhotoDeps): Promise<{ localised: number; searched: number }> {
  const res = { localised: 0, searched: 0 };
  const plusPaused = (kvGet<number | null>(d.db, 'lidl_plus_photo_pause', null) ?? 0) > d.now();
  if (d.plusPrice && !plusPaused && !(await pricePass(d, d.plusPrice))) kvSet(d.db, 'lidl_plus_photo_pause', d.now() + PAUSE_MS, d.now());
  if (d.plus && !plusPaused) {
    const re = d.db.prepare(`SELECT * FROM products p WHERE plus_checked_at IS NULL AND photo_off = 0 AND photo_source IS NOT 'own'
        AND EXISTS (SELECT 1 FROM product_names n WHERE n.product_id = p.id) ORDER BY id`).all() as Product[];
    let failed = false;
    const due = re.filter((p) => !retryHeld(d, p.id)).slice(0, PER_PASS);
    for (const p of due) { res.searched++; if ((await plusFind(d, p)) === 'error') { failed = true; break; } }
    // Lidl Plus down (expired login, 5xx, no store): pause it for 6 h and let lidl.pt and receipt photos go on (review F1)
    if (failed) kvSet(d.db, 'lidl_plus_photo_pause', d.now() + PAUSE_MS, d.now());
    else if (due.length) return res;
  }
  if (paused(d)) return res;
  const ext = d.db.prepare("SELECT * FROM products WHERE photo_url LIKE 'http%' AND photo_off = 0 ORDER BY id LIMIT ?").all(PER_PASS) as Product[];
  for (const p of ext) {
    try {
      const img = await d.lidl.image(p.photo_url!, { lidlPlus: true });
      const file = writePhoto(d.mediaDir, p.id, img.bytes, img.ext);
      const r = d.db.prepare("UPDATE products SET photo_url = ?, photo_source = COALESCE(photo_source, 'lidlplus') WHERE id = ? AND photo_url = ?").run(file, p.id, p.photo_url);
      if (r.changes) res.localised++; else removePhotoFile(d.mediaDir, file);
    } catch (e) {
      log('photo_localise_failed', { product: p.id, err: (e as Error).message });
      d.db.prepare('UPDATE products SET photo_url = NULL WHERE id = ? AND photo_url = ?').run(p.id, p.photo_url);
      if (e instanceof LidlSiteError && e.reason !== 'image') { siteFailed(d, e); return res; }
    }
  }
  const cutoff = d.now() - NEGATIVE_CACHE_MS;
  const todo = d.db.prepare(`SELECT * FROM products p WHERE photo_url IS NULL AND photo_off = 0 AND photo_source IS NOT 'own'
      AND (lidl_checked_at IS NULL OR lidl_checked_at <= ?)
      AND (store = 'Lidl' COLLATE NOCASE OR EXISTS (SELECT 1 FROM product_names n WHERE n.product_id = p.id AND n.store = 'Lidl' COLLATE NOCASE))
      ORDER BY id LIMIT ?`).all(cutoff, PER_PASS) as Product[];
  for (const p of todo) {
    res.searched++;
    try { if ((await findPhoto(d, p.id, { manual: false })) === 'error' && paused(d)) break; }
    catch (e) { log('photo_find_failed', { product: p.id, err: (e as Error).message }); }
  }
  return res;
}
