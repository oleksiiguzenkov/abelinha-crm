// «Знайти фото в інтернеті» (owner 2026-12-16: «ИИ для распознания - да, для поиска - нет»): found pictures replace a poor snapshot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { NOW } from './helpers.ts';
import { web, ORIGIN, type Web } from './webkit.ts';
import { shoot, tag, value, values } from './photoKit.ts';
import { plainJpeg } from './photoFixtures.ts';
import { FAKE_KEY, solidPng } from '../src/integrations/imageSearch.ts';
import type { AiClient, ProductPhotoT } from '../src/ai/client.ts';
import { productQuery } from '../src/domain/photoSearch.ts';
import { createProduct, getProduct, listProducts } from '../src/domain/catalog.ts';
import { saveOwnPhoto } from '../src/domain/productPhotos.ts';
import { retention } from '../src/jobs/maintenance.ts';
import { setLogSink } from '../src/lib/log.ts';

const READ: Partial<ProductPhotoT> = { nameUk: 'Розпушувач Royal', namePt: 'Royal Baking Powder 113 g', unit: 'g', packQty: 113, packPriceEur: 2.34, unitPriceEur: null, store: 'Continente' };
const FORM = { name: 'Розпушувач Royal', unit: 'g', pack: '113', price: '2,34', store: 'Continente' };
const cache = (w: Web) => path.join(w.mediaDir, 'lidl-cache');
const left = (w: Web) => fs.existsSync(cache(w)) ? fs.readdirSync(cache(w)).filter((f) => /^(shot|web|find)-/.test(f)) : [];
const searches = (w: Web) => w.images.urls.filter((u) => new URL(u).pathname === '/search');
const idOf = (loc: string) => Number(/\/prices\/(\d+)/.exec(loc)![1]);
const text = (h: string) => h.slice(Math.max(0, h.indexOf('<main'))).replace(/<(script|style|noscript)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/[\s  ]+/g, ' ');
const cards = (h: string) => [...h.matchAll(/<button[^>]*name="take" value="([^"]+)" class="pcard([^"]*)"/g)].map((m) => ({ key: m[1], cls: m[2].trim() }));
const photo = (w: Web, id: number) => fs.readFileSync(path.join(w.mediaDir, 'products', path.basename(getProduct(w.db, id)!.photo_url!)));
interface Answer { status: number; state: string; html: string; say: string; pick: string; on: string; pics: string }
async function ask(w: Web, what: 'search' | 'take', form: Record<string, string>): Promise<Answer> {
  const r = await w.app.inject({ method: 'POST', url: `/prices/photo/${what}`, headers: { cookie: w.cookie, origin: ORIGIN, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams(form).toString() });
  return { status: r.statusCode, ...(r.body ? JSON.parse(r.body) : {}) };
}
async function royal(o: Parameters<typeof web>[0] = {}) {
  const w = await web({ images: true, ...o }); w.ai.photos.push(READ);
  const { url, file } = await shoot(w, await plainJpeg());
  return { w, url, file, form: { ...FORM, web_pick: file, net: '{}', lidl: '', photo_pick: '' } as Record<string, string> };
}
const listed = (w: Web, over: Record<string, unknown> = {}) => createProduct(w.db, { name: 'Масло', base_unit: 'g', pack_qty: 250, store: 'Lidl', price_cents: 219, price_date: '2026-12-01', ...over } as Parameters<typeof createProduct>[1], NOW);

test('no_ai_beyond_reading', async () => {
  const { w, url, form } = await royal(); const calls = w.ai.calls?.length;
  await w.get(url); await w.get(url); const s = await ask(w, 'search', form); const t = await ask(w, 'take', { ...form, take: cards(s.html)[0].key });
  await w.get(url); await w.post('/prices', { ...form, photo_pick: t.pick });
  assert.equal(w.ai.photoInputs.length, 1, 'one reading'); if (calls !== undefined) assert.equal(w.ai.calls.length, calls, 'no other call');
  assert.equal(listProducts(w.db).length, 1);
});

test('ai_search_is_deleted', () => {
  const skip = path.resolve('tests/photoFind.test.ts');
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
  for (const f of ['src', 'tests', 'e2e', 'public'].flatMap(walk)) if (/\.(ts|js|css)$/.test(f) && path.resolve(f) !== skip) assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /weboffers|WEB_OFFERS|prices\/shot\/(web|same|photo)|Яка упаковка у вас/i, f);
});

test('old_snapshot_still_opens', async () => {
  for (const state of ['running', 'found']) {
    const { w, url, file, form } = await royal(); const notes = path.join(cache(w), file.replace(/\.\w+$/, '.json'));
    fs.writeFileSync(notes, JSON.stringify({ ...JSON.parse(fs.readFileSync(notes, 'utf8')), web: { state, tries: 1, at: NOW, offers: [], pages: [], pics: { 0: null } } }));
    const h = await w.get(url); assert.equal(h.status, 200); assert.deepEqual(values(h.body), Object.values(FORM));
    assert.equal((await ask(w, 'search', form)).state, 'found');
    const r = await w.post('/prices', form); assert.equal(getProduct(w.db, idOf(r.location))!.name, FORM.name); assert.deepEqual(left(w), []);
  }
});

test('button_places', async () => {
  const { w, url, form } = await royal(); const id = listed(w); const BUTTON = /Знайти фото в інтернеті/;
  for (const u of [url, `/prices/${id}`]) { const h = (await w.get(u)).body; assert.match(h, BUTTON, u); assert.match(h, /role="status" data-find-say/); }
  assert.doesNotMatch((await w.get('/prices/new')).body, BUTTON, 'nothing to replace yet');
  assert.equal(w.images.urls.length, 0, 'opening a page searches nothing');
  // no key: no button, no block, and an old page's tap is answered in words
  const off = await royal({ images: false }); const oid = listed(off.w);
  for (const u of [off.url, `/prices/${oid}`]) assert.doesNotMatch((await off.w.get(u)).body, /в інтернеті<|data-find-go|data-find-body/, u);
  const a = await ask(off.w, 'search', off.form); assert.match(a.say, /Пошук фото зараз недоступний/); assert.equal(off.w.images.urls.length, 0);
  // the key goes away while cards are on the page
  const s = await ask(w, 'search', form); const t = await ask(w, 'take', { ...form, take: cards(s.html)[0].key });
  await w.post('/more/connections/photo-search/off', {});
  assert.match((await ask(w, 'search', { ...form, photo_q: 'other' })).say, /недоступний/);
  const r = await w.post('/prices', { ...form, photo_pick: t.pick }); assert.ok(photo(w, idOf(r.location)).length, 'the taken picture is saved');
});

test('cards_up_to_12', async () => {
  for (const [n, want] of [[11, 11], [12, 12], [13, 12]]) {
    const { w, form } = await royal(); w.images.results = w.images.results.slice(0, n);
    const s = await ask(w, 'search', form); assert.equal(cards(s.html).length, want);
    assert.match(s.html, /<span class="pcard-m">Continente<\/span>/); assert.equal((s.html.match(/<img src="\/prices\/photo\/small\//g) ?? []).length, want);
    assert.doesNotMatch(s.html, /img\.example\.pt/, 'no address of another site');
  }
});

test('slow_translation_never_holds_the_search', async () => {
  const { w } = await royal(); const p = getProduct(w.db, listed(w, { name: 'Смородина' }))!; const t = Date.now();
  const ai = (f: () => Promise<{ pt: string }>) => ({ groceryPt: f }) as unknown as AiClient;
  assert.equal(await productQuery(w.db, ai(() => new Promise(() => {})), p, t, 50), 'Смородина supermercado Portugal'); assert.ok(Date.now() - t < 2000);
  assert.equal(await productQuery(w.db, ai(() => Promise.reject(new Error('down'))), p, t), 'Смородина supermercado Portugal');
  assert.equal(await productQuery(w.db, ai(async () => ({ pt: 'groselha' })), p, t), 'groselha supermercado Portugal');
});

test('query_words', async () => {
  const { w, form } = await royal(); const q = () => new URL(searches(w).at(-1)!).searchParams.get('q');
  const s = await ask(w, 'search', form); assert.equal(q(), 'Royal Baking Powder 113 g Portugal'); assert.equal(value('class="card pad stack"' + s.html, 'photo_q'), 'Royal Baking Powder 113 g Portugal');
  await ask(w, 'search', { ...form, photo_q: '  fermento  Royal ' }); assert.equal(q(), 'fermento Royal', 'her words go as they are');
  const id = listed(w); await ask(w, 'search', { product: String(id) }); assert.match(q()!, / supermercado Portugal$/); assert.doesNotMatch(q()!, /\p{Script=Cyrillic}/u, 'searched by the Portuguese shelf word');
  const b = listed(w, { name: 'Вершки' }); w.db.prepare("INSERT INTO product_names(product_id, store, pt_name) VALUES (?, 'Lidl', 'NATAS 35% UHT')").run(b);
  await ask(w, 'search', { product: String(b) }); assert.equal(q(), 'NATAS 35% UHT Portugal');
  const n = searches(w).length; const none = await ask(w, 'search', { ...form, photo_q: '   ' }); assert.match(none.say, /Напишіть, що шукати/); assert.equal(searches(w).length, n);
  await ask(w, 'search', { ...form, photo_q: 'я'.repeat(151) }); assert.equal(q()!.length, 150);
});

test('search_answers', async () => {
  const cases: [Partial<Web['images']>, RegExp][] = [[{ results: [] }, /За цими словами фото не знайшлося/], [{ key: 'changed' }, /Пошук фото зараз недоступний/], [{ mode: 'quota' }, /Безкоштовні пошуки на цей місяць закінчилися/],
    [{ mode: 'busy' }, /Забагато пошуків за годину/], [{ mode: '500' }, /Не вдалося знайти фото/], [{ mode: 'neterr' }, /Не вдалося знайти фото/], [{ mode: 'hang' }, /Не вдалося знайти фото/]];
  for (const [state, says] of cases) {
    const { w, url, form } = await royal({ photoSearch: { limitMs: 60 } }); Object.assign(w.images, state);
    const s = await ask(w, 'search', form); assert.equal(s.status, 200); assert.match(s.say, says); assert.equal(cards(s.html).length, 0);
    assert.match(s.html, /name="photo_q"/, 'the field stays'); assert.match(text((await w.get(url)).body), says, 'also after a reload');
  }
});

test('one_request_per_tap', async () => {
  const { w, url, form } = await royal(); w.images.delayMs = 40;
  const [a, b] = await Promise.all([ask(w, 'search', form), ask(w, 'search', form)]); assert.deepEqual([a.state, b.state], ['found', 'found']); assert.equal(searches(w).length, 1, 'a double tap');
  await w.get(url); assert.equal(cards((await w.get(url)).body).length, 12); await ask(w, 'search', form); assert.equal(searches(w).length, 1, 'a reload and the same words');
  const c = await ask(w, 'search', { ...form, photo_q: 'royal' }); assert.equal(searches(w).length, 2); assert.equal(cards(c.html)[0].key, '2.0');
  // a failed search can be repeated with the same words
  w.images.mode = '500'; await ask(w, 'search', { ...form, photo_q: 'x1' }); w.images.mode = 'ok'; assert.equal((await ask(w, 'search', { ...form, photo_q: 'x1' })).state, 'found'); assert.equal(searches(w).length, 4);
});

test('listed_result_kept_a_day', async () => {
  const o = { images: true, now: NOW }; const w = await web(o); const id = listed(w); const form = { product: String(id) };
  await ask(w, 'search', form); o.now = NOW + 24 * 3600_000 - 1; assert.equal(cards((await w.get(`/prices/${id}`)).body).length, 12); await ask(w, 'search', form); assert.equal(searches(w).length, 1);
  o.now = NOW + 24 * 3600_000; assert.equal(cards((await w.get(`/prices/${id}`)).body).length, 0); await ask(w, 'search', form); assert.equal(searches(w).length, 2);
});

test('only_the_picture_changes', async () => {
  const { w, url, file, form } = await royal(); const s = await ask(w, 'search', form); const [a, b] = cards(s.html);
  const t = await ask(w, 'take', { ...form, take: a.key }); assert.deepEqual([t.state, t.on], ['ok', a.key]);
  assert.match(t.pics, new RegExp(`/prices/web-pick/${file}`)); assert.match(t.pics, new RegExp(`/prices/web-pick/${t.pick}`)); assert.match(t.pics, /Ваше фото[\s\S]*Нове фото[\s\S]*Повернути моє фото/);
  assert.equal((t as unknown as { card?: unknown }).card, undefined, 'no name, size, price or shop in the answer');
  const u = await ask(w, 'take', { ...form, photo_pick: t.pick, take: b.key }); assert.notEqual(u.pick, t.pick); assert.equal(u.on, b.key);
  const back = await ask(w, 'take', { ...form, photo_pick: u.pick, take: 'mine' }); assert.deepEqual([back.pick, back.pics], ['', '']);
  const n = w.shopUrls.length; assert.equal((await ask(w, 'take', { ...form, take: a.key })).pick, t.pick); assert.equal(w.shopUrls.length, n, 'downloaded once');
  assert.deepEqual(values((await w.get(url)).body), Object.values(FORM));
});

test('saves_what_is_shown', async () => {
  const a = await royal(); const s = await ask(a.w, 'search', a.form); const t = await ask(a.w, 'take', { ...a.form, take: cards(s.html)[0].key }); const pic = fs.readFileSync(path.join(cache(a.w), t.pick));
  const id = idOf((await a.w.post('/prices', { ...a.form, photo_pick: t.pick })).location);
  assert.deepEqual(photo(a.w, id), pic); assert.equal(getProduct(a.w.db, id)!.photo_source, 'own'); assert.equal(getProduct(a.w.db, id)!.price_cents, 234);
  const b = await royal(); const s2 = await ask(b.w, 'search', b.form); await ask(b.w, 'take', { ...b.form, take: cards(s2.html)[0].key });
  const hers = fs.readFileSync(path.join(cache(b.w), b.file)); const id2 = idOf((await b.w.post('/prices', { ...b.form, photo_pick: '' })).location); assert.deepEqual(photo(b.w, id2), hers, 'given back');
  // a listed product opened from a snapshot
  const c = await royal(); const lid = listed(c.w); const f = { ...c.form, product: String(lid), photo_was: '' }; const s3 = await ask(c.w, 'search', f); const t3 = await ask(c.w, 'take', { ...f, take: cards(s3.html)[1].key }); const p3 = fs.readFileSync(path.join(cache(c.w), t3.pick));
  await c.w.post(`/prices/${lid}`, { ...f, photo_pick: t3.pick }); assert.deepEqual(photo(c.w, lid), p3); assert.deepEqual(left(c.w), []);
});

test('listed_without_snapshot', async () => {
  const w = await web({ images: true }); const id = listed(w); await saveOwnPhoto({ db: w.db, mediaDir: w.mediaDir }, id, solidPng(400, 400, [9, 9, 9]));
  const was = getProduct(w.db, id)!.photo_url!; const h = (await w.get(`/prices/${id}`)).body; assert.match(h, new RegExp(`name="photo_was" value="${was}"`));
  const form = { name: 'Масло', unit: 'g', pack: '250', price: '2,19', store: 'Lidl', product: String(id), photo_was: was, photo_pick: '' };
  const s = await ask(w, 'search', form); const t = await ask(w, 'take', { ...form, take: cards(s.html)[2].key });
  assert.match(t.pics, /Ваше фото[\s\S]*Зберегти[\s\S]*Повернути моє фото/); assert.equal(getProduct(w.db, id)!.photo_url, was, 'nothing is written by a tap'); const pic = fs.readFileSync(path.join(cache(w), t.pick));
  const r = await w.post(`/prices/${id}`, { ...form, photo_pick: t.pick }); assert.equal(r.status, 303); assert.deepEqual(photo(w, id), pic); assert.deepEqual(left(w), []);
  const now = getProduct(w.db, id)!.photo_url; await w.post(`/prices/${id}`, { ...form, photo_pick: t.pick }); assert.equal(getProduct(w.db, id)!.photo_url, now, 'the same form sent again');
});

test('own_photo_added_meanwhile_stays', async () => {
  for (const shot of [false, true]) {
    const { w, form: f } = await royal(); const id = listed(w); const form: Record<string, string> = shot ? { ...f, product: String(id), photo_was: '' } : { ...FORM, product: String(id), photo_was: '', photo_pick: '' };
    const s = await ask(w, 'search', form); const t = await ask(w, 'take', { ...form, take: cards(s.html)[0].key });
    const mine = solidPng(400, 400, [200, 0, 0]); await saveOwnPhoto({ db: w.db, mediaDir: w.mediaDir }, id, mine); const url = getProduct(w.db, id)!.photo_url;
    await w.post(`/prices/${id}`, { ...form, photo_pick: t.pick }); assert.equal(getProduct(w.db, id)!.photo_url, url);
  }
});

test('card_by_position_only', async () => {
  const { w, form } = await royal(); await ask(w, 'search', form); await ask(w, 'search', { ...form, photo_q: 'again' }); const n = w.shopUrls.length;
  for (const take of ['1.0', '2.12', '2.99', '3.0', '-1', '', 'l0', 'https://shop.example.pt/img/x.png', '2.0/../..', '__proto__']) {
    const a = await ask(w, 'take', { ...form, take }); assert.equal(a.status, 409, take); assert.match(a.say, /Оберіть ще раз/); assert.equal(a.pick, '');
  }
  assert.equal(w.shopUrls.length, n, 'nothing was downloaded');
  // a file name that is not this photo's own picture is not saved
  const other = await ask(w, 'search', { product: String(listed(w)) }); const t = await ask(w, 'take', { product: '1', take: cards(other.html)[0].key });
  for (const pick of [t.pick, 'web-00000000-0000-0000-0000-000000000000.png', '../../x.png']) assert.equal((await ask(w, 'take', { ...form, photo_pick: pick, take: 'nope' })).pics, '');
  assert.equal((await ask(w, 'take', { ...form, web_pick: 'shot-00000000-0000-0000-0000-000000000000.jpg', take: '1.0' })).status, 410);
});

test('bad_pictures', async () => {
  const { w, form } = await royal(); const names = ['gone', 'gif', 'page', 'huge', 'moved-inside', 'side299', 'side300'];
  w.images.results = names.map((n) => ({ title: n, source: n, link: 'https://x.pt/', thumbnail: `https://img.example.pt/t/${n}.png`, original: `https://img.example.pt/f/${n}.png` }));
  const s = await ask(w, 'search', form); const ok = await ask(w, 'take', { ...form, take: cards(s.html)[6].key }); assert.equal(ok.state, 'ok', '300 px is enough');
  for (const c of cards(s.html).slice(0, 6)) { const a = await ask(w, 'take', { ...form, photo_pick: ok.pick, take: c.key }); assert.deepEqual([a.status, a.state, a.pick, a.on], [200, 'bad', ok.pick, cards(s.html)[6].key], c.key); assert.match(a.say, /не завантажилося/); }
  const again = await ask(w, 'search', form); assert.deepEqual(cards(again.html).map((c) => c.cls), [...Array(6).fill('bad'), '']); assert.match(again.html, /Фото недоступне/);
});

test('another_shot_meanwhile', async () => {
  const { w, form } = await royal(); w.images.delayMs = 60; const p = ask(w, 'search', form); w.ai.photos.push({ ...READ, namePt: 'Milbona Manteiga' }); const b = await shoot(w, await plainJpeg()); await p;
  const h = (await w.get(b.url)).body; assert.equal(cards(h).length, 0); assert.equal((await ask(w, 'take', { ...form, web_pick: b.file, take: '1.0' })).status, 409);
  // saved during the search: the answer lands nowhere
  const q = ask(w, 'search', { ...form, photo_q: 'late' }); await new Promise((ok) => setTimeout(ok, 15)); await w.post('/prices', form); assert.equal((await q).status, 410); assert.deepEqual(left(w).filter((f) => f.startsWith(form.web_pick.slice(0, 20))), []);
});

test('kept_files_leave', async () => {
  const { w, form } = await royal(); const id = listed(w); const lf = { product: String(id) };
  for (const f of [form, lf]) { const s = await ask(w, 'search', f); for (const c of cards(s.html).slice(0, 2)) await ask(w, 'take', { ...f, take: c.key }); }
  assert.equal(left(w).length, 2 + 2 + 1 + 2); await w.post(`/prices/${id}/delete`, {}); assert.equal(left(w).length, 4, 'with the deleted product');
  await w.post('/prices', form); assert.deepEqual(left(w), [], 'with the saved form');
  const id2 = listed(w, { name: 'Сіль' }); const s = await ask(w, 'search', { product: String(id2) }); await ask(w, 'take', { product: String(id2), take: cards(s.html)[0].key });
  const old = new Date(NOW - 24 * 3600_000 - 1000); for (const f of left(w)) fs.utimesSync(path.join(cache(w), f), old, old);
  retention(w.db, w.mediaDir, NOW); assert.deepEqual(left(w), [], 'after a day');
});

test('deleted_product_search_is_dropped', async () => {
  // review F4: SQLite gives the id of the newest deleted product to the next one
  const w = await web({ images: true }); const clean = async (id: number, why: string) => { const h = (await w.get(`/prices/${id}`)).body; assert.equal(cards(h).length, 0, why); assert.doesNotMatch(h, /Масло/, why); };
  const id = listed(w); w.images.delayMs = 150; const slow = ask(w, 'search', { product: String(id) }); await new Promise((ok) => setTimeout(ok, 40)); assert.equal(left(w).length, 1);
  await w.post(`/prices/${id}/delete`, {}); assert.equal(listed(w, { name: 'Цукор' }), id); await clean(id, 'during the search');
  // the new product's own search neither joins the old one nor is overwritten by it
  const own = await ask(w, 'search', { product: String(id), photo_q: 'acucar' }); await slow; w.images.delayMs = 0; assert.equal(searches(w).length, 2); assert.equal(cards(own.html).length, 12);
  assert.match((await w.get(`/prices/${id}`)).body, /value="acucar"/);
  // a picture on its way when the product goes
  const t = ask(w, 'take', { product: String(id), take: cards(own.html)[0].key }); await w.post(`/prices/${id}/delete`, {}); await t; assert.deepEqual(left(w), []);
  const b = listed(w, { name: 'Сіль' }); await ask(w, 'search', { product: String(b) }); const file = path.join(cache(w), `find-${b}.json`); const kept = fs.readFileSync(file, 'utf8');
  await w.post('/prices/delete', { id: String(b) }); assert.deepEqual(left(w), [], 'bulk delete');
  // a result left behind by the version before: older than the product, so it is another one's
  assert.equal(listed(w, { name: 'Мука' }), b); w.db.prepare('UPDATE products SET created_at = ? WHERE id = ?').run(NOW + 1, b); fs.writeFileSync(file, kept.replace(/"q":"[^"]*"/, '"q":"Масло"')); await clean(b, 'left behind');
});

test('gone_picture_saves_snapshot', async () => {
  // review F5
  const lost = async (o: { listed?: Record<string, unknown>; own?: boolean; tick?: boolean; unknown?: boolean } = {}) => {
    const { w, file, form } = await royal(); const id = o.listed ? listed(w, o.listed) : 0; if (o.own) await saveOwnPhoto({ db: w.db, mediaDir: w.mediaDir, now: () => NOW } as Parameters<typeof saveOwnPhoto>[0], id, await plainJpeg());
    const was = id ? getProduct(w.db, id)!.photo_url : null; const f: Record<string, string> = { ...form, ...(id ? { product: String(id), photo_was: was ?? '', ...(o.tick ? { shot_photo: '1' } : {}) } : {}) };
    const t = await ask(w, 'take', { ...f, take: cards((await ask(w, 'search', f)).html)[0].key }); fs.rmSync(path.join(cache(w), t.pick)); const mine = fs.readFileSync(path.join(cache(w), file));
    const r = await w.post(id ? `/prices/${id}` : '/prices', { ...f, photo_pick: o.unknown ? 'web-00000000-0000-0000-0000-000000000000.png' : t.pick }); return { w, r, was, mine, id: id || idOf(r.location) };
  };
  for (const unknown of [false, true]) { const a = await lost({ unknown }); assert.deepEqual(photo(a.w, a.id), a.mine); assert.match((await a.w.get(a.r.location)).body, /Обране фото вже недоступне, тому збережено ваш знімок/); assert.deepEqual(left(a.w), []); }
  const b = await lost({ listed: {} }); assert.deepEqual(photo(b.w, b.id), b.mine); assert.match((await b.w.get(b.r.location)).body, /тому збережено ваш знімок/);
  // an own photo she already had is not replaced by the snapshot
  const c = await lost({ listed: {}, own: true }); assert.equal(getProduct(c.w.db, c.id)!.photo_url, c.was); assert.match((await c.w.get(c.r.location)).body, /фото не зберіглося/);
});

test('connection_block', async () => {
  const w = await web(); const page = async () => text((await w.get('/more/connections')).body);
  assert.match(await page(), /Пошук фото в інтернеті не підключено/); assert.match((await w.get('/more/connections')).body, /href="https:\/\/serpapi\.com\/manage-api-key"/);
  const save = (photoKey: string) => w.post('/more/connections/photo-search', { photoKey });
  for (const k of ['', 'short', 'has space in it 1234567']) { const r = await save(k); assert.equal(r.status, 400); assert.match(r.body, /Вставте ключ повністю/); }
  const no = await save('wrong-key-wrong-key-wrong'); assert.equal(no.status, 400); assert.match(no.body, /Ключ не підійшов/); assert.doesNotMatch(no.body, /wrong-key/);
  w.images.mode = 'neterr'; assert.equal((await save(FAKE_KEY)).status, 502); w.images.mode = 'ok'; assert.match(await page(), /не підключено Щоб/, 'an unchecked key is not stored');
  assert.equal((await save(` ${FAKE_KEY} `)).location, '/more/connections?t=photo_search_on#photo-search'); assert.equal(searches(w).length, 0, 'checked without spending a search');
  const h = (await w.get('/more/connections')).body; assert.match(text(h), /Пошук фото в інтернеті працює/); assert.ok(!h.includes(FAKE_KEY)); assert.match(h, /Прибрати/);
  // what went wrong in a search is told here
  const id = listed(w); w.images.mode = 'quota'; await ask(w, 'search', { product: String(id) }); assert.match(await page(), /пошуки закінчилися/);
  w.images.mode = 'ok'; w.images.key = 'changed'; await ask(w, 'search', { product: String(id) }); assert.match(await page(), /ключ не підходить/);
  await w.post('/more/connections/photo-search/off', {}); assert.match(await page(), /Пошук фото в інтернеті не підключено/); assert.equal((w.db.prepare("SELECT COUNT(*) n FROM secrets WHERE key = 'photo_search_key'").get() as { n: number }).n, 0);
});

test('key_stays_secret', async () => {
  const lines: string[] = []; setLogSink((l) => { lines.push(l); });
  try {
    const { w, url, form } = await royal(); const bodies: string[] = [];
    for (const mode of ['ok', 'quota', 'busy', '500', 'neterr'] as const) { w.images.mode = mode; const a = await ask(w, 'search', { ...form, photo_q: mode }); bodies.push(JSON.stringify(a), (await w.get(url)).body); }
    await w.post('/more/connections/photo-search', { photoKey: FAKE_KEY }); bodies.push((await w.get('/more/connections')).body);
    const files = fs.readdirSync(cache(w)).filter((f) => f.endsWith('.json')).map((f) => fs.readFileSync(path.join(cache(w), f), 'utf8'));
    const stored = JSON.stringify(w.db.prepare('SELECT * FROM secrets').all()) + JSON.stringify(w.db.prepare('SELECT * FROM kv').all());
    assert.ok(lines.length > 2); for (const x of [...lines, ...bodies, ...files, stored]) { assert.ok(!x.includes(FAKE_KEY)); assert.ok(!x.includes('api_key')); }
  } finally { setLogSink(() => {}); }
});

test('route_guards', async () => {
  const { w, form } = await royal(); const s = await ask(w, 'search', form); const n = searches(w).length;
  for (const u of ['/prices/photo/search', '/prices/photo/take', '/prices/shot/lidl', '/more/connections/photo-search', '/more/connections/photo-search/off']) {
    assert.ok([302, 303, 401].includes((await w.post(u, form, { cookie: '' })).status), `${u} without a session`);
    assert.equal((await w.post(u, { ...form, photo_q: 'evil' }, { origin: 'https://evil.example' })).status, 403, `${u} from another site`);
    assert.ok([404, 405].includes((await w.get(u)).status) || !/\/photo-search|search$/.test(u), `${u} by GET`);
  }
  assert.equal(searches(w).length, n); assert.equal((await ask(w, 'search', { ...form, photo_q: 'я'.repeat(401) })).status, 400);
  const pic = /src="(\/prices\/photo\/small\/[^"]+)"/.exec(s.html)![1]; const r = await w.app.inject({ method: 'GET', url: pic }); assert.notEqual(r.statusCode, 200, 'pictures need the session too');
});

test('small_pictures_through_our_server', async () => {
  const { w, file, form } = await royal(); const names = ['1', 'gone', 'gif', 'page', 'moved-inside'];
  w.images.results = names.map((n) => ({ title: n, source: n, link: 'https://x.pt/', thumbnail: `https://img.example.pt/t/${n}.png`, original: `https://img.example.pt/f/${n}.png` }));
  await ask(w, 'search', form); const get = (i: number | string) => w.get(`/prices/photo/small/${file}/1.${i}`);
  const ok = await get(0); assert.equal(ok.status, 200); assert.equal(ok.headers['content-type'], 'image/png'); assert.equal(ok.headers['x-content-type-options'], 'nosniff');
  const n = w.shopUrls.length; await get(0); assert.equal(w.shopUrls.length, n, 'kept');
  for (const i of [1, 2, 3, 4]) assert.equal((await get(i)).status, 502, names[i]); assert.ok(!w.shopUrls.some((u) => u.includes('localhost')), 'the inner address was never asked');
  assert.equal((await get(5)).status, 404); assert.equal((await w.get('/prices/photo/small/..%2f..%2fx/1.0')).status, 404);
});

test('texts_are_cleaned', async () => {
  const { w, url, form } = await royal(); const evil = '<img src=x onerror=alert(1)>"‮\u0007';
  w.images.results = [{ title: evil, source: evil, link: 'https://x.pt/', thumbnail: 'https://img.example.pt/t/1.png', original: 'https://img.example.pt/f/1.png' }];
  const s = await ask(w, 'search', { ...form, photo_q: evil, find_say: evil, card_src: evil }); const h = (await w.get(url)).body;
  const noJs = (await w.post('/prices/photo/search', { ...form, photo_q: evil, find_say: evil, card_src: evil })).body;
  for (const x of [s.html, h, noJs]) { assert.doesNotMatch(x, /<img src=x/); assert.doesNotMatch(x, /[‮\u0007]/); assert.match(x, /&lt;img/); }
});

test('validation_error_keeps_choice', async () => {
  const { w, form } = await royal(); const s = await ask(w, 'search', form); const key = cards(s.html)[3].key; const t = await ask(w, 'take', { ...form, take: key });
  const r = await w.post('/prices', { ...form, pack: 'abc', photo_pick: t.pick }); assert.equal(r.status, 400);
  assert.equal(value(r.body, 'photo_pick'), t.pick); assert.equal(cards(r.body).find((c) => c.cls === 'on')?.key, key); assert.equal(value(r.body, 'price'), '2,34'); assert.match(r.body, /Повернути моє фото/);
});

test('photo_find_no_js', async () => {
  const { w, form, file } = await royal(); const s = await w.post('/prices/photo/search', form); assert.equal(s.status, 200); const key = cards(s.body)[1].key;
  assert.match(s.body, /<button type="submit"[^>]*formaction="\/prices\/photo\/take"/); const t = await w.post('/prices/photo/take', { ...form, take: key }); const pick = value(t.body, 'photo_pick');
  assert.match(pick, /^web-/); assert.deepEqual(values(t.body), Object.values(FORM)); assert.equal(cards(t.body).find((c) => c.cls === 'on')?.key, key);
  const b = await w.post('/prices/photo/take', { ...form, photo_pick: pick, take: 'mine' }); assert.equal(value(b.body, 'photo_pick'), '');
  // Enter in a field saves: the form's first button is the saving one
  const first = /<form[^>]*id="pform"[^>]*>\s*<button([^>]*)>/.exec(t.body)![1]; assert.doesNotMatch(first, /formaction/);
  const r = await w.post('/prices', { ...form, photo_pick: pick }); assert.ok(getProduct(w.db, idOf(r.location))!.photo_url); assert.ok(!left(w).includes(file));
  const id = listed(w); const l = await w.post('/prices/photo/search', { product: String(id) }); assert.equal(cards(l.body).length, 12); assert.match(l.body, new RegExp(`action="/prices/${id}"`));
});

test('search_survives', async () => {
  const { w, url, file, form } = await royal({ photoSearch: { holdMs: 20 } }); w.images.delayMs = 80;
  const a = await ask(w, 'search', form); assert.equal(a.state, 'running'); assert.match((await w.get(url)).body, /data-state="running"/);
  let b = a; for (let i = 0; i < 20 && b.state === 'running'; i++) b = await ask(w, 'search', { ...form, wait: '1' });
  assert.equal(b.state, 'found'); assert.equal(searches(w).length, 1); assert.equal(cards(b.html).length, 12);
  // a restart during a search: it counts as failed and can be repeated; waiting alone never starts one
  const notes = path.join(cache(w), file.replace(/\.\w+$/, '.json')); const n = JSON.parse(fs.readFileSync(notes, 'utf8')); n.photos.found = { ...n.photos.found, state: 'running', items: [] }; fs.writeFileSync(notes, JSON.stringify(n)); w.images.delayMs = 0;
  const c = await ask(w, 'search', { ...form, wait: '1' }); assert.equal(c.state, 'failed'); assert.match(c.say, /Спробуйте ще раз/); assert.equal(searches(w).length, 1); assert.equal((await ask(w, 'search', form)).state, 'found');
});

test('tag_keeps_the_taken_picture', async () => {
  const { w, form } = await royal(); const s = await ask(w, 'search', form); const t = await ask(w, 'take', { ...form, take: cards(s.html)[0].key }); w.ai.photos.push({ kind: 'price_tag', unit: null, packQty: null, packPriceEur: 1.99, unitPriceEur: null });
  const r = await tag(w, await plainJpeg(), { ...form, price: '', photo_pick: t.pick }, false); assert.equal(value(r.body, 'photo_pick'), t.pick); assert.equal(value(r.body, 'price'), '1,99');
});

test('plain_words', async () => {
  const { w, url, form } = await royal(); const id = listed(w); await ask(w, 'search', form); await ask(w, 'search', { product: String(id) });
  for (const u of [url, `/prices/${id}`]) assert.doesNotMatch(text((await w.get(u)).body), /serpapi|google|api|ключ|http|undefined|null|NaN/i, u);
});

test('guide_names_the_search', () => {
  const g = fs.readFileSync('OPERATOR.md', 'utf8'); for (const x of ['SerpApi', '250 searches', 'Пошук фото в інтернеті', 'manage-api-key']) assert.ok(g.includes(x), x); assert.ok(!/Яка упаковка|a second time for a web search|9 cents/.test(g));
  const d = fs.readFileSync('DESIGN.md', 'utf8'); for (const x of ['Схоже в Lidl', 'Інший магазин']) assert.ok(d.includes(x), x);
});
