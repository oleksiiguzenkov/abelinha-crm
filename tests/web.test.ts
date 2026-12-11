// Every screen renders for a logged-in owner, and the main flows work through HTTP (forms, redirects, persisted state).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { web } from './webkit.ts';
import { talk, AGREE } from './chatkit.ts';
import { cakeId, withNapoleonRecipe, TODAY, NOW } from './helpers.ts';
import { runChat } from '../src/domain/proposals.ts';
import { createOrder, getOrder } from '../src/domain/orders.ts';
import { createDraft } from '../src/domain/receipts.ts';
import { createProduct } from '../src/domain/catalog.ts';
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
    '/prices', '/prices?store=Lidl', '/prices?stale=1', '/prices/new', '/receipts', '/receipts/new', `/receipts/${rid}`, '/shopping', '/shopping?period=week', '/more/import',
    '/analytics', '/analytics?tab=cakes', '/analytics?tab=clients', '/analytics?tab=load&period=year', '/bakes/merge', '/bakes/new', '/notifications', '/more', '/more/settings', '/more/connections', '/more/devices'];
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
  const form = { form_token: '11111111-1111-4111-8111-111111111111', cakeId: cake, weight: '1,5', dueDate: '2026-12-19', dueTime: '15:00', clientName: 'Rita', pack: 'Коробка', decor: '', decorLabel: '', op: 'save' };
  const pre = await w.post('/orders', { ...form, op: 'preview' });
  assert.equal(pre.status, 200); assert.match(pre.body, /Що купити/); assert.match(pre.body, /Масло 82%/);
  const r = await w.post('/orders', form);
  assert.equal(r.status, 303);
  const id = Number(/\/orders\/(\d+)/.exec(r.location)![1]);
  const o = getOrder(w.db, id)!;
  assert.deepEqual([o.weight_g, o.packaging_label, o.packaging_cents], [1500, 'Коробка', 400]);
  assert.equal((await w.post('/orders', form)).location, r.location.replace('created', 'updated'), 'same form twice → one order');
  const bad = await w.post('/orders', { ...form, form_token: '22222222-2222-4222-8222-222222222222', weight: 'abc' });
  assert.equal(bad.status, 400); assert.match(bad.body, /Помилка: перевірте форму/);
  const close = await w.post(`/orders/${id}/close`, { version: o.version, realWeight: '1,62', method: 'cash' });
  assert.equal(close.status, 303);
  assert.deepEqual([getOrder(w.db, id)!.status, getOrder(w.db, id)!.real_weight_g], ['closed', 1620]);
});

test('merge_and_slice_sale_via_http', async () => {
  const w = await web(); const cake = cakeId(w.db, 'napoleao-classico');
  const mk = (g: number, d: string) => createOrder(w.db, { cakeId: cake, weightG: g, dueDate: d, dueTime: '12:00', clientName: `C${g}` }, { now: NOW, today: TODAY }).id;
  const a = mk(1000, '2026-12-19'); const b = mk(1200, '2026-12-20');
  const other = createOrder(w.db, { cakeId: cakeId(w.db, 'kyivskiy'), weightG: 1000, dueDate: '2026-12-19', dueTime: '12:00' }, { now: NOW, today: TODAY }).id;
  const pre = await w.post('/bakes/merge', { ids: [String(a), String(b)], mode: 'slices', reserve: '2', op: 'preview' });
  assert.equal(pre.status, 200); assert.match(pre.body, /2,6\sкг/); assert.match(pre.body, /найранішої/);
  const refused = await w.post('/bakes/merge', { ids: [String(a), String(other)], mode: 'shared', reserve: '0', op: 'confirm' });
  assert.equal(refused.status, 409); assert.match(refused.body, /одного торта/);
  const ok = await w.post('/bakes/merge', { ids: [String(a), String(b)], mode: 'slices', reserve: '2', op: 'confirm' });
  assert.equal(ok.status, 303);
  const bakeId = Number(/\/bakes\/(\d+)/.exec(ok.location)![1]);
  assert.equal(getBake(w.db, bakeId)!.weight_g, 2600);
  assert.equal((await w.get(`/bakes/${bakeId}`)).status, 200);
  // slice sale
  const s = await w.post('/bakes', { cakeId: cake, weight: '2,4', sliceG: '200', slicePrice: '', dueDate: '2026-12-21', dueTime: '12:00', dueTimeEnd: '18:00' });
  assert.equal(s.status, 303);
  const sale = Number(/\/bakes\/(\d+)/.exec(s.location)![1]);
  assert.equal(getBake(w.db, sale)!.slice_price_cents, 700);
  const add = await w.post(`/bakes/${sale}/lines`, { clientName: 'Rita', slices: '13' });
  assert.equal(add.status, 303); assert.match(add.location, /w=1/);
  const page = await w.get(add.location);
  assert.match(page.body, /13 з 12/); assert.match(page.body, /2,6\sкг/);
  assert.equal(bakeLines(w.db, sale).length, 1);
  const ann = await w.post(`/bakes/${sale}/announce`, {});
  assert.equal(ann.status, 200); assert.match(ann.body, /à fatia/);
  assert.equal((w.db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE kind = 'chat'").get() as { n: number }).n, 0, 'drafting never sends');
  const close = await w.post(`/bakes/${sale}/close`, { realWeight: '2,5', version: getBake(w.db, sale)!.version });
  assert.equal(close.status, 303); assert.equal(getBake(w.db, sale)!.status, 'closed');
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
  const base = { cakeId: cake, weight: '1,5', dueDate: '2026-12-19', dueTime: '15:00', clientName: 'Rita', pack: '', op: 'save' };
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
  assert.equal((b.match(/name="lang"/g) ?? []).length >= 8, true, 'every reply language is a choice');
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
