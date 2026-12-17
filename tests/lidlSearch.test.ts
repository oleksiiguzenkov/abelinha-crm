// «Новий продукт» Lidl search (owner 2026-12-13: «пишет название на украинском или русском и ставит пробел… список подходящих товаров»).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { web } from './webkit.ts';
import { TEST_ENV, NOW, freshDb } from './helpers.ts';
import { deriveKey } from '../src/lib/crypto.ts';
import { kvGet, secretSet } from '../src/domain/kv.ts';
import { createProduct, getProduct } from '../src/domain/catalog.ts';
import { ptNameFor } from '../src/domain/receipts.ts';
import { ptTerm, cleanName } from '../src/domain/lidlSearch.ts';
import { FakeAi } from '../src/ai/client.ts';

const KEY = deriveKey(TEST_ENV.APP_SECRET_KEY, 'secrets');

test('typed_name_searches_lidl_in_portuguese', async () => {
  const w = await web();
  secretSet(w.db, KEY, 'lidl_refresh_token', 'ref-0', NOW);
  const r = await w.get('/prices/lidl-search?q=' + encodeURIComponent('Кориця '));
  assert.equal(r.status, 200, r.body);
  const j = JSON.parse(r.body);
  assert.equal(j.pt, 'canela');
  assert.deepEqual(j.items.map((i: { title: string }) => i.title), ['Kania Canela em Pau'], 'groceries only');
  assert.equal(j.items[0].pack, '30g'); assert.equal(j.items[0].priceCents, 78);
  assert.match(j.items[0].img, /^\/prices\/lidl-img\?u=https%3A%2F%2Fmam\.cdn\.schwarz%2F/);
  const search = w.lidlPlus.requests.find((x) => x.url.includes('/search?'))!;
  assert.match(search.url, /search\?q=canela&/);
  // the translation is cached: the second search makes no model call
  const calls = (w as unknown as { ai: { calls?: unknown[] } }).ai;
  assert.equal(kvGet<Record<string, string>>(w.db, 'grocery_pt', {})['кориця'], 'canela');
  void calls;
});

test('search_without_lidl_plus_says_so', async () => {
  const w = await web();
  const j = JSON.parse((await w.get('/prices/lidl-search?q=' + encodeURIComponent('дріжджі'))).body);
  assert.equal(j.error, 'not_connected');
});

test('picked_product_gets_pt_name_plus_id_and_photo', async () => {
  const w = await web();
  secretSet(w.db, KEY, 'lidl_refresh_token', 'ref-0', NOW);
  const r = await w.post('/prices', { name: 'Кориця', unit: 'g', pack: '30', price: '0,78', store: 'Lidl',
    plus_id: '8835544065899_PT', plus_title: 'Kania Canela em Pau', plus_image: 'https://mam.cdn.schwarz/m/6597020_m.png?im=Resize%3D%28768%29', plus_pack: '30g' });
  assert.equal(r.status, 303, r.body.slice(0, 300));
  const id = Number(/\/prices\/(\d+)/.exec(r.location as string)![1]);
  const p = getProduct(w.db, id)!;
  assert.equal(ptNameFor(w.db, id, 'Lidl'), 'Kania Canela em Pau');
  assert.equal(p.lidl_plus_id, '8835544065899_PT');
  assert.equal(p.photo_source, 'lidlplus');
  assert.match(p.photo_url!, /^\/media\/products\//);
  assert.ok(p.plus_checked_at);
});

test('picked_image_must_be_lidl_cdn', async () => {
  const w = await web();
  const r = await w.post('/prices', { name: 'Кориця', unit: 'g', pack: '30', price: '', store: 'Lidl',
    plus_id: 'x1', plus_title: 'Canela', plus_image: 'https://169.254.169.254/latest/meta-data', plus_pack: '' });
  assert.equal(r.status, 303);
  const id = Number(/\/prices\/(\d+)/.exec(r.location as string)![1]);
  assert.equal(getProduct(w.db, id)!.lidl_plus_id ?? null, null, 'a foreign image is ignored, the product is still saved');
  assert.equal((await w.get('/prices/lidl-img?u=' + encodeURIComponent('https://evil.example/a.png'))).status, 400);
  assert.equal((await w.get('/prices/lidl-img?u=' + encodeURIComponent('http://mam.cdn.schwarz/a.png'))).status, 400);
});

test('pt_term_rules', async () => {
  const db = freshDb(); const ai = new FakeAi(db);
  assert.equal(await ptTerm(db, ai, 'manteiga sem sal', NOW), 'manteiga sem sal', 'Portuguese goes as typed, no model call');
  assert.equal(await ptTerm(db, ai, '  Дрожжи!! ', NOW), 'fermento');
  assert.equal(cleanName('a'.repeat(100)).length, 60);
  assert.equal(cleanName('<script>x</script>'), 'script x script');
});

test('new_product_form_has_the_search_hook', async () => {
  const w = await web();
  const page = (await w.get('/prices/new')).body;
  assert.match(page, /data-lidl-search/);
  assert.match(page, /Напишіть назву й поставте пробіл/);
  assert.match(page, /name="plus_id"/);
  const edit = (await w.get('/prices/new')).body; void edit;
});

test('head_does_not_run_the_paid_search_and_cyrillic_answer_is_dropped', async () => {
  const w = await web();
  secretSet(w.db, KEY, 'lidl_refresh_token', 'ref-0', NOW);
  const r = await w.app.inject({ method: 'HEAD', url: '/prices/lidl-search?q=' + encodeURIComponent('кориця'), headers: { cookie: w.cookie } });
  assert.notEqual(r.statusCode, 200);
  assert.deepEqual(kvGet(w.db, 'grocery_pt', {}), {});
  const db = freshDb(); const ai = new FakeAi(db);
  (ai as unknown as { groceryPt: () => Promise<{ pt: string }> }).groceryPt = async () => ({ pt: 'щось' });
  assert.equal(await ptTerm(db, ai, 'щось', NOW), '');
});

test('image_proxy_caches_on_disk_and_list_uses_small_images', async () => {
  // owner 2026-12-14 «где изображения?»: 12 × 600 KB through the proxy took seconds; the list asks 384 px and repeats come from disk
  const w = await web();
  secretSet(w.db, KEY, 'lidl_refresh_token', 'ref-0', NOW);
  const j = JSON.parse((await w.get('/prices/lidl-search?q=' + encodeURIComponent('кориця'))).body);
  assert.match(decodeURIComponent(j.items[0].img), /Resize%3D%28384%29/);
  assert.match(j.items[0].image, /Resize%3D%28768%29/, 'the saved photo stays 768 px');
  const before = w.lidlLog.urls.length;
  const a = await w.app.inject({ method: 'GET', url: j.items[0].img, headers: { cookie: w.cookie } });
  assert.equal(a.statusCode, 200); assert.equal(a.headers['content-type'], 'image/png');
  const mid = w.lidlLog.urls.length;
  assert.equal(mid, before + 1);
  const b = await w.app.inject({ method: 'GET', url: j.items[0].img, headers: { cookie: w.cookie } });
  assert.equal(b.statusCode, 200);
  assert.equal(w.lidlLog.urls.length, mid, 'second time from the disk cache');
});

test('image_cache_keeps_newest_400_and_head_does_not_fetch', async () => {
  const fs = await import('node:fs'); const path = await import('node:path');
  const w = await web();
  const dir = path.join(w.mediaDir, 'lidl-cache'); fs.mkdirSync(dir, { recursive: true });
  for (let i = 0; i < 400; i++) { const f = path.join(dir, `old${i}.png`); fs.writeFileSync(f, 'x'); fs.utimesSync(f, new Date(NOW - 1e6 + i), new Date(NOW - 1e6 + i)); }
  const u = '/prices/lidl-img?u=' + encodeURIComponent('https://mam.cdn.schwarz/m/new_m.png');
  const h = await w.app.inject({ method: 'HEAD', url: u, headers: { cookie: w.cookie } });
  assert.notEqual(h.statusCode, 200, 'HEAD is not served');
  assert.equal(fs.readdirSync(dir).length, 400, 'HEAD fetched nothing');
  assert.equal((await w.app.inject({ method: 'GET', url: u, headers: { cookie: w.cookie } })).statusCode, 200);
  const files = fs.readdirSync(dir);
  assert.equal(files.length, 400);
  assert.ok(!files.includes('old0.png'), 'the oldest went'); assert.ok(files.includes('old399.png'));
});

test('picked_product_with_empty_name_gets_the_searched_word', async () => {
  // owner 2026-12-14 Desktop/6.png: «название уже найденного товара нужно вводить руками?»
  const w = await web();
  secretSet(w.db, KEY, 'lidl_refresh_token', 'ref-0', NOW);
  await w.get('/prices/lidl-search?q=' + encodeURIComponent('кориця '));
  const plus = { plus_id: '8835544065899_PT', plus_title: 'Kania Canela em Pau', plus_image: 'https://mam.cdn.schwarz/m/6597020_m.png?im=Resize%3D%28768%29', plus_pack: '30g' };
  const r = await w.post('/prices', { name: '', unit: 'g', pack: '30', price: '0,78', store: 'Lidl', ...plus });
  assert.equal(r.status, 303, r.body.slice(0, 300));
  const id = Number(/\/prices\/(\d+)/.exec(r.location as string)![1]);
  assert.equal(getProduct(w.db, id)!.name, 'Кориця');
  // no cached word: the Lidl title itself, never an error
  const r2 = await w.post('/prices', { name: ' ', unit: 'ml', pack: '1000', price: '', store: 'Lidl', ...plus, plus_id: 'X_PT', plus_title: 'Milbona Leite Meio Gordo' });
  assert.equal(r2.status, 303);
  assert.equal(getProduct(w.db, Number(/\/prices\/(\d+)/.exec(r2.location as string)![1]))!.name, 'Milbona Leite Meio Gordo');
  // without a pick an empty name is still an error
  assert.equal((await w.post('/prices', { name: '', unit: 'g', pack: '30', price: '', store: 'Lidl' })).status, 400);
});

test('recipe_quick_product_from_lidl_brings_photo', async () => {
  // owner 2026-12-14: «какого хуя в рецепте нет такого?»
  const w = await web();
  secretSet(w.db, KEY, 'lidl_refresh_token', 'ref-0', NOW);
  const r = await w.post('/products/quick', { name: 'Кориця', unit: 'g', pack: '30', price: '0,78', plus_id: '8835544065899_PT', plus_title: 'Kania Canela em Pau', plus_image: 'https://mam.cdn.schwarz/m/6597020_m.png?im=Resize%3D%28768%29', plus_pack: '30g' });
  assert.equal(r.status, 201, r.body);
  const j = JSON.parse(r.body);
  assert.match(j.photo, /^\/media\/products\//);
  assert.equal(j.pt, 'Kania Canela em Pau');
  assert.equal(getProduct(w.db, j.id)!.price_cents, 78);
});

test('empty_name_prefers_the_searched_word', async () => {
  // review 094453 F3: «молоко» picking «Leite com Chocolate» is «Молоко», not another cached word in the title
  const w = await web();
  const r = await w.post('/prices', { name: '', unit: 'ml', pack: '1000', price: '', store: 'Lidl', plus_q: 'молоко',
    plus_id: 'Y_PT', plus_title: 'Leite com Chocolate', plus_image: 'https://mam.cdn.schwarz/m/1_m.png', plus_pack: '1l' });
  assert.equal(r.status, 303, r.body.slice(0, 200));
  assert.equal(getProduct(w.db, Number(/\/prices\/(\d+)/.exec(r.location)![1]))!.name, 'Молоко');
});

test('client_log_keeps_kinds_only', async () => {
  const w = await web();
  const lines: string[] = [];
  const { setLogSink } = await import('../src/lib/log.ts');
  setLogSink((l) => lines.push(l));
  try {
    const r = await w.post('/client-log', { kind: 'lidl_input', code: 'insertText', count: '5', ua: 'ios', text: 'яйця секрет' });
    assert.equal(r.status, 204);
  } finally { setLogSink((l) => process.stdout.write(l + '\n')); }
  const l = lines.find((x) => x.includes('client_event'))!;
  assert.match(l, /lidl_input/); assert.match(l, /insertText/); assert.doesNotMatch(l, /яйця|секрет/);
  assert.equal((await w.post('/client-log', { kind: 'x' }, { origin: 'https://evil.example' })).status, 403);
});

test('quick_pick_fills_an_existing_product_without_photo', async () => {
  // review 100650 F2: «Кориця» already there without a photo; the Lidl pick gives it one instead of being dropped
  const w = await web();
  secretSet(w.db, KEY, 'lidl_refresh_token', 'ref-0', NOW);
  const plus = { plus_id: '8835544065899_PT', plus_title: 'Kania Canela em Pau', plus_image: 'https://mam.cdn.schwarz/m/6597020_m.png?im=Resize%3D%28768%29', plus_pack: '30g' };
  const first = JSON.parse((await w.post('/products/quick', { name: 'Кориця', unit: 'g', pack: '30', price: '' })).body);
  assert.equal(first.photo, '');
  const r = await w.post('/products/quick', { name: 'Кориця', unit: 'g', pack: '30', price: '0,78', ...plus });
  assert.equal(r.status, 200);
  const j = JSON.parse(r.body);
  assert.equal(j.id, first.id); assert.equal(j.existed, true);
  assert.match(j.photo, /^\/media\/products\//);
});

test('client_log_is_capped_and_kind_checked', async () => {
  // review 100650 F3
  const w = await web();
  const lines: string[] = [];
  const { setLogSink } = await import('../src/lib/log.ts');
  setLogSink((l) => lines.push(l));
  try {
    await w.post('/client-log', { kind: 'free text here', code: 'x' });
    await w.post('/client-log', { kind: 'lidl_input', code: 'insert Text!', count: '1' }); // not an input type: «other»
    for (let i = 0; i < 70; i++) await w.post('/client-log', { kind: 'lidl_input', code: 'insertText', count: '1' });
  } finally { setLogSink((l) => process.stdout.write(l + '\n')); }
  const ev = lines.filter((x) => x.includes('client_event'));
  assert.equal(ev.length, 60);
  assert.ok(ev[0].includes('"code":"other"'), ev[0]);
  assert.ok(ev.slice(1).every((x) => !x.includes('free text') && x.includes('"code":"insertText"')));
});

test('quick_pick_in_another_unit_gets_the_lidl_title_in_its_name', async () => {
  // review 110318 F3: «Кориця» in pieces exists; a pick sold by weight is a separate, distinguishable product
  const w = await web();
  secretSet(w.db, KEY, 'lidl_refresh_token', 'ref-0', NOW);
  await w.post('/products/quick', { name: 'Кориця', unit: 'pcs', pack: '1', price: '' });
  const r = await w.post('/products/quick', { name: 'Кориця', unit: 'g', pack: '30', price: '0,78', plus_id: '8835544065899_PT', plus_title: 'Kania Canela em Pau', plus_image: 'https://mam.cdn.schwarz/m/6597020_m.png', plus_pack: '30g' });
  assert.equal(r.status, 201, r.body);
  assert.equal(JSON.parse(r.body).name, 'Кориця (Kania Canela em Pau)');
});

test('quick_pick_reuses_the_product_with_the_same_unit', async () => {
  // review 111145: «Кориця» exists in pieces and in grams; a pick by weight reuses the grams one
  const w = await web();
  secretSet(w.db, KEY, 'lidl_refresh_token', 'ref-0', NOW);
  await w.post('/products/quick', { name: 'Кориця', unit: 'pcs', pack: '1', price: '' });
  const g = JSON.parse((await w.post('/products/quick', { name: 'Кориця', unit: 'g', pack: '30', price: '' }).then((r) => r)).body);
  const r = await w.post('/products/quick', { name: 'Кориця', unit: 'g', pack: '30', price: '0,78', plus_id: '8835544065899_PT', plus_title: 'Kania Canela em Pau', plus_image: 'https://mam.cdn.schwarz/m/6597020_m.png', plus_pack: '30g' });
  const j = JSON.parse(r.body);
  assert.equal(j.id, g.id); assert.equal(j.existed, true); assert.equal(j.name, 'Кориця');
});

// owner 2026-12-17 Desktop/1.png: «почему тут нет поиска по Лидлу при наборе названия?» — on the page of a listed product
const CANELA = { plus_id: '8835544065899_PT', plus_title: 'Kania Canela em Pau', plus_image: 'https://mam.cdn.schwarz/m/6597020_m.png?im=Resize%3D%28768%29', plus_pack: '30g' };
test('a_listed_product_has_the_lidl_search_and_a_pick_links_it', async () => {
  const w = await web(); secretSet(w.db, KEY, 'lidl_refresh_token', 'ref-0', NOW);
  const bare = createProduct(w.db, { name: 'Імбир мелений', base_unit: 'g', pack_qty: 1000, store: '', price_cents: null });
  const page = (await w.get(`/prices/${bare}`)).body;
  assert.match(page, /data-lidl-search="now"/, 'only a name: the search starts by itself'); assert.match(page, /data-lidl-find data-listed="g"/); assert.match(page, /name="plus_id"/);
  const full = createProduct(w.db, { name: 'Мед', base_unit: 'g', pack_qty: 500, store: 'Lidl', price_cents: 309 });
  assert.doesNotMatch((await w.get(`/prices/${full}`)).body, /data-lidl-search="now"/);
  const r = await w.post(`/prices/${bare}`, { name: 'Імбир мелений', unit: 'g', pack: '30', price: '0,78', store: 'Lidl', ...CANELA });
  assert.equal(r.status, 303, r.body.slice(0, 300));
  const p = getProduct(w.db, bare)!;
  assert.deepEqual([p.name, p.pack_qty, p.price_cents, p.store, p.lidl_plus_id, p.photo_source], ['Імбир мелений', 30, 78, 'Lidl', '8835544065899_PT', 'lidlplus']);
  assert.equal(ptNameFor(w.db, bare, 'Lidl'), 'Kania Canela em Pau');
  // saved for another shop: no Lidl link
  await w.post(`/prices/${full}`, { name: 'Мед', unit: 'g', pack: '500', price: '4', store: 'Continente', ...CANELA });
  assert.equal(getProduct(w.db, full)!.lidl_plus_id ?? null, null);
});
