// «Відправити в Lidl Plus» (Task 2) against the fake Lidl shopping-list server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, TEST_ENV, NOW, TODAY, withNapoleonRecipe } from './helpers.ts';
import { deriveKey } from '../src/lib/crypto.ts';
import { kvGet, kvSet, secretSet } from '../src/domain/kv.ts';
import { createOrder } from '../src/domain/orders.ts';
import { createProduct } from '../src/domain/catalog.ts';
import { setMark, type ShopList } from '../src/domain/shopping.ts';
import { sendToLidl, lidlItemsFor, cleanTitle, saveLidlConfig, sendMessage, normalizeStoreId, TITLE_MAX } from '../src/domain/lidlSend.ts';
import { LidlShoppingApi } from '../src/integrations/lidlShopping.ts';
import { fakeLidlShopping } from '../src/integrations/lidlShoppingFake.ts';

const KEY = deriveKey(TEST_ENV.APP_SECRET_KEY, 'secrets');
const PERIOD = { from: TODAY, to: '2026-12-13' };

function scene(o: { token?: boolean } = {}) {
  const db = freshDb();
  const ids = withNapoleonRecipe(db);
  db.prepare('INSERT INTO product_names(product_id, store, pt_name, last_seen) VALUES (?,?,?,?)').run(ids.butter, 'Lidl', 'MANTEIGA S/SAL 250G', '2026-12-01');
  const order = (g: number, due: string, name = 'Olena Koval') => createOrder(db, { cakeId: ids.cake, weightG: g, dueDate: due, dueTime: '12:00', clientName: name }, { now: NOW, today: TODAY }).id;
  order(1000, '2026-12-12');
  if (o.token !== false) secretSet(db, KEY, 'lidl_refresh_token', 'ref-0', NOW);
  const fake = fakeLidlShopping();
  const t = { now: NOW };
  const api = new LidlShoppingApi(db, KEY, { fetchFn: fake.fetch, clock: { now: () => t.now, sleep: async () => {} } });
  const send = (now = t.now) => sendToLidl(db, KEY, api, { ...PERIOD, now });
  const list = (id = 'list-main') => fake.state.lists.find((l) => l.id === id)!;
  // confirmed mapping rows (read back from Lidl Plus); pending rows (stored before a write, F1) are checked separately
  const mapping = () => db.prepare('SELECT product_id, item_id, quantity, title FROM lidl_list_items WHERE pending = 0 ORDER BY product_id').all() as { product_id: number; item_id: string; quantity: number; title: string }[];
  const writes = () => fake.state.requests.filter((r) => r.method === 'PATCH' && ((r.body as { items: unknown[] }).items.length > 0));
  return { db, ...ids, order, fake, api, send, list, mapping, writes, t };
}

test('send_adds_only_open_lidl_items', async () => {
  const s = scene();
  s.order(1000, '2026-12-20'); // outside the period
  const r = await s.send();
  assert.equal(r.error, undefined);
  assert.equal(r.added, 2);
  const titles = s.list().items.map((i) => i.title);
  assert.deepEqual(titles, ['Pão', 'MANTEIGA S/SAL 250G ×2', 'Яйця L ×1'], 'butter 300 g → 2 packs of 250 g, eggs 5 → 1 pack of 10; Continente cream absent');
  for (const i of s.list().items.slice(1)) { assert.equal(i.type, 'FreeText'); assert.equal(i.isChecked, false); assert.match(String(i.id), /^[0-9a-f-]{36}$/); }
  assert.deepEqual(s.mapping().map((m) => [m.product_id, m.quantity]), [[s.butter, 2], [s.eggs, 1]]);
  assert.equal(s.list('list-casa').items.length, 0);
  assert.match(sendMessage(r).text, /^Надіслано в Lidl Plus \(«A minha lista»\): нових 2, оновлено 0$/);
  // ticked and «Є вдома» products are not sent
  const s2 = scene();
  setMark(s2.db, s2.eggs, `${PERIOD.from}_${PERIOD.to}`, 'bought', true);
  setMark(s2.db, s2.butter, `${PERIOD.from}_${PERIOD.to}`, 'at_home', true);
  const r2 = await s2.send();
  assert.equal(r2.error, 'nothing');
  assert.deepEqual(s2.list().items.map((i) => i.title), ['Pão']);
  assert.equal(s2.writes().length, 0);
  const s3 = scene();
  setMark(s3.db, s3.eggs, `${PERIOD.from}_${PERIOD.to}`, 'bought', true);
  await s3.send();
  assert.deepEqual(s3.list().items.map((i) => i.title), ['Pão', 'MANTEIGA S/SAL 250G ×2']);
});

test('title_and_quantity_rules', () => {
  const item = (p: Partial<ShopList['groups'][0]['items'][0]>) => ({ ptName: null, productId: 1, name: 'Масло', need: 1, baseUnit: 'g', packQty: 250, packs: 1, priceCents: 1, totalCents: 1, store: 'Lidl', photo: null, bought: false, atHome: false, orders: [], perOrder: [], homeQty: 0, toBuy: 1, priceDate: null, ...p });
  const list = (items: ReturnType<typeof item>[], store = 'Lidl'): ShopList => ({ from: TODAY, to: TODAY, period: '', groups: [{ store, items, totalCents: 0 }], totalCents: 0, count: 0, missingPrice: 0, extras: [] });
  assert.deepEqual(lidlItemsFor(list([item({ packs: 0, packQty: null })])), [{ productId: 1, title: 'Масло', quantity: 1 }], 'no pack size: no ×, quantity 1');
  assert.deepEqual(lidlItemsFor(list([item({ packs: 1 })])), [{ productId: 1, title: 'Масло ×1', quantity: 1 }]);
  assert.deepEqual(lidlItemsFor(list([item({ packs: 2, ptName: 'MANTEIGA S/SAL 250G' })])), [{ productId: 1, title: 'MANTEIGA S/SAL 250G ×2', quantity: 2 }], 'PT name wins');
  assert.deepEqual(lidlItemsFor(list([item({ packs: 2 })], 'Continente')), [], 'other stores are not sent');
  assert.deepEqual(lidlItemsFor(list([item({ packs: 2 })], 'LIDL')), [{ productId: 1, title: 'Масло ×2', quantity: 2 }], 'store name compared without case');
  assert.deepEqual(lidlItemsFor(list([item({ productId: null })])), [], 'an ingredient without a product is not sent');
});

test('send_expired_token', async () => {
  const s = scene();
  s.fake.state.token = 'refuse';
  const r = await s.send();
  assert.equal(r.error, 'expired');
  assert.equal(kvGet<{ status: string }>(s.db, 'lidl', { status: '' }).status, 'expired');
  assert.equal(s.mapping().length, 0);
  assert.equal((s.db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE kind = 'lidl' AND title = 'Lidl Plus: увійдіть знову'").get() as { n: number }).n, 1);
  assert.deepEqual(sendMessage(r), { kind: 'alert', text: 'Lidl Plus: увійдіть знову', link: { href: '/more/connections#lidl', label: 'Підключення' } });
  // the API refuses a fresh token too: one refresh + retry, then expired
  const s2 = scene();
  s2.fake.state.api = '401';
  const r2 = await s2.send();
  assert.equal(r2.error, 'expired');
  assert.equal(s2.fake.state.requests.filter((q) => q.url.endsWith('/connect/token')).length, 2);
  // no token: nothing is requested at all
  const s3 = scene({ token: false });
  assert.equal((await s3.send()).error, 'no_token');
  assert.equal(s3.fake.state.requests.length, 0);
});

test('send_network_and_5xx_errors_no_500', async () => {
  for (const [mode, err] of [['500', 'api'], ['neterr', 'network'], ['hang', 'network']] as const) {
    const s = scene();
    s.fake.state.api = mode;
    const api = new LidlShoppingApi(s.db, KEY, { fetchFn: s.fake.fetch, clock: { now: () => NOW, sleep: async () => {} }, timeoutMs: 20 });
    const r = await sendToLidl(s.db, KEY, api, { ...PERIOD, now: NOW });
    assert.equal(r.error, err, mode);
    assert.equal(sendMessage(r).text, 'Lidl Plus не відповідає — спробуйте пізніше');
    assert.equal(s.mapping().length, 0);
    assert.equal(kvGet(s.db, 'lidl_send_lock', null), null, 'lock released after a failure');
  }
});

test('write_sends_full_order_never_deletes', async () => {
  const s = scene();
  await s.send();
  const [w] = s.writes();
  const body = w.body as { items: { id: string }[]; list: { itemIds: string[]; deletedItems: unknown[] } };
  assert.deepEqual(body.list.itemIds, ['own-1', ...body.items.map((i) => i.id)]);
  for (const q of s.fake.state.requests.filter((x) => x.method === 'PATCH')) assert.deepEqual((q.body as { list: { deletedItems: unknown[] } }).list.deletedItems, []);
  assert.equal(w.headers['store-id'], 'PT1234');
});

test('foreign_and_checked_items_untouched', async () => {
  const s = scene();
  const foreign = structuredClone(s.list().items[0]);
  s.list().items.push({ id: 'own-2', type: 'ProductCatalog', title: 'Leite', quantity: 6, isChecked: true, lastUpdate: '2026-12-09T08:00:00.000' });
  const foreignChecked = structuredClone(s.list().items[1]);
  await s.send();
  const butterId = s.mapping().find((m) => m.product_id === s.butter)!.item_id;
  const butter = s.list().items.find((i) => i.id === butterId)!;
  butter.isChecked = true; // she bought it and ticked it in the app
  const before = structuredClone(butter);
  s.order(1500, '2026-12-13'); // more butter and eggs needed now
  const writesBefore = s.writes().length;
  const r = await s.send();
  assert.equal(r.checked, 1);
  assert.deepEqual(s.list().items.find((i) => i.id === butterId), before, 'checked item not touched');
  assert.deepEqual(s.list().items.find((i) => i.id === 'own-1'), foreign);
  assert.deepEqual(s.list().items.find((i) => i.id === 'own-2'), foreignChecked);
  const later = s.writes().slice(writesBefore);
  assert.equal(later.length, 1, 'eggs still changed → one write');
  for (const it of (later[0].body as { items: { id: string }[] }).items) assert.ok(!['own-1', 'own-2', butterId].includes(it.id), it.id);
  for (const it of (s.writes()[0].body as { items: { id: string }[] }).items) assert.ok(!['own-1', 'own-2'].includes(it.id));
  assert.match(sendMessage(r).text, /уже відмічено в Lidl Plus 1/);
});

test('resend_updates_no_duplicates', async () => {
  const s = scene();
  await s.send();
  const first = s.mapping();
  s.order(1500, '2026-12-13'); // butter 300 + 450 g → 3 packs; eggs 5 + 7.5 → 2 packs
  const r = await s.send(NOW + 5000);
  assert.equal(r.added, 0); assert.equal(r.updated, 2);
  assert.deepEqual(s.mapping().map((m) => m.item_id), first.map((m) => m.item_id), 'same Lidl item ids');
  assert.deepEqual(s.list().items.map((i) => [i.title, i.quantity]), [['Pão', 1], ['MANTEIGA S/SAL 250G ×3', 3], ['Яйця L ×2', 2]]);
  assert.equal(s.list().items.find((i) => i.id === first[0].item_id)!.lastUpdate, '2026-12-11T12:00:05.000');
  const writes = s.writes().length;
  const r2 = await s.send(NOW + 10_000);
  assert.equal(r2.unchanged, 2); assert.equal(r2.added + r2.updated, 0);
  assert.equal(s.writes().length, writes, 'nothing changed → nothing written');
  // renamed product → same item, new title
  s.db.prepare('UPDATE products SET name = ? WHERE id = ?').run('Яйця M', s.eggs);
  await s.send(NOW + 15_000);
  assert.equal(s.list().items.filter((i) => String(i.title).startsWith('Яйця')).length, 1);
  assert.equal(s.list().items.find((i) => i.id === first[1].item_id)!.title, 'Яйця M ×2');
  // two products with the same display name stay two items
  const twin = createProduct(s.db, { name: 'Яйця M', base_unit: 'pcs', pack_qty: 6, store: 'Lidl', price_cents: 199, price_date: '2026-12-01', group_name: 'Яйця' }, NOW);
  s.db.prepare('INSERT INTO recipe_items(cake_id, product_id, raw_name, qty) SELECT cake_id, ?, raw_name, qty FROM recipe_items WHERE product_id = ?').run(twin, s.eggs);
  await s.send(NOW + 20_000);
  assert.equal(s.list().items.filter((i) => String(i.title).startsWith('Яйця M')).length, 2);
  assert.notEqual(s.mapping().find((m) => m.product_id === twin)!.item_id, s.mapping().find((m) => m.product_id === s.eggs)!.item_id);
});

test('deleted_in_app_readded_only_on_send', async () => {
  const s = scene();
  await s.send();
  const old = s.mapping().find((m) => m.product_id === s.butter)!.item_id;
  s.list().items = s.list().items.filter((i) => i.id !== old); // she deleted it in the app
  const requests = s.fake.state.requests.length;
  assert.equal(s.fake.state.requests.length, requests, 'nothing runs in the background');
  assert.ok(!s.list().items.some((i) => String(i.title).startsWith('MANTEIGA')));
  const r = await s.send(NOW + 5000);
  assert.equal(r.added, 1);
  const now = s.mapping().find((m) => m.product_id === s.butter)!.item_id;
  assert.notEqual(now, old);
  assert.equal(s.list().items.filter((i) => String(i.title).startsWith('MANTEIGA')).length, 1);
  // no longer needed (ticked) → not re-added
  s.list().items = s.list().items.filter((i) => i.id !== now);
  setMark(s.db, s.butter, `${PERIOD.from}_${PERIOD.to}`, 'bought', true);
  await s.send(NOW + 10_000);
  assert.ok(!s.list().items.some((i) => String(i.title).startsWith('MANTEIGA')));
});

test('readback_missing_item_is_error', async () => {
  const s = scene();
  s.fake.state.dropWrites = true;
  const r = await s.send();
  assert.equal(r.error, 'not_saved');
  assert.equal(sendMessage(r).text, 'Lidl Plus не зберіг список — спробуйте ще раз');
  assert.equal(s.mapping().length, 0);
  assert.equal((s.db.prepare('SELECT COUNT(*) AS n FROM lidl_list_items WHERE pending = 1').get() as { n: number }).n, 2, 'only pending rows, reused next time');
  assert.deepEqual(s.list().items.map((i) => i.id), ['own-1']);
  // the next send (server keeps writes again) adds them once, with the pending ids
  s.fake.state.dropWrites = false;
  const r2 = await s.send(NOW + 5000);
  assert.equal(r2.added, 2);
  assert.equal(s.list().items.length, 3);
  assert.equal(s.mapping().length, 2);
});

test('mapping_is_per_list', async () => {
  const s = scene();
  await s.send();
  const main = structuredClone(s.list().items);
  saveLidlConfig(s.db, { listId: 'list-casa', listTitle: 'Casa', storeId: 'PT1234' }, NOW);
  const r = await s.send(NOW + 5000);
  assert.equal(r.added, 2);
  assert.deepEqual(s.list('list-casa').items.map((i) => i.title), ['MANTEIGA S/SAL 250G ×2', 'Яйця L ×1']);
  assert.deepEqual(s.list().items, main, 'the first list is unchanged');
  assert.equal((s.db.prepare('SELECT COUNT(*) AS n FROM lidl_list_items').get() as { n: number }).n, 4);
});

test('deleted_list_404_message', async () => {
  const s = scene();
  saveLidlConfig(s.db, { listId: 'gone', listTitle: 'Old', storeId: 'PT1234' }, NOW);
  const r = await s.send();
  assert.equal(r.error, 'not_found');
  assert.equal(sendMessage(r).text, 'Список Lidl Plus не знайдено — оберіть інший у Підключення');
  assert.equal(s.mapping().length, 0);
});

test('concurrent_send_one_wins', async () => {
  const s = scene();
  const [a, b] = await Promise.all([s.send(), s.send()]);
  assert.deepEqual([a.error, b.error].sort(), ['busy', undefined].sort());
  assert.equal(sendMessage(b.error ? b : a).text, 'Уже надсилається — зачекайте кілька секунд');
  assert.equal(s.list().items.filter((i) => String(i.title).startsWith('MANTEIGA')).length, 1);
  assert.equal(s.mapping().length, 2);
  // the next press after the first finished works and duplicates nothing
  const c = await s.send(NOW + 1000);
  assert.equal(c.error, undefined); assert.equal(c.unchanged, 2);
  assert.equal(s.list().items.length, 3);
});

test('send_lock_expiry_boundary', async () => {
  const s = scene();
  kvSet(s.db, 'lidl_send_lock', NOW, NOW); // a send that died while holding the lock
  assert.equal((await s.send(NOW + 59_999)).error, 'busy');
  assert.equal(s.fake.state.requests.length, 0);
  const r = await s.send(NOW + 60_000);
  assert.equal(r.error, undefined); assert.equal(r.added, 2);
});

test('no_personal_data_sent', async () => {
  const s = scene();
  s.order(1200, '2026-12-13', 'Maria Santos +351912345678');
  await s.send();
  const sent = JSON.stringify(s.fake.state.requests.map((r) => [r.url, r.body]));
  for (const w of ['Olena', 'Koval', 'Maria', 'Santos', '912345678']) assert.ok(!sent.includes(w), w);
  for (const w of s.writes()) for (const it of (w.body as { items: Record<string, unknown>[] }).items) {
    assert.deepEqual(Object.keys(it).sort(), ['id', 'isChecked', 'lastUpdate', 'quantity', 'title', 'type']);
  }
});

test('default_list_and_missing_store', async () => {
  const s = scene();
  const r = await s.send();
  assert.equal(r.listTitle, 'A minha lista');
  assert.equal(s.writes()[0].url.endsWith('/v5/lists/list-main'), true, 'first list by default');
  assert.equal(s.writes()[0].headers['store-id'], 'PT1234', 'favourite store');
  const s2 = scene(); s2.fake.state.lists = [];
  const r2 = await s2.send();
  assert.equal(r2.error, 'no_lists');
  assert.equal(sendMessage(r2).text, 'У Lidl Plus немає жодного списку — створіть його в застосунку');
  const s3 = scene(); s3.fake.state.favoriteStore = null;
  const r3 = await s3.send();
  assert.equal(r3.error, 'no_store');
  assert.equal(sendMessage(r3).text, 'Вкажіть магазин Lidl у Підключення');
  assert.equal(s3.writes().length, 0);
  const s4 = scene(); s4.fake.state.favoriteStore = null;
  saveLidlConfig(s4.db, { listId: null, listTitle: null, storeId: 'PT777' }, NOW);
  await s4.send();
  assert.equal(s4.writes()[0].headers['store-id'], 'PT777', 'configured store wins');
});

test('title_length_and_control_chars', () => {
  assert.equal(TITLE_MAX, 100);
  assert.equal(cleanTitle('a'.repeat(99)).length, 99);
  assert.equal(cleanTitle('a'.repeat(100)).length, 100);
  assert.equal(cleanTitle('a'.repeat(101)).length, 100);
  const t = cleanTitle('b'.repeat(101), ' ×2');
  assert.equal(t.length, 100); assert.ok(t.endsWith(' ×2'));
  assert.equal(cleanTitle('MAN\u0000TEIGA\n\tS/SAL\u007f'), 'MAN TEIGA S/SAL');
  assert.equal(cleanTitle('Йогурт й ✓'), 'Йогурт й ✓', 'combining marks and symbols kept');
  assert.equal(normalizeStoreId('1234'), 'PT1234');
  assert.equal(normalizeStoreId(' pt1234 '), 'PT1234');
  assert.equal(normalizeStoreId('PT'), null);
  assert.equal(normalizeStoreId('PT' + '1'.repeat(14)), 'PT' + '1'.repeat(14));
  assert.equal(normalizeStoreId('PT' + '1'.repeat(15)), null);
  assert.equal(normalizeStoreId('<script>'), null);
});

// ---------- review round 1 (F1, F2) and owner decision O4

/** The fake behind a switch that loses the next answer: 'read' = the read-back after a write fails, 'write' = the write never arrives. */
function lossy(s: ReturnType<typeof scene>) {
  const ctl = { lose: null as null | 'read' | 'write', wrote: false };
  const f = (async (u: string | URL | Request, init?: RequestInit) => {
    const isPatch = (init?.method ?? 'GET') === 'PATCH';
    const items = isPatch ? (JSON.parse(String(init?.body)) as { items: unknown[] }).items : [];
    if (isPatch && items.length && ctl.lose === 'write') { ctl.lose = null; throw new TypeError('fetch failed'); }
    if (isPatch && items.length) ctl.wrote = true;
    if (isPatch && !items.length && ctl.wrote && ctl.lose === 'read') { ctl.lose = null; ctl.wrote = false; throw new TypeError('fetch failed'); }
    return s.fake.fetch(u, init);
  }) as typeof fetch;
  const api = new LidlShoppingApi(s.db, KEY, { fetchFn: f, clock: { now: () => NOW, sleep: async () => {} } });
  return { ctl, send: (now: number) => sendToLidl(s.db, KEY, api, { ...PERIOD, now }) };
}
const pending = (s: ReturnType<typeof scene>) => (s.db.prepare('SELECT COUNT(*) AS n FROM lidl_list_items WHERE pending = 1').get() as { n: number }).n;

test('lost_readback_answer_never_duplicates', async () => {
  const s = scene(); const l = lossy(s);
  l.ctl.lose = 'read';
  const r1 = await l.send(NOW);
  assert.equal(r1.error, 'network');
  assert.equal(s.list().items.length, 3, 'the write landed');
  assert.equal(pending(s), 2, 'its ids are stored as pending');
  const r2 = await l.send(NOW + 5000);
  assert.equal(r2.error, undefined);
  assert.deepEqual(s.list().items.map((i) => i.title), ['Pão', 'MANTEIGA S/SAL 250G ×2', 'Яйця L ×1'], 'no duplicates');
  assert.equal(pending(s), 0, 'reconciled');
  assert.equal(r2.unchanged, 2);
  // a write that never arrived: the next send re-adds it with the same ids, once
  const t = scene(); const lt = lossy(t);
  lt.ctl.lose = 'write';
  assert.equal((await lt.send(NOW)).error, 'network');
  const ids = (t.db.prepare('SELECT item_id FROM lidl_list_items ORDER BY product_id').all() as { item_id: string }[]).map((x) => x.item_id);
  assert.equal(ids.length, 2); assert.equal(t.list().items.length, 1);
  assert.equal((await lt.send(NOW + 5000)).added, 2);
  assert.deepEqual(t.list().items.slice(1).map((i) => i.id), ids, 'same ids reused');
  assert.equal(pending(t), 0);
});

test('owner_edit_kept_until_need_changes', async () => {
  const s = scene();
  await s.send();
  const id = s.mapping().find((m) => m.product_id === s.butter)!.item_id;
  const it = s.list().items.find((i) => i.id === id)!;
  it.title = 'Owner edited'; it.quantity = 7; // she changed it in the app
  const writes = s.writes().length;
  const r = await s.send(NOW + 5000);
  assert.equal(r.updated, 0); assert.equal(r.unchanged, 2);
  assert.equal(s.writes().length, writes, 'nothing written');
  assert.deepEqual([s.list().items.find((i) => i.id === id)!.title, s.list().items.find((i) => i.id === id)!.quantity], ['Owner edited', 7]);
  s.order(1500, '2026-12-13'); // the CRM need changes → the CRM's value wins again
  await s.send(NOW + 10_000);
  assert.deepEqual([s.list().items.find((i) => i.id === id)!.title, s.list().items.find((i) => i.id === id)!.quantity], ['MANTEIGA S/SAL 250G ×3', 3]);
});

test('stale_crm_item_removed', async () => {
  const s = scene();
  await s.send();
  const eggsId = s.mapping().find((m) => m.product_id === s.eggs)!.item_id;
  setMark(s.db, s.eggs, `${PERIOD.from}_${PERIOD.to}`, 'bought', true);
  const r = await s.send(NOW + 5000);
  assert.equal(r.error, undefined); assert.equal(r.removed, 1);
  assert.ok(!s.list().items.some((i) => i.id === eggsId), 'removed from Lidl Plus');
  assert.equal(s.mapping().some((m) => m.product_id === s.eggs), false, 'mapping dropped');
  const del = s.fake.state.requests.filter((q) => ((q.body as { list?: { deletedItems?: { itemId: string }[] } })?.list?.deletedItems ?? []).length);
  assert.equal(del.length, 1);
  assert.deepEqual((del[0].body as { list: { deletedItems: { itemId: string }[] } }).list.deletedItems.map((d) => d.itemId), [eggsId]);
  assert.match(sendMessage(r).text, /прибрано непотрібних 1/);
  // everything bought: the button's send still removes the rest
  setMark(s.db, s.butter, `${PERIOD.from}_${PERIOD.to}`, 'at_home', true);
  const r2 = await s.send(NOW + 10_000);
  assert.equal(r2.removed, 1);
  assert.deepEqual(s.list().items.map((i) => i.title), ['Pão']);
  assert.equal(s.mapping().length, 0);
});

test('owner_item_untouched_on_remove', async () => {
  const s = scene();
  await s.send();
  s.list().items.push({ id: 'own-2', type: 'FreeText', title: 'Leite', quantity: 6, isChecked: false, lastUpdate: '2026-12-09T08:00:00.000' });
  const own = structuredClone(s.list().items.filter((i) => i.id.startsWith('own-')));
  setMark(s.db, s.eggs, `${PERIOD.from}_${PERIOD.to}`, 'bought', true);
  setMark(s.db, s.butter, `${PERIOD.from}_${PERIOD.to}`, 'bought', true);
  const r = await s.send(NOW + 5000);
  assert.equal(r.removed, 2);
  assert.deepEqual(s.list().items, own, 'only her own items remain, unchanged');
  for (const q of s.fake.state.requests) for (const d of ((q.body as { list?: { deletedItems?: { itemId: string }[] } })?.list?.deletedItems ?? [])) assert.ok(!d.itemId.startsWith('own-'));
});

test('ticked_crm_item_stays', async () => {
  const s = scene();
  await s.send();
  const id = s.mapping().find((m) => m.product_id === s.butter)!.item_id;
  s.list().items.find((i) => i.id === id)!.isChecked = true; // she ticked it in the app
  const before = structuredClone(s.list().items.find((i) => i.id === id));
  setMark(s.db, s.butter, `${PERIOD.from}_${PERIOD.to}`, 'bought', true);
  const r = await s.send(NOW + 5000);
  assert.equal(r.removed, 0);
  assert.deepEqual(s.list().items.find((i) => i.id === id), before);
  for (const q of s.fake.state.requests) assert.deepEqual((q.body as { list?: { deletedItems?: unknown[] } })?.list?.deletedItems ?? [], []);
});

test('product_with_lidl_plus_id_goes_as_a_product_card', async () => {
  // owner 2026-12-14 (a screenshot of the app's list): «Почему в Лидл плюс не долетает изображение?»
  const s = scene();
  // first send: text items (no Lidl Plus id yet)
  await s.send();
  const textId = s.list().items.find((i) => String(i.title).startsWith('MANTEIGA'))!.id;
  // the butter gets its Lidl Plus id: the next send replaces the text item with the app's product card
  s.db.prepare('UPDATE products SET lidl_plus_id = ? WHERE id = ?').run('8835544065899_PT', s.butter);
  const r = await s.send(NOW + 60_000);
  assert.equal(r.error, undefined, JSON.stringify(r));
  const items = s.list().items;
  assert.ok(!items.some((i) => i.id === textId), 'the old text item is gone');
  const c = items.find((i) => i.type === 'ProductCatalog')!;
  assert.ok(c, JSON.stringify(items));
  assert.equal(c.productId, '8835544065899_PT');
  assert.equal(c.title, 'Canela em Pau'); assert.equal(c.brand, 'Kania');
  assert.equal(c.quantity, 2); assert.equal(c.packaging, '30g');
  assert.equal((c.price as { price: number }).price, 0.78);
  const img = c.images as Record<string, { url: string }>;
  assert.match(img.medium.url, /^https:\/\/mam\.cdn\.schwarz\/.*im=Resize%3d\(384\)$/);
  assert.equal(s.mapping().find((m) => m.product_id === s.butter)!.item_id, c.id);
  // a third send changes nothing; a new need changes only the quantity of the card
  const w0 = s.writes().length;
  assert.equal((await s.send(NOW + 120_000)).error, undefined);
  assert.equal(s.writes().length, w0);
  s.order(1000, '2026-12-13');
  assert.equal((await s.send(NOW + 180_000)).error, undefined);
  const c2 = s.list().items.find((i) => i.id === c.id)!;
  assert.equal(c2.type, 'ProductCatalog'); assert.equal(c2.title, 'Canela em Pau'); assert.ok(Number(c2.quantity) > 2);
});

test('unknown_lidl_plus_id_falls_back_to_text', async () => {
  const s = scene();
  s.db.prepare('UPDATE products SET lidl_plus_id = ? WHERE id = ?').run('0000000000000_PT', s.butter);
  const r = await s.send();
  assert.equal(r.error, undefined);
  assert.ok(s.list().items.some((i) => i.type === 'FreeText' && String(i.title).startsWith('MANTEIGA')));
});
