// Every screen renders for a logged-in owner, and the main flows work through HTTP (forms, redirects, persisted state).
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { web, ORIGIN } from './webkit.ts';
import { talk, AGREE } from './chatkit.ts';
import { cakeId, withNapoleonRecipe, TODAY, NOW } from './helpers.ts';
import { runChat } from '../src/domain/proposals.ts';
import { createOrder, getOrder } from '../src/domain/orders.ts';
import { createDraft } from '../src/domain/receipts.ts';
import { createProduct } from '../src/domain/catalog.ts';
import { recordUsage } from '../src/ai/budget.ts';
import { addDays } from '../src/lib/time.ts';
import { getBake, bakeLines } from '../src/domain/bakes.ts';

test('every_screen_renders', async () => {
  const w = await web(); const { cake } = withNapoleonRecipe(w.db);
  const o = createOrder(w.db, { cakeId: cake, weightG: 1500, dueDate: '2026-12-19', dueTime: '15:00', clientName: 'Ana' }, { now: NOW, today: TODAY }).id;
  const chat = talk(w.db, 'whatsapp', AGREE);
  const pid = await runChat(w.db, w.ai, chat, { now: NOW });
  const rid = createDraft(w.db, { source: 'upload', store: 'Continente', date: TODAY, totalCents: 125, lines: [{ raw: 'NATAS 200ML', name: 'Вершки', priceCents: 125, packQty: 200, baseUnit: 'ml', isIngredient: true, productId: null }] }, NOW);
  const client = getOrder(w.db, o)!.client_id;
  const urls = ['/', '/orders', '/orders?view=calendar', '/orders?status=all', '/orders/new', `/orders/${o}`, `/orders/${o}/edit`, `/orders/${o}/close`, `/orders/${o}/cancel`,
    `/proposals/${pid}`, '/chats', '/chats?channel=instagram', `/chats/${chat}`, '/clients', `/clients/${client}`, '/recipes', `/recipes/${cake}`, `/recipes/${cake}/edit`,
    '/prices', '/prices?store=Lidl', '/prices?stale=1', '/prices/new', '/receipts', '/receipts/new', `/receipts/${rid}`, '/shopping', '/shopping?period=week',
    '/analytics', '/analytics?tab=cakes', '/analytics?tab=clients', '/analytics?tab=load&period=year', '/bakes/merge', '/notifications', '/more', '/more/settings', '/more/connections', '/more/devices'];
  for (const u of urls) {
    const r = await w.get(u);
    assert.equal(r.status, 200, `${u}: ${r.body.slice(0, 300)}`);
    assert.match(r.body, /<main/, u);
    assert.ok(!/undefined|\[object Object\]|NaN/.test(r.body.replace(/<script[\s\S]*?<\/script>/g, '')), `${u} prints undefined/NaN`);
  }
  assert.ok([404, 410].includes((await w.get("/orders/99999")).status));
  assert.equal((await w.get('/analytics.csv')).status, 200);
});

test('manual_order_via_form', async () => {
  const w = await web(); const { cake } = withNapoleonRecipe(w.db);
  const form = { form_token: '11111111-1111-4111-8111-111111111111', cakeId: cake, weight: '1,5', dueDate: '2026-12-19', dueTime: '15:00', clientName: 'Rita', packaging: '4', decor: '', decorLabel: '', op: 'save' };
  const pre = await w.post('/orders', { ...form, op: 'preview' });
  assert.equal(pre.status, 200); assert.match(pre.body, /Що купити/); assert.match(pre.body, /Масло 82%/);
  const r = await w.post('/orders', form);
  assert.equal(r.status, 303);
  const id = Number(/\/orders\/(\d+)/.exec(r.location)![1]);
  const o = getOrder(w.db, id)!;
  assert.deepEqual([o.weight_g, o.packaging_label, o.packaging_cents, o.packaging_cost_cents], [1500, 'Упаковка', 400, 400]);
  assert.equal((await w.post('/orders', form)).location, r.location.replace('created', 'updated'), 'same form twice → one order');
  const bad = await w.post('/orders', { ...form, form_token: '22222222-2222-4222-8222-222222222222', weight: 'abc' });
  assert.equal(bad.status, 400); assert.match(bad.body, /Помилка: перевірте форму/);
  const close = await w.post(`/orders/${id}/close`, { version: o.version, realWeight: '1,62', method: 'cash' });
  assert.equal(close.status, 303);
  assert.deepEqual([getOrder(w.db, id)!.status, getOrder(w.db, id)!.real_weight_g], ['closed', 1620]);
});

test('merge_one_mode_via_http', async () => {
  const w = await web(); const cake = cakeId(w.db, 'napoleao-classico');
  const mk = (g: number, d: string) => createOrder(w.db, { cakeId: cake, weightG: g, dueDate: d, dueTime: '12:00', clientName: `C${g}` }, { now: NOW, today: TODAY }).id;
  const a = mk(1000, '2026-12-19'); const b = mk(1200, '2026-12-20');
  const other = createOrder(w.db, { cakeId: cakeId(w.db, 'kyivskiy'), weightG: 1000, dueDate: '2026-12-19', dueTime: '12:00' }, { now: NOW, today: TODAY }).id;
  const page = await w.get(`/bakes/merge?cake=${cake}`);
  assert.doesNotMatch(page.body, /name="mode"|name="reserve"|Шматоч|шматоч|Запас/);
  const pre = await w.post('/bakes/merge', { ids: [String(a), String(b)], mode: 'slices', reserve: '2', op: 'preview' });
  assert.equal(pre.status, 200); assert.match(pre.body, /2,2\sкг/); assert.match(pre.body, /найранішої/); assert.match(pre.body, /Собівартість одного торта/);
  const refused = await w.post('/bakes/merge', { ids: [String(a), String(other)], op: 'confirm' });
  assert.equal(refused.status, 409); assert.match(refused.body, /одного торта/);
  const ok = await w.post('/bakes/merge', { ids: [String(a), String(b)], mode: 'slices', reserve: '2', op: 'confirm' });
  assert.equal(ok.status, 303);
  const bakeId = Number(/\/bakes\/(\d+)/.exec(ok.location)![1]);
  assert.equal(getBake(w.db, bakeId)!.weight_g, 2200, 'old slice options change nothing');
  assert.equal(getBake(w.db, bakeId)!.mode, 'shared');
  const bp = await w.get(`/bakes/${bakeId}`);
  assert.equal(bp.status, 200); assert.match(bp.body, /Один торт/); assert.match(bp.body, /собівартість \d/);
  assert.doesNotMatch(bp.body, /шматоч|Шматоч|Оголошення/);
  const close = await w.post(`/bakes/${bakeId}/close`, { realWeight: '2,15', version: getBake(w.db, bakeId)!.version });
  assert.equal(close.status, 303); assert.equal(getBake(w.db, bakeId)!.status, 'closed'); assert.equal(getBake(w.db, bakeId)!.real_weight_g, 2150);
  assert.equal(bakeLines(w.db, bakeId).length, 2);
});

test('merge_manual_first', async () => {
  const w = await web(); const nap = cakeId(w.db, 'napoleao-classico'); const kyiv = cakeId(w.db, 'kyivskiy');
  const mk = (cake: number, g: number, d: string, who: string) => createOrder(w.db, { cakeId: cake, weightG: g, dueDate: d, dueTime: '12:00', clientName: who }, { now: NOW, today: TODAY }).id;
  const a = mk(nap, 1000, '2026-12-19', 'Ana'); const b = mk(nap, 1200, '2026-12-20', 'Bia'); const far = mk(nap, 1000, '2026-12-30', 'Far');
  const k = mk(kyiv, 1000, '2026-12-19', 'Kira');
  // step 1: cake chips with counts; step 2: every active order of that cake, nothing pre-ticked
  const p = await w.get(`/bakes/merge?cake=${nap}`);
  assert.equal(p.status, 200);
  assert.match(p.body, /Наполеон класичний · 3/); assert.match(p.body, /Київський · 1/);
  for (const id of [a, b, far]) assert.match(p.body, new RegExp(`name="ids" value="${id}" >`), `order ${id} listed unticked`);
  assert.ok(!p.body.includes(`name="ids" value="${k}"`), 'other cake not listed');
  // AI hint is optional: one button that only pre-ticks (a GET link, no state change)
  assert.match(p.body, /Підказка ШІ · необовʼязково/);
  const hint = /href="(\/bakes\/merge\?cake=\d+&amp;ids=[^"]+)"[^>]*>Обрати ці 2/.exec(p.body);
  assert.ok(hint, 'Обрати ці 2 button');
  const ticked = await w.get(hint![1].replace(/&amp;/g, '&'));
  assert.match(ticked.body, new RegExp(`value="${a}" checked`)); assert.match(ticked.body, new RegExp(`value="${b}" checked`));
  assert.ok(!ticked.body.includes('Підказка ШІ'), 'hint hidden once applied');
  assert.equal(getBake(w.db, getOrder(w.db, a)!.bake_id!)!.mode, 'single', 'nothing merged by viewing');
  // a cake with one active order: nothing to merge
  const one = await w.get(`/bakes/merge?cake=${kyiv}`);
  assert.match(one.body, /лише одне активне замовлення/); assert.ok(!one.body.includes('Порахувати'));
  // entry point on the order card pre-selects the cake and that order
  const card = await w.get(`/orders/${far}`);
  assert.match(card.body, new RegExp(`/bakes/merge\\?cake=${nap}&amp;ids=${far}`));
  const fromCard = await w.get(`/bakes/merge?cake=${nap}&ids=${far}`);
  assert.match(fromCard.body, new RegExp(`value="${far}" checked`));
  // manual pick of a non-suggested pair merges
  const ok = await w.post('/bakes/merge', { cake: String(nap), ids: [String(a), String(far)], mode: 'shared', reserve: '0', op: 'confirm' });
  assert.equal(ok.status, 303);
  assert.equal(getOrder(w.db, a)!.bake_id, getOrder(w.db, far)!.bake_id);
});

test('price_form_keeps_grouped_pack', async () => {
  const w = await web();
  const id = createProduct(w.db, { name: 'Борошно T65', base_unit: 'g', pack_qty: 1000, store: 'Lidl', price_cents: 89, price_date: TODAY, group_name: 'Сухе' }, NOW);
  const p = { id, name: 'Борошно T65' };
  const page = await w.get(`/prices/${p.id}`);
  const pack = /name="pack"[^>]*value="([^"]+)"/.exec(page.body)?.[1] ?? /value="([^"]+)"[^>]*name="pack"/.exec(page.body)![1];
  // the form shows "1 000" with a narrow space; saving it unchanged must work
  const r = await w.post(`/prices/${p.id}`, { name: p.name, pack, store: 'Lidl', price: '0,95' });
  assert.equal(r.status, 303, r.body.slice(0, 200));
  assert.equal((w.db.prepare('SELECT price_cents, pack_qty FROM products WHERE id = ?').get(p.id) as { price_cents: number; pack_qty: number }).price_cents, 95);
});

test('create_requires_form_token', async () => {
  const w = await web(); const { cake } = withNapoleonRecipe(w.db);
  const count = () => (w.db.prepare('SELECT COUNT(*) AS n FROM orders').get() as { n: number }).n;
  const base = { cakeId: cake, weight: '1,5', dueDate: '2026-12-19', dueTime: '15:00', clientName: 'Rita', packaging: '', op: 'save' };
  for (const bad of [{}, { form_token: '' }, { form_token: 'tok-a' }] as Record<string, string>[]) {
    const r = await w.post('/orders', { ...base, ...bad });
    assert.equal(r.status, 400);
    assert.match(r.body, /Форма застаріла/);
    assert.match(r.body, /name="form_token" value="[0-9a-f-]{36}"/, 'a fresh token is rendered');
    assert.match(r.body, /value="Rita"/, 'input kept');
  }
  assert.equal(count(), 0);
  // proposal confirm too
  const chat = talk(w.db, 'whatsapp', AGREE);
  const pid = await runChat(w.db, w.ai, chat, { now: NOW });
  const page = await w.get(`/proposals/${pid}`);
  const form = Object.fromEntries([...page.body.matchAll(/<input[^>]*name="([^"]+)"[^>]*value="([^"]*)"/g)].map((m) => [m[1], m[2]]));
  delete form.form_token;
  const r2 = await w.post(`/proposals/${pid}/confirm`, { ...form, op: 'save' });
  assert.equal(r2.status, 400); assert.match(r2.body, /name="form_token" value="[0-9a-f-]{36}"/);
  assert.equal(count(), 0);
});

test('chat page keeps every form and field name', async () => {
  const w = await web();
  const chat = talk(w.db, 'whatsapp', AGREE);
  const b = (await w.get(`/chats/${chat}`)).body;
  // send form: text + lang radios + variant; tone buttons post to /draft
  assert.match(b, new RegExp(`<form method="post" action="/chats/${chat}/send"[^>]*id="composer"`));
  assert.match(b, /<textarea id="f-text" name="text"/);
  assert.match(b, /<input type="radio" name="lang" value="pt"/);
  // owner 2026-12-14: «оставь только PT EN FR» (plus «авто»)
  for (const l of ['auto', 'pt', 'en', 'fr']) assert.match(b, new RegExp(`<input type="radio" name="lang" value="${l}"`));
  for (const l of ['es', 'uk', 'ru', 'de', 'it']) assert.doesNotMatch(b, new RegExp(`<input type="radio" name="lang" value="${l}"`));
  assert.match(b, /name="variant"/);
  assert.match(b, new RegExp(`formaction="/chats/${chat}/draft"`));
  assert.match(b, /name="tone" value="normal"/);
  // voice: multipart form + audio input bound to it by form=, a submit button for the no-JS path
  assert.match(b, new RegExp(`<form method="post" action="/chats/${chat}/voice" enctype="multipart/form-data" id="voice-form"`));
  assert.match(b, /type="file" name="audio"[^>]*form="voice-form"/);
  assert.match(b, /form="voice-form"[^>]*>[\s\S]{0,400}Перекласти аудіо/);
  // read / hide / erase stay POST forms in the menu; erase asks first
  assert.match(b, new RegExp(`action="/chats/${chat}/read"`));
  assert.match(b, new RegExp(`action="/chats/${chat}/hide"[^>]*>[\\s\\S]{0,80}name="hidden" value="1"`));
  assert.match(b, new RegExp(`action="/chats/${chat}/erase" data-confirm=`));
  assert.match(b, /popovertarget="chat-menu"/);
  // no native-looking leftovers: no select, no visible file input, no numbered list look
  assert.doesNotMatch(b, /<select[^>]*name="lang"/);
  assert.match(b, /class="vh" id="f-voice"/);
});

test('analytics period label is a month name', async () => {
  const w = await web();
  const b = (await w.get('/analytics')).body;
  assert.match(b, /<p class="period"><strong>(Січень|Лютий|Березень|Квітень|Травень|Червень|Липень|Серпень|Вересень|Жовтень|Листопад|Грудень) \d{4}<\/strong> · без податків/);
  assert.doesNotMatch(b, /\d{4}-\d{2} · без податків/);
  const y = (await w.get('/analytics?period=year')).body;
  assert.match(y, /class="period"><strong>\S+ \d{4} – \S+ \d{4}<\/strong>/);
  // the legend swatch is drawn by the legend itself, never as a series fill on the caption text
  const css = (await import('node:fs')).readFileSync(new URL('../public/app.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /\.chart \.s1\b/);
  assert.match(css, /\.chart svg \.s1/);
});

test('static css and js are linked by content hash and the service worker cache follows the build', async () => {
  const fs = await import('node:fs');
  const crypto = await import('node:crypto');
  const h = (f: string) => crypto.createHash('sha256').update(fs.readFileSync(new URL(`../public/${f}`, import.meta.url))).digest('hex').slice(0, 10);
  const css = `/static/app.css?v=${h('app.css')}`;
  const js = `/static/app.js?v=${h('app.js')}`;
  const w = await web();
  for (const url of ['/', '/orders', '/receipts/new', '/shopping', '/bakes/merge']) {
    const b = (await w.get(url)).body;
    assert.ok(b.includes(`href="${css}"`), `${url} links the hashed css`);
    assert.ok(b.includes(`src="${js}"`), `${url} links the hashed js`);
    assert.doesNotMatch(b, /href="\/static\/app\.css"/, `${url} has no unversioned css`);
  }
  // the error page too
  assert.ok((await w.get('/orders/999999')).body.includes(css));
  // the hashed URL is served (query ignored by the file server)
  const st = await w.get(css);
  assert.equal(st.status, 200);
  // the worker: no-cache so a deploy is picked up, cache name from the build, versioned shell, no fixed v1 cache
  const sw = await w.get('/sw.js');
  assert.equal(sw.status, 200);
  assert.equal(String(sw.headers['cache-control']), 'no-cache');
  assert.doesNotMatch(sw.body, /__BUILD__|__VERSIONED__|abelinha-v1/);
  assert.match(sw.body, /const BUILD = "[0-9a-f]{10}";/);
  assert.ok(sw.body.includes(JSON.stringify([css, js])), 'the shell precaches the hashed files');
  assert.match(sw.body, /skipWaiting\(\)/);
  assert.match(sw.body, /clients\.claim\(\)/);
  // the worker carries the same build hash the server computed
  const { BUILD } = await import('../src/web/assets.ts');
  assert.ok(sw.body.includes(`"${BUILD}"`));
});

test('slice_routes_gone', async () => {
  const w = await web(); const cake = cakeId(w.db, 'napoleao-classico');
  const a = createOrder(w.db, { cakeId: cake, weightG: 1000, dueDate: '2026-12-19', dueTime: '12:00' }, { now: NOW, today: TODAY }).id;
  const b = createOrder(w.db, { cakeId: cake, weightG: 1000, dueDate: '2026-12-19', dueTime: '12:00' }, { now: NOW, today: TODAY }).id;
  const { mergeOrders } = await import('../src/domain/bakes.ts');
  const { bakeId } = mergeOrders(w.db, [a, b], { now: NOW, today: TODAY });
  assert.equal((await w.get(`/bakes/new?cake=${cake}`)).status, 404);
  for (const u of ['/bakes', `/bakes/${bakeId}/lines`, `/bakes/${bakeId}/lines/${a}/slices`, `/bakes/${bakeId}/requests/accept-all`, `/bakes/${bakeId}/requests/1/accept`, `/bakes/${bakeId}/announce`, `/bakes/${bakeId}/announce/send`]) {
    assert.equal((await w.post(u, { cakeId: cake, weight: '2,4', slices: '2', clientName: 'X', chatId: '1', lang: 'pt' })).status, 404, u);
  }
  assert.equal(bakeLines(w.db, bakeId).length, 2, 'nothing was added');
  for (const u of ['/orders', '/orders/new']) {
    const r = await w.get(u);
    assert.doesNotMatch(r.body, /\/bakes\/new|Шматочками|шматоч/, u);
  }
});

test('settings_models_editable', async () => {
  const w = await web();
  const page = await w.get('/more/settings');
  assert.match(page.body, /Модель швидка/); assert.match(page.body, /value="gpt-6-luna"/);
  assert.match(page.body, /Модель розумна/); assert.match(page.body, /value="gpt-6.2-sol"/);
  assert.match(page.body, /Курс USD→EUR/);
  const { getSettings } = await import('../src/domain/settings.ts');
  const ok = await w.post('/more/settings', { modelFast: 'gpt-5.4-nano', modelSmart: 'gpt-6.1-terra', usdToEur: '0,95' });
  assert.equal(ok.status, 303);
  assert.deepEqual([getSettings(w.db).modelFast, getSettings(w.db).modelSmart, getSettings(w.db).usdToEur], ['gpt-5.4-nano', 'gpt-6.1-terra', 0.95]);
  for (const bad of [{ modelFast: '' }, { modelSmart: 'gpt 6' }, { usdToEur: '0' }, { modelFast: 'x'.repeat(61) }] as Record<string, string>[]) {
    const r = await w.post('/more/settings', bad);
    assert.equal(r.status, 400, JSON.stringify(bad)); assert.match(r.body, /<title>Помилка/);
  }
  assert.deepEqual([getSettings(w.db).modelFast, getSettings(w.db).modelSmart, getSettings(w.db).usdToEur], ['gpt-5.4-nano', 'gpt-6.1-terra', 0.95], 'nothing saved on error');
});

// ---------- Product photos over HTTP (A29–A32, A34, A35, A50)
async function photoKit() {
  const { createProduct, getProduct } = await import('../src/domain/catalog.ts');
  const w = await web();
  const id = createProduct(w.db, { name: 'Масло', base_unit: 'g', pack_qty: 250, store: 'Lidl', price_cents: 249, price_date: '2026-12-01' }, NOW);
  w.db.prepare("INSERT INTO product_names(product_id, store, pt_name, last_seen) VALUES (?, 'Lidl', 'MANTEIGA S/SAL 250G', '2026-12-01')").run(id);
  const upload = async (bytes: Buffer, filename = 'p.png', cookie = w.cookie) => {
    const b = '----abw' + Math.random().toString(16).slice(2);
    const payload = Buffer.concat([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="photo"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`), bytes, Buffer.from(`\r\n--${b}--\r\n`)]);
    const r = await w.app.inject({ method: 'POST', url: `/prices/${id}/photo/upload`, headers: { cookie, origin: ORIGIN, 'content-type': `multipart/form-data; boundary=${b}` }, payload });
    return { status: r.statusCode, body: r.body, location: String(r.headers.location ?? '') };
  };
  return { w, id, p: () => getProduct(w.db, id)!, upload };
}
const PNG1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

test('find_photo_button', async () => {
  const { w, id, p } = await photoKit();
  const page = await w.get(`/prices/${id}`);
  assert.match(page.body, new RegExp(`action="/prices/${id}/photo/find"`));
  assert.match(page.body, /Знайти фото/);
  w.db.prepare('UPDATE products SET photo_off = 1 WHERE id = ?').run(id);
  const r = await w.post(`/prices/${id}/photo/find`, {});
  assert.equal(r.status, 303); assert.match(r.location, /t=photo_found/);
  assert.deepEqual([p().photo_off, p().photo_source, p().lidl_title], [0, 'lidl', 'NOVA AÇORES Manteiga']);
  assert.equal(w.lidlLog.urls[0], 'https://www.lidl.pt/q/search?q=manteiga%20sem%20sal');
  const after = await w.get(`/prices/${id}`);
  assert.match(after.body, new RegExp(`<img class="thumb prod lg" src="${p().photo_url}"`));
  assert.match(after.body, /lidl\.pt: <a href="https:\/\/www\.lidl\.pt\/p\/nova-acores-manteiga\/p11511975" target="_blank" rel="noopener noreferrer" lang="pt">NOVA AÇORES Manteiga<\/a>/);
  const img = await w.get(p().photo_url!);
  assert.equal(img.status, 200, 'the stored photo is served from /media');
  // a product that lidl.pt does not have: the answer says so and nothing is shown
  const { createProduct } = await import('../src/domain/catalog.ts');
  const other = createProduct(w.db, { name: 'Fermento', base_unit: 'g', pack_qty: 11, store: 'Continente', price_cents: 50 }, NOW);
  const none = await w.post(`/prices/${other}/photo/find`, {});
  assert.match(none.location, /t=photo_none/);
  assert.match((await w.get(none.location.split('#')[0])).body, /На lidl\.pt такого товару не знайшлося/);
});

test('choose_candidate_only_from_list', async () => {
  const { w, id, p } = await photoKit();
  await w.post(`/prices/${id}/photo/find`, {});
  const page = await w.get(`/prices/${id}`);
  assert.match(page.body, /Це не той товар — інші результати \(5\)/);
  const radios = [...page.body.matchAll(/<input type="radio" name="url" value="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(radios.length, 5);
  assert.ok(radios.length <= 6);
  const before = p();
  const evil = await w.post(`/prices/${id}/photo/choose`, { url: 'https://www.lidl.pt/p/other/p999' });
  assert.equal(evil.status, 400); assert.match(evil.body, /Цього товару немає в списку/);
  const after = p();
  assert.deepEqual([after.photo_url, after.lidl_url, after.lidl_title], [before.photo_url, before.lidl_url, before.lidl_title], 'nothing changes');
  const r = await w.post(`/prices/${id}/photo/choose`, { url: 'https://www.lidl.pt/p/mimosa-manteiga-magra/p11511439' });
  if (r.status !== 303) { const x = radios.find((u) => /mimosa/.test(u))!; assert.fail(`choose failed: ${r.status} (${x})`); }
  assert.equal(p().lidl_title, 'MIMOSA Manteiga Magra');
  assert.notEqual(p().photo_url, before.photo_url);
  assert.match(p().photo_url!, /^\/media\/products\//);
  const gone = await w.post('/prices/999999/photo/choose', { url: radios[0] });
  assert.equal(gone.status, 404);
});

test('own_photo_wins_and_upload_limits', async () => {
  const { w, id, p, upload } = await photoKit();
  const MB8 = 8 * 1024 * 1024;
  const big = Buffer.concat([PNG1, Buffer.alloc(MB8 + 1 - PNG1.length)]);
  const r413 = await upload(big);
  assert.equal(r413.status, 413); assert.match(r413.body, /Фото завелике — до 8 МБ/); assert.match(r413.body, /id="e-photo"/);
  assert.equal(p().photo_url, null, 'nothing changed');
  const r415 = await upload(Buffer.from('%PDF-1.7 not an image'), 'x.pdf');
  assert.equal(r415.status, 415); assert.match(r415.body, /Підходять фото JPG, PNG або WebP/);
  assert.equal(p().photo_url, null);
  const exact = Buffer.concat([PNG1, Buffer.alloc(MB8 - PNG1.length)]);
  const ok = await upload(exact);
  assert.equal(ok.status, 303, 'exactly 8 MB is accepted');
  const own = p().photo_url;
  assert.equal(p().photo_source, 'own');
  // «Знайти фото» and a candidate choice update only the Lidl match
  const f = await w.post(`/prices/${id}/photo/find`, {});
  assert.match(f.location, /t=photo_kept/);
  assert.deepEqual([p().photo_url, p().photo_source, p().lidl_title], [own, 'own', 'NOVA AÇORES Manteiga']);
  await w.post(`/prices/${id}/photo/choose`, { url: 'https://www.lidl.pt/p/mimosa-manteiga-magra/p11511439' });
  assert.deepEqual([p().photo_url, p().lidl_title], [own, 'MIMOSA Manteiga Magra']);
  // the worker never replaces it either
  const { photoPass } = await import('../src/domain/productPhotos.ts');
  const { LidlSite } = await import('../src/integrations/lidlSite.ts');
  const { fixtureFetch } = await import('../src/integrations/lidlFixtures.ts');
  await photoPass({ db: w.db, lidl: new LidlSite(w.db, fixtureFetch(), { now: () => NOW, sleep: async () => {} }), mediaDir: w.mediaDir, now: () => NOW + 30 * 86400_000 });
  assert.equal(p().photo_url, own);
  // «Без фото» removes it
  const n = await w.post(`/prices/${id}/photo/none`, {});
  assert.equal(n.status, 303);
  assert.deepEqual([p().photo_url, p().photo_off], [null, 1]);
});

test('lidl_site_down_is_said_where_a_photo_is_asked_for', async () => {
  const w = await web({ lidlFetch: (async () => new Response('busy', { status: 503 })) as typeof fetch });
  const { createProduct } = await import('../src/domain/catalog.ts');
  const id = createProduct(w.db, { name: 'Manteiga', base_unit: 'g', pack_qty: 250, store: 'Lidl', price_cents: 249 }, NOW);
  const r = await w.post(`/prices/${id}/photo/find`, {});
  assert.match(r.location, /t=photo_error/);
  assert.match((await w.get(r.location)).body, /lidl\.pt не відповідає — спробуйте пізніше/);
  // Підключення has no card for it: there is nothing to connect or press there (owner 2026-12-16)
  assert.doesNotMatch((await w.get('/more/connections')).body, /lidl\.pt/);
  assert.equal((await w.get('/prices')).status, 200);
  assert.equal((await w.get(`/prices/${id}`)).status, 200);
});

test('decor_name_lives_in_the_notes', async () => {
  const { withDecorNote, valsFromInput, inputFromBody } = await import('../src/web/views/orders.ts');
  assert.equal(withDecorNote('', 'квіти, напис'), 'Декор: квіти, напис');
  assert.equal(withDecorNote('без горіхів', 'квіти'), 'без горіхів\nДекор: квіти');
  assert.equal(withDecorNote('Квіти зверху', 'квіти'), 'Квіти зверху', 'not said twice');
  for (const x of ['', undefined, 'Декор', 'decor']) assert.equal(withDecorNote('а', x), 'а');
  // an older order, or the AI's finding: shown in the notes; once saved the old field is empty
  assert.equal(valsFromInput({ decorLabel: 'квіти', notes: 'x' }).notes, 'x\nДекор: квіти');
  assert.equal(inputFromBody({ decor: '5', notes: 'Декор: квіти' }).decorLabel, '');
});

test('saving_returns_to_local_pages_only', async () => {
  const w = await web();
  const { createProduct } = await import('../src/domain/catalog.ts');
  const id = createProduct(w.db, { name: 'Açúcar', base_unit: 'g', pack_qty: 1000, store: 'Lidl', price_cents: 99 }, NOW);
  const save = async (back?: string) => (await w.post(`/prices/${id}`, { name: 'Açúcar', unit: 'g', pack: '1000', price: '0,99', store: 'Lidl', ...(back === undefined ? {} : { back }) })).location;
  assert.equal(await save(), '/prices?t=saved');
  assert.equal(await save('/shopping?period=week'), '/shopping?period=week&t=saved');
  assert.equal(await save('/receipts/3'), '/receipts/3?t=saved');
  for (const bad of ['https://evil.example/', '//evil.example', '/\\evil.example', '/login', '', '/x y']) assert.equal(await save(bad), '/prices?t=saved', bad);
});

test('no_hotlinked_product_photos', async () => {
  const { w, id } = await photoKit();
  w.db.prepare("UPDATE products SET photo_url = 'https://img.lidlplus.example/m.png' WHERE id = ?").run(id);
  for (const url of ['/prices', `/prices/${id}`]) {
    const b = (await w.get(url)).body;
    assert.doesNotMatch(b, /img\.lidlplus\.example/, url);
    assert.doesNotMatch(b, /<img[^>]+src="https?:/, `${url}: no outside image`);
  }
  w.db.prepare("UPDATE products SET photo_url = '/media/products/1-abc.png' WHERE id = ?").run(id);
  assert.match((await w.get('/prices')).body, /<img class="thumb prod md" src="\/media\/products\/1-abc\.png\?small"/);
});

test('photo_routes_guarded', async () => {
  const { w, id, p, upload } = await photoKit();
  for (const a of ['find', 'choose', 'none', 'upload']) {
    const anon = await w.post(`/prices/${id}/photo/${a}`, {}, { cookie: '' });
    assert.ok([401, 303].includes(anon.status), `${a} without a session: ${anon.status}`);
    if (anon.status === 303) assert.match(anon.location, /\/login/);
    const cross = await w.post(`/prices/${id}/photo/${a}`, {}, { origin: 'https://evil.example' });
    assert.equal(cross.status, 403, `${a} cross-origin`);
    const missing = await w.post(`/prices/999999/photo/${a}`, { url: 'x' });
    assert.equal(missing.status, 404, `${a} unknown product`);
    assert.ok([404, 405].includes((await w.get(`/prices/${id}/photo/${a}`)).status), `${a}: no GET route`);
  }
  assert.equal((await upload(PNG1, 'p.png', '')).status === 303 ? 'changed' : 'refused', 'refused');
  assert.deepEqual([p().photo_url, p().photo_off, p().lidl_url], [null, 0, null], 'nothing changed');
  assert.equal(w.lidlLog.urls.length, 0, 'no lidl.pt request was made');
});

// ---------- Review round 1 (F1, F2) and HEIC uploads (spec §4)
const HEIC_FIXTURE = () => readFileSync(new URL('./fixtures/heic/small.heic', import.meta.url));
async function rawPost(w: Awaited<ReturnType<typeof web>>, url: string, contentType: string, payload: Buffer | string) {
  const r = await w.app.inject({ method: 'POST', url, headers: { cookie: w.cookie, origin: ORIGIN, 'content-type': contentType }, payload });
  return { status: r.statusCode, body: r.body, location: String(r.headers.location ?? '') };
}
const multipart = (name: string, filename: string, bytes: Buffer) => {
  const b = '----abwF' + Math.random().toString(16).slice(2);
  return { type: `multipart/form-data; boundary=${b}`, body: Buffer.concat([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${name}"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`), bytes, Buffer.from(`\r\n--${b}--\r\n`)]) };
};

test('malformed_multipart_is_a_field_error', async () => {
  const { w, id, p } = await photoKit();
  const cases: [string, string, string | Buffer][] = [
    ['no boundary', 'multipart/form-data', 'garbage'],
    ['garbage body', 'multipart/form-data; boundary=XYZ', Buffer.from('this is not multipart at all \u0000\u0001\u0002')],
    ['cut off', 'multipart/form-data; boundary=XYZ', '--XYZ\r\nContent-Disposition: form-data; name="photo"; filename="a.png"\r\n\r\n\u0089PNG'],
  ];
  for (const [label, type, body] of cases) {
    const r = await rawPost(w, `/prices/${id}/photo/upload`, type, body);
    assert.ok(r.status < 500, `${label}: ${r.status}`);
    if (r.status !== 303) { assert.equal(r.status, 400, label); assert.match(r.body, /id="e-photo"/, `${label}: a field error on the photo`); }
  }
  const r = await rawPost(w, '/receipts', 'multipart/form-data; boundary=XYZ', Buffer.from('nonsense'));
  assert.equal(r.status, 400); assert.match(r.body, /id="e-file"/);
  assert.equal((await rawPost(w, '/receipts', 'multipart/form-data', 'x')).status, 400);
  assert.equal(p().photo_url, null, 'nothing was saved');
});

test('malformed_lidl_tile_no_500', async () => {
  const enc = (v: unknown) => `<div data-grid-data="${JSON.stringify(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></div>`;
  const page = '<section id="search-results">' + [null, { fullTitle: 123, canonicalUrl: '/p/x/p1', image: 'https://www.lidl.pt/assets/b.png' },
    { fullTitle: 'NOVA AÇORES Manteiga', canonicalUrl: '/p/nova-acores-manteiga/p11511975', image: 'https://www.lidl.pt/assets/a.png', price: { packaging: { text: 9 } } }].map(enc).join('') + '</section>';
  const { TINY_PNG } = await import('../src/integrations/lidlFixtures.ts');
  const w = await web({ lidlFetch: (async (u: string) => new URL(String(u)).pathname.startsWith('/assets/') ? new Response(new Uint8Array(TINY_PNG), { status: 200 }) : new Response(page, { status: 200 })) as typeof fetch });
  const id = createProduct(w.db, { name: 'Manteiga', base_unit: 'g', pack_qty: 250, store: 'Lidl', price_cents: 249 }, NOW);
  const r = await w.post(`/prices/${id}/photo/find`, {});
  assert.equal(r.status, 303); assert.match(r.location, /t=photo_found/);
  const { getProduct } = await import('../src/domain/catalog.ts');
  assert.equal(getProduct(w.db, id)!.lidl_title, 'NOVA AÇORES Manteiga');
});

test('heic_uploads_become_jpeg', async () => {
  const { w, id, p } = await photoKit();
  // product photo
  const m = multipart('photo', 'IMG_0001.HEIC', HEIC_FIXTURE());
  const r = await rawPost(w, `/prices/${id}/photo/upload`, m.type, m.body);
  assert.equal(r.status, 303);
  assert.match(p().photo_url!, /^\/media\/products\/.+\.jpg$/);
  const stored = readFileSync(`${w.mediaDir}/products/${p().photo_url!.split('/').pop()}`);
  assert.deepEqual([...stored.subarray(0, 3)], [0xff, 0xd8, 0xff], 'stored as JPEG');
  assert.equal(p().photo_source, 'own');
  // a broken HEIC: a field error, nothing changed
  const before = p().photo_url;
  const bad = multipart('photo', 'broken.heic', HEIC_FIXTURE().subarray(0, 300));
  const rb = await rawPost(w, `/prices/${id}/photo/upload`, bad.type, bad.body);
  assert.equal(rb.status, 400); assert.match(rb.body, /Не вдалося відкрити фото HEIC/); assert.match(rb.body, /id="e-photo"/);
  assert.equal(p().photo_url, before);
  // receipt: stored as .jpg and sent to the AI as image/jpeg
  const seen: string[] = [];
  const orig = w.ai.receipt.bind(w.ai);
  w.ai.receipt = async (f, mime, products) => { seen.push(`${mime}:${f.subarray(0, 3).toString('hex')}`); return orig(f, mime, products); };
  const rm = multipart('file', 'IMG_0002.HEIC', HEIC_FIXTURE());
  const rr = await rawPost(w, '/receipts', rm.type, rm.body);
  assert.equal(rr.status, 303);
  assert.deepEqual(seen, ['image/jpeg:ffd8ff']);
  const row = w.db.prepare('SELECT file_path FROM receipts ORDER BY id DESC LIMIT 1').get() as { file_path: string };
  assert.match(row.file_path, /\.jpg$/);
  assert.deepEqual([...readFileSync(`${w.mediaDir}/${row.file_path}`).subarray(0, 3)], [0xff, 0xd8, 0xff]);
  const rbad = multipart('file', 'broken.heic', HEIC_FIXTURE().subarray(0, 300));
  const rbr = await rawPost(w, '/receipts', rbad.type, rbad.body);
  assert.equal(rbr.status, 400); assert.match(rbr.body, /Не вдалося відкрити фото HEIC/);
  assert.equal(seen.length, 1, 'a broken HEIC never reaches the AI');
});

test('voice_upload_malformed_multipart_is_400', async () => {
  const w = await web();
  const chat = talk(w.db, 'whatsapp', [['in', 'Olá']]);
  let calls = 0;
  const orig = w.ai.transcribe.bind(w.ai);
  w.ai.transcribe = async (...a: Parameters<typeof orig>) => { calls++; return orig(...a); };
  const msgs = () => (w.db.prepare('SELECT COUNT(*) n FROM messages WHERE chat_id = ?').get(chat) as { n: number }).n;
  const before = msgs();
  for (const [label, type, body] of [
    ['no boundary', 'multipart/form-data', 'garbage'],
    ['garbage body', 'multipart/form-data; boundary=XYZ', 'this is not multipart \u0000\u0001'],
    ['cut off', 'multipart/form-data; boundary=XYZ', '--XYZ\r\nContent-Disposition: form-data; name="audio"; filename="v.webm"\r\n\r\n\u001aE'],
  ] as const) {
    const r = await rawPost(w, `/chats/${chat}/voice`, type, body);
    assert.equal(r.status, 400, label);
    assert.match(r.body, /Не вдалося прочитати аудіо/, label);
  }
  assert.equal(calls, 0, 'nothing reaches speech-to-text');
  assert.equal(msgs(), before, 'nothing is saved');
});

test('receipt_upload_malformed_multipart_is_400', async () => {
  const w = await web(); const drafts = () => (w.db.prepare('SELECT COUNT(*) n FROM receipts').get() as { n: number }).n;
  const before = drafts(); const calls = w.ai.calls.length;
  for (const [label, type, body] of [
    ['no boundary', 'multipart/form-data', 'garbage'],
    ['garbage body', 'multipart/form-data; boundary=XYZ', '[{"title": "not multipart"}]'],
    ['cut off', 'multipart/form-data; boundary=XYZ', '--XYZ\r\nContent-Disposition: form-data; name="file"; filename="r.pdf"\r\n\r\n%PDF-1'],
  ] as const) {
    const r = await rawPost(w, '/receipts', type, body);
    assert.equal(r.status, 400, label); assert.match(r.body, /Не вдалося прочитати файл/, label); assert.match(r.body, /id="e-file"/, `${label}: a field error on the file`);
  }
  assert.equal(drafts(), before, 'nothing is saved'); assert.equal(w.ai.calls.length, calls, 'nothing reaches the AI');
});

test('chatgpt_import_is_gone', async () => {
  const w = await web(); withNapoleonRecipe(w.db);
  for (const u of ['/more', '/recipes', '/recipes?archived=1', '/more/settings']) { const h = (await w.get(u)).body; assert.doesNotMatch(h, /ChatGPT|more\/import|conversations\.json|[Іі]мпорт/, u); }
  const r = await w.get('/more/import'); assert.equal(r.status, 404); assert.match(r.body, /<main/, 'the usual page, not a bare error'); assert.equal(r.body.replace(/more\/import/g, ''), (await w.get('/more/nothing')).body.replace(/more\/nothing/g, ''));
  assert.equal((await w.post('/more/import', {})).status, 404);
  const head = /<header class="topbar">[\s\S]*?<\/header>/.exec((await w.get('/recipes')).body)![0]; assert.match(head, /<h1>Рецепти<\/h1><\/div><\/header>$/, 'no empty place where the button was');
  // what it cost in earlier months and this one is still counted
  recordUsage(w.db, { task: 'import', model: 'gpt-6.2-sol', inputTokens: 1, outputTokens: 1, costMicroEur: 2_000_000, oneOff: true }, NOW);
  assert.match((await w.get('/more')).body, /2,00\s€/); assert.match((await w.get('/more/settings')).body, /разові задачі 2,00\s€/);
});

const TOK = (n: number) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
const orderForm = (cake: number, extra: Record<string, string> = {}) => ({ cakeId: String(cake), weight: '1,5', dueDate: '2026-12-19', dueTime: '15:00', clientName: 'Rita', packaging: '', decor: '', decorLabel: '', notes: '', op: 'save', ...extra });
const orderCount = (w: { db: any }) => (w.db.prepare('SELECT COUNT(*) AS n FROM orders').get() as { n: number }).n;
const savedId = (location: string) => Number(/\/orders\/(\d+)/.exec(location)![1]);

test('form_weight_boundary', async () => {
  const w = await web(); const { cake } = withNapoleonRecipe(w.db);
  const bad = await w.post('/orders', { ...orderForm(cake, { weight: '0,199' }), form_token: TOK(1) });
  assert.equal(bad.status, 400);
  assert.match(bad.body, /id="e-weight"[^>]*>Вага від 200 г/);
  assert.match(bad.body, /name="weight" type="text" value="0,199"/, 'input kept');
  assert.equal(orderCount(w), 0);
  const ok = await w.post('/orders', { ...orderForm(cake, { weight: '0,2' }), form_token: TOK(2) });
  assert.equal(ok.status, 303);
  assert.equal(getOrder(w.db, savedId(ok.location))!.weight_g, 200);
  const big = await w.post('/orders', { ...orderForm(cake, { weight: '120' }), form_token: TOK(3) });
  assert.equal(big.status, 303);
  assert.equal(getOrder(w.db, savedId(big.location))!.weight_g, 120000);
});

test('packaging_input_via_form', async () => {
  const w = await web(); const { cake } = withNapoleonRecipe(w.db);
  const r = await w.post('/orders', { ...orderForm(cake, { packaging: '4,50' }), form_token: TOK(1) });
  assert.equal(r.status, 303);
  const o = getOrder(w.db, savedId(r.location))!;
  assert.deepEqual([o.packaging_label, o.packaging_cents, o.packaging_cost_cents], ['Упаковка', 450, 450]);
  for (const [i, v] of [['', 2], ['0', 3]] as const) {
    const n = getOrder(w.db, savedId((await w.post('/orders', { ...orderForm(cake, { packaging: i }), form_token: TOK(v) })).location))!;
    assert.deepEqual([n.packaging_label, n.packaging_cents, n.packaging_cost_cents], ['', 0, 0], `packaging «${i}»`);
  }
  const before = orderCount(w);
  for (const [v, t] of [['abc', 4], ['-1', 5], ['1000,01', 6]] as const) {
    const b = await w.post('/orders', { ...orderForm(cake, { packaging: v }), form_token: TOK(t) });
    assert.equal(b.status, 400, v);
    assert.match(b.body, /id="e-packaging"/, `${v}: error beside the packaging field`);
  }
  assert.equal(orderCount(w), before);
  const max = await w.post('/orders', { ...orderForm(cake, { packaging: '1000' }), form_token: TOK(7) });
  assert.equal(getOrder(w.db, savedId(max.location))!.packaging_cents, 100000);
  // the quote shows the same amount in the client price and in the cost
  const q = await w.post('/orders/quote', orderForm(cake, { packaging: '4,50' }));
  const [price, cost] = q.body.split('Собівартість</h2>');
  assert.match(price, /Упаковка[^€]{0,160}4,50/, 'packaging line in the client price');
  assert.match(cost, /Упаковка[^€]{0,160}4,50/, 'packaging line in the cost');
});

test('new_order_form_fields', async () => {
  const w = await web(); const { cake } = withNapoleonRecipe(w.db);
  const o = createOrder(w.db, { cakeId: cake, weightG: 1500, dueDate: '2026-12-19', dueTime: '15:00' }, { now: NOW, today: TODAY }).id;
  const chat = talk(w.db, 'whatsapp', AGREE); const pid = await runChat(w.db, w.ai, chat, { now: NOW });
  for (const u of ['/orders/new', `/orders/new?cake=${cake}`, `/orders/${o}/edit`, `/proposals/${pid}`]) {
    const r = await w.get(u);
    assert.equal(r.status, 200, u);
    assert.ok(!r.body.replace(/<noscript>[\s\S]*?<\/noscript>/g, '').includes('Порахувати'), `${u}: no Порахувати with JS`);
    assert.match(r.body, /<noscript><button[^>]*name="op" value="preview"[^>]*>Порахувати<\/button><\/noscript>/, `${u}: Порахувати only without JS`);
    assert.ok(!/name="oven"|Духовка, хв/.test(r.body), `${u}: no oven field`);
    assert.ok(!/name="recipient"|Хто забере/.test(r.body), `${u}: no recipient field`);
    assert.ok(!/name="pack"/.test(r.body), `${u}: no packaging presets`);
    assert.match(r.body, /name="packaging"/, u);
    assert.match(r.body, /data-quote-url="\/orders\/(quote|\d+\/quote)"/, u);
    assert.ok(!r.body.includes('Електрика духовки'), `${u}: no oven electricity in cost`);
    assert.ok(!/<span[^>]*>Духовка</.test(r.body), `${u}: no oven line in price`);
  }
  assert.match((await w.get(`/orders/new?cake=${cake}`)).body, /Собівартість/, 'price block rendered without JS');
  // the presets stay stored in Settings; the surcharge multiplier is gone from Settings
  const set = await w.get('/more/settings');
  assert.match(set.body, /name="pack_label_0"/);
  assert.ok(!set.body.includes('ovenClientMultiplier'));
  assert.ok(!/tariffEurPerKwh|ovenPreheatKwh|Духовка/.test(set.body), 'no oven section in Settings');
});

test('edit_keeps_stored_extras', async () => {
  const w = await web(); const { cake } = withNapoleonRecipe(w.db);
  const id = createOrder(w.db, { cakeId: cake, weightG: 1500, dueDate: '2026-12-19', dueTime: '15:00', clientName: 'Rita', recipient: 'Marta', packagingLabel: 'Коробка', packagingCents: 400, packagingCostCents: 140 }, { now: NOW, today: TODAY }).id;
  const page = await w.get(`/orders/${id}/edit`);
  assert.match(page.body, /name="packaging" type="text" value="4"/);
  const r = await w.post(`/orders/${id}`, { ...orderForm(cake, { packaging: '4', notes: 'змінено' }), version: String(getOrder(w.db, id)!.version) });
  assert.equal(r.status, 303, r.body.slice(0, 300));
  const o = getOrder(w.db, id)!;
  assert.deepEqual([o.notes, o.recipient, o.packaging_label, o.packaging_cents, o.packaging_cost_cents], ['змінено', 'Marta', 'Коробка', 400, 140]);
  assert.match((await w.get(`/orders/${id}`)).body, /забере: Marta/);
  // a changed packaging price is passed through at cost
  await w.post(`/orders/${id}`, { ...orderForm(cake, { packaging: '5' }), version: String(o.version) });
  const o2 = getOrder(w.db, id)!;
  assert.deepEqual([o2.packaging_label, o2.packaging_cents, o2.packaging_cost_cents, o2.recipient], ['Упаковка', 500, 500, 'Marta']);
});

test('quote_endpoint', async () => {
  const w = await web(); const { cake } = withNapoleonRecipe(w.db);
  const r = await w.post('/orders/quote', orderForm(cake, { weight: '2' }));
  assert.equal(r.status, 200);
  assert.match(r.body, /Ціна для клієнта/); assert.match(r.body, /70,00/); assert.ok(!r.body.includes('<html'), 'a fragment, not a page');
  const r2 = await w.post('/orders/quote', orderForm(cake, { weight: '3' }));
  assert.match(r2.body, /105,00/, 'follows the weight');
  for (const junk of [{ cakeId: 'x', weight: 'abc' }, {}, { cakeId: String(cake), weight: '9'.repeat(400) }, { cakeId: String(cake), packaging: 'abc' }]) {
    const j = await w.post('/orders/quote', junk as Record<string, string>);
    assert.equal(j.status, 200, JSON.stringify(junk).slice(0, 60)); assert.ok(!/NaN|undefined/.test(j.body));
  }
  assert.match((await w.post('/orders/quote', {})).body, /Ціна зʼявиться тут/);
  const cross = await w.post('/orders/quote', orderForm(cake), { origin: 'https://evil.example' });
  assert.equal(cross.status, 403);
  assert.equal(orderCount(w), 0, 'quoting stores nothing');
  // edit quote uses the order's own unit price
  const id = createOrder(w.db, { cakeId: cake, weightG: 1000, dueDate: '2026-12-19', dueTime: '15:00' }, { now: NOW, today: TODAY }).id;
  w.db.prepare('UPDATE orders SET unit_price_cents = 3000 WHERE id = ?').run(id);
  assert.match((await w.post(`/orders/${id}/quote`, orderForm(cake, { weight: '2' }))).body, /60,00/);
  assert.equal((await w.post(`/orders/${id}/quote`, orderForm(cake), { origin: 'https://evil.example' })).status, 403);
});

test('chat_orders_empty_state', async () => {
  const w = await web();
  const chat = talk(w.db, 'whatsapp', AGREE);
  w.db.prepare('UPDATE chats SET prefilter_hit = 1, client_id = NULL, hidden = 0 WHERE id = ?').run(chat);
  const on = await w.get(`/chats/${chat}`);
  assert.equal(on.status, 200);
  assert.match(on.body, /Коли в чаті домовитесь, ШІ сам запропонує замовлення — ви лише підтвердите\./);
  assert.ok(!on.body.includes('ШІ для цього чату вимкнено'));
  w.db.prepare('UPDATE chats SET prefilter_hit = 0, client_id = NULL WHERE id = ?').run(chat);
  const off = await w.get(`/chats/${chat}`);
  assert.match(off.body, /ШІ для цього чату вимкнено — створіть замовлення кнопкою «Замовлення» вгорі\./);
  assert.ok(!off.body.includes('ШІ сам запропонує'));
});

test('no_js_recalculate', async () => {
  const w = await web(); const { cake } = withNapoleonRecipe(w.db);
  const r = await w.post('/orders', { ...orderForm(cake, { weight: '2', packaging: '3' }), op: 'preview', form_token: TOK(9) });
  assert.equal(r.status, 200);
  assert.match(r.body, /73,00/); assert.match(r.body, /name="form_token" value="00000009-/, 'same form token kept');
  assert.equal(orderCount(w), 0, 'recalculating stores nothing');
  const big = await w.post('/orders', { ...orderForm(cake, { weight: '1000,001' }), form_token: TOK(10) });
  assert.equal(big.status, 400); assert.match(big.body, /Завелика вага/);
});

test('no_slice_copy_in_pages', async () => {
  const w = await web(); const { cake } = withNapoleonRecipe(w.db);
  const { mergeOrders } = await import('../src/domain/bakes.ts');
  const mk = (g: number) => createOrder(w.db, { cakeId: cake, weightG: g, dueDate: '2026-12-19', dueTime: '15:00', clientName: 'Ana' }, { now: NOW, today: TODAY }).id;
  const small = mk(500); mk(2000);
  const { bakeId } = mergeOrders(w.db, [mk(1000), mk(300)], { now: NOW, today: TODAY });
  const chat = talk(w.db, 'whatsapp', [['in', 'Olá! Queria um napoleão de 0,5 kg para 2026-12-19 às 15:00'], ['out', 'Combinado!']]);
  const pid = await runChat(w.db, w.ai, chat, { now: NOW });
  const urls = ['/', '/orders', '/orders?status=all', '/orders/new', `/orders/${small}`, `/bakes/${bakeId}`, '/bakes/merge', `/proposals/${pid}`, `/chats/${chat}`,
    '/analytics', '/analytics?tab=cakes', '/analytics?tab=money', '/more/settings', '/notifications'];
  for (const u of urls) {
    const r = await w.get(u);
    assert.equal(r.status, 200, u);
    assert.doesNotMatch(r.body, /шматоч|Шматоч|розпродаж|Оголошення в чат/, u);
  }
});

test('no_slice_copy_in_source', async () => {
  const { readdirSync, statSync } = await import('node:fs');
  const { join } = await import('node:path');
  const files: string[] = [];
  const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.(ts|js|css|html)$/.test(f)) files.push(p); } };
  walk('src'); walk('public');
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    // migrations keep the historical SQL of earlier versions; only the newest one may name the old columns
    const body = f.endsWith('migrations.ts') ? '' : text;
    assert.doesNotMatch(body, /шматоч|Шматоч|розпродаж|\.announce\(|AnnounceOut|announcement|sliceG|slice_g|SliceBake|SliceLine|sliceRequests|kg_price_cents|reserve_slices|sliceContainer|slicePrepay/, f);
  }
});

test('merge_confirm_rechecks', async () => {
  const w = await web(); const cake = cakeId(w.db, 'napoleao-classico');
  const mk = () => createOrder(w.db, { cakeId: cake, weightG: 1000, dueDate: '2026-12-19', dueTime: '12:00' }, { now: NOW, today: TODAY }).id;
  const a = mk(); const b = mk();
  const pre = await w.post('/bakes/merge', { ids: [String(a), String(b)], op: 'preview' });
  assert.equal(pre.status, 200);
  const { cancelOrder } = await import('../src/domain/orders.ts');
  cancelOrder(w.db, b, { kind: 'keep' }, getOrder(w.db, b)!.version, { now: NOW, today: TODAY });
  const bakesBefore = (w.db.prepare('SELECT COUNT(*) n FROM bakes').get() as { n: number }).n;
  const r = await w.post('/bakes/merge', { ids: [String(a), String(b)], op: 'confirm' });
  assert.equal(r.status, 409); assert.match(r.body, /Помилка:/); assert.match(r.body, /не обʼєднуються/);
  assert.equal((w.db.prepare('SELECT COUNT(*) n FROM bakes').get() as { n: number }).n, bakesBefore, 'no bake was created');
  assert.equal(getBake(w.db, getOrder(w.db, a)!.bake_id!)!.mode, 'single');
});

test('merge_hint_setting_page', async () => {
  const w = await web();
  const { getSettings } = await import('../src/domain/settings.ts');
  const page = await w.get('/more/settings');
  assert.match(page.body, /Підказка обʼєднати: замовлення менше ніж, кг/); assert.match(page.body, /name="mergeHintBelowG"[^>]*value="1"|value="1"[^>]*name="mergeHintBelowG"/);
  // an empty field is an error (review F2): only an explicit 0 turns the hint off
  for (const bad of ['-0,001', '1000,001', 'abc', '', '  ']) {
    const r = await w.post('/more/settings', { mergeHintBelowG: bad });
    assert.equal(r.status, 400, bad); assert.match(r.body, /Підказка обʼєднати/);
    assert.equal(getSettings(w.db).mergeHintBelowG, 1000, bad);
  }
  for (const [v, g] of [['0', 0], ['1000', 1_000_000], ['0,75', 750]] as const) {
    const r = await w.post('/more/settings', { mergeHintBelowG: v });
    assert.equal(r.status, 303, v); assert.equal(getSettings(w.db).mergeHintBelowG, g);
  }
  assert.match((await w.get('/more/settings')).body, /value="0,75"/);
});

test('list_marks_mergeable_page', async () => {
  const w = await web(); const cake = cakeId(w.db, 'napoleao-classico');
  const mk = (g: number, d = '2026-12-19') => createOrder(w.db, { cakeId: cake, weightG: g, dueDate: d, dueTime: '12:00', clientName: `C${g}` }, { now: NOW, today: TODAY }).id;
  const small = mk(500); const big = mk(2000); mk(500, '2026-12-21');
  const list = await w.get('/orders');
  assert.equal((list.body.match(/можна обʼєднати/g) ?? []).length, 1);
  assert.match(list.body, new RegExp(`data-merge-with="${big}"`));
  const card = await w.get(`/orders/${small}`);
  assert.match(card.body, new RegExp(`/bakes/merge\\?cake=${cake}&amp;ids=${small}&amp;ids=${big}`));
  const merge = await w.get(`/bakes/merge?cake=${cake}&ids=${small}&ids=${big}`);
  assert.match(merge.body, /Один торт: /); assert.match(merge.body, /2,5\sкг/);
  assert.equal(getBake(w.db, getOrder(w.db, small)!.bake_id!)!.mode, 'single', 'opening the merge screen merges nothing');
});

test('proposal_merge_hint_flow', async () => {
  const w = await web();
  const chat = talk(w.db, 'whatsapp', [['in', 'Olá! Queria um napoleão de 0,5 kg para 2026-12-19 às 15:00'], ['out', 'Combinado!']]);
  const pid = (await runChat(w.db, w.ai, chat, { now: NOW }))!;
  const cake = (JSON.parse((w.db.prepare('SELECT payload FROM proposals WHERE id = ?').get(pid) as { payload: string }).payload) as { cakeId: number }).cakeId;
  const n = createOrder(w.db, { cakeId: cake, weightG: 2000, dueDate: '2026-12-19', dueTime: '12:00', clientName: 'Ana' }, { now: NOW, today: TODAY }).id;
  for (const u of ['/', `/chats/${chat}`]) {
    const r = await w.get(u);
    assert.match(r.body, new RegExp(`href="/proposals/${pid}\\?merge=${n}"[^>]*>Обʼєднати з #${n}<`), u);
    assert.match(r.body, /Створити замовлення/, u);
  }
  const form = await w.get(`/proposals/${pid}?merge=${n}`);
  assert.match(form.body, new RegExp(`name="mergeWith"[^>]*value="${n}"`));
  assert.match(form.body, /обʼєднається лише після вашого підтвердження/);
  const token = /name="form_token" value="([^"]+)"/.exec(form.body)![1];
  const fields = { form_token: token, cakeId: String(cake), weight: '0,5', dueDate: '2026-12-19', dueTime: '15:00', clientName: 'Rita', packaging: '0', decor: '', decorLabel: '', mergeWith: String(n) };
  const r = await w.post(`/proposals/${pid}/confirm`, fields);
  assert.equal(r.status, 303);
  const made = (w.db.prepare('SELECT id FROM orders WHERE proposal_id = ?').get(pid) as { id: number }).id;
  assert.equal(r.location, `/bakes/merge?cake=${cake}&ids=${made}&ids=${n}`);
  const again = await w.post(`/proposals/${pid}/confirm`, fields);
  assert.equal(again.location, r.location, 'the same form twice → one order');
  assert.equal((w.db.prepare('SELECT COUNT(*) n FROM orders').get() as { n: number }).n, 2);
  assert.equal((w.db.prepare("SELECT COUNT(*) n FROM bakes WHERE mode = 'shared'").get() as { n: number }).n, 0, 'nothing merged by itself');
  const m = await w.get(r.location);
  assert.match(m.body, /Один торт: /); assert.match(m.body, /2,5\sкг/);
  // a mergeWith that is not eligible is ignored
  const chat2 = talk(w.db, 'telegram', [['in', 'Olá! Queria um napoleão de 0,5 kg para 2026-12-20 às 15:00'], ['out', 'Combinado!']], { chat: 'z2', title: 'Zé' });
  const pid2 = (await runChat(w.db, w.ai, chat2, { now: NOW }))!;
  const f2 = await w.get(`/proposals/${pid2}`);
  assert.doesNotMatch(f2.body, /name="mergeWith"/, 'no open order on 2026-12-20');
  const t2 = /name="form_token" value="([^"]+)"/.exec(f2.body)![1];
  const r2 = await w.post(`/proposals/${pid2}/confirm`, { ...fields, form_token: t2, dueDate: '2026-12-20', mergeWith: '99999' });
  assert.equal(r2.status, 303); assert.match(r2.location, /^\/orders\/\d+\?t=created/);
});

test('merge_hint_routes_guarded', async () => {
  const w = await web(); const cake = cakeId(w.db, 'napoleao-classico');
  const a = createOrder(w.db, { cakeId: cake, weightG: 500, dueDate: '2026-12-19', dueTime: '12:00' }, { now: NOW, today: TODAY }).id;
  const b = createOrder(w.db, { cakeId: cake, weightG: 2000, dueDate: '2026-12-19', dueTime: '12:00' }, { now: NOW, today: TODAY }).id;
  const anon = await w.app.inject({ method: 'GET', url: `/bakes/merge?ids=${a}&ids=${b}` });
  assert.ok([302, 303].includes(anon.statusCode)); assert.match(String(anon.headers.location), /login/);
  const cross = await w.post('/bakes/merge', { ids: [String(a), String(b)], op: 'confirm' }, { origin: 'https://evil.example' });
  assert.equal(cross.status, 403);
  const noCookie = await w.post('/proposals/1/confirm', { mergeWith: String(b) }, { cookie: '' });
  assert.ok([302, 303, 401].includes(noCookie.status));
  assert.equal((w.db.prepare("SELECT COUNT(*) n FROM bakes WHERE mode = 'shared'").get() as { n: number }).n, 0);
});

test('noscript_preview_weight_error', async () => {
  const w = await web(); const { cake } = withNapoleonRecipe(w.db);
  const base = { form_token: '33333333-3333-4333-8333-333333333333', cakeId: String(cake), dueDate: '2026-12-19', dueTime: '15:00', clientName: 'Rita', packaging: '0', decor: '', decorLabel: '', op: 'preview' };
  for (const [weight, msg] of [['abc', /Перевірте вагу/], ['0,199', /Вага від 200 г/], ['1000,001', /не більше 1000 кг/]] as const) {
    const r = await w.post('/orders', { ...base, weight });
    assert.equal(r.status, 400, weight);
    assert.match(r.body, /<title>Помилка:/, weight);
    assert.match(r.body, msg, weight);
    assert.match(r.body, /id="f-weight"[\s\S]*?class="err"/, `${weight}: the message sits under the weight field`);
    assert.doesNotMatch(r.body, /Ціна для клієнта/, `${weight}: no price for a refused weight`);
    assert.match(r.body, new RegExp(`name="weight"[^>]*value="${weight.replace('.', '\\.')}"|value="${weight}"[^>]*name="weight"`), `${weight}: input kept`);
  }
  const ok = await w.post('/orders', { ...base, weight: '1000' });
  assert.equal(ok.status, 200); assert.doesNotMatch(ok.body, /<title>Помилка:/); assert.match(ok.body, /Що купити/);
  assert.equal((w.db.prepare('SELECT COUNT(*) n FROM orders').get() as { n: number }).n, 0, 'a preview never saves');
  // the same on the edit form
  const id = createOrder(w.db, { cakeId: cake, weightG: 1500, dueDate: '2026-12-19', dueTime: '15:00' }, { now: NOW, today: TODAY }).id;
  const e = await w.post(`/orders/${id}`, { ...base, weight: 'abc', version: String(getOrder(w.db, id)!.version) });
  assert.equal(e.status, 400); assert.match(e.body, /Перевірте вагу/);
  assert.equal(getOrder(w.db, id)!.weight_g, 1500);
});

test('today_orders_are_highlighted_on_home', async () => {
  // owner 2026-12-14 Desktop/1.png: «то что отдается сегодня должно выделяться цветом»
  const w = await web();
  const cake = cakeId(w.db, 'kyivskiy');
  createOrder(w.db, { cakeId: cake, weightG: 1000, dueDate: TODAY, dueTime: '10:00', clientName: 'Сьогодні' }, { now: NOW, today: TODAY });
  createOrder(w.db, { cakeId: cake, weightG: 1000, dueDate: addDays(TODAY, 2), dueTime: '10:00', clientName: 'Потім' }, { now: NOW, today: TODAY });
  const b = (await w.get('/')).body;
  assert.match(b, new RegExp(`<section class="stack day today" id="d-${TODAY}">`));
  assert.match(b, new RegExp(`<section class="stack day" id="d-${addDays(TODAY, 2)}">`));
});

test('prepayment_card_goes_once_the_cake_is_ready', async () => {
  // owner 2026-12-14: «заказ уже отдали, а до сих пор висит сообщение про предоплату»
  const w = await web(); const { cake } = withNapoleonRecipe(w.db);
  const { markPrepaid } = await import('../src/domain/orders.ts');
  const o = createOrder(w.db, { cakeId: cake, weightG: 1000, dueDate: '2026-12-19', dueTime: '12:00', clientName: 'Ana' }, { now: NOW, today: TODAY });
  markPrepaid(w.db, o.id, 1000, getOrder(w.db, o.id)!.version, { now: NOW, today: TODAY } as never);
  const page = async () => (await w.get(`/orders/${o.id}`)).body;
  assert.match(await page(), /Передоплату отримано/);
  for (const [st, want] of [['in_work', /Передоплату отримано/], ['ready', /До оплати при видачі/], ['issued', null]] as const) {
    w.db.prepare('UPDATE orders SET status = ? WHERE id = ?').run(st, o.id);
    const b = await page();
    if (want) assert.match(b, want, st); else { assert.doesNotMatch(b, /Передоплату отримано|До оплати при видачі/, st); }
    if (st !== 'in_work') assert.doesNotMatch(b, /Передоплату отримано/, st);
  }
});

test('issued_order_is_grey_on_home', async () => {
  // owner 2026-12-14: «выданный заказ должен становиться серым»
  const w = await web(); const { cake } = withNapoleonRecipe(w.db);
  const o = createOrder(w.db, { cakeId: cake, weightG: 1000, dueDate: TODAY, dueTime: '12:00', clientName: 'Ana' }, { now: NOW, today: TODAY });
  assert.doesNotMatch((await w.get('/')).body, new RegExp(`class="ocard row gone" href="/orders/${o.id}"`));
  w.db.prepare("UPDATE orders SET status = 'issued' WHERE id = ?").run(o.id);
  assert.match((await w.get('/')).body, new RegExp(`class="ocard row gone" href="/orders/${o.id}"`));
});
