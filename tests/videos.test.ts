// YouTube videos in a recipe (spec 2026-12-15-recipe-videos).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { web, type Web } from './webkit.ts';
import { NOW, TODAY, TEST_ENV, withNapoleonRecipe, cakeId } from './helpers.ts';
import { openDb, migrate } from '../src/db/index.ts';
import { MIGRATIONS } from '../src/db/migrations.ts';
import { saveRecipe, seedCatalog, setCakeArchived, deleteCake, getCake } from '../src/domain/catalog.ts';
import { parseVideo, parseVideos, loadVideos, watchUrl, linkText, embedUrl, type Video } from '../src/domain/videos.ts';
import { importChatgpt } from '../src/domain/importChatgpt.ts';
import { createOrder, cancelOrder, getOrder } from '../src/domain/orders.ts';
import { mergeOrders } from '../src/domain/bakes.ts';
import { createBackup, restoreBackup } from '../src/jobs/maintenance.ts';
import { deriveKey } from '../src/lib/crypto.ts';
import { FakeAi } from '../src/ai/client.ts';

const ID = 'dQw4w9WgXcQ';
const v = (id: string, start = 0, short = false): Video => ({ id, start, short });
const nth = (i: number) => `video_id_${String(i).padStart(2, '0')}`; // 11 characters
const link = (i: number) => `https://youtu.be/${nth(i)}`;
const base = (w: Web, cake: number, butter: number) => ({ name: getCake(w.db, cake)!.name, price: '35', summary: 's', steps: 'a', product: [String(butter), ''], qty: ['300', ''], raw: ['', ''], unit: ['g', 'g'], unit_orig: ['g', ''], op: 'save' });
const dump = (w: Web) => JSON.stringify(['cakes', 'recipes', 'recipe_items', 'products', 'recipe_videos'].map((t) => w.db.prepare(`SELECT * FROM ${t}`).all()));
const fields = (body: string) => [...body.slice(0, body.indexOf('<template id="video-tpl">')).matchAll(/name="video"[^>]*? value="([^"]*)"/g)].map((m) => m[1].replace(/&amp;/g, '&'));

test('video_links_accepted', () => {
  for (const s of [
    `https://www.youtube.com/watch?v=${ID}`, `http://youtube.com/watch?v=${ID}`, `https://m.youtube.com/watch?v=${ID}`, `https://music.youtube.com/watch?v=${ID}&si=abc`,
    `https://youtu.be/${ID}`, `https://youtu.be/${ID}?si=AbC_d-1`, `youtu.be/${ID}`, `www.youtube.com/watch?v=${ID}`, `  https://youtu.be/${ID}\n`,
    `https://www.youtube.com/watch?list=PL123&index=4&v=${ID}`, `https://www.youtube.com/live/${ID}?si=x`, `https://www.youtube.com/embed/${ID}`,
    `https://www.youtube-nocookie.com/embed/${ID}`, `HTTPS://YouTu.be/${ID}/`,
  ]) assert.deepEqual(parseVideo(s), v(ID), s);
  assert.deepEqual(parseVideo(`https://youtube.com/shorts/${ID}?si=abc`), v(ID, 0, true));
  assert.deepEqual(parseVideo('https://youtu.be/-_AbCdEfGh1'), v('-_AbCdEfGh1'), 'ids may hold - and _');
});

test('video_start_times', () => {
  for (const [t, s] of [['t=90', 90], ['t=90s', 90], ['t=1m30s', 90], ['t=1h2m3s', 3723], ['t=2m', 120], ['start=90', 90], ['t=', 0], ['t=abc', 0], ['t=-5', 0], ['t=1.5', 0], ['t=99999999999', 0]] as const) {
    assert.equal(parseVideo(`https://www.youtube.com/watch?v=${ID}&${t}`)!.start, s, t);
    assert.equal(parseVideo(`https://youtu.be/${ID}?${t}`)!.start, s, t);
  }
  assert.equal(parseVideo(`https://youtu.be/${ID}#t=90`)!.start, 90);
  // what the form shows is read back unchanged
  for (const x of [v(ID), v(ID, 90), v(ID, 0, true), v(ID, 7, true)]) { assert.deepEqual(parseVideo(watchUrl(x)), x); assert.deepEqual(parseVideo(linkText(x)), x); }
  assert.match(embedUrl(v(ID, 90)), /&start=90$/); assert.doesNotMatch(embedUrl(v(ID)), /start|autoplay/);
});

test('video_links_refused', () => {
  for (const s of [
    '', 'торт', ID, 'https://vimeo.com/12345678901', `https://youtube.com.evil.example/watch?v=${ID}`, `https://evil.example/youtube.com/watch?v=${ID}`, `https://notyoutube.com/watch?v=${ID}`,
    `https://youtube.com@evil.example/watch?v=${ID}`, `https://user:pw@www.youtube.com/watch?v=${ID}`, `https://www.youtube.com:8443/watch?v=${ID}`, `https://xyoutu.be/${ID}`, `https://yоutube.com/watch?v=${ID}`,
    `https://www.youtube.com./watch?v=${ID}`, 'javascript:alert(1)', `javascript://youtube.com/watch?v=${ID}`, `data://youtu.be/${ID}`, `ftp://youtu.be/${ID}`,
    'https://www.youtube.com/playlist?list=PL1234567890', 'https://www.youtube.com/@abelinha', 'https://www.youtube.com/channel/UC12345678901', 'https://www.youtube.com/results?search_query=medovik', 'https://www.youtube.com/', 'https://www.youtube.com/watch?list=PL1',
    'https://www.youtube.com/embed/videoseries?list=PL1', 'https://www.youtube.com/embed/live_stream?channel=UC1',
    `https://youtu.be/${ID.slice(0, 10)}`, `https://youtu.be/${ID}x`, 'https://youtu.be/dQw4w9Wg"cQ', 'https://youtu.be/dQw4w9Wg%22cQ', `https://youtu.be/${ID}/extra`, `дивись https://youtu.be/${ID}`,
  ]) assert.equal(parseVideo(s), null, s);
  const long = (n: number) => `https://youtu.be/${ID}?x=`.padEnd(n, 'a');
  assert.deepEqual(parseVideo(long(1999)), v(ID)); assert.deepEqual(parseVideo(long(2000)), v(ID)); assert.equal(parseVideo(long(2001)), null);
});

test('video_limit_ten', async () => {
  const w = await web(); const { cake, butter } = withNapoleonRecipe(w.db);
  const send = (n: number) => w.post(`/recipes/${cake}`, { ...base(w, cake, butter), video: Array.from({ length: n }, (_, i) => link(i)) });
  for (const n of [9, 10]) { assert.equal((await send(n)).status, 303, String(n)); assert.equal(loadVideos(w.db, cake).length, n); }
  const before = dump(w);
  const r = await send(11);
  assert.equal(r.status, 400); assert.match(r.body, /<a href="#f-videos">Не більше 10 відео<\/a>/);
  assert.equal(fields(r.body).length, 11, 'every typed link is kept');
  assert.equal(dump(w), before);
});

test('video_repeats_and_empties', () => {
  assert.deepEqual(parseVideos(['', link(1), '  ', `${link(2)}?t=5`, `https://www.youtube.com/watch?v=${nth(1)}&t=40`]), [v(nth(1)), v(nth(2), 5)]);
  assert.equal(parseVideos([...Array.from({ length: 10 }, (_, i) => link(i)), link(3)]).length, 10);
  assert.deepEqual(parseVideos(['', '']), []);
});

test('video_error_saves_nothing', async () => {
  const w = await web(); const { cake, butter } = withNapoleonRecipe(w.db);
  saveRecipe(w.db, cake, { summary: 'old', steps: ['x'], items: [{ productId: butter, rawName: '', qty: 300 }], videos: [v(ID)] }, { manual: true }, NOW);
  const before = dump(w);
  const bad = 'https://evil.example/"><script>alert(1)</script>';
  // the unit change and the new price must not be written either
  const r = await w.post(`/recipes/${cake}`, { ...base(w, cake, butter), name: 'Нова назва', price: '41,50', summary: 'новий опис', steps: 'крок', unit: ['ml', 'g'], video: [link(1), bad] });
  assert.equal(r.status, 400);
  assert.match(r.body, /<title>Помилка: /);
  assert.match(r.body, /<a href="#f-video-1">Відео 2: це не посилання на відео YouTube/);
  assert.match(r.body, /id="f-video-1"[^>]*aria-invalid="true" aria-describedby="e-video-1"/);
  assert.match(r.body, /id="e-video-1">Відео 2/);
  for (const t of ['Нова назва', '41,50', 'новий опис', 'крок']) assert.ok(r.body.includes(t), t);
  assert.equal(fields(r.body)[0], link(1));
  assert.ok(!r.body.includes('<script>alert'), 'escaped'); assert.ok(r.body.includes('&quot;&gt;&lt;script&gt;alert(1)'));
  assert.equal(dump(w), before);
});

test('video_save_edit_remove', async () => {
  const w = await web(); const { cake, butter } = withNapoleonRecipe(w.db);
  const quiet = () => JSON.stringify([w.db.prepare('SELECT product_id, qty, position FROM recipe_items').all(), w.db.prepare('SELECT * FROM products').all()]);
  const post = async (video: string[]) => { const r = await w.post(`/recipes/${cake}`, { ...base(w, cake, butter), video }); assert.equal(r.status, 303); return loadVideos(w.db, cake); };
  assert.deepEqual(await post([link(3), `https://youtube.com/shorts/${nth(1)}`, `${link(2)}?t=1m30s`]), [v(nth(3)), v(nth(1), 0, true), v(nth(2), 90)]);
  const rest = quiet();
  const shown = fields((await w.get(`/recipes/${cake}/edit`)).body);
  assert.deepEqual(shown, [`youtu.be/${nth(3)}`, `youtube.com/shorts/${nth(1)}`, `youtu.be/${nth(2)}?t=90`]);
  assert.deepEqual(await post(shown), [v(nth(3)), v(nth(1), 0, true), v(nth(2), 90)], 'untouched save');
  assert.deepEqual(await post([shown[2], shown[0]]), [v(nth(2), 90), v(nth(3))], 'reordered, one removed');
  assert.deepEqual(await post(['']), [], 'all removed');
  assert.equal(quiet(), rest, 'ingredients, units and prices as they were');
});

test('video_rows_without_js', async () => {
  const w = await web(); const { cake, butter } = withNapoleonRecipe(w.db);
  saveRecipe(w.db, cake, { summary: '', steps: [], items: [{ productId: butter, rawName: '', qty: 300 }], videos: [v(nth(0))] }, { manual: true }, NOW);
  const before = dump(w);
  const form = { ...base(w, cake, butter), summary: 'чернетка' };
  const { op: _op, ...noOp } = form;
  const add = await w.post(`/recipes/${cake}`, { ...form, op: 'addvideo', video: [link(1), 'недописане'] });
  assert.equal(add.status, 200); assert.deepEqual(fields(add.body), [link(1), 'недописане', '']);
  assert.match(add.body, /id="f-video-2"[^>]*autofocus/); assert.match(add.body, /чернетка/);
  const rm = await w.post(`/recipes/${cake}`, { ...noOp, rmvideo: '0', video: [link(1), link(2)] });
  assert.equal(rm.status, 200); assert.deepEqual(fields(rm.body), [link(2)]); assert.match(rm.body, /чернетка/);
  const last = await w.post(`/recipes/${cake}`, { ...noOp, rmvideo: '0', video: [link(1)] });
  assert.deepEqual(fields(last.body), [''], 'the last one leaves an empty field, not the stored video');
  const ingr = await w.post(`/recipes/${cake}`, { ...form, op: 'addrow', video: [link(5)] });
  assert.deepEqual(fields(ingr.body), [link(5)], 'ingredient buttons keep the typed links');
  const nine = Array.from({ length: 9 }, (_, i) => link(i));
  assert.equal(fields((await w.post(`/recipes/${cake}`, { ...form, op: 'addvideo', video: nine })).body).length, 10);
  const full = await w.post(`/recipes/${cake}`, { ...form, op: 'addvideo', video: [...nine, link(9)] });
  assert.equal(full.status, 400); assert.equal(fields(full.body).length, 10); assert.match(full.body, /Не більше 10 відео/);
  assert.equal(dump(w), before, 'nothing saved');
});

test('video_lifecycle', async () => {
  const w = await web(); const { cake, butter } = withNapoleonRecipe(w.db);
  const other = cakeId(w.db, 'medovyk-chay');
  const items = [{ productId: butter, rawName: '', qty: 300 }];
  saveRecipe(w.db, cake, { summary: '', steps: [], items, videos: [v(ID, 5)] }, { manual: false }, NOW);
  saveRecipe(w.db, other, { summary: '', steps: [], items, videos: [v(ID)] }, { manual: false }, NOW);
  w.db.prepare('UPDATE recipes SET manual = 0').run();
  // a form opened before videos existed sends no video field; its error page shows the stored ones, so the next save keeps them
  const old = await w.post(`/recipes/${cake}`, { ...base(w, cake, butter), price: 'x' });
  assert.equal(old.status, 400); assert.deepEqual(fields(old.body), [`youtu.be/${ID}?t=5`]);
  assert.equal((await w.post(`/recipes/${cake}`, base(w, cake, butter))).status, 303);
  assert.deepEqual(loadVideos(w.db, cake), [v(ID, 5)]);
  // ChatGPT import over a recipe not edited by hand
  const name = getCake(w.db, other)!.name;
  const buf = Buffer.from(JSON.stringify([{ title: `Рецепт ${name}`, mapping: { a: { message: { author: { role: 'assistant' }, content: { parts: ['Борошно 300 г\nМед 100 г'] } } } } }]));
  assert.equal((await importChatgpt(w.db, new FakeAi(w.db, () => NOW), buf, NOW)).imported, 1);
  assert.deepEqual(loadVideos(w.db, other), [v(ID)]);
  seedCatalog(w.db, NOW);
  setCakeArchived(w.db, cake, true);
  assert.match((await w.get(`/recipes/${cake}`)).body, new RegExp(`/embed/${ID}`));
  deleteCake(w.db, cake);
  assert.deepEqual(w.db.prepare('SELECT cake_id FROM recipe_videos').all(), [{ cake_id: other }]);
});

test('video_markup', async () => {
  const w = await web(); const { cake, butter } = withNapoleonRecipe(w.db);
  const none = (await w.get(`/recipes/${cake}`)).body;
  assert.doesNotMatch(none, /<iframe|class="block videos"|withvideo|>Відео</);
  w.db.prepare('UPDATE cakes SET name = ? WHERE id = ?').run('Торт "Мед" <b>', cake);
  saveRecipe(w.db, cake, { summary: '', steps: [], items: [{ productId: butter, rawName: '', qty: 1 }], videos: [v(ID, 90), v(nth(1), 0, true)] }, { manual: true }, NOW);
  const body = (await w.get(`/recipes/${cake}`)).body;
  const frames = body.match(/<iframe[^>]*>/g)!;
  assert.equal(frames.length, 2);
  assert.ok(frames[0].includes(`src="https://www.youtube-nocookie.com/embed/${ID}?playsinline=1&amp;rel=0&amp;hl=uk&amp;start=90"`), frames[0]);
  assert.ok(frames[0].includes('title="Відео 1: Торт &quot;Мед&quot; &lt;b&gt;"'));
  for (const f of frames) { assert.match(f, /loading="lazy"/); assert.match(f, /referrerpolicy="strict-origin-when-cross-origin"/); assert.match(f, /allow="fullscreen/); assert.doesNotMatch(f, /autoplay/); }
  assert.ok(body.includes(`href="https://www.youtube.com/watch?v=${ID}&amp;t=90" target="_blank" rel="noopener"`));
  assert.ok(body.includes(`href="https://www.youtube.com/shorts/${nth(1)}"`));
  assert.equal(body.match(/Відкрити на YouTube/g)!.length, 2);
  assert.ok(body.indexOf('r-photo') < body.indexOf('<iframe') && body.indexOf('<iframe') < body.indexOf('Склад на 1'), 'right under the photo');
  assert.doesNotMatch((await w.get(`/recipes/${cake}/edit`)).body, /<iframe/, 'the form shows links, not players');
});

test('video_headers', async () => {
  const w = await web(); const { cake } = withNapoleonRecipe(w.db);
  const h = (await w.get(`/recipes/${cake}`)).headers;
  const csp = Object.fromEntries(String(h['content-security-policy']).split('; ').map((d) => [d.split(' ')[0], d.split(' ').slice(1).join(' ')]));
  assert.equal(csp['frame-src'], 'https://www.youtube-nocookie.com');
  assert.equal(csp['script-src'], "'self'"); assert.equal(csp['default-src'], "'self'"); assert.equal(csp['connect-src'], "'self'"); assert.equal(csp['frame-ancestors'], "'none'");
  assert.equal(h['referrer-policy'], 'same-origin'); assert.equal(h['permissions-policy'], 'microphone=(self), camera=(self), geolocation=()'); assert.equal(h['cache-control'], 'no-store');
  const out = await w.app.inject({ method: 'POST', url: `/recipes/${cake}`, headers: { origin: 'http://localhost:3999', 'content-type': 'application/x-www-form-urlencoded' }, payload: 'op=addvideo&video=' });
  assert.equal(out.statusCode, 401, 'no session, no form');
});

test('video_migration_and_backup', async () => {
  const at = MIGRATIONS.findIndex((m) => m.includes('CREATE TABLE recipe_videos'));
  const old = new Database(':memory:'); old.pragma('foreign_keys = ON');
  for (let i = 0; i < at; i++) old.exec(MIGRATIONS[i]);
  old.pragma(`user_version = ${at}`);
  old.exec("INSERT INTO cakes(id, slug, name, name_pt, unit, price_cents, created_at) VALUES (1, 'a', 'Торт', '', 'kg', 3500, 1); INSERT INTO recipes(cake_id, summary, steps, updated_at) VALUES (1, 'опис', '[\"крок\"]', 5); INSERT INTO recipe_items(cake_id, raw_name, qty) VALUES (1, 'мед', 100)");
  const read = () => JSON.stringify(['cakes', 'recipes', 'recipe_items'].map((t) => old.prepare(`SELECT * FROM ${t}`).all()));
  const before = read();
  migrate(old);
  assert.equal(read(), before); assert.deepEqual(loadVideos(old, 1), []);
  for (const bad of ['short', '"><script>x', `${ID}x`]) assert.throws(() => old.prepare('INSERT INTO recipe_videos(cake_id, position, video_id) VALUES (1, 0, ?)').run(bad), /CHECK/, bad);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abel-vid-'));
  try {
    const data = path.join(dir, 'data'); const key = deriveKey(TEST_ENV.APP_SECRET_KEY, 'backup');
    const db = openDb(path.join(data, 'abelinha.sqlite')); seedCatalog(db, NOW);
    const { cake } = withNapoleonRecipe(db);
    saveRecipe(db, cake, { summary: '', steps: [], items: [], videos: [v(ID, 90), v(nth(1), 0, true)] }, { manual: true }, NOW);
    const file = await createBackup(db, data, key, NOW); db.close();
    const out = path.join(dir, 'restored'); restoreBackup(file, out, key);
    const back = openDb(path.join(out, 'abelinha.sqlite'));
    assert.deepEqual(loadVideos(back, cake), [v(ID, 90), v(nth(1), 0, true)]); back.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('operator_guide_names_youtube', () => {
  const o = fs.readFileSync(new URL('../OPERATOR.md', import.meta.url), 'utf8');
  const record = o.slice(o.indexOf('Record of processing'), o.indexOf('Privacy notice for clients'));
  assert.match(record, /YouTube \(Google[^)]*\)[^|]*no client data/i);
  assert.match(o, /Додати відео/); assert.match(o, /before play is tapped/);
});


// Owner 2026-12-15: «да, покажи видео и на странице заказа»
test('video_on_order_and_bake_pages', async () => {
  const w = await web(); const { cake, butter } = withNapoleonRecipe(w.db);
  const ctx = { now: NOW, today: TODAY };
  const order = (clientName: string) => createOrder(w.db, { cakeId: cake, weightG: 1000, dueDate: '2026-12-19', dueTime: '15:00', clientName }, ctx).id;
  const save = (videos: Video[]) => saveRecipe(w.db, cake, { summary: '', steps: [], items: [{ productId: butter, rawName: '', qty: 300 }], videos }, { manual: true }, NOW);
  const a = order('Ana'); const b = order('Rita');
  const shown = async (url: string) => { const r = await w.get(url); assert.equal(r.status, 200); return { body: r.body, ids: [...r.body.matchAll(/<iframe[^>]*\/embed\/([\w-]{11})\?/g)].map((m) => m[1]) }; };
  const none = await shown(`/orders/${a}`);
  assert.deepEqual(none.ids, []); assert.doesNotMatch(none.body, />Відео</, 'no empty block');
  save([v(ID, 90), v(nth(1), 0, true)]);
  const p = await shown(`/orders/${a}`);
  assert.deepEqual(p.ids, [ID, nth(1)], 'the recipe’s order');
  assert.ok(p.body.indexOf('id="ingredients"') < p.body.indexOf('<iframe') && p.body.indexOf('<iframe') < p.body.indexOf('>Історія<'), 'after the ingredients');
  for (const f of p.body.match(/<iframe[^>]*>/g)!) assert.match(f, /referrerpolicy="strict-origin-when-cross-origin"/);
  const { bakeId } = mergeOrders(w.db, [a, b], ctx);
  assert.deepEqual((await shown(`/bakes/${bakeId}`)).ids, [ID, nth(1)]);
  assert.deepEqual((await shown(`/orders/${b}`)).ids, [ID, nth(1)], 'an order inside a merged cake');
  save([v(nth(1), 0, true)]);
  assert.deepEqual((await shown(`/orders/${a}`)).ids, [nth(1)], 'deleted in the recipe: gone here too');
  const c = order('Inês');
  cancelOrder(w.db, c, { kind: 'keep' }, getOrder(w.db, c)!.version, ctx);
  assert.deepEqual((await shown(`/orders/${c}`)).ids, [], 'a cancelled order shows neither ingredients nor videos');
});
