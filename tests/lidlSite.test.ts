// lidl.pt search parsing, matching, throttle and download guards on recorded pages (A20–A22, A24–A26).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { freshDb } from './helpers.ts';
import { LidlSite, LidlSiteError, parseSearch, searchQuery, rankCandidates, sniffImage, USER_AGENT, MAX_IMAGE_BYTES, type Clock } from '../src/integrations/lidlSite.ts';
import { fixtureFetch, TINY_PNG, type FixtureLog } from '../src/integrations/lidlFixtures.ts';

const page = (f: string) => fs.readFileSync(new URL(`./fixtures/lidl/${f}.html`, import.meta.url), 'utf8');
const noWait: Clock = { now: () => 1_000_000, sleep: async () => {} };

test('parse_search_fixture', () => {
  const c = parseSearch(page('manteiga'));
  assert.equal(c.length, 5);
  assert.deepEqual(c[0], { title: 'NOVA AÇORES Manteiga', url: 'https://www.lidl.pt/p/nova-acores-manteiga/p11511975', image: 'https://www.lidl.pt/assets/gcp39818e1253c74b4782fd063cbd3cd2bb.png', pack: null });
  assert.equal(c[1].pack, 'Emb. 250 g');
  assert.equal(parseSearch(page('ovos'))[0].title, 'Ovos Classe M/L', 'the leading dash is dropped');
  assert.throws(() => parseSearch('<html><body>Nova loja</body></html>'), (e: unknown) => e instanceof LidlSiteError && e.reason === 'layout');
  assert.deepEqual(parseSearch('<section id="search-results"></section>'), [], 'an empty result list is not an error');
  // a tile pointing off lidl.pt or at http is skipped
  const evil = `<section id="search-results"><div data-grid-data="${JSON.stringify({ fullTitle: 'X', canonicalUrl: 'https://evil.example/p/1', image: 'https://www.lidl.pt/assets/a.png' }).replace(/"/g, '&quot;')}"></div>`
    + `<div data-grid-data="${JSON.stringify({ fullTitle: 'Y', canonicalUrl: '/p/y/p1', image: 'http://www.lidl.pt/assets/b.png' }).replace(/"/g, '&quot;')}"></div></section>`;
  assert.deepEqual(parseSearch(evil), []);
});

test('malformed_tiles_skipped', async () => {
  const enc = (v: unknown) => `<div data-grid-data="${JSON.stringify(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></div>`;
  const good = { fullTitle: 'NOVA AÇORES Manteiga', canonicalUrl: '/p/nova-acores-manteiga/p11511975', image: 'https://www.lidl.pt/assets/a.png', price: { packaging: { text: 'Emb. 250 g' } } };
  const page = '<section id="search-results">' + [
    null, 42, 'text', [], { fullTitle: 123, canonicalUrl: '/p/x/p1', image: 'https://www.lidl.pt/assets/b.png' },
    { fullTitle: 'X', canonicalUrl: { a: 1 }, image: 'https://www.lidl.pt/assets/b.png' }, { fullTitle: 'Y', canonicalUrl: '/p/y/p2', image: 7 },
    { fullTitle: 'Z', canonicalUrl: '/p/z/p3', image: 'https://www.lidl.pt/assets/c.png', price: { packaging: { text: 5 } } },
    { fullTitle: 'Q', canonicalUrl: '/q/search?q=x', image: 'https://www.lidl.pt/assets/d.png' },
    { fullTitle: 'R', canonicalUrl: '/p/r/p4', image: 'https://www.lidl.pt/q/search?q=x' },
    good,
  ].map(enc).join('') + '<div data-grid-data="{not json"></div></section>';
  const c = parseSearch(page);
  assert.deepEqual(c.map((x) => x.title), ['Z', 'NOVA AÇORES Manteiga'], 'bad tiles are skipped, good ones kept');
  assert.equal(c[0].pack, null, 'a non-string packaging text is dropped');
  // through the client and the photo search: no 500, the good tile still matches
  const site = new LidlSite(freshDb(), (async () => new Response(page, { status: 200 })) as typeof fetch, noWait);
  assert.equal((await site.search('manteiga')).length, 2);
});

test('query_from_receipt_name', () => {
  assert.equal(searchQuery('MANTEIGA S/SAL 250G'), 'manteiga sem sal');
  assert.equal(searchQuery('FARINHA T65 1KG'), 'farinha t65');
  assert.equal(searchQuery('OVOS L 10UN'), 'ovos');
  assert.equal(searchQuery('OVOS M CL.A 12UN'), 'ovos');
  assert.equal(searchQuery('NATAS P/ BATER 200ML'), 'natas para bater');
  assert.equal(searchQuery('AÇÚCAR AMARELO 1KG'), 'acucar amarelo');
  assert.equal(searchQuery('250G'), '');
});

test('best_match_head_word', () => {
  const m = rankCandidates('manteiga sem sal', parseSearch(page('manteiga')));
  assert.equal(m.best!.title, 'NOVA AÇORES Manteiga');
  assert.deepEqual(m.ranked.slice(3).map((c) => c.title), ['Batata de Conservação Vermelha', 'Milbona Queijo Flamengo em Fatias Pack Familiar'], 'non-matching tiles go last');
  assert.equal(rankCandidates('ovos', parseSearch(page('ovos'))).best!.title, 'Ovos Classe M/L');
  assert.equal(rankCandidates('farinha t65', parseSearch(page('farinha'))).best!.title, 'BRANCA DE NEVE Farinha Fina com Fermento');
  assert.equal(rankCandidates('farinha t65', parseSearch(page('filler'))).best, null, 'lidl.pt filler tiles never match');
  assert.equal(rankCandidates('manteiga', parseSearch(page('filler'))).best, null);
  assert.ok(rankCandidates('ovos', parseSearch(page('ovos'))).ranked.length <= 6);
  // two tiles with the same title stay two candidates (different URLs)
  const twins = [{ title: 'Manteiga', url: 'https://www.lidl.pt/p/a/p1', image: 'https://www.lidl.pt/assets/1.png', pack: null }, { title: 'Manteiga', url: 'https://www.lidl.pt/p/b/p2', image: 'https://www.lidl.pt/assets/2.png', pack: null }];
  assert.deepEqual(rankCandidates('manteiga', twins).ranked.map((c) => c.url), ['https://www.lidl.pt/p/a/p1', 'https://www.lidl.pt/p/b/p2']);
});

test('throttle_one_per_second', async () => {
  const db = freshDb();
  let t = 50_000; const waits: number[] = [];
  const clock: Clock = { now: () => t, sleep: async (ms) => { waits.push(ms); } };
  const site = new LidlSite(db, fixtureFetch(), clock);
  await site.slot(); // first ever: no wait
  t += 999; await site.slot(); // 999 ms later → waits 1 ms
  assert.deepEqual(waits, [1]);
  t += 1 + 1000; await site.slot(); // exactly 1000 ms after the last slot (50 000 + 1000 + 1000) → no wait
  assert.deepEqual(waits, [1]);
  // two claims at the same instant (web + worker): the second waits a full second
  await site.slot();
  assert.deepEqual(waits, [1, 1000]);
  // the slot lives in the database, so another process shares it
  const other = new LidlSite(db, fixtureFetch(), clock);
  await other.slot();
  assert.deepEqual(waits, [1, 1000, 2000]);
});

test('polite_request_no_personal_data', async () => {
  const db = freshDb();
  const log: FixtureLog = { urls: [], headers: [] };
  const site = new LidlSite(db, fixtureFetch(log), noWait);
  const c = await site.search('manteiga sem sal');
  assert.equal(c[0].title, 'NOVA AÇORES Manteiga');
  assert.equal(log.urls[0], 'https://www.lidl.pt/q/search?q=manteiga%20sem%20sal');
  const u = new URL(log.urls[0]);
  assert.deepEqual([...u.searchParams.keys()], ['q'], 'only the product words');
  assert.equal(log.headers[0]['User-Agent'], USER_AGENT);
  assert.match(USER_AGENT, /AbelinhaCRM/); assert.doesNotMatch(USER_AGENT, /@|\.pt|\+351/);
  assert.equal(Object.keys(log.headers[0]).some((h) => /cookie|authorization/i.test(h)), false);
  // blocked and broken answers are errors, not empty results
  const as = (status: number, body = '') => new LidlSite(db, (async () => new Response(body, { status })) as typeof fetch, noWait);
  await assert.rejects(as(403).search('x'), (e: unknown) => e instanceof LidlSiteError && e.reason === 'blocked');
  await assert.rejects(as(503).search('x'), (e: unknown) => e instanceof LidlSiteError && e.reason === 'http');
  await assert.rejects(as(200, '<html>new layout</html>').search('x'), (e: unknown) => e instanceof LidlSiteError && e.reason === 'layout');
  const down = new LidlSite(db, (async () => { throw new TypeError('fetch failed'); }) as typeof fetch, noWait);
  await assert.rejects(down.search('x'), (e: unknown) => e instanceof LidlSiteError && e.reason === 'network');
});

test('image_download_guards', async () => {
  const db = freshDb();
  const site = new LidlSite(db, fixtureFetch(), noWait);
  const img = await site.image('https://www.lidl.pt/assets/gcp39818e1253c74b4782fd063cbd3cd2bb.png');
  assert.equal(img.ext, 'png'); assert.ok(img.bytes.equals(TINY_PNG));
  const code = (m: RegExp) => (e: unknown) => e instanceof LidlSiteError && e.reason === 'image' && m.test(e.message);
  await assert.rejects(site.image('http://www.lidl.pt/assets/a.png'), code(/not_https/));
  await assert.rejects(site.image('https://evil.example/a.png'), code(/host/));
  await assert.rejects(site.image('https://www.lidl.pt.evil.example/a.png'), code(/host/));
  const serve = (body: Buffer, headers: Record<string, string> = {}) => new LidlSite(db, (async (_u: string, init: RequestInit) => {
    assert.equal(init.redirect, 'error', 'redirects are never followed');
    return new Response(new Uint8Array(body), { status: 200, headers });
  }) as typeof fetch, noWait);
  await assert.rejects(serve(Buffer.from('<svg/>')).image('https://www.lidl.pt/assets/x.svg'), code(/type/));
  await assert.rejects(serve(TINY_PNG, { 'Content-Length': String(MAX_IMAGE_BYTES + 1) }).image('https://www.lidl.pt/assets/x.png'), code(/too_big/));
  const big = Buffer.concat([TINY_PNG, Buffer.alloc(MAX_IMAGE_BYTES + 1 - TINY_PNG.length)]);
  await assert.rejects(serve(big).image('https://www.lidl.pt/assets/x.png'), code(/too_big/));
  const exact = Buffer.concat([TINY_PNG, Buffer.alloc(MAX_IMAGE_BYTES - TINY_PNG.length)]);
  assert.equal((await serve(exact).image('https://www.lidl.pt/assets/x.png')).bytes.length, MAX_IMAGE_BYTES, 'exactly 5 MB is accepted');
  // Lidl Plus image hosts are allowed only when asked, only Lidl's domains, never a private address
  const pub = async () => ['93.184.216.34'];
  const plus = (resolve: (h: string) => Promise<string[]>, body = TINY_PNG) => new LidlSite(db, (async () => new Response(new Uint8Array(body), { status: 200 })) as typeof fetch, noWait, resolve);
  assert.equal((await plus(pub).image('https://img.lidlplus.com/m.png', { lidlPlus: true })).ext, 'png');
  await assert.rejects(plus(pub).image('https://img.lidlplus.com/m.png'), code(/host/), 'not without the Lidl Plus flag');
  for (const bad of ['https://127.0.0.1:8443/admin.png', 'https://127.0.0.1/a.png', 'https://[::1]/a.png', 'https://evil.example/a.png', 'https://lidlplus.com.evil.example/a.png'])
    await assert.rejects(plus(pub).image(bad, { lidlPlus: true }), code(/host/), bad);
  for (const addr of ['10.0.0.5', '127.0.0.1', '192.168.1.2', '169.254.169.254', '172.20.0.1', '::1', 'fd00::1', '::ffff:10.0.0.1'])
    await assert.rejects(plus(async () => ['93.184.216.34', addr]).image('https://img.lidlplus.com/m.png', { lidlPlus: true }), code(/private_host/), addr);
  // lidl.pt: only product images under /assets/
  await assert.rejects(site.image('https://www.lidl.pt/q/search?q=x'), code(/host/));
  await assert.rejects(site.image('https://www.lidl.pt/p/a/p1'), code(/host/));
  // the body is streamed and cut off past 5 MB even without a Content-Length
  let pulled = 0;
  const endless = new LidlSite(db, (async () => new Response(new ReadableStream({
    pull(c) { pulled += 65536; if (pulled > 200 * 1024 * 1024) c.close(); else c.enqueue(new Uint8Array(65536)); },
  }), { status: 200 })) as typeof fetch, noWait);
  await assert.rejects(endless.image('https://www.lidl.pt/assets/x.png'), code(/too_big/));
  assert.ok(pulled < MAX_IMAGE_BYTES + 512 * 1024, `stopped after ${pulled} bytes, not 200 MB`);
  assert.equal(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'jpg');
  assert.equal(sniffImage(Buffer.from('RIFF0000WEBPVP8 ', 'latin1')), 'webp');
  assert.equal(sniffImage(Buffer.from('GIF89a')), null);
});
