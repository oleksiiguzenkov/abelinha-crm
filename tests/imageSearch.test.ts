// The client of the picture search service (SerpApi Google Images) and the rules for its pictures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeImages, parseImages, SerpApiImages, ImageSearchError, FAKE_KEY, solidPng, type ImageSearchFailure } from '../src/integrations/imageSearch.ts';
import { imageSize } from '../src/lib/imageMeta.ts';
import { plainJpeg } from './photoFixtures.ts';

const why = async (p: Promise<unknown>): Promise<ImageSearchError> => { try { await p; } catch (e) { assert.ok(e instanceof ImageSearchError); return e; } return assert.fail('no error'); };

test('request_shape', async () => {
  const f = fakeImages(); const calls: RequestInit[] = [];
  const s = new SerpApiImages(FAKE_KEY, ((u: string, i: RequestInit) => { calls.push(i); return f.fetch(u, i); }) as typeof fetch);
  assert.equal((await s.search('Manteiga Mimosa & cia 250 g Portugal')).length, 12);
  const u = new URL(f.state.urls[0]);
  assert.equal(u.origin + u.pathname, 'https://serpapi.com/search');
  assert.deepEqual(Object.fromEntries(u.searchParams), { engine: 'google_images', q: 'Manteiga Mimosa & cia 250 g Portugal', gl: 'pt', hl: 'pt', safe: 'active', api_key: FAKE_KEY });
  assert.deepEqual([calls[0].method ?? 'GET', calls[0].body, calls[0].redirect], ['GET', undefined, 'error'], 'nothing but the words goes out, and the key never follows a redirect');
  assert.deepEqual(await s.check(), { left: 249 });
  assert.equal(new URL(f.state.urls[1]).pathname, '/account.json');
});

test('answers_and_failures', async () => {
  const f = fakeImages(); const s = new SerpApiImages(FAKE_KEY, f.fetch);
  assert.deepEqual(await s.search('nada'), [], 'nothing found is not an error');
  const cases: [Partial<typeof f.state>, ImageSearchFailure][] = [[{ mode: 'quota' }, 'quota'], [{ mode: 'busy' }, 'busy'], [{ mode: '500' }, 'failed'], [{ mode: 'neterr' }, 'failed'], [{ mode: 'ok', key: 'other' }, 'key']];
  for (const [state, code] of cases) { Object.assign(f.state, state); const e = await why(s.search('x')); assert.equal(e.why, code); assert.ok(!`${e.message}${e.stack}${JSON.stringify(e)}`.includes(FAKE_KEY), 'no key in the error'); assert.equal(e.cause, undefined); }
  const reply = (status: number, body: string) => new SerpApiImages(FAKE_KEY, (async () => new Response(body, { status })) as typeof fetch).search('x');
  for (const [status, body, code] of [[403, '{"error":"Account deleted"}', 'key'], [200, 'not json', 'failed'], [200, '{"error":"Something broke"}', 'failed'], [200, 'null', 'failed']] as const) assert.equal((await why(reply(status, body))).why, code);
  assert.deepEqual(await reply(200, '{"images_results":[]}'), []);
  Object.assign(f.state, { mode: 'hang', key: FAKE_KEY }); assert.equal((await why(s.search('x', AbortSignal.timeout(30)))).why, 'failed');
});

test('unusable_results_are_left_out', () => {
  const ok = (n: number, o: Record<string, unknown> = {}) => ({ title: `T${n}`, source: `S${n}`, link: 'https://shop.pt/x', thumbnail: `https://t.pt/${n}`, original: `https://f.pt/${n}`, original_width: 600, original_height: 600, ...o });
  const many = (n: number) => parseImages({ images_results: Array.from({ length: n }, (_x, i) => ok(i)) }).length;
  assert.deepEqual([many(11), many(12), many(13)], [11, 12, 12]);
  const one = (o: Record<string, unknown>) => parseImages({ images_results: [ok(1, o)] }).length;
  assert.equal(one({ original_width: 299, original_height: 299 }), 0); assert.equal(one({ original_width: 300, original_height: 20 }), 1);
  assert.equal(one({ original_width: undefined, original_height: undefined }), 1, 'no size told: judged after the download');
  for (const bad of ['http://f.pt/1', 'data:image/png;base64,AA', 'javascript:alert(1)', 'https://u:p@f.pt/1', '', 5, null]) { assert.equal(one({ original: bad }), 0, String(bad)); assert.equal(one({ thumbnail: bad }), 0, String(bad)); }
  assert.equal(parseImages({ images_results: [ok(1), ok(1)] }).length, 1, 'the same picture once');
  assert.equal(parseImages({ images_results: [ok(1, { source: '' })] })[0].site, 'shop.pt');
  for (const junk of [null, 5, {}, { images_results: 'x' }, { images_results: [null, 4, {}] }]) assert.deepEqual(parseImages(junk), []);
});

test('picture_size', async () => {
  assert.deepEqual(imageSize(solidPng(299, 120, [1, 2, 3])), { w: 299, h: 120 });
  const j = imageSize(await plainJpeg()); assert.ok(j && j.w > 0 && j.h > 0);
  const webp = (kind: string, put: (b: Buffer) => void) => { const b = Buffer.alloc(40); b.write('RIFF', 0); b.write('WEBP', 8); b.write(kind, 12); put(b); return imageSize(b); };
  assert.deepEqual(webp('VP8X', (b) => { b.writeUIntLE(639, 24, 3); b.writeUIntLE(479, 27, 3); }), { w: 640, h: 480 });
  assert.deepEqual(webp('VP8 ', (b) => { b.writeUInt16LE(640, 26); b.writeUInt16LE(480, 28); }), { w: 640, h: 480 });
  assert.deepEqual(webp('VP8L', (b) => { b.writeUInt32LE((479 << 14) | 639, 21); }), { w: 640, h: 480 });
  assert.equal(imageSize(Buffer.from([0xff, 0xd8, 0xff])), null); assert.equal(imageSize(Buffer.from('GIF89a')), null);
});
