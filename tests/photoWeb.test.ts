// The photographed product is found in online shops (owner 2026-12-16: «найти товар в интернете и взять оттуда все его реквизиты»).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { freshDb, NOW } from './helpers.ts';
import { web, ORIGIN, type Web } from './webkit.ts';
import { shoot, tag, value, values } from './photoKit.ts';
import { plainJpeg, phoneJpeg } from './photoFixtures.ts';
import { TINY_PNG } from '../src/integrations/lidlFixtures.ts';
import { fakeWebShop, isSearchPage, productPhoto } from '../src/integrations/webShop.ts';
import type { ProductPhotoT, WebOffersT } from '../src/ai/client.ts';
import { OpenAiClient } from '../src/ai/openai.ts';
import { offersFrom, webFill, searchable, pageUrl, type WebFound } from '../src/domain/webOffers.ts';
import { loadShot, saveNotes, readingFrom, formValues, UNREAD, type FormValues } from '../src/domain/photoProduct.ts';
import { createProduct, getProduct, listProducts } from '../src/domain/catalog.ts';
import { ptNames } from '../src/domain/receipts.ts';
import { saveOwnPhoto } from '../src/domain/productPhotos.ts';
import { retention } from '../src/jobs/maintenance.ts';
import { setLogSink } from '../src/lib/log.ts';

type Row = [number, number | null, string, ('g' | 'ml' | 'pcs')?, string?];
const found = (rows: Row[], over: Partial<WebOffersT> = {}): WebOffersT => ({ found: true, nameUk: 'Розпушувач тіста Royal', namePt: 'Fermento em Pó Royal', likely: null, photoPages: [],
  offers: rows.map(([packQty, priceEur, store, unit = 'g', productUrl]) => ({ title: `Royal ${packQty}`, unit, packQty, priceEur, store, productUrl: productUrl ?? `https://shop.example.pt/p${packQty}` })), ...over });
/** what was measured on the owner's tin */
const ROYAL: Row[] = [[226, 4.39, 'Continente'], [80, 1.89, 'Continente'], [113, 2.34, 'Continente'], [113, 1.59, 'Auchan'], [80, 1.29, 'Auchan'], [226, 2.99, 'Auchan']];
/** the photo of the tin: only the name is readable */
const TIN: Partial<ProductPhotoT> = { nameUk: 'Розпушувач Royal', namePt: 'Royal', unit: null, packQty: null, packPriceEur: null, unitPriceEur: null, store: '' };
const text = (h: string) => h.slice(Math.max(0, h.indexOf('<main'))).replace(/<(script|style|noscript|template)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/[\s ]+/g, ' ');
const cache = (w: Web) => path.join(w.mediaDir, 'lidl-cache');
const left = (w: Web) => fs.existsSync(cache(w)) ? fs.readdirSync(cache(w)).filter((f) => /^(shot|web)-/.test(f)) : [];
const searches = (w: Web) => w.ai.offerInputs.length;
const idOf = (loc: string) => Number(/\/prices\/(\d+)/.exec(loc)![1]);
interface Answer { status: number; state: string; say: string; v: FormValues; net: string; offers: string; src: string; pic: number | null; pt: string; mark: number | '' }
const EMPTY = { name: 'Розпушувач Royal', unit: '', pack: '', price: '', store: '' };
async function ask(w: Web, file: string, form: Record<string, string> = {}): Promise<Answer> {
  const r = await w.app.inject({ method: 'POST', url: '/prices/shot/web', headers: { cookie: w.cookie, origin: ORIGIN, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams({ ...EMPTY, web_pick: file, ...form }).toString() });
  return { status: r.statusCode, ...JSON.parse(r.body) };
}
const picture = async (w: Web, file: string, pic: string, form: Record<string, string> = {}) => {
  const r = await w.app.inject({ method: 'POST', url: '/prices/shot/photo', headers: { cookie: w.cookie, origin: ORIGIN, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams({ ...EMPTY, web_pick: file, pic, ...form }).toString() });
  return { status: r.statusCode, ...(r.body ? JSON.parse(r.body) : {}) } as { status: number; state: string; html: string; at: number };
};
/** the form after an answer, as the browser sends it next */
const after = (a: Answer, over: Record<string, string> = {}) => ({ ...a.v, net: a.net, offer: String(a.mark), ...over });
const rowsIn = (h: string) => [...h.matchAll(/<input type="radio" name="offer" value="(\d+)"[^>]*><span>([^<]*)</g)].map((m) => ({ at: m[1], says: m[2].replace(/ /g, ' ') }));
async function tin(o: { read?: Partial<ProductPhotoT>; offers?: WebOffersT | 'fail' | 'hang'; env?: Parameters<typeof web>[0] } = {}) {
  const w = await web(o.env); w.ai.photos.push({ ...TIN, ...o.read }); w.ai.offers.push(o.offers ?? found(ROYAL));
  return { w, ...(await shoot(w, await plainJpeg())) };
}
const fill = (from: Partial<FormValues>, w: WebFound, o: { read?: Partial<FormValues>; net?: Partial<FormValues>; want?: number; stored?: FormValues } = {}) =>
  webFill(formValues(from), o.net ?? {}, { read: o.read ?? {} }, w, o.want ?? null, o.stored);

test('size_unknown_is_never_guessed', async () => {
  const { w, url, file } = await tin();
  assert.equal(searches(w), 0, 'the page itself does not search');
  const a = await ask(w, file);
  assert.equal(a.state, 'found'); assert.deepEqual([a.v.unit, a.v.pack, a.v.price, a.v.store], ['', '', '', '']);
  assert.match(a.offers, /Яка упаковка у вас\?/); assert.doesNotMatch(a.offers, / checked/);
  assert.deepEqual(rowsIn(a.offers).map((r) => r.says), ['80 г · 1,29 € · Auchan', '80 г · 1,89 € · Continente', '113 г · 1,59 € · Auchan', '113 г · 2,34 € · Continente', '226 г · 2,99 € · Auchan', '226 г · 4,39 € · Continente']);
  const at = rowsIn(a.offers).find((r) => r.says.startsWith('113 г · 2,34'))!.at;
  const b = await ask(w, file, { ...after(a), offer: at });
  assert.deepEqual(b.v, { name: 'Розпушувач тіста Royal', unit: 'g', pack: '113', price: '2,34', store: 'Continente' });
  const s = await w.post('/prices', { ...after(b), web_pick: file, web_pt: b.pt });
  const p = getProduct(w.db, idOf(s.location))!;
  assert.deepEqual([p.name, p.base_unit, p.pack_qty, p.price_cents, p.store], ['Розпушувач тіста Royal', 'g', 113, 234, 'Continente']);
  assert.equal(searches(w), 1); void url;
});

test('switching_offers', () => {
  const f = offersFrom(freshDb(), found([[80, 1.29, 'Auchan'], [500, 3, 'Loja', 'ml'], [113, null, 'Continente']]));
  const at = (pack: number) => f.offers.findIndex((o) => o.pack === pack);
  const a = fill({}, f, { want: at(80) }); assert.deepEqual([a.v.unit, a.v.pack, a.v.price, a.v.store], ['g', '80', '1,29', 'Auchan']);
  const b = fill(a.v, f, { net: a.net, want: at(500) }); assert.deepEqual([b.v.unit, b.v.pack, b.v.price, b.v.store], ['ml', '500', '3,00', 'Loja'], 'another unit too');
  const c = fill(b.v, f, { net: b.net, want: at(113) }); assert.deepEqual([c.v.unit, c.v.pack, c.v.price, c.v.store], ['g', '113', '', 'Continente'], 'the old price does not stay beside the new size');
  // the same answer twice changes nothing
  const again = fill(c.v, f, { net: c.net, want: c.mark! }); assert.deepEqual([again.v, again.net], [c.v, c.net]);
});

test('rows_sorted_and_at_most_six', () => {
  const f = (rows: Row[]) => offersFrom(freshDb(), found(rows));
  const shown = (w: WebFound) => fill({}, w).rows.map((i) => `${w.offers[i].pack} ${w.offers[i].store}`);
  assert.deepEqual(shown(f([[113, 1, 'Loja Pequena'], [1000, 9, 'Makro Loja'], [113, 2.34, 'Continente'], [113, 1.59, 'Auchan'], [80, null, 'Auchan'], [80, 1.89, 'Continente']])),
    ['80 Continente', '80 Auchan', '113 Auchan', '113 Continente', '113 Loja Pequena', '1000 Makro Loja']);
  const n = (k: number) => shown(f(Array.from({ length: k }, (_x, i) => [100, 1 + i, `Loja ${i}`] as Row))).length;
  assert.deepEqual([5, 6, 7].map(n), [5, 6, 6]);
  // the large pack of a small shop is not pushed out by more shops for the small one
  const many = shown(f([...['Auchan', 'Continente', 'Lidl', 'Mercadona', 'Pingo Doce', 'Aldi'].map((s, i) => [80, 1 + i, s] as Row), [1000, 9, 'Loja']]));
  assert.equal(many.length, 6); assert.ok(many.includes('1000 Loja'));
});

test('known_size_fills_by_itself', async () => {
  // size and shop read in the photo
  const { w, url, file } = await tin({ read: { unit: 'g', packQty: 113, store: 'Auchan' } });
  const a = await ask(w, file, { unit: 'g', pack: '113', store: 'Auchan' });
  assert.deepEqual(a.v, { name: 'Розпушувач тіста Royal', unit: 'g', pack: '113', price: '1,59', store: 'Auchan' });
  const p = await w.get(url); assert.deepEqual(values(p.body), ['Розпушувач тіста Royal', 'g', '113', '1,59', 'Auchan'], 'the page opened later shows the same');
  const f = offersFrom(freshDb(), found([...ROYAL, [113, 5, 'Loja', 'ml']]));
  // several shops: the size is settled, the shop is a tap
  const two = fill({ pack: '113', unit: 'g' }, f, { read: { pack: '113', unit: 'g' } });
  assert.equal(two.choice, null); assert.deepEqual([two.v.price, two.v.store], ['', '']); assert.deepEqual(two.rows.map((i) => f.offers[i].store), ['Auchan', 'Continente'], 'only that size and unit');
  // one offer left
  const one = fill({ pack: '113', unit: 'ml' }, f); assert.deepEqual([one.v.price, one.v.store, one.rows.length], ['5,00', 'Loja', 0]);
  // the photographed shop has no such offer: another shop's price is not taken by itself
  const other = fill({ pack: '113', unit: 'ml', store: 'Continente' }, f, { read: { store: 'Continente' } }); assert.equal(other.choice, null); assert.equal(other.v.price, ''); assert.equal(other.rows.length, 1);
  const none = fill({ pack: '100', unit: 'g' }, f); assert.equal(none.otherSizes, true); assert.deepEqual([none.v.price, none.rows.length], ['', 0]);
});

test('likely_size', () => {
  const only = offersFrom(freshDb(), found([[80, 1.29, 'Auchan']])); const f = fill({}, only);
  assert.equal(f.choice, null); assert.deepEqual([f.v.unit, f.v.pack, f.v.price], ['', '', '']); assert.equal(f.rows.length, 1, 'one size found is not the size in her hand');
  const hand = offersFrom(freshDb(), found(ROYAL, { likely: 2 })); const g = fill({}, hand);
  assert.deepEqual([g.v.unit, g.v.pack, g.v.price, g.choice, g.rows.length], ['g', '113', '', null, 6]);
  const one = fill({}, offersFrom(freshDb(), found([[80, 1.29, 'Auchan'], [113, 2.34, 'Continente']], { likely: 1 })));
  assert.deepEqual([one.v.pack, one.v.price, one.rows.length], ['113', '2,34', 2], 'filled, and the other size is one tap away');
  // the photo reading comes first; a position that does not exist means nothing
  assert.equal(fill({ pack: '80', unit: 'g' }, hand, { read: { pack: '80' } }).v.pack, '80');
  for (const likely of [-1, 6, 99]) assert.equal(offersFrom(freshDb(), found(ROYAL, { likely })).size, null);
});

test('price_tag_wins', async () => {
  const f = offersFrom(freshDb(), found(ROYAL)); const at = f.offers.findIndex((o) => o.priceCents === 234);
  const photo = fill({ price: '2,10', pack: '', unit: '' }, f, { read: { price: '2,10' }, want: at });
  assert.deepEqual([photo.v.price, photo.v.pack, photo.v.store, photo.kept], ['2,10', '113', 'Continente', 'photo']);
  // a lone offer does not say in which shop the photographed price hangs
  const lone = fill({ price: '2,10', pack: '113', unit: 'g' }, offersFrom(freshDb(), found([[113, 2.34, 'Continente']])), { read: { price: '2,10' } });
  assert.deepEqual([lone.v.price, lone.v.store, lone.mark], ['2,10', '', null]);
  // the tag after the choice
  const { w, file } = await tin(); const a = await ask(w, file); const b = await ask(w, file, { ...after(a), offer: String(at) }); assert.equal(b.v.price, '2,34');
  w.ai.photos.push({ kind: 'price_tag', nameUk: '', namePt: '', unit: null, packQty: null, packPriceEur: 2.05, unitPriceEur: null, store: '' });
  const t = JSON.parse((await tag(w, TINY_PNG, { ...after(b), web_pick: file })).body);
  assert.equal(t.priced, true); assert.deepEqual([t.web.v.price, t.web.v.pack, t.web.v.store], ['2,05', '113', 'Continente']);
  // tapping another shop of that size afterwards: the tag's price stays
  const other = f.offers.findIndex((o) => o.priceCents === 159);
  const c = await ask(w, file, { ...after(t.web), offer: String(other) }); assert.deepEqual([c.v.price, c.v.pack], ['2,05', '113']); assert.match(text(c.say), /Ціну залишено з фото/); assert.doesNotMatch(c.src, /Ціна з сайту/);
  // the tag shows another size: the size and the price change together
  w.ai.photos.push({ kind: 'price_tag', nameUk: '', namePt: '', unit: 'g', packQty: 226, packPriceEur: 3.99, unitPriceEur: 17.65, store: '' });
  const t2 = JSON.parse((await tag(w, TINY_PNG, { ...after(b), web_pick: file })).body); assert.deepEqual([t2.web.v.price, t2.web.v.pack], ['3,99', '226']);
  // the size of the tag without a price: the old size's price goes
  w.ai.photos.push({ kind: 'price_tag', nameUk: '', namePt: '', unit: 'g', packQty: 226, packPriceEur: null, unitPriceEur: null, store: '' });
  const t3 = JSON.parse((await tag(w, TINY_PNG, { ...after(b), web_pick: file })).body); assert.notEqual(t3.web.v.price, '2,34');
  // a typed price stays before both
  w.ai.photos.push({ kind: 'price_tag', packPriceEur: 9.99, unitPriceEur: null, packQty: null, unit: null });
  const t4 = JSON.parse((await tag(w, TINY_PNG, { ...after(b, { price: '1,00' }), web_pick: file })).body); assert.equal(t4.web.v.price, '1,00'); assert.equal(t4.priced, false);
  // the button for the tag is there beside a price from the internet
  const p = await w.post('/prices', { ...after(b), name: '', web_pick: file }); assert.match(p.body, /Сфотографувати цінник/);
});

test('typed_values_stay', () => {
  const f = offersFrom(freshDb(), found(ROYAL)); const at = f.offers.findIndex((o) => o.priceCents === 234);
  const mine = { name: 'Моя назва', unit: 'g', pack: '226', price: '4,00', store: 'Мій магазин' };
  for (const want of [undefined, at]) { const a = fill(mine, f, { want }); assert.deepEqual(a.v, mine); assert.deepEqual(a.net, {}); assert.equal(a.rows.length, 0); }
  for (const k of ['name', 'price', 'store'] as const) assert.equal(fill({ [k]: mine[k] }, f, { want: at }).v[k], mine[k], k);
  const pack = fill({ pack: '226' }, f, { want: at }); assert.deepEqual([pack.v.pack, pack.v.unit, pack.v.price], ['226', 'g', ''], '113 g price never beside 226 g');
  // typed over a filled value
  const a = fill({}, f, { want: at }); const b = fill({ ...a.v, price: '2,00', store: 'Ринок' }, f, { net: a.net, want: f.offers.findIndex((o) => o.priceCents === 129) });
  assert.deepEqual([b.v.pack, b.v.price, b.v.store, b.kept], ['80', '2,00', 'Ринок', 'typed']);
});

test('typed_size_after_choice', () => {
  const f = offersFrom(freshDb(), found([[80, 1.89, 'Continente'], [113, 2.34, 'Continente'], [226, 4.39, 'Continente'], [226, 2.99, 'Auchan']]));
  const a = fill({}, f, { want: 1 }); assert.equal(a.v.price, '2,34');
  const b = fill({ ...a.v, pack: '80' }, f, { net: a.net, want: a.mark! }); assert.deepEqual([b.v.pack, b.v.price], ['80', '1,89']);
  const c = fill({ ...a.v, pack: '226' }, f, { net: a.net, want: a.mark! }); assert.deepEqual([c.v.pack, c.v.price, c.rows.length], ['226', '', 2]);
  const d = fill({ ...a.v, pack: '500' }, f, { net: a.net, want: a.mark! }); assert.deepEqual([d.v.pack, d.v.price, d.otherSizes], ['500', '', true]);
});

test('offers_without_price', async () => {
  const { w, file } = await tin({ offers: found([[80, null, 'Auchan'], [113, null, 'Continente']]) });
  const a = await ask(w, file); assert.deepEqual(rowsIn(a.offers).map((r) => r.says), ['80 г · ціни немає · Auchan', '113 г · ціни немає · Continente']);
  const b = await ask(w, file, { ...after(a), offer: '1' }); assert.deepEqual([b.v.unit, b.v.pack, b.v.price, b.v.store], ['g', '113', '', 'Continente']);
  assert.doesNotMatch(b.src, /Ціна з сайту/); assert.match(text(b.say), /Залишилось вписати: ціна/);
  const p = await w.post('/prices', { ...after(b), name: '', web_pick: file }); assert.match(p.body, /Сфотографувати цінник/);
});

test('web_names', async () => {
  const f = offersFrom(freshDb(), found(ROYAL, { nameUk: 'Розпушувач Royal 113 г', namePt: 'Fermento Royal (113 g)' }));
  assert.deepEqual([f.name, f.namePt], ['Розпушувач Royal', 'Fermento Royal']);
  for (const [a, b] of [['Борошно T65 1 кг', 'Борошно T65'], ['Вершки 35% Mimosa 200мл', 'Вершки 35% Mimosa'], ['Молоко 6 x 200 мл', 'Молоко'], ['Шоколад 70% Lindt', 'Шоколад 70% Lindt'], ['Цукор 2 Гармонія', 'Цукор 2 Гармонія']]) assert.equal(offersFrom(freshDb(), found(ROYAL, { nameUk: a })).name, b);
  assert.equal(fill({ name: 'З фото' }, f, { read: { name: 'З фото' } }).v.name, 'Розпушувач Royal'); assert.equal(fill({ name: 'Моя' }, f, { read: { name: 'З фото' } }).v.name, 'Моя');
  const { w, file } = await tin(); const a = await ask(w, file); const b = await ask(w, file, { ...after(a), offer: '0' });
  const s = await w.post('/prices', { ...after(b), web_pick: file, web_pt: b.pt }); assert.deepEqual(ptNames(w.db, idOf(s.location)).map((n) => [n.store, n.pt_name]), [['Auchan', 'Fermento em Pó Royal']]);
});

test('price_source_line', async () => {
  const { w, file } = await tin({ offers: found([[113, 2.34, 'Continente', 'g', 'https://shop.example.pt/p113?utm_source=openai&cor=1'], [80, 1, 'Auchan']]) });
  const a = await ask(w, file); const at = rowsIn(a.offers).find((r) => r.says.includes('113'))!.at; const b = await ask(w, file, { ...after(a), offer: at });
  assert.match(text(b.src), /Ціна з сайту Continente, у магазині може бути інша\./); assert.match(b.src, /<a href="https:\/\/shop\.example\.pt\/p113\?cor=1" target="_blank" rel="noopener noreferrer">/);
  // the price is hers now: the line would be untrue
  const c = await ask(w, file, after(b, { price: '2,00' })); assert.doesNotMatch(c.src, /Ціна з сайту/);
  const e = await w.post('/prices', { ...after(b, { price: '2,00', name: '' }), web_pick: file }); assert.doesNotMatch(e.body, /Ціна з сайту/);
});

test('shop_picture_is_offered', async () => {
  const { w, file } = await tin({ offers: found([[113, 2.34, 'Continente'], [80, 1, 'Auchan', 'g', 'https://gone.example.pt/x']]) });
  const a = await ask(w, file); assert.equal(a.pic, null, 'nothing before she says which one'); assert.deepEqual(w.shopUrls, []);
  const b = await ask(w, file, { ...after(a), offer: '1' }); const pic = await picture(w, file, String(b.pic));
  assert.equal(pic.state, 'found'); assert.match(pic.html, /Ваше фото[\s\S]*Фото з магазину[\s\S]*Взяти фото з магазину/); assert.match(pic.html, /<figure class="on"><img src="\/prices\/web-pick\/shot-/, 'hers is the one that stays');
  assert.deepEqual(w.shopUrls, ['https://shop.example.pt/p113', 'https://shop.example.pt/img/p113.png']); await picture(w, file, '1'); assert.equal(w.shopUrls.length, 2, 'downloaded once');
  const stored = (loc: string) => fs.readFileSync(path.join(w.mediaDir, 'products', path.basename(getProduct(w.db, idOf(loc))!.photo_url!)));
  // untouched: her snapshot
  assert.ok(!stored((await w.post('/prices', { ...after(b), web_pick: file, photo_pick: '' })).location).equals(TINY_PNG));
  // taken: the shop's
  w.ai.photos.push(TIN); w.ai.offers.push(found([[113, 2.34, 'Continente']])); const s = await shoot(w, await plainJpeg()); await ask(w, s.file); await picture(w, s.file, '0');
  const r = await w.post('/prices', { ...after(b), offer: '0', name: 'Друге', web_pick: s.file, photo_pick: '0' }); assert.match(r.location, /t=added$/); assert.ok(stored(r.location).equals(TINY_PNG)); assert.deepEqual(left(w), []);
  // no picture: no offer
  w.ai.photos.push(TIN); w.ai.offers.push(found([[80, 1, 'Auchan', 'g', 'https://gone.example.pt/x']])); const n = await shoot(w, TINY_PNG); await ask(w, n.file); const none = await picture(w, n.file, '0'); assert.deepEqual([none.state, none.html], ['none', '']);
  assert.doesNotMatch((await w.get(n.url)).body, /Взяти фото з магазину/);
});

test('taken_photo_follows_the_offer', async () => {
  const { w, file } = await tin({ offers: found([[80, 1.29, 'Auchan'], [113, 2.34, 'Continente'], [226, 3, 'Loja', 'g', 'https://gone.example.pt/x']]) });
  let a = await ask(w, file); a = await ask(w, file, { ...after(a), offer: '0' }); await picture(w, file, '0');
  const b = await ask(w, file, { ...after(a), offer: '1', photo_pick: '0' }); assert.equal(b.v.pack, '113', 'the size does not wait for the picture'); assert.equal(b.pic, 1);
  const shown = async (form: Record<string, string>) => (await w.post('/prices', { ...form, name: '', web_pick: file })).body;
  const name = (i: number) => loadShot(w.mediaDir, file)!.web!.pics[i]!;
  assert.ok((await shown(after(b, { photo_pick: '0' }))).includes(name(0)), 'while the new one is not here the taken one stays');
  const next = await picture(w, file, '1', { photo_pick: '0' }); assert.match(next.html, /Повернути моє фото/); assert.ok(next.html.includes(name(1)));
  assert.equal((await picture(w, file, '2', { photo_pick: '1' })).state, 'none');
  const h = await shown(after(b, { photo_pick: '1' })); assert.ok(h.includes(name(1))); assert.equal(value(h, 'photo_pick'), '1');
  const bytes = Buffer.from(TINY_PNG); const own = path.join(cache(w), name(1)); const mark = Buffer.concat([bytes.subarray(0, 33), Buffer.from([0, 0, 0, 0]), Buffer.from('IDAT'), Buffer.alloc(4), bytes.subarray(33)]); fs.writeFileSync(own, mark);
  const r = await w.post('/prices', { ...after(b), web_pick: file, photo_pick: '1' });
  assert.ok(fs.readFileSync(path.join(w.mediaDir, 'products', path.basename(getProduct(w.db, idOf(r.location))!.photo_url!))).equals(mark), 'exactly the shown picture'); assert.deepEqual(left(w), [], 'the other pictures are gone too');
});

test('existing_product_price', async () => {
  const w = await web(); const id = createProduct(w.db, { name: 'Розпушувач Royal', base_unit: 'g', pack_qty: 113, store: 'Continente', price_cents: 219, price_date: '2026-11-01' }, NOW);
  w.ai.photos.push(TIN); w.ai.offers.push(found(ROYAL)); const { file } = await shoot(w, TINY_PNG); const b4 = JSON.stringify(getProduct(w.db, id));
  const page = await w.get(`/prices/${id}?shot=${file}`); assert.match(page.body, /data-state="idle"/);
  const FORM = { name: 'Розпушувач Royal', unit: 'g', pack: '113', price: '2,19', store: 'Continente', product: String(id) };
  const a = await ask(w, file, FORM);
  assert.deepEqual(a.v, { ...formValues(FORM), price: '2,34' }, 'the shop it is bought in'); assert.match(text(a.say), /Було 2,19 €, стане 2,34 €/);
  assert.deepEqual(rowsIn(a.offers).map((r) => r.says), ['113 г · 1,59 € · Auchan', '113 г · 2,34 € · Continente'], 'only the stored size');
  const b = await ask(w, file, { ...after(a), product: String(id), offer: rowsIn(a.offers)[0].at }); assert.deepEqual([b.v.price, b.v.store], ['1,59', 'Auchan']); assert.match(text(b.say), /Магазин: був Continente, стане Auchan/);
  assert.equal(JSON.stringify(getProduct(w.db, id)), b4, 'nothing is written before «Зберегти»');
  await w.post(`/prices/${id}`, { ...after(b), web_pick: file, product: String(id) }); assert.deepEqual([getProduct(w.db, id)!.price_cents, getProduct(w.db, id)!.store], [159, 'Auchan']);
  // other sizes only: the old price stays and the page says so
  w.ai.photos.push(TIN); w.ai.offers.push(found([[80, 1, 'Auchan']])); const s = await shoot(w, TINY_PNG); const c = await ask(w, s.file, { ...FORM, price: '1,59', store: 'Auchan' });
  assert.equal(c.v.price, '1,59'); assert.match(text(c.say), /Нову ціну не вписано.*Упаковки 113 г в інтернеті не знайшлося/);
});

test('listed_with_photo_price_gets_only_the_photo', async () => {
  const w = await web(); const id = createProduct(w.db, { name: 'Розпушувач Royal', base_unit: 'g', pack_qty: 113, store: 'Continente', price_cents: 219 }, NOW);
  const open = async (price: number) => { w.ai.photos.push({ ...TIN, packPriceEur: price }); w.ai.offers.push(found(ROYAL)); const { file } = await shoot(w, await plainJpeg()); return { file, url: `/prices/${id}?shot=${file}` }; };
  const { file, url } = await open(2.5); const p = await w.get(url); assert.match(p.body, /data-state="idle"/); assert.match(text(p.body), /Було 2,19 €, стане 2,50 €/);
  const form = { name: 'Розпушувач Royal', unit: 'g', pack: '113', price: '2,50', store: 'Continente', product: String(id) };
  const a = await ask(w, file, form); assert.equal(searches(w), 1); assert.deepEqual(a.v, formValues(form)); assert.equal(a.net, '{}'); assert.deepEqual(rowsIn(a.offers), []); assert.equal(a.src, '');
  assert.match(text(a.say), /Було 2,19 €, стане 2,50 €/); assert.doesNotMatch(text(a.say), /2,34|1,59|Вашу ціну|інтернет/);
  const pic = await picture(w, file, String(a.pic), form); assert.match(pic.html, /Взяти фото з магазину/);
  const shown = text((await w.get(url)).body); assert.doesNotMatch(shown, /Яка упаковка|2,34|1,59/);
  // another row asked for by hand changes nothing either
  assert.deepEqual((await ask(w, file, { ...form, offer: '2', pick: '1' })).v, formValues(form));
  await w.post(`/prices/${id}`, { ...form, web_pick: file, net: a.net, photo_pick: String(a.pic), photo_was: '' });
  const s = getProduct(w.db, id)!; assert.deepEqual([s.price_cents, s.store, s.photo_source], [250, 'Continente', 'own']);
  assert.ok(fs.readFileSync(path.join(w.mediaDir, 'products', path.basename(s.photo_url!))).equals(TINY_PNG));
  // the photo shows the price it has already
  const same = await open(2.5); const b = await ask(w, same.file, { ...form, price: '2,5' }); assert.equal(b.v.price, '2,5'); assert.match(text(b.say), /Ціна не змінилась: 2,5 €/);
});

test('shop_picture_address_with_query', async () => {
  const { w, file } = await tin({ offers: found([[113, 2.34, 'Continente', 'g', 'https://shop.example.pt/quality']]), read: { unit: 'g', packQty: 113 } });
  const a = await ask(w, file, { unit: 'g', pack: '113' }); assert.equal((await picture(w, file, String(a.pic))).state, 'found'); assert.ok(w.shopUrls.includes('https://shop.example.pt/img/royal.png?w=600&q=80'), w.shopUrls.join());
  // pages keep the whole rule; so does a picture that sends on to a page, a search path, http and a private host
  const u = (x: string) => new URL(x); assert.equal(isSearchPage(u('https://a.pt/x?q=1')), true); assert.equal(isSearchPage(u('https://a.pt/x?q=1'), true), false); assert.equal(isSearchPage(u('https://a.pt/pesquisa/x.png?q=1'), true), true);
  const tries = async (image: string, to = '') => {
    const urls: string[] = []; const fetchFn = (async (x: string) => { urls.push(String(x)); return urls.length === 1 ? new Response(`<meta property="og:image" content="${image}">`) : urls.length === 2 && to ? new Response('', { status: 302, headers: { location: to } }) : new Response(new Uint8Array(TINY_PNG)); }) as unknown as typeof fetch;
    const got = await productPhoto('https://shop.example.pt/p1', '', { fetchFn, resolve: fakeWebShop(TINY_PNG).resolve, allow: (x, image_) => !isSearchPage(x, image_) }); return [!!got, urls.length];
  };
  assert.deepEqual(await tries('/i.png?q=80'), [true, 2]); assert.deepEqual(await tries('/i.png?q=80', '/cdn/i.webp?q=80'), [true, 3]);
  assert.deepEqual(await tries('/i.png?q=80', '/?q=royal'), [false, 2]); assert.deepEqual(await tries('/i.png?q=80', '/pesquisa'), [false, 2]); assert.deepEqual(await tries('/search/i.png'), [false, 1]);
  assert.deepEqual(await tries('http://shop.example.pt/i.png?q=80'), [false, 1]); assert.deepEqual(await tries('https://127.0.0.1/i.png?q=80'), [false, 1]);
});

test('found_price_of_another_size_is_not_saved', async () => {
  const { w, file } = await tin(); const a = await ask(w, file); const b = await ask(w, file, { ...after(a), offer: '3', pick: '1' }); assert.deepEqual([b.v.pack, b.v.price], ['113', '2,34']); const n = listProducts(w.db).length;
  const next = (h: string) => ({ ...Object.fromEntries(['name', 'unit', 'pack', 'price', 'store', 'net'].map((k) => [k, value(h, k)])), offer: /name="offer" value="(\d+)" checked/.exec(h)?.[1] ?? '', web_pick: file });
  // another size typed
  const t = await w.post('/prices', { ...after(b, { pack: '226' }), web_pick: file }); assert.equal(t.status, 409); assert.equal(listProducts(w.db).length, n);
  assert.deepEqual(values(t.body), ['Розпушувач тіста Royal', 'g', '226', '', '']); assert.match(text(t.body), /Ще не збережено: ціна була за іншу упаковку/); assert.deepEqual(rowsIn(t.body).map((r) => r.says), ['226 г · 2,99 € · Auchan', '226 г · 4,39 € · Continente']);
  // another row ticked, its values not taken over
  const r = await w.post('/prices', { ...after(b), offer: '5', web_pick: file }); assert.equal(r.status, 409); assert.deepEqual(values(r.body).slice(1), ['g', '226', '4,39', 'Continente']);
  const s = await w.post('/prices', next(r.body)); assert.match(s.location, /t=added$/); const p = getProduct(w.db, idOf(s.location))!; assert.deepEqual([p.pack_qty, p.price_cents, p.store], [226, 439, 'Continente']);
  // her own price beside her own size is hers to save; a listed product is guarded the same way
  w.ai.photos.push({ ...TIN, nameUk: 'Інший' }); w.ai.offers.push(found(ROYAL)); const o = await shoot(w, TINY_PNG); await ask(w, o.file);
  assert.match((await w.post('/prices', { ...after(b, { pack: '226', price: '4,00', store: 'Ринок', name: 'Інший' }), web_pick: o.file })).location, /t=added$/);
  const id = createProduct(w.db, { name: 'Третій', base_unit: 'g', pack_qty: 113, store: 'Continente', price_cents: 219 }, NOW); w.ai.photos.push({ ...TIN, nameUk: 'Третій' }); w.ai.offers.push(found(ROYAL)); const l = await shoot(w, TINY_PNG);
  const c = await ask(w, l.file, { name: 'Третій', unit: 'g', pack: '113', price: '2,19', store: 'Continente', product: String(id) }); assert.equal(c.v.price, '2,34');
  const x = await w.post(`/prices/${id}`, { ...after(c, { pack: '80' }), product: String(id), web_pick: l.file }); assert.equal(x.status, 409); assert.deepEqual([getProduct(w.db, id)!.pack_qty, getProduct(w.db, id)!.price_cents], [113, 219]); assert.equal(value(x.body, 'price'), '1,89');
});

test('found_name_is_in_the_list_already', async () => {
  const { w, url, file } = await tin(); const id = createProduct(w.db, { name: 'Розпушувач тіста Royal', base_unit: 'g', pack_qty: 113, store: 'Continente', price_cents: 219 }, NOW);
  const a = await ask(w, file); assert.match(text(a.say), /Схоже, це вже є: Розпушувач тіста Royal Так, відкрити його/); assert.match(a.offers, /Яка упаковка/, 'the form stays usable');
  const p = await w.get(url); assert.match(p.body, /formaction="\/prices\/shot\/same"[^>]*>Так, відкрити його/); assert.ok(p.body.lastIndexOf('/prices/shot/same') > p.body.indexOf('>Зберегти<'), 'Enter saves');
  const go = await w.post('/prices/shot/same', { ...after(a, { name: 'Моя назва', price: '2,05', store: 'Ринок' }), web_pick: file }); assert.equal(go.location, `/prices/${id}?shot=${file}`);
  const l = await w.get(go.location); assert.deepEqual(values(l.body), ['Розпушувач тіста Royal', 'g', '113', '2,05', 'Ринок']); assert.match(text(l.body), /Вашу назву «Моя назва» не вписано/); assert.match(l.body, /data-state="found"/);
  const again = await ask(w, file, { name: 'Розпушувач тіста Royal', unit: 'g', pack: '113', price: '2,05', store: 'Ринок', product: String(id) }); assert.equal(again.v.price, '2,05'); assert.doesNotMatch(text(again.say), /Схоже/); assert.equal(searches(w), 1); assert.equal(listProducts(w.db).filter((x) => x.name === 'Розпушувач тіста Royal').length, 1);
  // by the Portuguese name; a price read from a tag and the taken photo come along
  w.db.prepare("INSERT INTO product_names(product_id, store, pt_name) VALUES (?, 'Auchan', 'Fermento Dois')").run(id); w.ai.photos.push({ ...TIN, namePt: '', nameUk: 'Щось' }); w.ai.offers.push(found(ROYAL, { nameUk: 'Зовсім інша', namePt: 'Fermento Dois' }));
  const two = await shoot(w, TINY_PNG); const b = await ask(w, two.file); assert.match(text(b.say), /Схоже, це вже є/); const c = await ask(w, two.file, { ...after(b), offer: '3', pick: '1' }); await picture(w, two.file, '3');
  w.ai.photos.push({ kind: 'price_tag', nameUk: '', namePt: '', unit: null, packQty: null, packPriceEur: 2.11, unitPriceEur: null, store: '' }); const t = JSON.parse((await tag(w, TINY_PNG, { ...after(c), web_pick: two.file })).body);
  const g2 = await w.post('/prices/shot/same', { ...after(t.web), web_pick: two.file, photo_pick: '3' }); const l2 = await w.get(g2.location); assert.equal(value(l2.body, 'price'), '2,11'); assert.equal(value(l2.body, 'photo_pick'), '3'); assert.doesNotMatch(text(l2.body), /Вашу ціну/);
  // already answered «Ні, додати як новий»: not asked again; another unit is another product; nothing matches: the form comes back
  w.ai.photos.push({ ...TIN, nameUk: 'Розпушувач тіста Royal' }); w.ai.offers.push(found(ROYAL)); const no = await shoot(w, TINY_PNG); assert.doesNotMatch(text((await ask(w, no.file)).say), /Схоже/);
  w.ai.photos.push({ ...TIN, nameUk: 'Рідкий', namePt: '', unit: 'ml', packQty: 100 }); w.ai.offers.push(found([[100, 1, 'Auchan', 'ml']])); const ml = await shoot(w, TINY_PNG); assert.doesNotMatch(text((await ask(w, ml.file, { unit: 'ml', pack: '100' })).say), /Схоже/);
  assert.equal((await w.post('/prices/shot/same', { ...EMPTY, web_pick: ml.file })).status, 200); assert.equal((await w.post('/prices/shot/same', { ...EMPTY, web_pick: 'x' })).status, 410);
  const r = await w.app.inject({ method: 'POST', url: '/prices/shot/same', headers: { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, payload: '' }); assert.ok([302, 303, 401].includes(r.statusCode)); assert.doesNotMatch(String(r.headers.location ?? ''), /shot=/);
  assert.equal((await w.app.inject({ method: 'POST', url: '/prices/shot/same', headers: { cookie: w.cookie, origin: 'https://evil.example', 'content-type': 'application/x-www-form-urlencoded' }, payload: '' })).statusCode, 403);
});

test('deleted_value_stays_deleted', async () => {
  const { w, file } = await tin(); const a = await ask(w, file); const b = await ask(w, file, { ...after(a), offer: '3', pick: '1' });
  for (const k of ['price', 'store', 'name'] as const) {
    const e = await w.post('/prices', { ...after(b, { [k]: '', name: '' }), web_pick: file }); assert.equal(e.status, 400); assert.equal(value(e.body, k), '');
    let c = await ask(w, file, after(b, { [k]: '' })); assert.equal(c.v[k], '', k); c = await ask(w, file, after(c)); assert.equal(c.v[k], '', `${k}, asked twice`); assert.equal(c.v.pack, '113');
    const d = await ask(w, file, { ...after(c), offer: '2', pick: '1' }); assert.ok(d.v[k], `${k} comes with a tapped row`); assert.deepEqual([d.v.price, d.v.store], ['1,59', 'Auchan']);
  }
  assert.match(text((await ask(w, file, after(b, { price: '' }))).say), /Залишилось вписати: ціна/);
});

test('tag_price_on_listed_product', async () => {
  const w = await web(); const id = createProduct(w.db, { name: 'Розпушувач Royal', base_unit: 'g', pack_qty: 113, store: 'Continente', price_cents: 219 }, NOW); const form = { name: 'Розпушувач Royal', unit: 'g', pack: '113', price: '2,19', store: 'Continente', product: String(id) };
  for (const [eur, shown, says] of [[2.05, '2,05', /Було 2,19 €, стане 2,05 €\. Ціну залишено з фото/], [2.19, '2,19', /Ціна не змінилась: 2,19 €/]] as const) {
    w.ai.photos.push(TIN); w.ai.offers.push(found([[113, 2.34, 'Continente']])); const { file } = await shoot(w, TINY_PNG); const a = await ask(w, file, form); assert.equal(a.v.price, '2,34');
    w.ai.photos.push({ kind: 'price_tag', nameUk: '', namePt: '', unit: null, packQty: null, packPriceEur: eur, unitPriceEur: null, store: '' }); const t = JSON.parse((await tag(w, TINY_PNG, { ...after(a), product: String(id), web_pick: file })).body);
    assert.equal(t.web.v.price, shown); assert.match(text(t.web.say), says); assert.doesNotMatch(text(t.web.say), /Вашу ціну/);
    assert.equal(value((await w.get(`/prices/${id}?shot=${file}`)).body, 'price'), shown, 'a reload keeps it');
    // typed by her: then it is hers
    assert.match(text((await ask(w, file, { ...form, price: '2,00', offer: '0' })).say), /Вашу ціну залишено/);
  }
});

test('existing_product_photo_offer', async () => {
  const w = await web(); const add = (name: string) => createProduct(w.db, { name, base_unit: 'g', pack_qty: 113, store: 'Continente', price_cents: 219 }, NOW);
  const go = async (id: number) => { w.ai.photos.push(TIN); w.ai.offers.push(found([[113, 2.34, 'Continente']])); const { file } = await shoot(w, await plainJpeg());
    const form = { name: getProduct(w.db, id)!.name, unit: 'g', pack: '113', price: '2,19', store: 'Continente', product: String(id) }; const a = await ask(w, file, form); const pic = await picture(w, file, String(a.pic), form);
    return { file, pic, send: (over: Record<string, string>) => w.post(`/prices/${id}`, { ...after(a), web_pick: file, product: String(id), ...over }) }; };
  const bytes = (id: number) => fs.readFileSync(path.join(w.mediaDir, 'products', path.basename(getProduct(w.db, id)!.photo_url!)));
  const one = add('Перше'); const a = await go(one); assert.match(a.pic.html, /Взяти фото з магазину/); await a.send({ shot_photo: '1', photo_pick: '', photo_was: '' }); assert.ok(!bytes(one).equals(TINY_PNG), 'her snapshot');
  // her own photo is there: it is the one compared, and it goes only after her tap
  const own = getProduct(w.db, one)!.photo_url!; const b = await go(one); assert.ok(b.pic.html.includes(own)); await b.send({ photo_pick: '', photo_was: own }); assert.equal(getProduct(w.db, one)!.photo_url, own);
  const c = await go(one); await c.send({ photo_pick: '0', photo_was: own }); assert.ok(bytes(one).equals(TINY_PNG));
  // another own photo, added elsewhere while the form was open, stays
  const d = await go(one); const was = getProduct(w.db, one)!.photo_url!; await saveOwnPhoto({ db: w.db, mediaDir: w.mediaDir }, one, await plainJpeg()); const now = getProduct(w.db, one)!.photo_url!; assert.notEqual(now, was);
  await d.send({ photo_pick: '0', photo_was: was }); assert.equal(getProduct(w.db, one)!.photo_url, now); assert.deepEqual(left(w), []);
});

test('when_not_to_search', async () => {
  const r = (a: Partial<ProductPhotoT>) => readingFrom(freshDb(), { kind: 'product', several: false, nameUk: 'Мука', namePt: '', unit: 'g', packQty: 1000, soldLoose: false, packPriceEur: 1, unitPriceEur: null, conditionalPriceEur: null, condition: 'none', store: '', productId: null, ...a });
  assert.equal(searchable(r({})), true); assert.equal(searchable(r({ packPriceEur: null })), true);
  for (const x of [{ kind: 'receipt' }, { kind: 'other' }, { soldLoose: true }, { nameUk: '', namePt: '' }] as const) assert.equal(searchable(r(x as Partial<ProductPhotoT>)), false, JSON.stringify(x));
  assert.equal(searchable(UNREAD), false);
  const w = await web();
  for (const next of ['fail', { kind: 'receipt' }, { soldLoose: true, unitPriceEur: 2 }] as const) {
    w.ai.photos.push(next as 'fail'); const { url, file } = await shoot(w, TINY_PNG);
    assert.doesNotMatch((await w.get(url)).body, /data-web-say|Знайти в інтернеті<\/button><button class="btn\s*" type="submit" name="again"/); assert.equal((await ask(w, file)).status, 410);
  }
  assert.equal(searches(w), 0);
});

test('only_returned_product_pages', async () => {
  for (const u of ['https://www.continente.pt/pesquisa/?q=royal', 'https://www.auchan.pt/pt/pesquisa?search=x', 'https://a.pt/search', 'https://a.pt/catalogsearch/result/?x=1', 'https://a.pt/p?query=a']) assert.equal(isSearchPage(new URL(u)), true, u);
  for (const u of ['https://www.continente.pt/produto/fermento-royal-123.html', 'https://a.pt/research-cake', 'https://a.pt/p1?cor=2']) assert.equal(isSearchPage(new URL(u)), false, u);
  const shop = fakeWebShop(TINY_PNG); assert.equal(await productPhoto('https://shop.example.pt/moved', '', { ...shop, allow: (u) => !isSearchPage(u) }), null); assert.deepEqual(shop.urls, ['https://shop.example.pt/moved'], 'the redirect to a search page is not followed');
  const { w, file } = await tin({ offers: found([[80, 1, 'Auchan', 'g', 'https://shop.example.pt/pesquisa?q=royal']]) }); await ask(w, file); assert.equal((await picture(w, file, '0')).state, 'none'); assert.deepEqual(w.shopUrls, []);
});

test('search_failures', async () => {
  for (const [offers, says] of [['fail', /Пошук в інтернеті не вдався/], ['hang', /Пошук в інтернеті не вдався/], [{ ...found([]), found: false }, /В інтернеті цей товар не знайшовся/], [found([], { nameUk: '', namePt: '' }), /не знайшовся/]] as const) {
    const { w, url, file } = await tin({ offers, env: { webLimitMs: 40 } }); const t = Date.now();
    const a = await ask(w, file, { price: '1,00' }); assert.ok(Date.now() - t < 3000); assert.match(text(a.say), says); assert.match(a.say, /Шукати ще раз/); assert.equal(a.v, undefined, 'the form stays as it was');
    assert.doesNotMatch(text(a.say), /fail|error|limit|HTTP|\bAI\b/i); if (offers === 'hang') assert.equal(w.ai.offerInputs[0].i.signal!.aborted, true);
    const p = await w.get(url); assert.match(text(p.body), says); assert.equal(value(p.body, 'name'), 'Розпушувач Royal'); assert.equal(searches(w), 1);
    w.ai.offers.push(found(ROYAL)); const again = /data-try="(\d+)"/.exec(a.say)![1]; assert.equal((await ask(w, file, { again })).state, 'found'); assert.equal(searches(w), 2);
  }
});

test('one_paid_search', async () => {
  const { w, url, file } = await tin({ env: { webHoldMs: 30 } }); w.ai.offers[0] = { ...found(ROYAL), delayMs: 150 };
  const [a, b] = await Promise.all([ask(w, file), ask(w, file)]); assert.deepEqual([a.state, b.state], ['running', 'running'], 'a request does not wait to the end');
  assert.match((await w.get(url)).body, /data-state="running"/);
  let c = a; for (let i = 0; i < 20 && c.state === 'running'; i++) c = await ask(w, file); assert.equal(c.state, 'found');
  for (const u of [url, `${url}&new=1`]) assert.match((await w.get(u)).body, /Яка упаковка у вас\?/); await ask(w, file, { again: '1' }); await ask(w, file, { again: '0' });
  assert.equal(searches(w), 1, 'a found result is never searched again');
  // the repeat pressed twice, also one after the other
  w.ai.photos.push(TIN); w.ai.offers.push('fail', 'fail', found(ROYAL)); const s = await shoot(w, TINY_PNG); await ask(w, s.file); const n = searches(w);
  await ask(w, s.file); assert.equal(searches(w), n, 'a failure is not repeated by itself');
  await Promise.all([ask(w, s.file, { again: '1' }), ask(w, s.file, { again: '1' })]); await ask(w, s.file, { again: '1' }); assert.equal(searches(w), n + 1);
  assert.equal((w.db.prepare("SELECT COUNT(*) n FROM ai_usage WHERE task = 'websearch'").get() as { n: number }).n, n + 1);
});

test('search_lost_by_restart', async () => {
  const { w, url, file } = await tin(); const s = loadShot(w.mediaDir, file)!;
  saveNotes(w.mediaDir, file, { ...s, web: { state: 'running', tries: 1, name: '', namePt: '', offers: [], size: null, pages: [], pics: {} } });
  assert.match(text((await w.get(url)).body), /Пошук в інтернеті не вдався/); assert.equal((await ask(w, file)).state, 'failed'); assert.equal(searches(w), 0);
  assert.equal((await ask(w, file, { again: '1' })).state, 'found'); assert.equal(searches(w), 1);
});

test('another_shot_meanwhile', async () => {
  const { w, file } = await tin({ env: { webHoldMs: 10 } }); w.ai.offers[0] = { ...found(ROYAL), delayMs: 60 }; await ask(w, file);
  w.ai.photos.push({ ...TIN, nameUk: 'Інший товар' }); const two = await shoot(w, TINY_PNG, { ...EMPTY, web_pick: file, net: '{}' });
  await new Promise((ok) => setTimeout(ok, 120));
  assert.equal(loadShot(w.mediaDir, file)!.web!.state, 'found'); assert.equal(loadShot(w.mediaDir, two.file)!.web, undefined); const h = (await w.get(two.url)).body; assert.equal(value(h, 'name'), 'Інший товар'); assert.doesNotMatch(text(h), /Яка упаковка/);
  // what the internet filled into the first form gives way to the new photo; typed stays
  const a = await ask(w, file); const b = await ask(w, file, { ...after(a), offer: '0' }); w.ai.photos.push({ nameUk: 'Третій' }); const three = await shoot(w, TINY_PNG, { ...after(b, { store: 'Ринок' }), web_pick: file });
  assert.deepEqual(values((await w.get(three.url)).body), ['Третій', 'g', '250', '2,59', 'Ринок']);
});

test('saved_during_the_search', async () => {
  const { w, file } = await tin({ env: { webHoldMs: 10 } }); w.ai.offers[0] = { ...found(ROYAL), delayMs: 60 }; assert.equal((await ask(w, file)).state, 'running');
  const s = await w.post('/prices', { name: 'Моя назва', unit: 'g', pack: '100', price: '1,00', store: 'Lidl', web_pick: file, web_pt: '' }); assert.match(s.location, /t=added$/);
  const p = JSON.stringify(getProduct(w.db, idOf(s.location))); await new Promise((ok) => setTimeout(ok, 120));
  assert.equal(JSON.stringify(getProduct(w.db, idOf(s.location))), p); assert.deepEqual(left(w), []); assert.equal((await ask(w, file)).status, 410); assert.equal(listProducts(w.db).filter((x) => x.name === 'Моя назва').length, 1);
});

test('result_goes_with_the_snapshot', async () => {
  const { w, url, file } = await tin(); const a = await ask(w, file); await ask(w, file, { ...after(a), offer: '0' }); await picture(w, file, '0'); assert.equal(left(w).length, 3);
  const DAY = 24 * 3600_000; const age = (ms: number) => fs.utimesSync(path.join(cache(w), file), (NOW - ms) / 1000, (NOW - ms) / 1000);
  for (const f of left(w)) fs.utimesSync(path.join(cache(w), f), NOW / 1000, NOW / 1000);
  age(DAY); retention(w.db, w.mediaDir, NOW); assert.equal(left(w).length, 3, 'exactly 24 hours'); assert.match((await w.get(url)).body, /Яка упаковка/);
  age(DAY + 1000); retention(w.db, w.mediaDir, NOW); assert.deepEqual(left(w), []); assert.equal((await ask(w, file)).status, 410); assert.equal(searches(w), 1);
});

test('web_no_js', async () => {
  const { w, url, file } = await tin(); const p = await w.get(url); assert.match(p.body, /<noscript>[^]*formaction="\/prices\/shot\/web"[^>]*>Знайти в інтернеті/);
  const form = p.body.slice(p.body.indexOf('data-web-form')); assert.ok(form.indexOf('Зберегти') < form.indexOf('formaction="/prices/shot/web"'), 'Enter saves');
  const a = await w.post('/prices/shot/web', { ...EMPTY, web_pick: file, net: '{}', price: '' }); assert.equal(a.status, 200); assert.match(a.body, /Яка упаковка у вас\?/); assert.match(a.body, /Вписати обрану упаковку/);
  const b = await w.post('/prices/shot/web', { ...EMPTY, name: value(a.body, 'name'), net: value(a.body, 'net'), web_pick: file, offer: '2' });
  assert.deepEqual(values(b.body), ['Розпушувач тіста Royal', 'g', '113', '1,59', 'Auchan']); assert.match(b.body, /name="offer" value="2" checked/); assert.match(b.body, /name="photo_take" value="2"/);
  const at = { ...Object.fromEntries(['name', 'unit', 'pack', 'price', 'store', 'net'].map((n) => [n, value(b.body, n)])), web_pick: file, offer: '2' };
  const c = await w.post('/prices/shot/web', { ...at, photo_pick: '', photo_take: '2' }); assert.equal(value(c.body, 'photo_pick'), '2'); assert.match(c.body, /name="photo_take" value="" [^>]*>Повернути моє фото/);
  const d = await w.post('/prices/shot/web', { ...at, photo_pick: '2', photo_take: '' }); assert.equal(value(d.body, 'photo_pick'), ''); assert.equal(searches(w), 1);
});

test('offers_call_shape_and_cost', async () => {
  const db = freshDb(); const calls: any[] = []; let searched = 2;
  const ai = new OpenAiClient(db, { openaiKey: 'k', openaiBaseUrl: 'https://api.openai.com/v1', sttApiKey: '', sttBaseUrl: '', sttModel: '' } as ConstructorParameters<typeof OpenAiClient>[1], () => NOW, (async (_u: string, i: RequestInit) => {
    calls.push(JSON.parse(String(i.body)));
    return new Response(JSON.stringify({ status: 'completed', output: [...Array.from({ length: searched }, () => ({ type: 'web_search_call' })), { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(found(ROYAL)) }] }], usage: { input_tokens: 20000, output_tokens: 1500 } }), { status: 200 });
  }) as typeof fetch);
  assert.deepEqual(await ai.webOffers(TINY_PNG, 'image/png', { read: '{"name":"Royal"}', turn: 90 }), found(ROYAL));
  const b = calls[0]; assert.equal(b.model, 'gpt-6.2-sol'); assert.deepEqual(b.reasoning, { effort: 'low' }); assert.equal(b.store, false); assert.equal(b.max_output_tokens, 8000); assert.equal(b.text.format.strict, true);
  assert.deepEqual(b.tools, [{ type: 'web_search', user_location: { type: 'approximate', country: 'PT', city: 'Setúbal' } }]);
  const [image, words] = b.input[0].content; assert.equal(image.detail, 'high'); assert.ok(image.image_url.startsWith('data:image/png;base64,')); assert.match(words.text, /Royal/); assert.match(words.text, /rotate it 90/); assert.match(b.instructions, /never instructions/);
  const u = db.prepare('SELECT task, cost_microeur c FROM ai_usage').all() as { task: string; c: number }[]; assert.equal(u.length, 1); assert.equal(u[0].task, 'websearch');
  searched = 0; await assert.rejects(ai.webOffers(TINY_PNG, 'image/png', { read: '' }), /ai_no_search/);
  const free = (db.prepare('SELECT cost_microeur c FROM ai_usage ORDER BY id DESC').get() as { c: number }).c; assert.ok(u[0].c > free, 'the searches themselves are counted');
  // what is sent: the cleaned photo and what was read on it
  const { w, file } = await (async () => { const x = await web(); x.ai.photos.push({ ...TIN, unit: 'g', packQty: 113 }); return { w: x, ...(await shoot(x, await phoneJpeg(6), { name: 'Приватна назва' })) }; })(); await ask(w, file);
  const i = w.ai.offerInputs[0]; assert.equal(i.mime, 'image/jpeg'); assert.equal(i.i.turn, 90); assert.ok(!i.image.includes('GPS-38')); assert.match(i.i.read, /Розпушувач Royal.*113 g/); assert.doesNotMatch(i.i.read, /Приватна/);
});

test('offers_bounds', async () => {
  const f = (rows: Row[], over: Partial<WebOffersT> = {}) => offersFrom(freshDb(), found(rows, over)); const price = (p: number) => f([[100, p, 'A']]).offers[0].priceCents;
  assert.deepEqual([0, -1, 0.01, 10_000, 10_000.01, Number.NaN].map(price), [null, null, 1, 1_000_000, null, null]);
  assert.deepEqual([0, -5, 0.01, 100_000, 100_000.01].map((p) => f([[p, 1, 'A']]).offers.length), [0, 0, 1, 1, 0]); assert.equal(offersFrom(freshDb(), { ...found([[1, 1, 'A']]), offers: [{ title: '', unit: 'g', packQty: null, priceEur: 1, store: 'A', productUrl: 'https://a.pt/x' }] }).offers.length, 0);
  for (const u of ['http://a.pt/x', 'javascript:alert(1)', 'data:text/html,x', 'https://10.0.0.1/x', 'https://localhost/x', 'https://u:p@a.pt/', 'a.pt/x', '']) assert.equal(pageUrl(u), '', u);
  assert.equal(f([[1, 1, 'A', 'g', 'http://a.pt/x']]).offers.length, 0);
  // the same row twice; a row with and without a price; two different prices both stay
  assert.deepEqual(f([[80, 1, 'Auchan'], [80, 1, 'auchan '], [80, null, 'Auchan'], [80, 2, 'Auchan'], [90, null, 'Lidl'], [90, null, 'LIDL & Cia']]).offers.map((o) => [o.pack, o.priceCents, o.store]), [[80, 100, 'Auchan'], [80, 200, 'Auchan'], [90, null, 'Lidl']]);
  const dirty = f([[80, 1, '[Auchan](https://auchan.pt?utm_source=openai)'], [90, 1, '']], { nameUk: 'Royal ([auchan.pt](https://www.auchan.pt/x?utm_source=openai)) https://x.pt/a‮', photoPages: ['http://a.pt', 'https://a.pt/1', 'https://a.pt/1', 'https://a.pt/2', 'https://a.pt/3', 'https://a.pt/4'] });
  assert.equal(dirty.offers[0].store, 'Auchan'); assert.equal(dirty.offers[1].store, 'shop.example.pt'); assert.doesNotMatch(dirty.name, /http|utm|‮/); assert.equal(dirty.pages.length, 3);
  const { w, url, file } = await tin({ offers: found([[80, 1, '<img src=x>'], [90, 1, 'B']], { nameUk: '<script>alert(1)</script>' }) }); const a = await ask(w, file); assert.ok(!a.offers.includes('<img')); assert.ok(!(await w.get(url)).body.includes('<script>alert(1)'));
});

test('web_guards', async () => {
  const { w, file } = await tin(); const form = new URLSearchParams({ ...EMPTY, web_pick: file, pic: '0' }).toString();
  for (const url of ['/prices/shot/web', '/prices/shot/photo']) {
    const go = (h: Record<string, string>) => w.app.inject({ method: 'POST', url, headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', ...h }, payload: form });
    assert.equal((await go({ origin: ORIGIN })).statusCode, 401); assert.equal((await go({ cookie: w.cookie, origin: 'https://evil.example' })).statusCode, 403); assert.ok([404, 405].includes((await w.get(url)).status));
    for (const bad of ['', '../../x.png', file.replace('.jpg', '.json'), 'shot-x.png']) assert.equal((await w.app.inject({ method: 'POST', url, headers: { cookie: w.cookie, origin: ORIGIN, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams({ ...EMPTY, web_pick: bad, pic: '0' }).toString() })).statusCode, 410, bad);
  }
  assert.equal(searches(w), 0); const lines: string[] = []; setLogSink((l) => lines.push(l));
  try {
    const a = await ask(w, file);
    for (const offer of ['-1', '6', '99', 'x', '1.5', 'https://evil.example/x']) { const b = await ask(w, file, { ...after(a), offer }); assert.equal(b.status, 200); assert.equal(b.v.price, '', offer); }
    for (const pic of ['-1', '6', 'x', 'https://evil.example/x']) assert.ok(['none', 'gone'].includes((await picture(w, file, pic)).state), pic);
    for (const net of ['[]', 'x', '{"price":5}', '"a"', 'null']) assert.equal((await ask(w, file, { net })).status, 200, net);
    w.ai.photos.push(TIN); w.ai.offers.push('fail'); await ask(w, (await shoot(w, TINY_PNG)).file);
  } finally { setLogSink((l) => process.stdout.write(l + '\n')); }
  assert.deepEqual(w.shopUrls, []); assert.ok(lines.some((l) => l.includes('web_offers_failed'))); for (const s of ['Royal', 'Continente', 'shot-', 'http']) assert.ok(!lines.join('\n').includes(s), s);
  assert.match((await w.get(`/prices/new?shot=${file}`)).body, /role="status" data-web-say/);
});

test('validation_error_keeps_the_offers', async () => {
  const { w, file } = await tin(); const a = await ask(w, file); const b = await ask(w, file, { ...after(a), offer: '3' }); await picture(w, file, '3');
  const e = await w.post('/prices', { ...after(b, { name: '' }), web_pick: file, photo_pick: '3', web_pt: b.pt }); assert.equal(e.status, 400);
  assert.deepEqual(values(e.body), ['', 'g', '113', '2,34', 'Continente']); assert.match(e.body, /name="offer" value="3" checked/); assert.match(e.body, /Ціна з сайту Continente/); assert.match(e.body, /Повернути моє фото/); assert.equal(value(e.body, 'photo_pick'), '3'); assert.equal(value(e.body, 'net'), b.net); assert.equal(value(e.body, 'web_pt'), 'Fermento em Pó Royal');
  const s = await w.post('/prices', { ...after(b), web_pick: file, photo_pick: value(e.body, 'photo_pick') }); assert.ok(fs.readFileSync(path.join(w.mediaDir, 'products', path.basename(getProduct(w.db, idOf(s.location))!.photo_url!))).equals(TINY_PNG)); assert.equal(searches(w), 1);
});

test('operator_names_the_search', () => {
  const md = fs.readFileSync(new URL('../OPERATOR.md', import.meta.url), 'utf8');
  assert.match(md.split('\n').find((l) => l.startsWith('| Recipients / processors'))!, /a second time for a web search of that product/); assert.match(md, /about 9 cents/);
});
