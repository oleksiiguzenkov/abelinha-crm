// «Сфотографувати товар» (owner 2026-12-16: «Вариант с ИИ - лучше»): what the AI read on a shop snapshot → values for the
// «Новий продукт» form. Nothing here writes a product: only «Зберегти» does. A value that is not certain stays empty.
// The snapshot waits beside the web-find pictures (media/lidl-cache, never backed up) as shot-<uuid>.<ext> with its reading
// in shot-<uuid>.json, until the form is saved or 24 hours pass.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { DB } from '../db/index.ts';
import type { ProductPhotoT } from '../ai/client.ts';
import { listProducts, getProduct, type Product } from './catalog.ts';
import { ptNameFor } from './receipts.ts';
import { storeFor } from './stores.ts';
import type { PreparedPhoto } from './productPhotos.ts';
import type { Kept } from './photoSearch.ts';
import type { LidlCandidate } from '../integrations/lidlSite.ts';
import { num, parseEur } from '../lib/money.ts';

export type Unit = 'g' | 'ml' | 'pcs';
export interface Reading {
  status: 'ok' | 'blank' | 'failed' | 'receipt' | 'other'; several: boolean;
  name: string; namePt: string; unit: Unit | null; pack: number | null; priceCents: number | null; store: string;
  /** goods weighed in the shop: the price is for 1 kg */
  loose: boolean;
  /** a lower price with a condition: told, never filled in */
  cheaper: { cents: number; why: 'card' | 'quantity' } | null;
  /** the prices on the photo contradict each other, so none was taken */
  doubt: boolean;
  matchId: number | null;
}
export const UNREAD: Reading = { status: 'failed', several: false, name: '', namePt: '', unit: null, pack: null, priceCents: null, store: '', loose: false, cheaper: null, doubt: false, matchId: null };

/** One line of plain text: no control or text-direction characters, at most n characters. */
export const clean = (s: string, n: number) => [...s.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').replace(/[\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim()].slice(0, n).join('').trim();
/** «Fermento Royal (113 g)» → «Fermento Royal»: the size has its own field. */
export const noSize = (s: string) => s.replace(/[\s,(–-]*(?:\d+\s*[xх×]\s*)?\d+(?:[.,]\d+)?\s*(?:г|гр|кг|мл|л|шт|g|gr|kg|ml|cl|l|un)\.?\)?(?![\p{L}\p{N}])/giu, '').trim();
export const cents = (eur: number | null) => { if (eur === null || !Number.isFinite(eur)) return null; const c = Math.round(eur * 100); return c >= 1 && c <= 1_000_000 ? c : null; };
export const key = (s: string) => s.replace(/\s+/g, ' ').trim().toLocaleLowerCase('uk');

export const packSize = (n: number | null) => n !== null && Number.isFinite(n) && n > 0 && n <= 100_000 ? Math.round(n * 100) / 100 || null : null;

/** The AI's answer → checked values. The price rules of a Portuguese shelf tag live here, not in the model. */
export function readingFrom(db: DB, a: ProductPhotoT): Reading {
  if (a.kind === 'receipt' || a.kind === 'other') return { ...UNREAD, status: a.kind };
  let pack = packSize(a.packQty);
  let unit = a.unit;
  const perUnit = cents(a.unitPriceEur);
  let price = cents(a.packPriceEur);
  let doubt = false;
  if (a.soldLoose) { unit = 'g'; pack = 1000; price = perUnit; }
  else if (price !== null && perUnit !== null) {
    const whole = pack === (unit === 'pcs' ? 1 : 1000); // a 1 kg or 1 L pack, or a single piece: both prices are the same
    const ratio = pack && unit !== 'pcs' ? price / (perUnit * pack / 1000) : 1;
    // the €/kg price taken for the pack price, or two prices no discount explains: a misread digit
    if ((price === perUnit && !whole) || ratio < 0.4 || ratio > 2.5) { price = null; doubt = true; }
  }
  const low = a.condition === 'none' ? null : cents(a.conditionalPriceEur);
  if (low !== null && price === low) price = null;
  const cheaper = low !== null && (price === null || low < price) ? { cents: low, why: a.condition as 'card' | 'quantity' } : null;
  if (!unit) pack = null;
  const r: Reading = { status: 'ok', several: a.several, name: clean(a.nameUk, 120), namePt: clean(a.namePt, 120), unit, pack, priceCents: price, store: storeFor(db, clean(a.store, 40)), loose: a.soldLoose, cheaper, doubt, matchId: null };
  if (!r.name && !r.namePt && !pack && price === null) return { ...r, status: 'blank' };
  r.matchId = findMatch(db, r, a.productId);
  return r;
}
/** The product this one clearly is: the same Portuguese name or the same name in the same unit, else the one the AI named. */
export function findMatch(db: DB, r: Pick<Reading, 'name' | 'namePt' | 'unit'>, aiId: number | null): number | null {
  if (!r.name && !r.namePt) return null;
  const all = listProducts(db);
  const fits = (p: Product | undefined) => !!p && (!r.unit || p.base_unit === r.unit || !!p.unit_guessed);
  if (r.namePt) {
    const ids = db.prepare('SELECT product_id FROM product_names WHERE pt_name = ?').all(r.namePt) as { product_id: number }[];
    const hit = ids.map((x) => getProduct(db, x.product_id)).find(fits);
    if (hit) return hit.id;
  }
  const same = r.name ? all.find((p) => key(p.name) === key(r.name) && fits(p)) : undefined;
  if (same) return same.id;
  const ai = aiId === null ? undefined : all.find((p) => p.id === aiId);
  return fits(ai) ? ai!.id : null;
}
export function knownProducts(db: DB): { id: number; name: string; pt: string }[] {
  return listProducts(db).map((p) => ({ id: p.id, name: p.name, pt: ptNameFor(db, p.id) ?? '' }));
}

// ---------- the form
export interface FormValues { name: string; unit: string; pack: string; price: string; store: string }
export const FORM_FIELDS = ['name', 'unit', 'pack', 'price', 'store'] as const;
export const formValues = (b: Record<string, string | undefined>): FormValues => ({ name: b.name ?? '', unit: b.unit ?? '', pack: b.pack ?? '', price: b.price ?? '', store: b.store ?? '' });
/** A stored product as its edit form shows it. */
export function storedValues(p: Product): FormValues {
  return { name: p.name, unit: p.base_unit, pack: num(p.pack_qty, p.pack_qty % 1 ? 2 : 0), price: p.price_cents != null ? num(p.price_cents / 100) : '', store: p.store };
}
export const packOf = (s: string) => { const n = Number(s.replace(/[\s\u00a0\u202f]/g, '').replace(',', '.')); return s.trim() && n > 0 ? n : null; };
const isUnit = (u: string): u is Unit => u === 'g' || u === 'ml' || u === 'pcs';

export interface Filled {
  v: FormValues; filled: (typeof FORM_FIELDS)[number][];
  /** the photo is of another pack size or unit than the form: its price was not taken */
  otherPack: boolean;
}
/** Puts a reading into a form: only into empty fields; on a stored product (`stored`) a field still showing the stored value
 *  counts as untouched. What she typed is never replaced, and a price never lands beside a pack it is not for. */
export function fillForm(from: FormValues, r: Reading, stored?: FormValues): Filled {
  const v = { ...from }; const filled: Filled['filled'] = [];
  const free = (f: (typeof FORM_FIELDS)[number]) => !from[f].trim() || (!!stored && from[f].trim() === stored[f].trim());
  const put = (f: (typeof FORM_FIELDS)[number], val: string) => { if (val && free(f)) { if (v[f] !== val) filled.push(f); v[f] = val; } };
  const unitClash = isUnit(from.unit) && !!r.unit && from.unit !== r.unit;
  const typedPack = free('pack') ? null : packOf(from.pack);
  const clash = unitClash || (!free('pack') && r.pack !== null && typedPack !== r.pack);
  if (!stored) put('name', r.name);
  if (clash) { if (!stored) put('store', r.store); return { v, filled, otherPack: r.priceCents !== null }; }
  if (stored && r.priceCents === null) return { v, filled, otherPack: false };
  if (!stored) put('unit', r.unit ?? '');
  // her own price already stands for her own pack
  const ownPrice = !free('price');
  if (r.pack !== null && !(stored && ownPrice)) put('pack', num(r.pack, r.pack % 1 ? 2 : 0));
  if (r.priceCents !== null) put('price', (r.priceCents / 100).toFixed(2).replace('.', ','));
  if (!stored || !ownPrice) put('store', r.store);
  if (filled.includes('price') && stored && parseEur(v.price) === parseEur(stored.price)) { filled.splice(filled.indexOf('price'), 1); v.price = stored.price; }
  return { v, filled, otherPack: false };
}

// ---------- the waiting snapshot
export const WAITING_MS = 24 * 3600_000;
export const SHOT = /^shot-[0-9a-f-]{36}\.(png|jpg|webp)$/;
/** A picture waiting for its form: a shop snapshot or a web-find photo. */
export const WAITING = /^(web|shot)-[0-9a-f-]{36}\.(png|jpg|webp)$/;
export const waitingDir = (mediaDir: string) => path.join(mediaDir, 'lidl-cache');
const notes = (file: string) => file.replace(/\.\w+$/, '.json');

/** typed = what she wrote herself; read = what photos put into the form (a retake may replace only these) */
export interface Shot { reading: Reading; typed: Partial<FormValues>; read: Partial<FormValues>;
  /** the last price tag whose price went into the form; pack '' = it named none, store '' = it named none */ tag?: Pick<FormValues, 'unit' | 'pack' | 'price' | 'store'>;
  /** the shop the last tag named, also without a price */ tagStore?: string;
  /** the Lidl goods shown for it (lidlCards.ts); undefined = not looked for yet */ lidl?: LidlCandidate[];
  /** pictures found on the internet, and the downloaded ones (photoSearch.ts) */ photos?: Kept }
const readingOnly = (f: Filled): Partial<FormValues> => Object.fromEntries(f.filled.map((k) => [k, f.v[k]]));
/** What a Lidl card filled into this form (hidden field `net`): such a value gives way to a photo, a price tag or another card. */
export function netOf(b: Record<string, string | undefined>): Partial<FormValues> {
  let o: unknown; try { o = JSON.parse(b.net || '{}'); } catch { return {}; }
  if (!o || typeof o !== 'object') return {};
  return Object.fromEntries(FORM_FIELDS.map((k) => [k, (o as Record<string, unknown>)[k]]).filter(([, v]) => typeof v === 'string' && v && v.length <= 400)) as Partial<FormValues>;
}
/** Her own values in a posted «Новий продукт» form: not what an earlier photo filled in, nor what an untouched form starts with. */
export function typedIn(mediaDir: string, b: Record<string, string | undefined>): Partial<FormValues> {
  const given: Partial<FormValues> = SHOT.test(b.web_pick ?? '') ? loadShot(mediaDir, b.web_pick)?.read ?? {} : { unit: 'g', store: 'Lidl' };
  const net = netOf(b);
  return Object.fromEntries(FORM_FIELDS.map((k) => [k, (b[k] ?? '').slice(0, 400).trim()] as const).filter(([k, v]) => v && v !== (given[k] ?? '').trim() && v !== net[k]));
}
/** A price tag filled these into the form of a waiting snapshot. */
export function noteRead(mediaDir: string, file: string | undefined, f: Filled, also: Partial<FormValues> = {}, tag?: Shot['tag'], tagStore?: string): void {
  const s = loadShot(mediaDir, file);
  if (s) saveNotes(mediaDir, file!, { ...s, read: { ...s.read, ...readingOnly(f), ...also }, ...(tag ? { tag } : {}), ...(tagStore ? { tagStore } : {}) });
}
/** Only beside a snapshot that still waits: a saved or cleaned-up one gets no notes back. */
export function saveNotes(mediaDir: string, file: string, s: Shot): void {
  if (fs.existsSync(path.join(waitingDir(mediaDir), file))) fs.writeFileSync(path.join(waitingDir(mediaDir), notes(file)), JSON.stringify(s), { mode: 0o600 });
}
export function keepShot(mediaDir: string, photo: PreparedPhoto, s: Omit<Shot, 'read'>): string {
  const dir = waitingDir(mediaDir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = `shot-${randomUUID()}.${photo.ext}`;
  fs.writeFileSync(path.join(dir, file), photo.bytes, { mode: 0o600 });
  fs.writeFileSync(path.join(dir, notes(file)), JSON.stringify({ ...s, read: readingOnly(fillForm(formValues(s.typed), s.reading)) } satisfies Shot), { mode: 0o600 });
  return file;
}
export function loadShot(mediaDir: string, file: string | undefined): Shot | null {
  if (!file || !SHOT.test(file) || !fs.existsSync(path.join(waitingDir(mediaDir), file))) return null;
  try { return JSON.parse(fs.readFileSync(path.join(waitingDir(mediaDir), notes(file)), 'utf8')) as Shot; } catch { return { reading: UNREAD, typed: {}, read: {} }; }
}
export function shotBytes(mediaDir: string, file: string): Buffer | null {
  try { return SHOT.test(file) ? fs.readFileSync(path.join(waitingDir(mediaDir), file)) : null; } catch { return null; }
}
export function dropShot(mediaDir: string, file: string): void {
  if (!SHOT.test(file)) return;
  const pics = Object.values(loadShot(mediaDir, file)?.photos?.pics ?? {}).filter((f): f is string => !!f && WAITING.test(f));
  for (const f of [file, notes(file), ...pics]) fs.rmSync(path.join(waitingDir(mediaDir), f), { force: true });
}
/** Snapshots, found pictures and kept searches whose form was never saved: gone after 24 hours. */
export function dropAbandoned(mediaDir: string, now: number): number {
  const dir = waitingDir(mediaDir); let n = 0;
  let files: string[]; try { files = fs.readdirSync(dir); } catch { return 0; }
  for (const f of files) {
    if (!/^((web|shot)-[0-9a-f-]{36}\.\w+|find-\d+\.json)$/.test(f)) continue;
    try { if (now - fs.statSync(path.join(dir, f)).mtimeMs > WAITING_MS) { if (SHOT.test(f)) dropShot(mediaDir, f); else fs.rmSync(path.join(dir, f), { force: true }); n++; } } catch { /* taken by a save meanwhile */ }
  }
  return n;
}

/** The product a snapshot became (form_tokens, 7 days): the same form sent twice makes one product. */
export function shotProduct(db: DB, file: string): Product | undefined {
  const t = db.prepare('SELECT result FROM form_tokens WHERE token = ?').get(file) as { result: string | null } | undefined;
  return t?.result ? getProduct(db, Number(t.result)) : undefined;
}
export function markShotSaved(db: DB, file: string, id: number, now: number): void {
  db.prepare('INSERT INTO form_tokens(token, created_at, used_at, result) VALUES (?,?,?,?) ON CONFLICT(token) DO UPDATE SET used_at = excluded.used_at, result = excluded.result').run(file, now, now, String(id));
}
