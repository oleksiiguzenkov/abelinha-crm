// «Відправити в Lidl Plus» and Settings → Підключення → Lidl Plus over HTTP (Task 3), against the fake shopping-list server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { web, type Web } from './webkit.ts';
import { TEST_ENV, NOW, TODAY, withNapoleonRecipe } from './helpers.ts';
import { deriveKey } from '../src/lib/crypto.ts';
import { kvGet, kvSet, secretGet, secretSet } from '../src/domain/kv.ts';
import { createOrder } from '../src/domain/orders.ts';
import { setMark } from '../src/domain/shopping.ts';

const KEY = deriveKey(TEST_ENV.APP_SECRET_KEY, 'secrets');

async function shop(o: { token?: boolean; order?: boolean } = {}): Promise<Web & { butter: number; eggs: number }> {
  const w = await web();
  const ids = withNapoleonRecipe(w.db);
  w.db.prepare('INSERT INTO product_names(product_id, store, pt_name, last_seen) VALUES (?,?,?,?)').run(ids.butter, 'Lidl', 'MANTEIGA S/SAL 250G', '2026-12-01');
  if (o.order !== false) createOrder(w.db, { cakeId: ids.cake, weightG: 1000, dueDate: '2026-12-12', dueTime: '12:00', clientName: 'Olena Koval' }, { now: NOW, today: TODAY });
  if (o.token !== false) secretSet(w.db, KEY, 'lidl_refresh_token', 'ref-0', NOW);
  return Object.assign(w, { butter: ids.butter, eggs: ids.eggs });
}
/** What a person reads: the page text without tags and attributes. */
const visible = (body: string) => body.replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ');
const main = (w: Web) => w.lidlPlus.lists.find((l) => l.id === 'list-main')!;

test('lidl_button_shown_only_with_sendable_items', async () => {
  const w = await shop();
  const page = (await w.get('/shopping')).body;
  assert.match(page, /<form class="inline" method="post" action="\/shopping\/lidl"[^>]*><input type="hidden" name="period" value="all"><button[^>]*>Відправити в Lidl Plus<\/button>/);
  const empty = await shop({ order: false });
  assert.doesNotMatch((await empty.get('/shopping')).body, /Відправити в Lidl Plus/);
  setMark(w.db, w.butter, 'all', 'bought', true); // the default «Усі замовлення»
  setMark(w.db, w.eggs, 'all', 'at_home', true);
  const after = (await w.get('/shopping')).body;
  assert.doesNotMatch(after, /Відправити в Lidl Plus/, 'all Lidl items ticked or at home');
  assert.match(after, /Вершки 35%/, 'the rest of the list is still there');
  // custom period: the form carries the dates
  assert.match((await w.get('/shopping?period=custom&from=2026-12-11&to=2026-12-14')).body, /name="from" value="2026-12-11"><input type="hidden" name="to" value="2026-12-14">/);
});

test('send_without_token_shows_login_again', async () => {
  const w = await shop({ token: false });
  const r = await w.post('/shopping/lidl', { period: 'sunday' });
  assert.equal(r.status, 303);
  assert.equal(r.location, '/shopping?period=sunday&lidl=1');
  const p = await w.get(r.location);
  assert.equal(p.status, 200);
  assert.match(p.body, /<div class="banner alert" role="alert"><span>Lidl Plus: увійдіть знову<\/span><a href="\/more\/connections#lidl">Підключення<\/a><\/div>/);
  assert.match(p.body, /Масло 82%/); assert.match(p.body, /позицій · ≈/);
  assert.equal(w.lidlPlus.requests.length, 0);
  // the marks keep working
  assert.equal((await w.post('/shopping/mark', { product: w.butter, period: `${TODAY}_2026-12-13`, field: 'bought', value: 1, back: 'sunday' })).status, 303);
});

test('send_network_and_5xx_errors_no_500', async () => {
  for (const mode of ['500', 'neterr'] as const) {
    const w = await shop();
    w.lidlPlus.api = mode;
    const r = await w.post('/shopping/lidl', { period: 'week' });
    assert.equal(r.status, 303, mode);
    assert.equal(r.location, '/shopping?period=week&lidl=1');
    const p = await w.get(r.location);
    assert.equal(p.status, 200);
    assert.match(p.body, /Lidl Plus не відповідає — спробуйте пізніше/);
    assert.equal((w.db.prepare('SELECT COUNT(*) AS n FROM lidl_list_items').get() as { n: number }).n, 0);
  }
  // and the happy path, custom period kept in the redirect
  const w = await shop();
  const r = await w.post('/shopping/lidl', { period: 'custom', from: '2026-12-11', to: '2026-12-14' });
  assert.equal(r.location, '/shopping?period=custom&from=2026-12-11&to=2026-12-14&lidl=1');
  assert.match((await w.get(r.location)).body, /Надіслано в Lidl Plus \(«A minha lista»\): нових 2, оновлено 0/);
  assert.deepEqual(main(w).items.map((i) => i.title), ['Pão', 'MANTEIGA S/SAL 250G ×2', 'Яйця L ×1']);
});

test('new_refresh_token_drops_cached_access', async () => {
  const w = await shop();
  await w.post('/shopping/lidl', { period: 'sunday' });
  assert.ok(secretGet(w.db, KEY, 'lidl_access_token'));
  const tokenCalls = () => w.lidlPlus.requests.filter((q) => q.url.endsWith('/connect/token'));
  assert.equal(tokenCalls().length, 1);
  assert.equal((await w.post('/more/connections/lidl', { refreshToken: 'new-token-123456' })).status, 303);
  assert.equal(secretGet(w.db, KEY, 'lidl_access_token'), null);
  assert.equal(kvGet<{ status: string }>(w.db, 'lidl', { status: '' }).status, 'saved');
  await w.post('/shopping/lidl', { period: 'sunday' });
  assert.equal(tokenCalls().length, 2);
  assert.match(String(tokenCalls()[1].body), /refresh_token=new-token-123456/);
});

test('settings_load_lists_and_save', async () => {
  const w = await shop();
  let p = (await w.get('/more/connections')).body;
  assert.match(p, /Список покупок Lidl Plus/);
  assert.match(p, /Завантажити списки з Lidl Plus/);
  const r = await w.post('/more/connections/lidl/lists', {});
  assert.equal(r.status, 303);
  assert.equal(r.location, '/more/connections?t=lidl_lists#lidl-list');
  p = (await w.get('/more/connections')).body;
  assert.match(p, /<input type="radio" name="listId" value="list-main" checked\s*>/, 'first list selected by default');
  assert.match(p, /<input type="radio" name="listId" value="list-casa"\s+>/);
  assert.match(p, /A minha lista/); assert.match(p, /Casa/);
  assert.match(p, /<option value="PT1234"[^>]* selected>Setúbal - São Julião · Avenida de Moçambique 4B, 2900-082 Setúbal<\/option>/, 'the favourite store, by name and address');
  assert.doesNotMatch(visible(p), /PT\d{3,}|Store-Id/, 'no store code a person could see');
  assert.doesNotMatch(p, /TEST STORE/);
  const s = await w.post('/more/connections/lidl/shopping', { listId: 'list-casa', storeId: 'PT4321' });
  assert.equal(s.status, 303);
  assert.deepEqual(kvGet(w.db, 'lidl_shopping', null), { listId: 'list-casa', listTitle: 'Casa', storeId: 'PT4321' });
  p = (await w.get('/more/connections')).body;
  assert.match(p, /<input type="radio" name="listId" value="list-casa" checked\s*>/);
  assert.match(p, /<span class="chip ok">Casa<\/span>/);
  await w.post('/shopping/lidl', { period: 'sunday' });
  assert.deepEqual(w.lidlPlus.lists.find((l) => l.id === 'list-casa')!.items.map((i) => i.title), ['MANTEIGA S/SAL 250G ×2', 'Яйця L ×1']);
  assert.deepEqual(main(w).items.map((i) => i.title), ['Pão']);
  // no token → 400; refused token → 502 with the login-again message, no 500
  const n = await shop({ token: false });
  const nr = await n.post('/more/connections/lidl/lists', {});
  assert.equal(nr.status, 400); assert.match(nr.body, /Спершу треба підключити Lidl Plus/);
  const x = await shop(); x.lidlPlus.token = 'refuse';
  const xr = await x.post('/more/connections/lidl/lists', {});
  assert.equal(xr.status, 502); assert.match(xr.body, /Lidl Plus просить увійти знову/);
  const y = await shop(); y.lidlPlus.api = '500';
  const yr = await y.post('/more/connections/lidl/lists', {});
  assert.equal(yr.status, 502); assert.match(yr.body, /Lidl Plus не відповідає/);
});

test('settings_validation', async () => {
  const w = await shop();
  await w.post('/more/connections/lidl/lists', {});
  const bad = await w.post('/more/connections/lidl/shopping', { listId: 'evil', storeId: 'PT4321' });
  assert.equal(bad.status, 400);
  assert.match(bad.body, /<title>Помилка: /);
  assert.match(bad.body, /class="errsum"[\s\S]*Оберіть список із завантажених/);
  assert.match(bad.body, /id="e-listId">Оберіть список із завантажених/);
  assert.match(bad.body, /<option value="PT4321"[^>]* selected>/, 'input kept');
  for (const v of ['PT', '', '<b>1</b>', 'PT9999', 'PT7924']) {
    const r = await w.post('/more/connections/lidl/shopping', { listId: 'list-main', storeId: v });
    assert.equal(r.status, 400, v);
    assert.match(r.body, /id="e-storeId">Оберіть магазин Lidl зі списку/);
    assert.doesNotMatch(r.body, /<b>1<\/b>/, 'escaped');
  }
  assert.equal(kvGet(w.db, 'lidl_shopping', null), null, 'nothing saved after errors');
  const ok = await w.post('/more/connections/lidl/shopping', { listId: 'list-main', storeId: 'PT0777' });
  assert.equal(ok.status, 303);
  assert.equal(kvGet<{ storeId: string }>(w.db, 'lidl_shopping', { storeId: '' }).storeId, 'PT0777');
  // before any list was loaded, nothing can be chosen
  const fresh = await shop();
  assert.equal((await fresh.post('/more/connections/lidl/shopping', { listId: 'list-main', storeId: 'PT1' })).status, 400);
});

test('store_names_for_an_existing_setup_and_when_lidl_gives_none', async () => {
  // set up before the directory existed: the first page view fetches the names, the next one does not
  const w = await shop();
  kvSet(w.db, 'lidl_lists', { lists: [{ id: 'list-main', title: 'A minha lista', itemsCount: 1 }], favoriteStore: 'PT1234', at: NOW }, NOW);
  kvSet(w.db, 'lidl_shopping', { listId: 'list-main', listTitle: 'A minha lista', storeId: 'PT4321' }, NOW);
  const dir = (x: Web) => x.lidlPlus.requests.filter((q) => /\/v1\/PT\/\d+$/.test(q.url));
  assert.match((await w.get('/more/connections')).body, /<option value="PT4321"[^>]* selected>Aveiro - Esgueira/);
  await w.get('/more/connections');
  assert.equal(dir(w).length, 1);
  assert.equal(dir(w)[0].headers.authorization, undefined, 'a public list: no token is sent');
  // the directory is down: no code on the page, no retry on every view, and saving keeps the shop in use
  const d = await shop(); d.lidlPlus.stores = null;
  await d.post('/more/connections/lidl/lists', {});
  const p = (await d.get('/more/connections')).body;
  assert.match(p, /Магазин вибрано, але Lidl зараз не віддає його назву/);
  assert.doesNotMatch(visible(p), /PT\d{3,}/);
  assert.equal(dir(d).length, 1);
  assert.equal((await d.post('/more/connections/lidl/shopping', { listId: 'list-main' })).status, 303);
  assert.equal(kvGet<{ storeId: string }>(d.db, 'lidl_shopping', { storeId: '' }).storeId, 'PT1234');
});

test('connections_keep_tokens_and_codes_folded', async () => {
  // owner 2026-12-16: ids say nothing to a person. Everything technical sits in «Для налаштування», in every state.
  const outside = (b: string) => visible(b.replace(/<details class="tech"[\s\S]*?<\/details>/g, ''));
  const tech = /refresh token|токен|OPERATOR|TYPESAFE|webhook|\bID\b|jev_/i;
  const w = await shop({ token: false });
  let p = (await w.get('/more/connections')).body;
  assert.doesNotMatch(outside(p), tech);
  assert.match(p, /Refresh token Lidl Plus/); assert.match(p, /webhooks\/instagram/);
  assert.doesNotMatch(p, /<details class="tech" open/);
  // an error in a folded field opens it
  const e = await w.post('/more/connections/lidl', { refreshToken: 'x' });
  assert.equal(e.status, 400); assert.equal((e.body.match(/<details class="tech" open/g) ?? []).length, 1);
  const x = await shop(); kvSet(x.db, 'lidl', { status: 'expired' }, NOW);
  x.db.prepare("UPDATE channels SET status = 'connected', connected_at = ? WHERE id = 'instagram'").run(NOW);
  p = (await x.get('/more/connections')).body;
  assert.doesNotMatch(outside(p), tech);
  assert.match(p, /<span class="chip alert">потрібно увійти знову/);
  assert.match(p, /action="\/more\/connections\/instagram\/disconnect"/);
});

test('new_routes_guards', async () => {
  const w = await shop();
  for (const url of ['/shopping/lidl', '/more/connections/lidl/lists', '/more/connections/lidl/shopping']) {
    assert.equal((await w.post(url, { period: 'sunday', listId: 'list-main', storeId: 'PT1' }, { origin: 'https://evil.example' })).status, 403, `${url} cross-site`);
    assert.equal((await w.post(url, { period: 'sunday', listId: 'list-main', storeId: 'PT1' }, { cookie: '' })).status, 401, `${url} no session`);
    assert.equal((await w.get(url)).status, 405, `${url} GET`);
  }
  assert.equal(w.lidlPlus.requests.length, 0, 'refused requests reach nothing');
  assert.equal(kvGet(w.db, 'lidl_shopping', null), null);
  for (const url of ['/shopping', '/more/connections']) assert.equal((await w.get(url)).headers['cache-control'], 'no-store');
});

test('result_banner_reads_stored_state', async () => {
  const w = await shop();
  const before = (await w.get('/shopping?lidl=1')).body;
  assert.doesNotMatch(before, /Надіслано в Lidl Plus|увійдіть знову|не відповідає/, 'no stored result → no banner');
  await w.post('/shopping/lidl', { period: 'sunday' });
  assert.match((await w.get('/shopping?period=sunday&lidl=1')).body, /<div class="banner ok" role="status"><span>Надіслано в Lidl Plus/);
  assert.doesNotMatch((await w.get('/shopping?period=sunday')).body, /Надіслано в Lidl Plus/, 'only when asked');
  // the banner follows the latest stored result, whatever the URL says
  w.lidlPlus.api = '500';
  await w.post('/shopping/lidl', { period: 'sunday' });
  const now = (await w.get('/shopping?period=sunday&lidl=1')).body;
  assert.match(now, /Lidl Plus не відповідає/); assert.doesNotMatch(now, /Надіслано в Lidl Plus/);
});

test('home_shopping_row_counts_every_open_order', async () => {
  // owner 2026-12-13: an order shows up in Закупи straight away, whatever its date; the «Сьогодні» row follows the default
  const w = await shop({ order: false, token: false });
  const cake = (w.db.prepare("SELECT cake_id FROM recipes LIMIT 1").get() as { cake_id: number }).cake_id;
  assert.doesNotMatch((await w.get('/')).body, /<strong>Закупи<\/strong>/, 'no orders: no row');
  createOrder(w.db, { cakeId: cake, weightG: 1000, dueDate: '2027-02-20', dueTime: '12:00', clientName: 'Far' }, { now: NOW, today: TODAY });
  const home = (await w.get('/')).body;
  assert.match(home, /<a class="row" href="\/shopping">.*?<strong>Закупи<\/strong><span class="sub">3 позицій/s, 'an order two months ahead counts');
  assert.doesNotMatch(home, /Закупитись до неділі/);
});

test('product_page_pcs_to_grams_with_pack_one_saves_1000', async () => {
  // owner 2026-12-13 screenshot «купити 750 уп. по 1 г»: шт → г with the pack left at 1 means 1 kg (review F1)
  const w = await shop({ order: false, token: false });
  const { createProduct } = await import('../src/domain/catalog.ts');
  const id = createProduct(w.db, { name: 'Збиті вершки', base_unit: 'pcs', pack_qty: 1, store: 'Lidl', price_cents: null }, NOW);
  const r = await w.post(`/prices/${id}`, { name: 'Збиті вершки', unit: 'g', pack: '1', store: 'Lidl', price: '' });
  assert.equal(r.status, 303, r.body.slice(0, 300));
  assert.deepEqual(w.db.prepare('SELECT base_unit, pack_qty FROM products WHERE id = ?').get(id), { base_unit: 'g', pack_qty: 1000 });
  // an explicit pack is kept, and staying in шт keeps 1
  await w.post(`/prices/${id}`, { name: 'Збиті вершки', unit: 'g', pack: '200', store: 'Lidl', price: '' });
  assert.equal((w.db.prepare('SELECT pack_qty FROM products WHERE id = ?').get(id) as { pack_qty: number }).pack_qty, 200);
});
