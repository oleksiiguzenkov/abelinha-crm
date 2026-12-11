// Lidl Plus HTTP core (Task 1): app headers, lastUpdate stamps, the shared rate slot, the shared access token, timeouts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, TEST_ENV, NOW } from './helpers.ts';
import { deriveKey } from '../src/lib/crypto.ts';
import { secretGet, secretSet } from '../src/domain/kv.ts';
import { claimSlot } from '../src/integrations/lidlSite.ts';
import { lidlAccessToken, LidlPlusHttp, syncLidl, LIDL_TOKEN_URL } from '../src/integrations/lidlPlus.ts';
import { LidlShoppingApi, LidlShoppingError, lidlStamp, LIDL_TIMEOUT_MS, SHOPPING_BASE } from '../src/integrations/lidlShopping.ts';
import { fakeLidlShopping } from '../src/integrations/lidlShoppingFake.ts';
import { createProduct, deleteProduct } from '../src/domain/catalog.ts';
import type { DB } from '../src/db/index.ts';

const KEY = deriveKey(TEST_ENV.APP_SECRET_KEY, 'secrets');
const clockAt = (t: { now: number }, slept: number[] = []) => ({ now: () => t.now, sleep: async (ms: number) => { slept.push(ms); } });

function setup(token = 'ref-0') {
  const db = freshDb();
  if (token) secretSet(db, KEY, 'lidl_refresh_token', token, NOW);
  const fake = fakeLidlShopping();
  const t = { now: NOW };
  const api = new LidlShoppingApi(db, KEY, { fetchFn: fake.fetch, clock: clockAt(t) });
  return { db, fake, api, t };
}

test('requests_carry_app_headers', async () => {
  const { fake, api } = setup();
  await api.lists();
  await api.sync('list-main', 'PT1234', [], []);
  const calls = fake.state.requests.filter((r) => r.url.startsWith(SHOPPING_BASE));
  assert.equal(calls.length, 2);
  for (const r of calls) {
    assert.match(r.headers.authorization, /^Bearer acc-\d+$/);
    assert.equal(r.headers.app, 'com.lidl.eci.lidlplus');
    assert.equal(r.headers['app-version'], '17.11.6');
    assert.equal(r.headers['operating-system'], 'Android');
    assert.equal(r.headers['os-version'], '14');
    assert.equal(r.headers['accept-language'], 'pt');
    assert.equal(r.headers.accept, 'application/json');
    assert.equal(r.headers.country, 'PT');
  }
  assert.equal(calls[0].method, 'GET'); assert.equal(calls[0].url, `${SHOPPING_BASE}/v4/lists`);
  assert.equal(calls[1].method, 'PATCH'); assert.equal(calls[1].url, `${SHOPPING_BASE}/v5/lists/list-main`);
  assert.equal(calls[1].headers['store-id'], 'PT1234');
  assert.deepEqual(calls[1].body, { items: [], list: { itemIds: [], deletedItems: [] } });
});

test('last_update_is_lisbon_wall_time', () => {
  assert.equal(lidlStamp(Date.parse('2026-12-11T12:00:00.000Z')), '2026-12-11T12:00:00.000');
  assert.equal(lidlStamp(Date.parse('2026-07-01T10:00:00.000Z')), '2026-07-01T11:00:00.000');
  // spring-forward 2026-03-29 01:00 UTC: Lisbon jumps from 00:59:59.999 to 02:00:00.000
  assert.equal(lidlStamp(Date.parse('2026-03-29T00:59:59.999Z')), '2026-03-29T00:59:59.999');
  assert.equal(lidlStamp(Date.parse('2026-03-29T01:00:00.000Z')), '2026-03-29T02:00:00.000');
  assert.equal(lidlStamp(Date.parse('2026-12-11T00:00:00.007Z')), '2026-12-11T00:00:00.007');
});

test('rate_slot_boundary', async () => {
  const db = freshDb();
  const t = { now: NOW }; const slept: number[] = [];
  const c = clockAt(t, slept);
  assert.equal(await claimSlot(db, 'lidl_plus_slot', c), 0);
  t.now = NOW + 999;
  assert.equal(await claimSlot(db, 'lidl_plus_slot', c), 1, '999 ms after → waits 1 ms');
  t.now = NOW + 2000; // previous slot was NOW+1000
  assert.equal(await claimSlot(db, 'lidl_plus_slot', c), 0, 'exactly 1000 ms after → no wait');
  assert.deepEqual(slept, [1]);
  // every request of the client goes through the slot: three back-to-back calls at one instant wait 1 s and 2 s
  const s = setup(); const slept2: number[] = [];
  const api = new LidlShoppingApi(s.db, KEY, { fetchFn: s.fake.fetch, clock: clockAt(s.t, slept2) });
  await api.lists(); // token + lists
  await api.lists(); // cached token: lists only
  assert.deepEqual(slept2, [1000, 2000]);
});

test('shared_access_token_cache', async () => {
  const { db, fake, api, t } = setup();
  await api.lists(); await api.lists();
  assert.equal(fake.state.requests.filter((r) => r.url === LIDL_TOKEN_URL).length, 1, 'one refresh, then the cache');
  assert.equal(secretGet(db, KEY, 'lidl_refresh_token'), 'ref-1', 'rotated refresh token stored');
  assert.ok(!JSON.stringify(db.prepare("SELECT value_enc FROM secrets WHERE key = 'lidl_access_token'").get()).includes('acc-1'), 'access token stored encrypted');
  t.now = NOW + 3600_000 - 60_001; await api.lists();
  assert.equal(fake.state.requests.filter((r) => r.url === LIDL_TOKEN_URL).length, 1, 'still cached 60 001 ms before expiry');
  t.now = NOW + 3600_000 - 60_000; await api.lists();
  assert.equal(fake.state.requests.filter((r) => r.url === LIDL_TOKEN_URL).length, 2, 'refreshed at 60 000 ms before expiry');
  // a cached token the server no longer takes: one refresh and one retry, no error
  fake.state.validAccess.clear();
  const lists = await api.lists();
  assert.equal(lists.length, 2);
  assert.equal(fake.state.requests.filter((r) => r.url === LIDL_TOKEN_URL).length, 3);
});

test('refresh_race_rereads_rotated_token', async () => {
  const db = freshDb();
  secretSet(db, KEY, 'lidl_refresh_token', 'old', NOW);
  let calls = 0;
  const f = (async (_u: string | URL | Request, init?: RequestInit) => {
    calls++;
    const sent = new URLSearchParams(String(init?.body)).get('refresh_token');
    if (sent === 'old') { // another process rotated it while this request was in flight
      secretSet(db, KEY, 'lidl_refresh_token', 'new', NOW);
      return new Response('{}', { status: 400 });
    }
    return new Response(JSON.stringify({ access_token: 'A2', refresh_token: 'newer', expires_in: 3600 }), { status: 200 });
  }) as typeof fetch;
  assert.equal(await lidlAccessToken(db, KEY, f, NOW), 'A2');
  assert.equal(calls, 2);
  assert.equal(secretGet(db, KEY, 'lidl_refresh_token'), 'newer');
  // refused and not rotated by anyone: expired, after exactly one request
  const db2 = freshDb(); secretSet(db2, KEY, 'lidl_refresh_token', 'dead', NOW);
  let n2 = 0;
  await assert.rejects(lidlAccessToken(db2, KEY, (async () => { n2++; return new Response('{}', { status: 400 }); }) as typeof fetch, NOW), /expired/);
  assert.equal(n2, 1);
  // no token at all
  await assert.rejects(lidlAccessToken(freshDb(), KEY, (async () => new Response('{}')) as typeof fetch, NOW), /no_token/);
});

test('receipts_sync_uses_shared_token', async () => {
  const db = freshDb();
  secretSet(db, KEY, 'lidl_refresh_token', 'r1', NOW);
  let tokenCalls = 0;
  const f = (async (u: string | URL | Request) => {
    const url = String(u);
    if (url === LIDL_TOKEN_URL) { tokenCalls++; return new Response(JSON.stringify({ access_token: 'T', expires_in: 3600 }), { status: 200 }); }
    if (url.includes('/tickets?')) return new Response(JSON.stringify({ items: [{ id: 't1', date: '2026-12-10T10:00:00' }] }), { status: 200 });
    return new Response(JSON.stringify({ date: '2026-12-10T10:00:00', totalAmount: '2,49', itemsLine: [{ name: 'MANTEIGA S/SAL 250G', originalAmount: '2,49' }] }), { status: 200 });
  }) as typeof fetch;
  const r = await syncLidl(db, new LidlPlusHttp(db, KEY, f), NOW);
  assert.equal(r.drafts, 1);
  // the shopping client reuses the same cached access token: no second refresh
  await lidlAccessToken(db, KEY, f, NOW);
  assert.equal(tokenCalls, 1);
});

test('timeout_aborts_request', async () => {
  assert.equal(LIDL_TIMEOUT_MS, 10_000);
  const s = setup();
  await s.api.lists(); // token cached
  s.fake.state.api = 'hang';
  const api = new LidlShoppingApi(s.db, KEY, { fetchFn: s.fake.fetch, clock: clockAt(s.t), timeoutMs: 30 });
  const started = Date.now();
  await assert.rejects(api.lists(), (e: unknown) => e instanceof LidlShoppingError && e.kind === 'network');
  assert.ok(Date.now() - started < 2000);
  s.fake.state.api = 'neterr';
  await assert.rejects(api.lists(), (e: unknown) => e instanceof LidlShoppingError && e.kind === 'network');
  s.fake.state.api = '500';
  await assert.rejects(api.lists(), (e: unknown) => e instanceof LidlShoppingError && e.kind === 'api');
});

test('probe_removes_only_its_own_item', async () => {
  const { fake, api } = setup();
  await api.sync('list-main', 'PT1', [{ id: 'probe-1', type: 'FreeText', title: 'ABELINHA TESTE', quantity: 1, isChecked: false, lastUpdate: lidlStamp(NOW) }], ['own-1', 'probe-1']);
  const after = await api.removeOwnTestItem('list-main', 'PT1', 'probe-1', lidlStamp(NOW));
  assert.deepEqual(after.itemIds, ['own-1']);
  const del = fake.state.requests.filter((r) => ((r.body as { list?: { deletedItems?: unknown[] } })?.list?.deletedItems ?? []).length > 0);
  assert.equal(del.length, 1);
  assert.deepEqual((del[0].body as { list: { deletedItems: unknown[]; itemIds: string[] } }).list, { itemIds: ['own-1'], deletedItems: [{ itemId: 'probe-1', lastUpdate: '2026-12-11T12:00:00.000' }] });
});

test('product_delete_cascades_mapping', () => {
  const db: DB = freshDb();
  const p = createProduct(db, { name: 'Цукор', base_unit: 'g', pack_qty: 1000, store: 'Lidl', price_cents: 99, price_date: '2026-12-01', group_name: 'Сухе' }, NOW);
  db.prepare('INSERT INTO lidl_list_items(list_id, product_id, item_id, quantity, title, sent_at) VALUES (?,?,?,?,?,?)').run('list-main', p, 'x1', 1, 'AÇÚCAR', NOW);
  deleteProduct(db, p);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM lidl_list_items').get() as { n: number }).n, 0);
});

test('receipts_sync_paced_and_timed', async () => {
  // F3: the worker's receipts client goes through the same 1 req/s slot and timeout as the shopping list
  const db = freshDb();
  secretSet(db, KEY, 'lidl_refresh_token', 'r1', NOW);
  const t = { now: NOW }; const slept: number[] = [];
  const seen: (AbortSignal | null | undefined)[] = [];
  const f = (async (u: string | URL | Request, init?: RequestInit) => {
    seen.push(init?.signal);
    const url = String(u);
    if (url === LIDL_TOKEN_URL) return new Response(JSON.stringify({ access_token: 'T', expires_in: 3600 }), { status: 200 });
    if (url.includes('/tickets?')) return new Response(JSON.stringify({ items: [{ id: 't1', date: '2026-12-10T10:00:00' }] }), { status: 200 });
    return new Response(JSON.stringify({ date: '2026-12-10T10:00:00', itemsLine: [] }), { status: 200 });
  }) as typeof fetch;
  await new LidlPlusHttp(db, KEY, f, clockAt(t, slept)).tickets();
  assert.equal(seen.length, 3, 'token, list, one ticket');
  assert.deepEqual(slept, [1000, 2000], 'one per second through the shared slot');
  assert.ok(seen.every((s) => s instanceof AbortSignal), 'every request has a timeout signal');
  assert.equal(JSON.parse((db.prepare("SELECT value FROM kv WHERE key = 'lidl_plus_slot'").get() as { value: string }).value), NOW + 2000);
  // the shopping client continues from the same slot
  const s2: number[] = [];
  const fake = fakeLidlShopping();
  await new LidlShoppingApi(db, KEY, { fetchFn: fake.fetch, clock: clockAt(t, s2) }).lists().catch(() => {});
  assert.equal(s2[0], 3000);
  // a hung request is cut off by the timeout and reported as a failed sync, not a hang
  const db2 = freshDb(); secretSet(db2, KEY, 'lidl_refresh_token', 'r1', NOW);
  const hang = (async (_u: string | URL | Request, init?: RequestInit) => new Promise<Response>((_r, rej) => {
    const keep = setInterval(() => {}, 1000);
    init?.signal?.addEventListener('abort', () => { clearInterval(keep); rej(init.signal!.reason); });
  })) as typeof fetch;
  const started = Date.now();
  const r = await syncLidl(db2, new LidlPlusHttp(db2, KEY, hang, clockAt({ now: NOW }), 30), NOW);
  assert.equal(r.error, 'error');
  assert.ok(Date.now() - started < 2000);
});
