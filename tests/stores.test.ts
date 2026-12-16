// One shop, one spelling, picked from a list (owner 2026-12-16: «жена наплодит 77 Лидлов, написанных по разному»).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NOW, TODAY } from './helpers.ts';
import { web, ORIGIN, type Web } from './webkit.ts';
import { shoot, tag, value } from './photoKit.ts';
import { TINY_PNG } from '../src/integrations/lidlFixtures.ts';
import { canonicalStore, storeFor, storeChoices } from '../src/domain/stores.ts';
import { createProduct, getProduct, updateProduct } from '../src/domain/catalog.ts';
import { createDraft, editDraft, applyReceipt, getReceipt, listStores, priceHistory } from '../src/domain/receipts.ts';

const COMMON = ['Lidl', 'Continente', 'Pingo Doce', 'Auchan', 'ALDI', 'Mercadona', 'Intermarché', 'Minipreço', 'El Corte Inglés', 'Makro'];
const P = { name: 'Масло', unit: 'g', pack: '250', price: '2,59' };
const product = (db: ReturnType<typeof freshDb>, store: string, name = 'Масло') => createProduct(db, { name, base_unit: 'g', pack_qty: 250, store, price_cents: 259, price_date: TODAY }, NOW);
const options = (h: string) => { const s = /<select id="f-store"[\s\S]*?<\/select>/.exec(h)![0]; return [...s.matchAll(/<option value="([^"]*)"/g)].map((m) => m[1]); };
const line = { raw: 'NATAS 200ML', name: 'Вершки', priceCents: 119, packQty: 200, baseUnit: 'ml' as const, isIngredient: true, productId: null };
const idOf = (loc: string) => Number(/\/prices\/(\d+)/.exec(loc)![1]);
const stores = (w: Web) => (w.db.prepare('SELECT DISTINCT store FROM products ORDER BY store').all() as { store: string }[]).map((x) => x.store);

test('one_spelling_per_shop', () => {
  const same: Record<string, string[]> = {
    Lidl: ['lidl', ' LIDL ', 'Lidl Portugal', 'Лідл', 'лидл', 'Lidl & Cia', 'LIDL Setúbal', 'lidl.pt', 'supermercado Lidl', 'Loja Lidl', 'www.lidl.pt', 'Lidl.pt Setúbal'],
    Continente: ['continente', 'Continente Modelo', 'CONTINENTE ONLINE', 'Modelo Continente', 'Континенте', 'Supermercado Continente', 'continente.pt'],
    'Pingo Doce': ['pingo doce', 'PINGODOCE', 'Pingo  Doce', 'Pingo-Doce', 'Пинго Досе'],
    Auchan: ['AUCHAN', 'Auchan Setúbal', 'Ашан'], ALDI: ['Aldi', 'aldi', 'ALDI Portugal', 'Алді'], Mercadona: ['mercadona', 'Меркадона'],
    'Intermarché': ['intermarche', 'INTERMARCHE', 'Интермарше', 'Inter Marché', 'Inter Marché Setúbal'], 'Minipreço': ['minipreco', 'Mini Preço', 'Minipreço Setúbal', 'Mini Preço Setúbal', 'Loja Mini-Preço Setúbal'],
    'El Corte Inglés': ['el corte ingles', 'Corte Inglés', 'ELCORTEINGLES'], Makro: ['makro', 'MAKRO Cash & Carry', 'Макро'],
  };
  const db = freshDb();
  for (const [name, all] of Object.entries(same)) for (const x of all) { assert.equal(canonicalStore(x), name, x); assert.equal(storeFor(db, x), name, x); }
  product(db, 'Partyval');
  for (const x of ['partyval', 'PARTYVAL', 'Party Val', 'Partyval, Lda.', 'Partyval Lda', ' Partyval ']) assert.equal(storeFor(db, x), 'Partyval', x);
});

test('lookalikes_stay_apart', () => {
  const db = freshDb();
  for (const x of ['Lidlinho', 'Aldina', 'Makrofoto', 'Continental', 'Al di Là', 'Auchanzinho', 'Pingo', 'Doce Pingo', 'Mercado', 'Mini Mercado Sol', 'Mercado Na Praça', 'Loja Lidlinho', 'Loja Verde', 'Loja', 'Inter Cars', 'Mini Lidlinho']) { assert.equal(canonicalStore(x), x); assert.equal(storeFor(db, x), x); }
  product(db, 'Lidlinho'); product(db, 'Lidl', 'Яйця');
  assert.equal(storeFor(db, 'LIDLINHO'), 'Lidlinho'); assert.equal(storeFor(db, 'lidl'), 'Lidl');
  assert.equal(storeFor(db, ''), ''); assert.equal(storeFor(db, '***'), '***');
});

test('web_shops_stay_apart', () => {
  // review F1: the web ending is part of the name
  const db = freshDb(); const shops = ['Amazon.es', 'Amazon.com', 'Amazon', 'Amazon.sa', 'Amazon.sl', 'amazon.co.uk', 'Partyval', 'Partyval.pt', 'Partyval.es'];
  for (const s of shops) { assert.equal(storeFor(db, s), s); product(db, s, s); }
  for (const s of shops) { assert.equal(storeFor(db, s.toUpperCase()), s); assert.ok(storeChoices(db).includes(s), s); }
  assert.equal(storeFor(db, 'https://www.amazon.es'), 'Amazon.es'); assert.equal(storeFor(db, 'Partyval.pt, Lda'), 'Partyval.pt');
});

test('every_write_uses_one_spelling', async () => {
  const db = freshDb();
  const id = product(db, 'LIDL portugal'); assert.equal(getProduct(db, id)!.store, 'Lidl');
  updateProduct(db, id, { store: 'континенте', price_cents: 300 }, TODAY, NOW);
  assert.equal(getProduct(db, id)!.store, 'Continente');
  assert.ok(priceHistory(db, id).every((h) => /^(Lidl|Continente)( ·|$)/.test(h.store)), JSON.stringify(priceHistory(db, id)));
  const r = createDraft(db, { source: 'upload', store: 'PINGO DOCE SETÚBAL', date: TODAY, totalCents: 119, lines: [line] }, NOW);
  assert.equal(getReceipt(db, r).r.store, 'Pingo Doce');
  editDraft(db, r, { store: 'intermarche', date: TODAY, lines: [] });
  assert.equal(getReceipt(db, r).r.store, 'Intermarché');
  applyReceipt(db, r, NOW);
  assert.equal(listStores(db).filter((s) => /interm/i.test(s.name)).length, 1);
  assert.deepEqual((db.prepare('SELECT DISTINCT store FROM product_names').all() as { store: string }[]).map((x) => x.store), ['Intermarché']);
  // the answer of the voice/text search
  const w = await web();
  w.ai.webProduct = async () => ({ found: true, nameUk: 'Шоколад', namePt: 'Chocolate', unit: 'g', packQty: 100, priceEur: 2, store: 'CONTINENTE online', productUrl: '', imageUrl: '', photoPages: [], note: '' });
  const f = await w.app.inject({ method: 'POST', url: '/prices/web-find', headers: { cookie: w.cookie, origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, payload: 'q=chocolate' });
  if (f.statusCode === 200) assert.equal((f.json() as { store: string }).store, 'Continente'); else assert.fail(`${f.statusCode} ${f.body}`);
});

test('picker_order', () => {
  const db = freshDb();
  assert.deepEqual(new Set(storeChoices(db)), new Set([...COMMON, ...storeChoices(db)]));
  for (let i = 0; i < 3; i++) product(db, 'Partyval', `П${i}`);
  product(db, 'Continente', 'К1'); product(db, 'Continente', 'К2'); product(db, 'Lidl', 'Л1');
  db.prepare("UPDATE products SET store = 'CONTINENTE modelo' WHERE name = 'К2'").run(); // an old spelling counts for its shop
  const list = storeChoices(db);
  assert.deepEqual(list.slice(0, 3), ['Partyval', 'Continente', 'Lidl']);
  assert.equal(new Set(list).size, list.length, 'each once');
  assert.ok(COMMON.every((c) => list.includes(c)));
});

test('picker_everywhere', async () => {
  const w = await web(); const id = product(w.db, 'Partyval');
  const r = createDraft(w.db, { source: 'upload', store: 'Auchan', date: TODAY, totalCents: 119, lines: [line] }, NOW);
  for (const [url, chosen] of [['/prices/new', 'Lidl'], [`/prices/${id}`, 'Partyval'], [`/receipts/${r}`, 'Auchan']]) {
    const h = (await w.get(url)).body; const o = options(h);
    assert.equal(value(h.slice(h.indexOf('<main')).replace('<form', '<form class="card pad stack"'), 'store'), chosen, url);
    assert.equal(o.at(-1), '+', url); assert.match(h, /Інший магазин…/); assert.match(h, /name="store_new"/);
    assert.doesNotMatch(h, /datalist id="stores"/);
  }
});

test('new_shop_once', async () => {
  const w = await web();
  // without JavaScript the same form post carries the typed name
  const a = await w.post('/prices', { ...P, store: '+', store_new: '  Casa  do Bolo ' });
  assert.equal(getProduct(w.db, idOf(a.location))!.store, 'Casa do Bolo');
  assert.ok(options((await w.get('/prices/new')).body).includes('Casa do Bolo'), 'there next time');
  await w.post('/prices', { ...P, name: 'Яйця', store: '+', store_new: 'CASA DO BOLO, Lda' });
  await w.post('/prices', { ...P, name: 'Сіль', store: '+', store_new: 'лідл' });
  assert.deepEqual(stores(w), ['Casa do Bolo', 'Lidl']);
  // no name: refused in words, the form comes back with the field open
  const n = (w.db.prepare('SELECT COUNT(*) n FROM products').get() as { n: number }).n;
  const bad = await w.post('/prices', { ...P, name: 'Цукор', store: '+', store_new: '  ' });
  assert.equal(bad.status, 400); assert.match(bad.body, /Впишіть назву магазину/); assert.equal(value(bad.body, 'store'), '+'); assert.equal(value(bad.body, 'name'), 'Цукор');
  assert.equal((w.db.prepare('SELECT COUNT(*) n FROM products').get() as { n: number }).n, n);
  // the product page and the receipt too
  const id = idOf(a.location);
  assert.equal((await w.post(`/prices/${id}`, { ...P, store: '+', store_new: '' })).status, 400); assert.equal(getProduct(w.db, id)!.store, 'Casa do Bolo');
  const r = createDraft(w.db, { source: 'upload', store: 'Auchan', date: TODAY, totalCents: 119, lines: [line] }, NOW);
  const post = /<form[^>]*action="(\/receipts\/\d+[^"]*)"[^>]*>(?:(?!<\/form>)[\s\S])*f-store/.exec((await w.get(`/receipts/${r}`)).body)![1];
  const no = await w.post(post, { store: '+', store_new: '', date: TODAY }); assert.ok(no.status >= 400, String(no.status)); assert.match(no.body, /Впишіть назву магазину/);
  assert.equal(getReceipt(w.db, r).r.store, 'Auchan');
  await w.post(post, { store: '+', store_new: 'casa do bolo', date: TODAY }); assert.equal(getReceipt(w.db, r).r.store, 'Casa do Bolo');
});

test('picker_shows_the_filled_shop', async () => {
  const w = await web();
  w.ai.photos.push({ nameUk: 'Масло', namePt: 'Manteiga', unit: 'g', packQty: 250, packPriceEur: null, store: 'Mercearia da Ana' });
  const { url, file } = await shoot(w, TINY_PNG); const h = (await w.get(url)).body;
  assert.equal(value(h, 'store'), 'Mercearia da Ana', 'a shop new to the list'); assert.equal(options(h).at(-1), '+');
  // a tag fills the picker of a form that has no shop yet
  w.ai.photos.push({ kind: 'price_tag', packPriceEur: 2.59, store: 'PINGO DOCE' });
  const t = JSON.parse((await tag(w, TINY_PNG, { ...P, price: '', store: '', web_pick: file, net: '{}' })).body) as { fill: Record<string, string> };
  assert.equal(t.fill.store, 'Pingo Doce');
  w.ai.photos.push({ kind: 'price_tag', packPriceEur: 2.59, store: 'PINGO DOCE' });
  // a shop she typed under «Інший» is hers
  const own = JSON.parse((await tag(w, TINY_PNG, { ...P, price: '', store: '+', store_new: 'Casa', web_pick: file, net: '{}' })).body) as { fill: Record<string, string> };
  assert.equal(own.fill.store, undefined);
});
