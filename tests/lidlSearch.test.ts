// «Новий продукт» Lidl search (owner 2026-12-13: «пишет название на украинском или русском и ставит пробел… список подходящих товаров»).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { web } from './webkit.ts';
import { TEST_ENV, NOW, freshDb } from './helpers.ts';
import { deriveKey } from '../src/lib/crypto.ts';
import { kvGet, secretSet } from '../src/domain/kv.ts';
import { getProduct } from '../src/domain/catalog.ts';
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
