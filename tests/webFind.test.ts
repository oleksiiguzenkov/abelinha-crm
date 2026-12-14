// «Знайти в інтернеті» (owner 2026-12-14: «надиктовал параметры и получил заполненную форму», model gpt-6-luna):
// the shop page's photo, the SSRF guard, the form flow, and the web search cost in the AI budget.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { web, ORIGIN } from './webkit.ts';
import { freshDb, NOW } from './helpers.ts';
import { pageImage, publicUrl, safeGet, productPhoto } from '../src/integrations/webShop.ts';
import { TINY_PNG } from '../src/integrations/lidlFixtures.ts';
import { OpenAiClient } from '../src/ai/openai.ts';
import { getProduct, listProducts } from '../src/domain/catalog.ts';

const pub = async () => ['93.184.216.34'];

test('page_image_from_meta', () => {
  assert.equal(pageImage('<meta property="og:image" content="/i/a.png">', 'https://s.pt/p/1'), 'https://s.pt/i/a.png');
  assert.equal(pageImage('<meta content="https://cdn.s.pt/b.jpg?x=1&amp;y=2" name="twitter:image">', 'https://s.pt/'), 'https://cdn.s.pt/b.jpg?x=1&y=2');
  assert.equal(pageImage('<meta property="og:image" content="http://s.pt/a.png">', 'https://s.pt/'), null, 'http is not taken');
  assert.equal(pageImage('<p>no image</p>', 'https://s.pt/'), null);
});

test('only_public_https_hosts_are_fetched', async () => {
  await assert.rejects(publicUrl('http://shop.pt/a', pub), /web_url/);
  await assert.rejects(publicUrl('https://93.184.216.34/a', pub), /web_host/);
  await assert.rejects(publicUrl('https://localhost/a', pub), /web_host/);
  await assert.rejects(publicUrl('https://shop.pt:8443/a', pub), /web_url/);
  await assert.rejects(publicUrl('https://inside.pt/a', async () => ['10.0.0.5']), /web_private_host/);
  // a redirect to a private host is refused too
  const resolve = async (h: string) => h === 'evil.pt' ? ['127.0.0.1'] : ['93.184.216.34'];
  const fetchFn = (async () => new Response('', { status: 302, headers: { location: 'https://evil.pt/x' } })) as unknown as typeof fetch;
  await assert.rejects(safeGet('https://shop.pt/a', 'image/*', 1000, { fetchFn, resolve }), /web_private_host/);
  // the page's photo first, then the AI's image URL; a non-image is skipped
  const pages = (async (u: string | URL) => {
    const s = String(u);
    if (s.endsWith('/p')) return new Response('<meta property="og:image" content="https://shop.pt/broken.png">', { status: 200 });
    if (s.endsWith('/broken.png')) return new Response('not an image', { status: 200 });
    if (s.endsWith('/ai.png')) return new Response(new Uint8Array(TINY_PNG), { status: 200 });
    return new Response('', { status: 404 });
  }) as typeof fetch;
  const img = await productPhoto('https://shop.pt/p', 'https://shop.pt/ai.png', { fetchFn: pages, resolve: pub });
  assert.equal(img?.ext, 'png');
  assert.equal(await productPhoto('https://shop.pt/p', '', { fetchFn: pages, resolve: pub }), null);
  // a shop that refuses robots: another page of the same product gives the photo
  const blocked = (async (u: string | URL) => {
    const s = String(u);
    if (s.includes('blocked.pt')) return new Response('Just a moment...', { status: 403 });
    if (s === 'https://brand.pt/w2') return new Response('<meta property="og:image" content="https://brand.pt/w2.png">', { status: 200 });
    if (s === 'https://brand.pt/w2.png') return new Response(new Uint8Array(TINY_PNG), { status: 200 });
    return new Response('', { status: 404 });
  }) as typeof fetch;
  assert.equal((await productPhoto('https://blocked.pt/p', 'https://blocked.pt/i.webp', { fetchFn: blocked, resolve: pub, more: ['https://brand.pt/w2'] }))?.ext, 'png');
});

test('web_find_fills_the_form_and_save_keeps_the_photo', async () => {
  const w = await web();
  const r = await w.app.inject({ method: 'POST', url: '/prices/web-find', headers: { cookie: w.cookie, origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, payload: 'q=' + encodeURIComponent('білий шоколад callebaut 2,5 кг') });
  assert.equal(r.statusCode, 200, r.body);
  const d = r.json();
  assert.equal(d.found, true);
  assert.deepEqual([d.name, d.unit, d.pack, d.priceCents, d.store, d.url], ['Білий шоколад Callebaut W2', 'g', 2500, 5195, 'Partyval', 'https://shop.example.pt/w2']);
  assert.match(d.pick, /^web-[0-9a-f-]{36}\.png$/);
  const img = await w.app.inject({ method: 'GET', url: `/prices/web-pick/${d.pick}`, headers: { cookie: w.cookie } });
  assert.equal(img.statusCode, 200); assert.equal(img.headers['content-type'], 'image/png');
  assert.equal((await w.app.inject({ method: 'GET', url: '/prices/web-pick/..%2Fabelinha.sqlite', headers: { cookie: w.cookie } })).statusCode, 404);
  const saved = await w.post('/prices', { name: d.name, unit: d.unit, pack: '2500', price: '51,95', store: d.store, web_pick: d.pick, web_pt: d.namePt });
  assert.equal(saved.status, 303, saved.body);
  const p = listProducts(w.db).find((x) => x.name === 'Білий шоколад Callebaut W2')!;
  const full = getProduct(w.db, p.id)!;
  assert.deepEqual([full.store, full.price_cents, full.pack_qty, full.photo_source], ['Partyval', 5195, 2500, 'own']);
  assert.ok(fs.existsSync(path.join(w.mediaDir, 'products', path.basename(full.photo_url!))));
  assert.ok(!fs.existsSync(path.join(w.mediaDir, 'lidl-cache', d.pick)), 'the waiting photo is moved, not copied');
  const names = w.db.prepare('SELECT store, pt_name FROM product_names WHERE product_id = ?').all(p.id);
  assert.deepEqual(names, [{ store: 'Partyval', pt_name: 'Chocolate Branco Callebaut W2 2,5kg' }]);
  assert.ok(w.ai.calls.some((c) => c.task === 'websearch'));
});

test('web_find_nothing_and_voice', async () => {
  const w = await web();
  const none = await w.app.inject({ method: 'POST', url: '/prices/web-find', headers: { cookie: w.cookie, origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, payload: 'q=' + encodeURIComponent('щось невідоме') });
  assert.equal(none.statusCode, 200); assert.equal(none.json().found, false);
  const empty = await w.app.inject({ method: 'POST', url: '/prices/web-find', headers: { cookie: w.cookie, origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, payload: 'q=a' });
  assert.equal(empty.statusCode, 400);
  // a voice note: transcribed first (the fake says a cake sentence), then searched
  const b = '----abw' + Math.random().toString(16).slice(2);
  const audio = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(200, 1)]);
  const payload = Buffer.concat([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="audio"; filename="voice.webm"\r\nContent-Type: audio/webm\r\n\r\n`), audio, Buffer.from(`\r\n--${b}--\r\n`)]);
  const v = await w.app.inject({ method: 'POST', url: '/prices/web-find', headers: { cookie: w.cookie, origin: ORIGIN, 'content-type': `multipart/form-data; boundary=${b}` }, payload });
  assert.equal(v.statusCode, 200, v.body);
  assert.equal(v.json().transcript, 'Дякую, торт буде готовий у суботу');
  assert.equal(v.json().found, false);
  assert.ok(w.ai.calls.some((c) => c.task === 'stt'));
  // not logged in: refused
  const anon = await w.app.inject({ method: 'POST', url: '/prices/web-find', headers: { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, payload: 'q=callebaut' });
  assert.notEqual(anon.statusCode, 200);
});

test('web_search_calls_are_charged', async () => {
  const db = freshDb();
  const data = { found: true, nameUk: 'X', namePt: 'X', unit: 'g', packQty: 100, priceEur: 1, store: 'S', productUrl: 'https://s.pt/x', imageUrl: '', photoPages: [], note: '' };
  const bodies: any[] = [];
  const fetchFn = (async (_u: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify({ status: 'completed', usage: { input_tokens: 10000, output_tokens: 1000, input_tokens_details: { cached_tokens: 0 } },
      output: [{ type: 'web_search_call' }, { type: 'web_search_call' }, { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(data) }] }] }), { status: 200 });
  }) as unknown as typeof fetch;
  const ai = new OpenAiClient(db, { openaiKey: 'k', openaiBaseUrl: 'https://api.openai.com/v1', sttApiKey: 'k', sttBaseUrl: 'https://api.openai.com/v1', sttModel: 'gpt-transcribe' }, () => NOW, fetchFn);
  const r = await ai.webProduct('callebaut w2');
  assert.equal(r.found, true);
  assert.equal(bodies[0].model, 'gpt-6-luna');
  assert.equal(bodies[0].tools[0].type, 'web_search');
  const row = db.prepare("SELECT task, cost_microeur c FROM ai_usage WHERE task = 'websearch'").get() as { task: string; c: number };
  const fx = (db.prepare("SELECT value FROM kv WHERE key='settings'").get() as { value: string } | undefined) ? JSON.parse((db.prepare("SELECT value FROM kv WHERE key='settings'").get() as { value: string }).value).usdToEur ?? 0.92 : 0.92;
  // tokens: 10000 × $0.10/M + 1000 × $0.50/M = $0.0015; two searches = $0.02
  assert.ok(Math.abs(row.c - Math.round((0.0015 + 0.02) * fx * 1e6)) <= 2000, String(row.c));
});
