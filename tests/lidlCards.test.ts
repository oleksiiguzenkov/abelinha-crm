// «Схоже в Lidl» (owner 2026-12-16): free cards from the connected Lidl Plus catalogue, chosen by plain word rules, filled in only by a tap.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { NOW } from './helpers.ts';
import { web, ORIGIN, type Web } from './webkit.ts';
import { shoot, send, tag, value, values } from './photoKit.ts';
import { plainJpeg } from './photoFixtures.ts';
import { fakeLidlShopping } from '../src/integrations/lidlShoppingFake.ts';
import { parseCatalog } from '../src/integrations/lidlShopping.ts';
import type { LidlCandidate } from '../src/integrations/lidlSite.ts';
import type { ProductPhotoT } from '../src/ai/client.ts';
import { near, pickLidl, lidlQueries, weakQueries, takeCard, settlePrice, type Source } from '../src/domain/lidlCards.ts';
import type { FormValues } from '../src/domain/photoProduct.ts';
import { createProduct, getProduct, listProducts } from '../src/domain/catalog.ts';
import { loadShot, saveNotes, storedValues } from '../src/domain/photoProduct.ts';
import { fillPlusPrice } from '../src/domain/productPhotos.ts';
import { ptNames } from '../src/domain/receipts.ts';

const MEASURED = fakeLidlShopping().state.measured;
const answer = (q: string) => parseCatalog(MEASURED[q.toLowerCase().split(' ')[0]] ?? []);
const look = (name: string, hand: Parameters<typeof pickLidl>[1] = null) => { for (const q of lidlQueries(name)) { const got = pickLidl(name, hand, answer(q)); if (got.length) return got; } return []; };
const titles = (c: LidlCandidate[]) => c.map((x) => x.title);
const YOGURT: Partial<ProductPhotoT> = { nameUk: 'Йогурт грецький полуниця', namePt: 'Milbona Iogurte Grego de Morango', unit: null, packQty: null, packPriceEur: null, unitPriceEur: null, store: '' };
const EMPTY: FormValues = { name: 'Йогурт', unit: '', pack: '', price: '', store: '' };
const idOf = (loc: string) => Number(/\/prices\/(\d+)/.exec(loc)![1]);
const keys = (h: string) => [...h.matchAll(/name="take" value="(l\d)" class="pcard([^"]*)"/g)].map((m) => m[1] + m[2]);
interface Card { v: FormValues; net: string; lidl: string; gone: string; off: string; same?: boolean; back: Source[]; src: string; say: string }
const json = async (w: Web, url: string, form: Record<string, string>) => {
  const r = await w.app.inject({ method: 'POST', url, headers: { cookie: w.cookie, origin: ORIGIN, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams(form).toString() });
  return { status: r.statusCode, ...JSON.parse(r.body) } as { status: number; html: string; pick: string; pics: string; say: string; on: string; card: Card };
};
const connect = (w: Web) => w.post('/more/connections/lidl', { refreshToken: 'ref-0-ref-0-ref-0' });
async function shot(read: Partial<ProductPhotoT> = YOGURT, o: Parameters<typeof web>[0] = {}) {
  const w = await web({ images: true, ...o }); await connect(w); w.ai.photos.push(read); const { url, file } = await shoot(w, await plainJpeg());
  const form: Record<string, string> = { ...EMPTY, name: read.nameUk ?? '', web_pick: file, web_pt: read.namePt ?? '', net: '{}', lidl: '', photo_pick: '' };
  return { w, url, file, form, cards: (await json(w, '/prices/shot/lidl', form)).html };
}
const take = async (w: Web, form: Record<string, string>, key = 'l0') => { const a = await json(w, '/prices/photo/take', { ...form, take: key }); return { a, form: { ...form, ...a.card?.v, net: a.card?.net ?? form.net, lidl: a.card?.lidl ?? form.lidl, lidl_gone: a.card?.gone ?? form.lidl_gone ?? '', lidl_off: a.card?.off ?? form.lidl_off ?? '', photo_pick: a.pick } as Record<string, string> }; };
const c = (o: Partial<LidlCandidate> = {}): LidlCandidate => ({ title: 'Milbona Iogurte', url: 'https://www.lidl.pt/x', image: 'https://mam.cdn.schwarz/m/1.png', pack: '500g', plusId: 'a', priceCents: 165, brand: 'Milbona', ...o });

test('lidl_measured', () => {
  const oil = look('Azeite Virgem Extra Oliveira da Serra Futuro 750 ml', { unit: 'ml', pack: 750 });
  // the photo's word order: the label's brand comes later than the kind
  assert.deepEqual(titles(pickLidl('Azeite Virgem Extra Oliveira da Serra Futuro 750 ml', null, answer('oliveira'))), ['OLIVEIRA DA SERRA Azeite Virgem Extra']); assert.ok(oil.length <= 1);
  assert.deepEqual(titles(look('Sondey Canela 470 g')), ['Sondey Bolachas com Canela']);
  const yogurt = titles(look('Milbona Estilo Griego com Fruta Morango')); assert.equal(yogurt[0].includes('Morango'), true); assert.ok(yogurt.every((t) => t.startsWith('Milbona'))); assert.ok(yogurt.includes('Milbona Iogurte Grego de Morango'));
  const butter = titles(look('Milbona Manteiga sem sal adicionado 250 g')); assert.equal(butter[0], 'Milbona Manteiga sem Sal'); assert.ok(butter.every((t) => t.startsWith('Milbona')));
  assert.deepEqual(look('Royal Baking Powder'), []); assert.deepEqual(look('Royal Fermento em Pó'), [], 'another brand is never shown');
  const many = (n: number) => pickLidl('Milbona Iogurte', null, Array.from({ length: n }, () => c())).length; assert.deepEqual([many(3), many(4), many(5)], [3, 4, 4]);
});

test('griego_is_grego', async () => {
  for (const [a, b] of [['griego', 'grego'], ['iogurte', 'yogurte'], ['iogurt', 'iogurte'], ['morango', 'morango']]) { assert.ok(near(a, b), `${a} ${b}`); assert.ok(near(b, a)); }
  for (const [a, b] of [['nata', 'lata'], ['nata', 'natas'], ['queijo', 'queima'], ['royal', 'roupa'], ['griego', 'gregos']]) { assert.ok(!near(a, b), `${a} ${b}`); assert.ok(!near(b, a)); }
  assert.deepEqual(pickLidl('Milbana Iogurte', null, [c()]), [], 'a brand is never guessed');
  // production 2026-12-16: the only card was another yogurt
  const liquid = { id: 'liq_PT', title: 'Iogurte Líquido Sabores Morango', brand: 'Milbona', subtitles: ['4x160g'], imageUrl: 'https://mam.cdn.schwarz/m/liq.png', productLine: 'Food', price: 1.39 };
  const greek = MEASURED.milbona[0]; const name = 'Milbona Estilo Griego com Fruta Morango';
  const go = async (answers: Record<string, Record<string, unknown>[]>, namePt = name) => {
    const w = await web(); await connect(w); const asked: string[] = []; w.lidlPlus.measured = new Proxy({}, { get: (_t, k) => k === 'milbona' || k === 'sondey' || k === 'royal' ? answers[asked.at(-1)!] ?? [] : undefined });
    const push = w.lidlPlus.requests.push.bind(w.lidlPlus.requests); w.lidlPlus.requests.push = (...r) => { for (const x of r) { const q = new URL(x.url).searchParams.get('q'); if (q) asked.push(q); } return push(...r); };
    w.ai.photos.push({ ...YOGURT, namePt }); const { file } = await shoot(w, await plainJpeg()); const h = (await json(w, '/prices/shot/lidl', { ...EMPTY, web_pick: file })).html;
    return { asked, titles: [...h.matchAll(/class="pcard-t"[^>]*>([^<]*)</g)].map((m) => m[1]) };
  };
  for (const q of ['Milbona Morango', 'Milbona Iogurte Morango']) {
    const r = await go({ [name]: [liquid], [q]: [liquid, greek] });
    assert.deepEqual(r.asked, [name, 'Milbona Morango', 'Milbona Iogurte Morango']); assert.deepEqual(r.titles, ['Milbona Iogurte Grego de Morango', 'Milbona Iogurte Líquido Sabores Morango']);
  }
  // a good first answer, a one-word name and another brand ask nothing more
  assert.deepEqual((await go({ [name]: [greek] })).asked, [name]); assert.deepEqual((await go({ 'Sondey Canela': MEASURED.sondey }, 'Sondey Canela 470 g')).asked, ['Sondey Canela']);
  const royal = await go({ 'Royal Baking Powder': MEASURED.royal, 'Royal Baking': MEASURED.royal }, 'Royal Baking Powder'); assert.deepEqual(royal.titles, []); assert.deepEqual(royal.asked, ['Royal Baking Powder', 'Royal Baking']);
  for (const n of ['Milbona Manteiga sem sal adicionado 250 g', 'Azeite Virgem Extra Oliveira da Serra Futuro 750 ml', 'Sondey Canela 470 g']) { const best = pickLidl(n, null, [...answer('milbona'), ...answer('oliveira'), ...answer('sondey')])[0]; assert.ok(best); assert.deepEqual(weakQueries(n, best), [], n); }
});

test('lidl_rules', async () => {
  const fits = (name: string, o: Partial<LidlCandidate>) => pickLidl(name, null, [c(o)]).length === 1;
  assert.ok(fits('MILBONA IOGURTE', {})); assert.ok(fits('Milbona Bolacha', { title: 'Milbona Bolachas' }), 'plural'); assert.ok(fits('Pâo Belbake Pó', { title: 'Belbake Fermento em Po', brand: 'Belbake' }), 'accents');
  assert.ok(!fits('Milbona', {}), 'the brand alone'); assert.ok(!fits('Iogurte Grego', {}), 'the kind alone'); assert.ok(!fits('Milbona Iog', {}), 'part of a word'); assert.ok(!fits('Milbona Manteiga com 500 g', { title: 'Milbona Iogurte com 500 g' }), 'small words and sizes'); assert.ok(!fits('Oliveira Azeite', { title: 'Oliveira da Serra Azeite', brand: 'Oliveira da Serra' }), 'half a brand'); assert.ok(!fits('Ovos L', { title: 'Ovos L', brand: '' }), 'no brand');
  const order = pickLidl('Milbona Iogurte Grego', { unit: 'g', pack: 1000 }, [c({ title: 'Milbona Iogurte', plusId: '1' }), c({ title: 'Milbona Iogurte Grego', plusId: '2' }), c({ title: 'Milbona Iogurte Grego', pack: '1kg', plusId: '3' })]);
  assert.deepEqual(order.map((x) => x.plusId), ['3', '2', '1'], 'overlap, then the size in hand');
  assert.deepEqual(lidlQueries('Azeite Virgem Extra Oliveira da Serra Futuro 750 ml'), ['Azeite Virgem Extra Oliveira da Serra Futuro', 'Azeite Virgem Extra Oliveira da Serra']);
  assert.deepEqual(lidlQueries('Sondey Canela 470 g'), ['Sondey Canela']); assert.deepEqual(lidlQueries('500 g'), []);
  // the second question is asked only when the first brings nothing that fits
  const asked = (w: Web) => w.lidlPlus.requests.filter((r) => /[?&]q=/.test(r.url)).map((r) => new URL(r.url).searchParams.get('q'));
  const a = await shot(); assert.deepEqual(asked(a.w), ['Milbona Iogurte Grego de Morango']); await json(a.w, '/prices/shot/lidl', a.form); assert.equal(asked(a.w).length, 1, 'looked up once');
  const b = await shot({ ...YOGURT, namePt: 'Royal Fermento em Pó Futuro' }); assert.deepEqual(asked(b.w), ['Royal Fermento em Pó Futuro', 'Royal Fermento em Pó']); assert.equal(b.cards, '');
});

test('lidl_card_taken', async () => {
  const { w, url, form, cards } = await shot(); const h = (await w.get(url)).body;
  assert.match(cards, /Схоже в Lidl/); assert.match(cards, /500 г · 1,65/); assert.ok(keys(cards).length >= 1 && keys(cards).length <= 4);
  assert.deepEqual(values(h), [YOGURT.nameUk, '', '', '', ''], 'untapped cards fill nothing'); assert.equal(listProducts(w.db).length, 0);
  const t = await take(w, form); assert.deepEqual(t.a.card.v, { name: YOGURT.nameUk, unit: 'g', pack: '500', price: '1,65', store: 'Lidl' }); assert.equal(t.a.on, 'l0'); assert.match(t.a.pics, /Повернути моє фото/); assert.match(t.a.card.src, /Ціна з Lidl/);
  const pic = fs.readFileSync(path.join(w.mediaDir, 'lidl-cache', t.a.pick));
  const p = getProduct(w.db, idOf((await w.post('/prices', t.form)).location))!;
  assert.deepEqual([p.base_unit, p.pack_qty, p.price_cents, p.store, p.name], ['g', 500, 165, 'Lidl', YOGURT.nameUk]);
  assert.equal(p.lidl_plus_id, '7700000000021_PT'); assert.match(p.lidl_title!, /Iogurte Grego de Morango/); assert.deepEqual(fs.readFileSync(path.join(w.mediaDir, 'products', path.basename(p.photo_url!))), pic);
  // given back, the values and the link stay; another shop or pack: no link
  const b = await shot(); const u = await take(b.w, b.form); const q = getProduct(b.w.db, idOf((await b.w.post('/prices', { ...u.form, photo_pick: '' })).location))!; assert.equal(q.lidl_plus_id, '7700000000021_PT'); assert.equal(q.photo_source, 'own');
  const d = await shot(); const v = await take(d.w, d.form); assert.equal(getProduct(d.w.db, idOf((await d.w.post('/prices', { ...v.form, store: 'Continente', price: '' })).location))!.lidl_plus_id, null);
  // a listed product gets the card's price and its link too
  const e = await shot(); const id = createProduct(e.w.db, { name: 'Йогурт', base_unit: 'g', pack_qty: 500, store: 'Auchan', price_cents: 200, price_date: '2026-12-01' }, NOW);
  const x = await take(e.w, { ...e.form, name: 'Йогурт', unit: 'g', pack: '500', price: '2', store: 'Auchan', product: String(id), photo_was: '' }); await e.w.post(`/prices/${id}`, x.form);
  const g = getProduct(e.w.db, id)!; assert.deepEqual([g.name, g.price_cents, g.store, g.lidl_plus_id], ['Йогурт', 165, 'Lidl', '7700000000021_PT']); assert.ok(ptNames(e.w.db, id).length);
});

test('lidl_typed_values_stay', () => {
  const t = (from: Partial<FormValues>, o: { read?: Partial<FormValues>; net?: Partial<FormValues>; card?: Partial<LidlCandidate>; stored?: FormValues } = {}) => takeCard({ ...EMPTY, ...from }, o.net ?? {}, o.read ?? {}, c(o.card), o.stored);
  assert.deepEqual(t({}).v, { name: 'Йогурт', unit: 'g', pack: '500', price: '1,65', store: 'Lidl' });
  assert.deepEqual(t({ unit: 'g', pack: '500', price: '2', store: 'Auchan' }).v, { name: 'Йогурт', unit: 'g', pack: '500', price: '2', store: 'Auchan' });
  const other = t({ unit: 'g', pack: '400' }); assert.deepEqual([other.v.pack, other.v.price, other.left], ['400', '', 'pack'], 'her pack stays and gets no price of another one');
  const read = { unit: 'g', pack: '450' }; assert.deepEqual([t(read, { read }).v.pack, t(read, { read }).v.price], ['500', '1,65'], 'a size read on the photo gives way');
  const priced = { unit: 'g', pack: '450', price: '1,80', store: 'Continente' }; const p = t(priced, { read: priced }); assert.deepEqual([p.v.pack, p.v.price, p.v.store, p.left], ['450', '1,80', 'Continente', 'photo'], 'a photographed price stays with its pack and shop');
  // another card replaces only what the first one brought
  const a = t({ store: 'Auchan' }); const b = takeCard(a.v, a.net, {}, c({ pack: '1kg', priceCents: 249 })); assert.deepEqual([b.v.pack.replace(/\s/g, ''), b.v.price, b.v.store, b.left], ['1000', '', 'Auchan', 'shop'], 'her shop stays, and Lidl\'s price is not put under it (review 3)');
  const l = t({}); const l2 = takeCard(l.v, l.net, {}, c({ pack: '1kg', priceCents: 249 })); assert.deepEqual([l2.v.pack.replace(/\s/g, ''), l2.v.price, l2.v.store], ['1000', '2,49', 'Lidl']);
  const typed = takeCard({ ...a.v, price: '9' }, a.net, {}, c({ pack: '500g', priceCents: 99 })); assert.equal(typed.v.price, '9', 'typed after the card');
  assert.equal(t({}, { card: { priceCents: null } }).left, 'none');
  const stored: FormValues = { name: 'Йогурт', unit: 'pcs', pack: '4', price: '1', store: 'Lidl' }; const s = t(stored, { stored }); assert.deepEqual(s.v, stored, 'a listed product keeps its unit, and so its price'); assert.equal(s.left, 'pack');
  const card: Source[] = [{ kind: 'card', shops: ['lidl'], unit: 'g', pack: '500', price: '1,65', say: '', other: '' }]; const left = (over: Partial<FormValues>) => settlePrice({ ...l.v, ...over }, l.net, '', card).v.price;
  assert.equal(left({ pack: '400' }), '', 'the card\'s price does not stay beside another pack'); assert.equal(left({ unit: 'pcs' }), ''); assert.equal(left({ unit: 'ml' }), '1,65', '1 ml = 1 g (owner 2026-12-17)'); assert.equal(left({}), '1,65'); assert.equal(left({ pack: '400', price: '2' }), '2');
});

test('card_price_of_another_pack', async () => {
  const { w, form } = await shot(); const t = await take(w, form); const r = await w.post('/prices', { ...t.form, pack: '400' });
  assert.equal(r.status, 409); assert.equal(listProducts(w.db).length, 0); assert.match(r.body, /Ще не збережено/); assert.deepEqual([value(r.body, 'unit'), value(r.body, 'pack'), value(r.body, 'price')], ['g', '400', '']); assert.equal(value(r.body, 'photo_pick'), t.a.pick);
  const ok = await w.post('/prices', { ...t.form, pack: '400', price: '', net: value(r.body, 'net') }); const p = getProduct(w.db, idOf(ok.location))!; assert.deepEqual([p.pack_qty, p.price_cents, p.lidl_plus_id], [400, null, null]);
});

test('tag_price_wins', async () => {
  const TAG: Partial<ProductPhotoT> = { kind: 'price_tag', unit: null, packQty: null, packPriceEur: 1.29, unitPriceEur: null, store: '' };
  const { w, form } = await shot(); const t = await take(w, form); assert.match((await w.post('/prices/photo/take', { ...form, take: 'l0' })).body, /Сфотографувати цінник/, 'the tag button stays beside a card price');
  w.ai.photos.push(TAG); const r = JSON.parse((await tag(w, await plainJpeg(), t.form)).body) as { card: Card; priced: boolean };
  assert.equal(r.priced, true); assert.deepEqual([r.card.v.unit, r.card.v.pack, r.card.v.price, r.card.v.store], ['g', '500', '1,29', 'Lidl']); assert.equal(JSON.parse(r.card.net).price, undefined);
  // the tag first, then a card
  const b = await shot(); b.w.ai.photos.push(TAG); const g = await tag(b.w, await plainJpeg(), b.form, false); assert.equal(value(g.body, 'price'), '1,29');
  const u = await take(b.w, { ...b.form, price: '1,29' }); assert.equal(u.a.card.v.price, '1,29'); assert.match(u.a.card.src, /Ціну залишено з фото/);
});

test('deleted_value_stays_deleted', async () => {
  // review F3: an unreadable tag does not bring back what she emptied after the card; only a tap on a card does
  const DARK: Partial<ProductPhotoT> = { kind: 'price_tag', nameUk: '', namePt: '', unit: null, packQty: null, packPriceEur: null, unitPriceEur: null, store: '' };
  const { w, form } = await shot(); const t = await take(w, form); const full = { unit: 'g', pack: '500', price: '1,65', store: 'Lidl' };
  const ask = async (f: Record<string, string>, read = DARK) => { w.ai.photos.push(read); const r = JSON.parse((await tag(w, await plainJpeg(), f)).body) as { card: Card }; return { v: r.card.v, src: r.card.src, form: { ...f, ...r.card.v, net: r.card.net, lidl: r.card.lidl } as Record<string, string> }; };
  for (const k of ['price', 'pack', 'store'] as const) {
    let r = await ask({ ...t.form, [k]: '' }); r = { ...await ask(r.form), src: r.src }; // asked twice
    assert.deepEqual(r.v, { name: YOGURT.nameUk, ...full, [k]: '' }, k); if (k === 'price') assert.equal(r.src, '');
    const again = await take(w, r.form); assert.deepEqual(again.a.card.v, { name: YOGURT.nameUk, ...full }, 'a tapped card fills it');
  }
  assert.deepEqual((await ask(t.form)).v, { name: YOGURT.nameUk, ...full }, 'nothing emptied: all stays');
  const own = await ask({ ...t.form, pack: '400' }); assert.deepEqual([own.v.unit, own.v.pack, own.v.price], ['g', '400', ''], 'her pack, without the price of another one');
  w.ai.photos.push(DARK); const page = await tag(w, await plainJpeg(), { ...t.form, price: '' }, false); assert.equal(value(page.body, 'price'), '', 'without JavaScript');
  assert.equal((await ask({ ...t.form, price: '' }, { ...DARK, packPriceEur: 1.29 })).v.price, '1,29', 'a readable tag fills it');
  // a listed product: the emptied price is neither the card's nor the stored one
  const id = createProduct(w.db, { name: 'Йогурт', base_unit: 'g', pack_qty: 500, store: 'Auchan', price_cents: 200, price_date: '2026-12-01' }, NOW);
  const l = await take(w, { ...form, name: 'Йогурт', unit: 'g', pack: '500', price: '2', store: 'Auchan', product: String(id), photo_was: '' }); assert.equal(l.form.price, '1,65'); assert.equal((await ask({ ...l.form, price: '' })).v.price, '');
});

test('lidl_price_not_under_another_shop', async () => {
  // review 2: the tag shows only a shop's name, and it is not Lidl
  const SHOP: Partial<ProductPhotoT> = { kind: 'price_tag', nameUk: '', namePt: '', unit: null, packQty: null, packPriceEur: null, unitPriceEur: null, store: 'CONTINENTE' };
  const { w, form } = await shot(); const t = await take(w, form);
  const ask = async (f: Record<string, string>, read = SHOP) => { w.ai.photos.push(read); return (JSON.parse((await tag(w, await plainJpeg(), f)).body) as { card: Card }).card; };
  const a = await ask(t.form); assert.deepEqual([a.v.unit, a.v.pack, a.v.price, a.v.store], ['g', '500', '', 'Continente']); assert.equal(a.src, 'На ціннику магазин Continente, тому ціну з Lidl прибрано.'); assert.equal(JSON.parse(a.net).price, undefined);
  const typed = await ask({ ...t.form, price: '9' }); assert.deepEqual([typed.v.price, typed.v.store], ['9', 'Continente'], 'her own price stays'); assert.doesNotMatch(typed.src, /прибрано/);
  const gone = await ask({ ...t.form, price: '' }); assert.equal(gone.v.price, ''); assert.doesNotMatch(gone.src, /прибрано/, 'there was no price to remove');
  const lidl = await ask(t.form, { ...SHOP, store: 'LIDL' }); assert.deepEqual([lidl.v.price, lidl.v.store], ['1,65', 'Lidl']);
  const priced = await ask(t.form, { ...SHOP, packPriceEur: 1.29 }); assert.deepEqual([priced.v.price, priced.v.store], ['1,29', 'Continente']);
  // without JavaScript, then saved: no price and no Lidl link under the other shop
  const v = await shot(); const u = await take(v.w, v.form); v.w.ai.photos.push(SHOP); const page = await tag(v.w, await plainJpeg(), u.form, false); assert.match(page.body, /тому ціну з Lidl прибрано/); assert.equal(value(page.body, 'price'), '');
  const p = getProduct(v.w.db, idOf((await v.w.post('/prices', { ...u.form, price: value(page.body, 'price'), store: value(page.body, 'store'), net: value(page.body, 'net') })).location))!; assert.deepEqual([p.store, p.price_cents, p.lidl_plus_id], ['Continente', null, null]);
});

test('lidl_price_gone_when_she_picks_another_shop', async () => { // review 3, F7
  const { w, form } = await shot();
  // the shop first, then the card: the pack comes, the price does not
  const { a, form: f } = await take(w, { ...form, store: 'Continente' }); assert.deepEqual([a.card.v.unit, a.card.v.pack, a.card.v.price, a.card.v.store], ['g', '500', '', 'Continente']); assert.equal(a.card.src, 'Обрано магазин Continente, тому ціну з Lidl прибрано.');
  const p = getProduct(w.db, idOf((await w.post('/prices', f)).location))!; assert.deepEqual([p.store, p.price_cents, p.lidl_plus_id], ['Continente', null, null]);
  // the card first, then the shop, and saved without the script: nothing is saved at Lidl's price
  for (const shop of [{ store: 'Continente' }, { store: '+', store_new: 'Mercado Azul' }] as Record<string, string>[]) {
    const v = await shot(); const t = await take(v.w, v.form); assert.equal(t.form.price, '1,65'); const name = shop.store_new ?? shop.store; const before = listProducts(v.w.db).length;
    const r = await v.w.post('/prices', { ...t.form, ...shop }); assert.equal(r.status, 409); assert.ok(r.body.includes(`Обрано магазин ${name}, тому ціну з Lidl прибрано.`)); assert.equal(value(r.body, 'price'), ''); assert.equal(listProducts(v.w.db).length, before);
    const q = getProduct(v.w.db, idOf((await v.w.post('/prices', { ...t.form, ...shop, price: '', net: value(r.body, 'net') })).location))!; assert.deepEqual([q.store, q.price_cents, q.lidl_plus_id], [name, null, null]);
  }
  // her own price stays, also the same number: the page takes a typed price out of «net»
  const v = await shot(); const t = await take(v.w, { ...v.form, store: 'Continente', price: '2,10' }); assert.deepEqual([t.form.price, t.form.store], ['2,10', 'Continente']); assert.doesNotMatch(t.a.card.src, /прибрано/);
  const u = await shot(); const x = await take(u.w, u.form); const { price: _p, ...net } = JSON.parse(x.form.net) as Record<string, string>;
  const q = getProduct(u.w.db, idOf((await u.w.post('/prices', { ...x.form, store: 'Continente', net: JSON.stringify(net) })).location))!; assert.deepEqual([q.store, q.price_cents], ['Continente', 165]);
  // and the background lookup never fills Lidl's price into another shop's product
  const id = createProduct(u.w.db, { name: 'Цукор', base_unit: 'g', pack_qty: 1000, store: 'Continente', price_cents: null, price_date: null }, NOW); assert.equal(fillPlusPrice(u.w.db, id, 158, '2kg', NOW), false); assert.equal(getProduct(u.w.db, id)!.price_cents, null);
  // Lidl picked by hand keeps Lidl's price
  const l = await shot(); assert.deepEqual([(await take(l.w, { ...l.form, store: 'Lidl' })).form.price], ['1,65']);
});

test('own_price_comes_back', async () => { // review 2 of the merge, F10; every save here goes without the script
  const of = (w: Web, id: number) => { const p = getProduct(w.db, id)!; return [p.store, p.price_cents, p.base_unit, p.pack_qty, p.lidl_plus_id]; };
  const start = async (over: Record<string, string> = {}, stored: Record<string, unknown> = {}) => {
    const { w, form } = await shot(); const id = createProduct(w.db, { name: 'Йогурт', base_unit: 'g', pack_qty: 250, store: 'Continente', price_cents: 200, price_date: '2026-12-01', ...stored } as Parameters<typeof createProduct>[1], NOW); const p = getProduct(w.db, id)!;
    const t = await take(w, { ...form, name: 'Йогурт', unit: 'g', pack: '250', price: p.price_cents === null ? '' : '2', store: p.store, product: String(id), photo_was: '', ...over });
    const save = async (o: Record<string, string>, from: Record<string, string> = t.form) => { const f = { ...from, ...o }; const r = await w.post(`/prices/${id}`, f); return { r, form: r.status === 409 ? { ...f, ...Object.fromEntries(['unit', 'pack', 'price', 'store', 'net', 'lidl', 'lidl_gone', 'lidl_off'].map((k) => [k, value(r.body, k)])) } as Record<string, string> : f }; };
    return { w, id, t, save };
  };
  const amount = (f: Record<string, string>) => [f.unit, f.pack, f.price];
  const a = await start(); assert.deepEqual(amount(a.t.form), ['g', '500', '1,65']); assert.equal(a.t.form.store, 'Lidl');
  const back = await a.save({ store: 'Continente' }); assert.equal(back.r.status, 409); assert.deepEqual(amount(back.form), ['g', '250', '2']); assert.ok(back.r.body.replace(/\u00a0/g, ' ').includes('Обрано магазин Continente, тому повернуто його ціну: 2 € за 250 г.'));
  assert.equal((await a.save({}, back.form)).r.status, 303); assert.deepEqual(of(a.w, a.id), ['Continente', 200, 'g', 250, null]);
  // another shop first: no price there; then the own shop again
  const b = await start(); const there = await b.save({ store: 'Auchan' }); assert.equal(there.r.status, 409); assert.equal(there.form.price, ''); assert.match(there.r.body, /Обрано магазин Auchan, тому ціну з Lidl прибрано/);
  const home = await b.save({ store: 'Continente' }, there.form); assert.equal(home.r.status, 409); assert.deepEqual(amount(home.form), ['g', '250', '2']);
  assert.equal((await b.save({ price: '' }, home.form)).r.status, 303, 'emptied by her after that: saved as she left it'); assert.equal(getProduct(b.w.db, b.id)!.price_cents, null);
  const c = await start(); const other = await c.save({ store: 'Auchan' }); assert.equal((await c.save({}, other.form)).r.status, 303); assert.deepEqual(of(c.w, c.id).slice(0, 2), ['Auchan', null], 'never the price of Lidl or of the old shop');
  // what she typed after the card stays
  const d = await start(); assert.equal((await d.save({ store: 'Continente', price: '9' })).r.status, 303); assert.deepEqual(of(d.w, d.id).slice(0, 2), ['Continente', 900]);
  const e = await start(); const ef = await e.save({ store: 'Continente', pack: '300' }); assert.deepEqual(amount(ef.form), ['g', '300', ''], 'F4: her pack, and no price of another one');
  assert.ok(ef.r.body.replace(/\u00a0/g, ' ').includes('Обрано магазин Continente, його ціна 2 € лише за 250 г, тому ціну не вписано.')); assert.equal((await e.save({}, ef.form)).r.status, 303); assert.deepEqual(of(e.w, e.id).slice(0, 4), ['Continente', null, 'g', 300]);
  // the own shop typed in another spelling; a product without a price gets its pack back
  const g = await start(); assert.deepEqual(amount((await g.save({ store: '+', store_new: 'CONTINENTE Online' })).form), ['g', '250', '2']);
  const n = await start({}, { price_cents: null, price_date: null }); const none = await n.save({ store: 'Continente' }); assert.deepEqual(amount(none.form), ['g', '250', '']); assert.match(none.r.body, /тому ціну з Lidl прибрано/); assert.equal((await n.save({}, none.form)).r.status, 303);
  // another shop picked before the card: the card changes neither the price nor its pack
  const s = await start({ store: 'Auchan' }); assert.deepEqual([...amount(s.t.form), s.t.form.store], ['g', '250', '2', 'Auchan']);
  // a new product: the price from her photo, with its pack
  const v = await shot({ ...YOGURT, unit: 'g', packQty: 450, packPriceEur: 1.8, store: 'Continente' }); const x = await take(v.w, { ...v.form, unit: 'g', pack: '450', price: '', store: 'Continente' }); assert.deepEqual(amount(x.form), ['g', '500', '1,65']);
  const r = await v.w.post('/prices', { ...x.form, store: 'Continente' }); assert.equal(r.status, 409); assert.deepEqual([value(r.body, 'pack'), value(r.body, 'price')], ['500', ''], 'she emptied the photographed price before the card: it stays empty (F8)');
  const y = await v.w.post('/prices', { ...x.form, store: 'Auchan' }); assert.equal(y.status, 409); assert.equal(value(y.body, 'price'), '', 'the photo was taken at Continente'); assert.equal(listProducts(v.w.db).length, 0);
});

// ---- one source for price, pack and unit (spec 2026-12-17)
/** The function as it stands in public/app.js. */
const pageRule = (() => {
  const js = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8'); const cut = /\/\/ settlePrice: the same[^\n]*\n([\s\S]*?)\/\/ settlePrice: end/.exec(js); assert.ok(cut, 'the page has the function');
  return new Function(`${cut[1]}; return settlePrice;`)() as typeof settlePrice;
})();
type Form = Record<string, string>;
const DARK_TAG: Partial<ProductPhotoT> = { kind: 'price_tag', nameUk: '', namePt: '', unit: null, packQty: null, packPriceEur: null, unitPriceEur: null, store: '' };
const PARTS = ['unit', 'pack', 'price', 'store'] as const;
const plain = (s: string) => s.replace(/&quot;/g, '"').replace(/[\u00a0\u202f]/g, ' ');
/** A listed or a new product, its snapshot and a card tapped in its form; every step is also worked out by the page's function. */
async function stand(w: Web, o: { own: { store: string; cents: number | null } | null; card: number | null; before?: Form; tapLater?: boolean }) {
  w.ai.photos.push(YOGURT); const { file } = await shoot(w, await plainJpeg()); const blank: Form = { ...EMPTY, web_pick: file, web_pt: YOGURT.namePt!, net: '{}', lidl: '', photo_pick: '', lidl_gone: '', lidl_off: '' };
  await json(w, '/prices/shot/lidl', blank); const s = loadShot(w.mediaDir, file)!; saveNotes(w.mediaDir, file, { ...s, lidl: s.lidl!.map((x) => ({ ...x, pack: '500g', priceCents: o.card })) });
  const id = o.own && createProduct(w.db, { name: `Йогурт ${file.slice(5, 13)}`, base_unit: 'g', pack_qty: 250, store: o.own.store, price_cents: o.own.cents, price_date: o.own.cents === null ? null : '2026-12-01' }, NOW);
  const p = id ? getProduct(w.db, id)! : null; const url = id ? `/prices/${id}` : '/prices';
  const start: Form = { ...blank, name: p?.name ?? `Новий ${file.slice(5, 13)}`, ...(p ? { product: String(id), photo_was: '', unit: 'g', pack: '250', price: storedValues(p).price, store: p.store } : {}), ...o.before };
  const tap = async (f: Form) => { const a = await json(w, '/prices/photo/take', { ...f, take: 'l0' }); return { form: { ...f, ...a.card.v, net: a.card.net, lidl: a.card.lidl, lidl_gone: a.card.gone, lidl_off: a.card.off, photo_pick: a.pick } as Form, line: plain(a.card.src), back: a.card.back }; };
  /** A photographed tag; the page takes the answer as public/app.js does. */
  const snap = async (f: Form, read: Partial<ProductPhotoT>, had: { line: string; back: Source[] }) => {
    w.ai.photos.push({ ...DARK_TAG, ...read }); const r = JSON.parse((await tag(w, await plainJpeg(), f)).body) as { card: Card; say: string; priced: boolean }; const k = r.card;
    w.ai.photos.push({ ...DARK_TAG, ...read }); const page = await tag(w, await plainJpeg(), f, false); assert.deepEqual(PARTS.map((x) => value(page.body, x)), PARTS.map((x) => k.v[x]), 'the same without the script');
    for (const [name, x] of [['lidl_gone', k.gone], ['lidl_off', k.off]]) assert.equal(value(page.body, name), x);
    const form = k.same ? f : { ...f, ...k.v, net: k.net, lidl: k.lidl, lidl_gone: k.gone, lidl_off: k.off } as Form; if (k.same) assert.deepEqual([...PARTS.map((x) => k.v[x]), k.gone, k.off], [...PARTS.map((x) => f[x]), f.lidl_gone, f.lidl_off], 'an unreadable tag changes nothing');
    return { form, line: k.same ? had.line : plain(k.src), back: k.same ? had.back : k.back, say: plain(r.say), priced: r.priced };
  };
  const first = o.tapLater ? { form: start, line: '', back: [] as Source[] } : await tap(start);
  /** She changes something; the page works it out, then the form without the script is sent as it was and must come to the same. */
  const change = async (f: Form, over: Form, back = first.back) => {
    const sent = { ...f, ...over }; const page = pageRule(sent as unknown as FormValues, JSON.parse(sent.net), sent.lidl_gone, back);
    const ours = settlePrice(sent as unknown as FormValues, JSON.parse(sent.net), sent.lidl_gone, back); assert.deepEqual(page, ours, 'the page and the server say the same');
    assert.deepEqual(pageRule(sent as unknown as FormValues, JSON.parse(sent.net), sent.lidl_gone, back, true), settlePrice(sent as unknown as FormValues, JSON.parse(sent.net), sent.lidl_gone, back, true), 'also while she types the pack');
    const now: Form = { ...sent, ...Object.fromEntries(PARTS.map((k) => [k, page.v[k]])), net: JSON.stringify(page.net), lidl_gone: page.gone };
    if (PARTS.some((k) => now[k] !== sent[k])) {
      const r = await w.post(url, sent); assert.equal(r.status, 409, 'nothing is saved before she has seen it'); assert.deepEqual(PARTS.map((k) => value(r.body, k)), PARTS.map((k) => now[k])); assert.equal(value(r.body, 'lidl_gone'), page.gone); assert.ok(plain(r.body).includes(plain(page.line)), page.line);
    }
    return { form: now, line: plain(page.line) };
  };
  return { w, id, url, first, change, tap, snap, start };
}
const at = (f: Form) => `${f.price || '-'}/${f.pack || '-'}/${f.store || '-'}`;

/** What she does: before the card, or the steps after it. */
const DOES: Record<string, { before?: Form; after?: (home: string) => Form[] }> = {
  nothing: {}, 'price after': { after: () => [{ price: '9' }] }, 'pack after': { after: () => [{ pack: '300' }] }, 'price emptied': { after: () => [{ price: '' }] },
  'price before': { before: { price: '9' } }, 'pack before': { before: { unit: 'g', pack: '300' } }, 'shop before': { before: { store: 'Auchan' } },
  'shop after': { after: () => [{ store: 'Auchan' }] }, 'shop, home': { after: (home) => [{ store: 'Auchan' }, { store: home }] }, 'shop, Lidl': { after: () => [{ store: 'Auchan' }, { store: 'Lidl' }] },
  'shop, home, third': { after: (home) => [{ store: 'Auchan' }, { store: home }, { store: 'Pingo Doce' }] }, 'pack, home': { after: (home) => [{ store: 'Auchan', pack: '300' } as Form, { store: home }] },
};

/** price/pack/shop in the form after each thing she does, in the order of DOES. Own shop and price in cents | what the card shows. */
const TABLE: Record<string, string> = {
  'Continente 200 | price': '1,65/500/Lidl  9/500/Lidl  -/300/Lidl  -/500/Lidl  9/250/Continente  2/300/Continente  2/250/Auchan  -/500/Auchan  2/250/Continente  1,65/500/Lidl  -/250/Pingo_Doce  -/300/Continente',
  'Continente 200 | none': '2/250/Continente  9/250/Continente  2/300/Continente  -/250/Continente  9/250/Continente  2/300/Continente  2/250/Auchan  2/250/Auchan  2/250/Continente  2/250/Lidl  2/250/Pingo_Doce  2/300/Continente',
  'Continente 165 | equal': '1,65/500/Lidl  9/500/Lidl  -/300/Lidl  -/500/Lidl  9/250/Continente  1,65/300/Continente  1,65/250/Auchan  -/500/Auchan  1,65/250/Continente  1,65/500/Lidl  -/250/Pingo_Doce  -/300/Continente',
  'Lidl 150 | price': '1,65/500/Lidl  9/500/Lidl  -/300/Lidl  -/500/Lidl  9/250/Lidl  1,5/300/Lidl  1,5/250/Auchan  -/500/Auchan  1,5/250/Lidl  1,5/250/Lidl  -/250/Pingo_Doce  -/300/Lidl',
  'Lidl 150 | none': '1,5/250/Lidl  9/250/Lidl  1,5/300/Lidl  -/250/Lidl  9/250/Lidl  1,5/300/Lidl  1,5/250/Auchan  1,5/250/Auchan  1,5/250/Lidl  1,5/250/Lidl  1,5/250/Pingo_Doce  1,5/300/Lidl',
  'Lidl 165 | equal': '1,65/500/Lidl  9/500/Lidl  -/300/Lidl  -/500/Lidl  9/250/Lidl  1,65/300/Lidl  1,65/250/Auchan  -/500/Auchan  1,65/250/Lidl  1,65/250/Lidl  -/250/Pingo_Doce  -/300/Lidl',
  'Continente - | price': '1,65/500/Lidl  9/500/Lidl  -/300/Lidl  -/500/Lidl  9/250/Continente  -/300/Continente  -/250/Auchan  -/500/Auchan  -/250/Continente  1,65/500/Lidl  -/250/Pingo_Doce  -/300/Continente',
  'Continente - | none': '-/250/Continente  9/250/Continente  -/300/Continente  -/250/Continente  9/250/Continente  -/300/Continente  -/250/Auchan  -/250/Auchan  -/250/Continente  -/250/Lidl  -/250/Pingo_Doce  -/300/Continente',
  '- 200 | price': '1,65/500/Lidl  9/500/Lidl  -/300/Lidl  -/500/Lidl  9/250/-  2/300/-  2/250/Auchan  2/250/Auchan  2/250/Continente  2/250/Lidl  2/250/Pingo_Doce  -/300/Continente',
  '- 200 | none': '2/250/-  9/250/-  2/300/-  -/250/-  9/250/-  2/300/-  2/250/Auchan  2/250/Auchan  2/250/Continente  2/250/Lidl  2/250/Pingo_Doce  2/300/Continente',
  '- 165 | equal': '1,65/500/Lidl  9/500/Lidl  -/300/Lidl  -/500/Lidl  9/250/-  1,65/300/-  1,65/250/Auchan  1,65/250/Auchan  1,65/250/Continente  1,65/250/Lidl  1,65/250/Pingo_Doce  -/300/Continente',
  'new | price': '1,65/500/Lidl  9/500/Lidl  -/300/Lidl  -/500/Lidl  9/500/Lidl  -/300/Lidl  -/500/Auchan  -/500/Auchan  -/500/Continente  1,65/500/Lidl  -/500/Pingo_Doce  -/300/Continente',
  'new | none': '-/500/Lidl  9/500/Lidl  -/300/Lidl  -/500/Lidl  9/500/Lidl  -/300/Lidl  -/500/Auchan  -/500/Auchan  -/500/Continente  -/500/Lidl  -/500/Pingo_Doce  -/300/Continente',
  'new | equal': '1,65/250/Lidl  9/250/Lidl  1,65/300/Lidl  -/250/Lidl  9/250/Lidl  1,65/300/Lidl  1,65/250/Auchan  1,65/250/Auchan  1,65/250/Continente  1,65/250/Lidl  1,65/250/Pingo_Doce  1,65/300/Continente',
};

test('price_source_table', async () => {
  const w = await web({ images: true }); await connect(w); let seen = 0;
  const OWN = [{ store: 'Continente', cents: 200 }, { store: 'Lidl', cents: 150 }, { store: 'Continente', cents: null }, { store: '', cents: 200 }, null];
  for (const own of OWN) for (const card of ['price', 'none', 'equal'] as const) for (const [what, o] of Object.entries(DOES)) {
    if (card === 'equal' && own?.cents === null) continue;
    const mine = card === 'equal' && own ? { ...own, cents: 165 } : own; const eq: Form = card === 'equal' && !own ? { unit: 'g', pack: '250', price: '1,65' } : {};
    const x = await stand(w, { own: mine, card: card === 'none' ? null : 165, before: { ...eq, ...o.before } });
    let f = x.first.form; let line = x.first.line; for (const step of o.after?.(own?.store || 'Continente') ?? []) ({ form: f, line } = await x.change(f, step));
    const row = `${own ? `${own.store || '-'} ${mine!.cents ?? '-'}` : 'new'} | ${card}`; const where = `${row} | ${what}: ${line}`; seen += 1;
    assert.equal(at(f).replace(/ /g, '_'), TABLE[row].split('  ')[Object.keys(DOES).indexOf(what)], where);
    // the price with its pack and shop is one source's, unless she set a part of it herself
    const own3 = mine?.cents ? [storedValues(getProduct(w.db, x.id as number)!).price, '250'] : null; const isOwn = own3?.[0] === f.price && own3[1] === f.pack; const isCard = card !== 'none' && f.price === '1,65' && f.pack === '500' && f.store === 'Lidl';
    if (f.price && !/price|pack before/.test(what) && card === 'price') assert.ok(isCard || (isOwn && (!own!.store || f.store === own!.store || what === 'shop before')), where);
    // the line tells the truth about what stands above it, and names no other shop
    const named = /магазин ([^,]+),/.exec(line)?.[1]; if (named) assert.equal(named, f.store, where);
    if (line === 'Ціна з Lidl.') assert.ok(isCard, where); if (/повернуто/.test(line)) assert.ok(isOwn && line.includes(`${f.price} € за 250 г`), where); if (/лише за|попередню ціну прибрано|Впишіть її самі/.test(line)) assert.equal(f.price, '', where);
    // saved is what she saw
    const r = await w.post(x.url, f); assert.equal(r.status, 303, where); const p = getProduct(w.db, x.id || idOf(r.location))!; const s = storedValues(p); assert.deepEqual([s.price, s.pack, s.store], [f.price, f.pack, f.store || 'Інше'], where);
  }
  assert.equal(seen, 14 * 12);
});

/** The tag is photographed before or after the card, then the shop changes. */
const TAGS: Record<string, Partial<ProductPhotoT>> = { full: { unit: 'g', packQty: 400, packPriceEur: 1.29, store: 'Auchan' }, price: { packPriceEur: 1.29 }, shop: { store: 'Auchan' }, dark: {} };
const THEN: Record<string, (home: string) => string[]> = { stays: () => [], away: () => ['Pingo Doce'], 'away, home': (h) => ['Pingo Doce', h], 'away, Auchan': () => ['Pingo Doce', 'Auchan'] };

/** price/pack/shop in the order of THEN; the same whether the card or the tag came first. */
const TAG_TABLE: Record<string, string> = {
  'Continente 200 | price | full': '1,29/400/Auchan  -/400/Pingo_Doce  2/250/Continente  1,29/400/Auchan',
  'Continente 200 | price | price': '1,29/250/Continente  1,29/250/Pingo_Doce  1,29/250/Continente  1,29/250/Auchan',
  'Continente 200 | price | shop': '-/250/Auchan  -/250/Pingo_Doce  2/250/Continente  -/250/Auchan',
  'Continente 200 | price | dark': '1,65/500/Lidl  -/500/Pingo_Doce  2/250/Continente  -/500/Auchan',
  'Continente 200 | none | full': '1,29/400/Auchan  -/400/Pingo_Doce  2/250/Continente  1,29/400/Auchan',
  'Continente 200 | none | price': '1,29/250/Continente  1,29/250/Pingo_Doce  1,29/250/Continente  1,29/250/Auchan',
  'Continente 200 | none | shop': '-/250/Auchan  -/250/Pingo_Doce  2/250/Continente  -/250/Auchan',
  'Continente 200 | none | dark': '2/250/Continente  2/250/Pingo_Doce  2/250/Continente  2/250/Auchan',
  'Lidl 150 | price | full': '1,29/400/Auchan  -/400/Pingo_Doce  1,5/250/Lidl  1,29/400/Auchan',
  'Lidl 150 | price | price': '1,29/250/Lidl  1,29/250/Pingo_Doce  1,29/250/Lidl  1,29/250/Auchan',
  'Lidl 150 | price | shop': '-/250/Auchan  -/250/Pingo_Doce  1,5/250/Lidl  -/250/Auchan',
  'Lidl 150 | price | dark': '1,65/500/Lidl  -/500/Pingo_Doce  1,5/250/Lidl  -/500/Auchan',
  'Lidl 150 | none | full': '1,29/400/Auchan  -/400/Pingo_Doce  1,5/250/Lidl  1,29/400/Auchan',
  'Lidl 150 | none | price': '1,29/250/Lidl  1,29/250/Pingo_Doce  1,29/250/Lidl  1,29/250/Auchan',
  'Lidl 150 | none | shop': '-/250/Auchan  -/250/Pingo_Doce  1,5/250/Lidl  -/250/Auchan',
  'Lidl 150 | none | dark': '1,5/250/Lidl  1,5/250/Pingo_Doce  1,5/250/Lidl  1,5/250/Auchan',
  'Continente - | price | full': '1,29/400/Auchan  -/400/Pingo_Doce  -/250/Continente  1,29/400/Auchan',
  'Continente - | price | price': '1,29/250/Continente  1,29/250/Pingo_Doce  1,29/250/Continente  1,29/250/Auchan',
  'Continente - | price | shop': '-/250/Auchan  -/250/Pingo_Doce  -/250/Continente  -/250/Auchan',
  'Continente - | price | dark': '1,65/500/Lidl  -/500/Pingo_Doce  -/250/Continente  -/500/Auchan',
  'Continente - | none | full': '1,29/400/Auchan  -/400/Pingo_Doce  -/250/Continente  1,29/400/Auchan',
  'Continente - | none | price': '1,29/250/Continente  1,29/250/Pingo_Doce  1,29/250/Continente  1,29/250/Auchan',
  'Continente - | none | shop': '-/250/Auchan  -/250/Pingo_Doce  -/250/Continente  -/250/Auchan',
  'Continente - | none | dark': '-/250/Continente  -/250/Pingo_Doce  -/250/Continente  -/250/Auchan',
  'new | price | full': '1,29/400/Auchan  -/400/Pingo_Doce  -/400/Continente  1,29/400/Auchan',
  'new | price | price': '1,29/500/Lidl  1,29/500/Pingo_Doce  1,29/500/Continente  1,29/500/Auchan',
  'new | price | shop': '-/500/Auchan  -/500/Pingo_Doce  -/500/Continente  -/500/Auchan',
  'new | price | dark': '1,65/500/Lidl  -/500/Pingo_Doce  -/500/Continente  -/500/Auchan',
  'new | none | full': '1,29/400/Auchan  -/400/Pingo_Doce  -/400/Continente  1,29/400/Auchan',
  'new | none | price': '1,29/500/Lidl  1,29/500/Pingo_Doce  1,29/500/Continente  1,29/500/Auchan',
  'new | none | shop': '-/500/Auchan  -/500/Pingo_Doce  -/500/Continente  -/500/Auchan',
  'new | none | dark': '-/500/Lidl  -/500/Pingo_Doce  -/500/Continente  -/500/Auchan',
};

test('price_source_table_tag', async () => {
  const w = await web({ images: true }); await connect(w); let seen = 0;
  for (const own of [{ store: 'Continente', cents: 200 }, { store: 'Lidl', cents: 150 }, { store: 'Continente', cents: null }, null]) for (const card of [165, null]) for (const first of ['card', 'tag'] as const) for (const [kind, read] of Object.entries(TAGS)) for (const [then, go] of Object.entries(THEN)) {
    const x = await stand(w, { own, card, tapLater: first === 'tag' }); let now: { form: Form; line: string; back: Source[] } = x.first; if (first === 'tag') { const s = await x.snap(now.form, read, now); now = s; now = await x.tap(now.form); } else now = await x.snap(now.form, read, now);
    let f = now.form; let line = now.line; for (const store of go(own?.store || 'Continente')) ({ form: f, line } = await x.change(f, { store }, now.back));
    const row = `${own ? `${own.store} ${own.cents ?? '-'}` : 'new'} | ${card ? 'price' : 'none'} | ${first} first | ${kind}`; const where = `${row} | ${then}: ${line}`; seen += 1;
    assert.equal(at(f).replace(/ /g, '_'), TAG_TABLE[row.replace(`${first} first | `, '')].split('  ')[Object.keys(THEN).indexOf(then)], where);
    const mine = x.id ? storedValues(getProduct(w.db, x.id)!) : null;
    // whose price it is, with its pack and its shop
    const from = !f.price ? 'none' : f.price === '1,29' ? 'tag' : f.price === '1,65' ? 'card' : 'own'; const named = kind === 'full';
    if (from === 'tag') assert.ok(!named || (f.pack === '400' && f.store === 'Auchan'), where); if (from === 'card') assert.ok(f.pack === '500' && f.store === 'Lidl', where);
    if (from === 'own') { assert.equal(f.price, mine!.price, where); assert.equal(f.pack, '250', where); if (then === 'stays' || f.lidl_gone === 'own') assert.equal(f.store, mine!.store, where); }
    if (x.id) assert.equal(f.unit, 'g', 'a listed product keeps its unit');
    const shop = /магазин ([^,]+),/.exec(line)?.[1]; if (shop) assert.equal(shop, f.store, where);
    if (line === 'Ціна з Lidl.') assert.equal(from, 'card', where); if (/цінника/.test(line) && !/лише за|сфотографуйте/.test(line)) assert.equal(from, 'tag', where); if (/повернуто його/.test(line)) assert.equal(from, 'own', where);
    if (/лише за|попередню ціну прибрано|ціну з Lidl прибрано|Впишіть її самі/.test(line)) assert.equal(f.price, '', where);
    const r = await w.post(x.url, f); assert.equal(r.status, 303, where); const s = storedValues(getProduct(w.db, x.id || idOf(r.location))!); assert.deepEqual([s.price, s.pack, s.store], [f.price, f.pack, f.store || 'Інше'], where);
  }
  assert.equal(seen, 8 * 2 * 4 * 4);
});

test('tag_price_equal_to_the_stored_one', async () => { // F1
  const w = await web({ images: true }); await connect(w);
  for (const store of ['', 'Continente']) {
    const x = await stand(w, { own: { store: 'Continente', cents: 200 }, card: 165 }); const r = await x.snap(x.first.form, { unit: 'g', packQty: 500, packPriceEur: 2, store }, x.first);
    assert.equal(at(r.form), '2/500/Continente'); assert.equal(r.line, 'Ціна з цінника.'); assert.match(r.say, /^Ціна 2,00 €/); assert.equal((await w.post(x.url, r.form)).status, 303); const p = getProduct(w.db, x.id as number)!; assert.deepEqual([p.price_cents, p.pack_qty, p.store], [200, 500, 'Continente']);
  }
});

test('unreadable_tag_changes_nothing', async () => { // F2, F3
  const w = await web({ images: true }); await connect(w); const x = await stand(w, { own: { store: 'Continente', cents: 200 }, card: 165 });
  const there = await x.change(x.first.form, { store: 'Auchan' }); assert.match((await x.snap(x.first.form, {}, x.first)).say, /^Ціну на знімку не видно/, 'the card\'s price is not called hers');
  const d = await x.snap(there.form, {}, { ...there, back: x.first.back }); const home = await x.change(d.form, { store: 'Continente' }, d.back); assert.equal(at(home.form), '2/250/Continente');
  const e = await x.snap(home.form, {}, { ...home, back: x.first.back }); assert.equal(e.form.lidl_gone, 'own'); assert.equal(at((await x.change(e.form, { store: 'Auchan' }, e.back)).form), '-/250/Auchan');
});

test('tag_line_names_the_tag', async () => { // F5
  const w = await web({ images: true }); await connect(w); const x = await stand(w, { own: null, card: 165 }); const r = await x.snap(x.first.form, { packPriceEur: 1.65, store: 'Auchan' }, x.first);
  assert.equal(at(r.form), '1,65/500/Auchan'); assert.equal(r.line, 'Ціна з цінника.'); assert.equal(JSON.parse(r.form.net).price, undefined);
});

test('tag_keeps_the_unit', async () => { // F6
  const w = await web({ images: true }); await connect(w);
  for (const read of [{ unit: 'g' as const, packQty: 500, packPriceEur: 2, store: 'Auchan' }, { unit: 'g' as const, packQty: 400, packPriceEur: 1.65, store: '' }]) {
    const x = await stand(w, { own: { store: 'Continente', cents: 200 }, card: 165 }); const r = await x.snap(x.first.form, read, x.first); assert.equal(r.form.unit, 'g'); const s = r.back.find((y) => y.kind === 'tag')!; assert.equal(s.unit, 'g'); assert.match(plain(s.other), new RegExp(`лише за ${read.packQty} г,`));
  }
});

test('tag_of_another_shop_than_hers', async () => {
  const w = await web({ images: true }); await connect(w); const x = await stand(w, { own: null, card: 165, before: { store: 'Casa' } });
  const r = await x.snap(x.first.form, { packPriceEur: 1.29, store: 'Auchan' }, x.first); assert.equal(r.form.price, ''); assert.equal(r.form.store, 'Casa'); assert.equal(r.priced, false); assert.equal(r.say, 'На ціннику магазин Auchan, а в формі Casa, тому ціну 1,29 € не вписано.');
  const t = await x.snap({ ...x.first.form, price: '9' }, { packPriceEur: 1.29, store: '' }, x.first); assert.equal(t.form.price, '9', 'typed stays');
});

test('shop_in_another_spelling', async () => { // F7
  const w = await web({ images: true }); await connect(w);
  for (const [typed, want] of [['континенте', '2/250/Continente'], ['Lidl Setúbal', '1,65/500/Lidl']]) {
    const x = await stand(w, { own: { store: 'Continente', cents: 200 }, card: 165 }); const left = pageRule({ ...x.first.form, store: typed } as unknown as FormValues, JSON.parse(x.first.form.net), '', x.first.back); assert.equal(left.v.price, '', 'the page does not know this spelling');
    const r = await w.post(x.url, { ...x.first.form, ...Object.fromEntries(PARTS.map((k) => [k, left.v[k]])), net: JSON.stringify(left.net), lidl_gone: left.gone, store: '+', store_new: typed }); assert.equal(r.status, 409); const f: Form = { ...x.first.form, ...Object.fromEntries([...PARTS, 'net', 'lidl_gone'].map((k) => [k, value(r.body, k)])) }; assert.equal(at(f), want);
    assert.equal((await w.post(x.url, f)).status, 303); assert.equal(at(storedValues(getProduct(w.db, x.id as number)!) as unknown as Form), want);
  }
  const y = await stand(w, { own: { store: 'Continente', cents: 200 }, card: 165 }); const gone = { price: '', lidl_gone: '1:mercado azul', store: '+', store_new: 'Mercado Azul' }; assert.equal((await w.post(y.url, { ...y.first.form, ...gone })).status, 303, 'a third shop is saved at once');
});

test('emptied_price_stays_empty', async () => { // F8
  const w = await web({ images: true }); await connect(w); const x = await stand(w, { own: { store: 'Continente', cents: 200 }, card: 165, before: { price: '' } }); assert.equal(at(x.first.form), '1,65/500/Lidl'); assert.equal(x.first.form.lidl_off, 'own');
  assert.equal(at((await x.change(x.first.form, { store: 'Continente' })).form), '-/250/Continente');
  // a tag read after that is a new price; another card does not bring the old one either
  const t = await x.snap(x.first.form, { packPriceEur: 1.29, store: 'Auchan' }, x.first); assert.equal(t.form.price, '1,29'); assert.equal(at((await x.change(t.form, { store: 'Continente' }, t.back)).form), '-/250/Continente');
  const again = await x.tap(x.first.form); assert.equal(again.form.lidl_off, 'own');
});

test('own_lidl_price_comes_back', async () => { // F1
  const w = await web({ images: true }); await connect(w); const x = await stand(w, { own: { store: 'Lidl', cents: 150 }, card: 165 }); assert.equal(at(x.first.form), '1,65/500/Lidl');
  const there = await w.post(x.url, { ...x.first.form, store: 'Auchan' }); assert.equal(there.status, 409); const f: Form = { ...x.first.form, ...Object.fromEntries([...PARTS, 'net', 'lidl_gone'].map((k) => [k, value(there.body, k)])) }; assert.equal(at(f), '-/500/Auchan');
  const home = await w.post(x.url, { ...f, store: 'Lidl' }); assert.equal(home.status, 409); assert.deepEqual(PARTS.map((k) => value(home.body, k)), ['g', '250', '1,5', 'Lidl']); assert.ok(plain(home.body).includes('Обрано магазин Lidl, тому повернуто його ціну: 1,5 € за 250 г.'));
});

test('equal_card_price_is_taken', async () => { // F3
  const w = await web({ images: true }); await connect(w); const x = await stand(w, { own: { store: 'Continente', cents: 165 }, card: 165 }); assert.equal(at(x.first.form), '1,65/500/Lidl'); assert.equal(JSON.parse(x.first.form.net).price, '1,65');
  assert.equal((await w.post(x.url, x.first.form)).status, 303); const p = getProduct(w.db, x.id as number)!; assert.deepEqual([p.store, p.price_cents, p.pack_qty], ['Lidl', 165, 500]);
});

test('returned_price_leaves_with_its_shop', async () => { // F6
  const w = await web({ images: true }); await connect(w); const x = await stand(w, { own: { store: 'Continente', cents: 200 }, card: 165 });
  const home = await x.change(x.first.form, { store: 'Continente' }); assert.equal(at(home.form), '2/250/Continente'); assert.equal(home.form.lidl_gone, 'own');
  const third = await x.change(home.form, { store: 'Auchan' }); assert.equal(at(third.form), '-/250/Auchan'); assert.equal(third.line, 'Обрано магазин Auchan, тому попередню ціну прибрано.');
  // typed by her after that: it is hers in any shop
  assert.equal(at((await x.change({ ...third.form, price: '2,20' }, { store: 'Pingo Doce' })).form), '2,20/250/Pingo Doce');
  // a pack she types is not swapped back when the form is sent again
  const held = await w.post(x.url, { ...third.form, pack: '300' }); assert.equal(held.status, 303); assert.deepEqual([getProduct(w.db, x.id as number)!.pack_qty, getProduct(w.db, x.id as number)!.price_cents], [300, null]);
});

test('old_price_not_under_a_third_shop', async () => { // without the script: shop changed, then a card tapped again
  const w = await web({ images: true }); await connect(w); const x = await stand(w, { own: { store: 'Continente', cents: 200 }, card: 165 });
  const again = await x.tap({ ...x.first.form, store: 'Auchan' }); assert.equal(at(again.form), '-/250/Auchan'); assert.match(again.line, /^Обрано магазин Auchan, /);
});

test('lidl_silent_failures', async () => {
  const quiet = async (w: Web, url: string) => { const h = (await w.get(url)).body; assert.deepEqual(keys(h), []); assert.doesNotMatch(h, /Схоже в Lidl/); };
  const off = await web(); off.ai.photos.push(YOGURT); const s = await shoot(off, await plainJpeg()); const h = (await off.get(s.url)).body; assert.doesNotMatch(h, /data-look/); await quiet(off, s.url); assert.equal(off.lidlPlus.requests.length, 0);
  for (const broken of [{ api: '401' }, { api: '500' }, { api: 'neterr' }, { api: 'hang' }, { token: 'refuse' }, { favoriteStore: null }] as Partial<Web['lidlPlus']>[]) {
    const w = await web({ photoSearch: { lidlMs: 80 } }); await connect(w); Object.assign(w.lidlPlus, broken); w.ai.photos.push(YOGURT); const x = await shoot(w, await plainJpeg());
    assert.match((await w.get(x.url)).body, /data-look/, 'the form is open before the lookup'); const t0 = Date.now(); const a = await json(w, '/prices/shot/lidl', { ...EMPTY, web_pick: x.file }); assert.ok(Date.now() - t0 < 3000); assert.deepEqual([a.status, a.html], [200, ''], JSON.stringify(broken)); await quiet(w, x.url);
  }
  const none = await shot({ ...YOGURT, namePt: 'Royal Fermento' }); await quiet(none.w, none.url);
});

test('lidl_then_found_picture', async () => {
  const { w, form } = await shot(); const t = await take(w, form); const s = await json(w, '/prices/photo/search', t.form); const key = /name="take" value="(1\.2)"/.exec(s.html)![1];
  const a = await json(w, '/prices/photo/take', { ...t.form, take: key }); assert.notEqual(a.pick, t.a.pick); assert.equal(a.card, undefined); const pic = fs.readFileSync(path.join(w.mediaDir, 'lidl-cache', a.pick));
  const p = getProduct(w.db, idOf((await w.post('/prices', { ...t.form, photo_pick: a.pick })).location))!; assert.deepEqual([p.price_cents, p.pack_qty, p.lidl_plus_id], [165, 500, '7700000000021_PT']); assert.deepEqual(fs.readFileSync(path.join(w.mediaDir, 'products', path.basename(p.photo_url!))), pic);
});

test('lidl_no_js', async () => {
  const w = await web(); await connect(w); w.ai.photos.push(YOGURT);
  const r = await send(w, '/prices/shot', await plainJpeg()); const h = (await w.get(r.location)).body; assert.ok(keys(h).length, 'the cards are there at once');
  const t = await w.post('/prices/photo/take', { ...EMPTY, web_pick: value(h, 'web_pick'), net: '{}', take: 'l0' }); assert.deepEqual(values(t.body).slice(1), ['g', '500', '1,65', 'Lidl']); assert.equal(keys(t.body)[0], 'l0 on');
});
