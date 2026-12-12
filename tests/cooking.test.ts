import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { freshDb, NOW, TODAY, cakeId, withNapoleonRecipe } from './helpers.ts';
import { web, ORIGIN, type Web } from './webkit.ts';
import { cookingList, cookingView, practical, setTick, resetTicks, ticksFor } from '../src/domain/cooking.ts';
import { createOrder, getOrder, deleteOrder, cancelOrder, markPrepaid, stepStatus, closeOrder } from '../src/domain/orders.ts';
import { mergeOrders, unmergeBake, updateBake, mustBake } from '../src/domain/bakes.ts';
import { shoppingList } from '../src/domain/shopping.ts';
import { createProduct, saveRecipe, DomainError, getProduct } from '../src/domain/catalog.ts';
import type { DB } from '../src/db/index.ts';

const ctx = { now: NOW, today: TODAY };
const code = (c: string, status?: number) => (e: unknown) => e instanceof DomainError && e.code === c && (status === undefined || e.status === status);
const order = (db: DB, o: object = {}) => createOrder(db, { cakeId: cakeId(db, 'napoleao-classico'), weightG: 1500, dueDate: '2026-12-19', dueTime: '15:00', clientName: 'Ana', ...o }, ctx).id;
const step = (db: DB, id: number, ...to: ('in_work' | 'ready' | 'issued')[]) => {
  markPrepaid(db, id, 100, getOrder(db, id)!.version, ctx);
  for (const s of to) stepStatus(db, id, s, getOrder(db, id)!.version, ctx);
};
const shopNeed = (db: DB, productId: number) => shoppingList(db, TODAY, '2027-01-31').groups.flatMap((g) => g.items).find((i) => i.productId === productId)!.need;
const tickCount = (db: DB) => (db.prepare('SELECT COUNT(*) n FROM cooking_ticks').get() as { n: number }).n;

// ---------- domain

test('cooking_list_contents', () => {
  const db = freshDb(); withNapoleonRecipe(db);
  const a = order(db, { weightG: 1500, clientName: 'Ana' });
  const b = order(db, { weightG: 1000, clientName: 'Rita', dueDate: '2026-12-20' });
  const c = order(db, { weightG: 1200, clientName: 'Joana', dueDate: '2026-12-20' });
  const { bakeId } = mergeOrders(db, [b, c], ctx);
  const rows = cookingList(db, TODAY).flatMap((g) => g.rows);
  assert.deepEqual(rows.map((r) => `${r.target.kind}${r.target.id}`), [`order${a}`, `bake${bakeId}`]);
  const ro = rows[0];
  assert.deepEqual([ro.cakeName, ro.weightG, ro.dueDate, ro.dueTime, ro.orders.map((o) => o.client)], ['Наполеон класичний', 1500, '2026-12-19', '15:00', ['Ana']]);
  const rb = rows[1];
  assert.equal(rb.weightG, 2200, 'the merged cake once, its total weight');
  assert.deepEqual(rb.orders.map((o) => [o.id, o.client]), [[b, 'Rita'], [c, 'Joana']]);
  assert.equal(rb.href, `/cooking/bake/${bakeId}`);
  assert.deepEqual(cookingList(freshDb(), TODAY), [], 'empty list when nothing to bake');
});

test('cooking_list_hides_done', () => {
  const db = freshDb();
  const keep = order(db);
  const inWork = order(db); step(db, inWork, 'in_work');
  const ready = order(db); step(db, ready, 'in_work', 'ready');
  const issued = order(db); step(db, issued, 'in_work', 'ready', 'issued');
  const closed = order(db); step(db, closed, 'in_work', 'ready', 'issued'); closeOrder(db, closed, { method: 'cash', realWeightG: 1500 }, getOrder(db, closed)!.version, ctx);
  const cancelled = order(db); cancelOrder(db, cancelled, { kind: 'keep' }, getOrder(db, cancelled)!.version, ctx);
  const m1 = order(db, { cakeId: cakeId(db, 'kyivskiy') }); const m2 = order(db, { cakeId: cakeId(db, 'kyivskiy') });
  const { bakeId } = mergeOrders(db, [m1, m2], ctx);
  const u1 = order(db, { cakeId: cakeId(db, 'kyivskiy'), dueDate: '2026-12-25' }); const u2 = order(db, { cakeId: cakeId(db, 'kyivskiy'), dueDate: '2026-12-25' });
  const gone = mergeOrders(db, [u1, u2], ctx).bakeId; unmergeBake(db, gone, ctx);
  const ids = cookingList(db, TODAY).flatMap((g) => g.rows).map((r) => `${r.target.kind}${r.target.id}`);
  assert.deepEqual(ids.sort(), [`order${keep}`, `order${inWork}`, `bake${bakeId}`, `order${u1}`, `order${u2}`].sort());
  // a merged cake whose orders are all ready is done
  for (const id of [m1, m2]) step(db, id, 'in_work', 'ready');
  assert.ok(!cookingList(db, TODAY).flatMap((g) => g.rows).some((r) => r.target.kind === 'bake'));
});

test('cooking_list_groups_boundaries', () => {
  const db = freshDb();
  const overdue = order(db, { dueDate: '2026-12-11' });
  db.prepare("UPDATE orders SET due_date = '2026-12-10' WHERE id = ?").run(overdue);
  const today = order(db, { dueDate: '2026-12-11' });
  const tomorrow = order(db, { dueDate: '2026-12-12' });
  const later = order(db, { dueDate: '2026-12-13' });
  const g = cookingList(db, TODAY);
  assert.deepEqual(g.map((x) => [x.label, x.rows.map((r) => r.target.id)]), [['Прострочено', [overdue]], ['Сьогодні', [today]], ['Завтра', [tomorrow]], ['Пізніше', [later]]]);
});

test('cooking_matches_shopping', () => {
  for (const grams of [1500, 1333]) {
    const db = freshDb(); const r = withNapoleonRecipe(db);
    const id = order(db, { weightG: grams });
    const v = cookingView(db, { kind: 'order', id });
    for (const p of [r.butter, r.cream, r.eggs]) {
      const line = v.lines.find((l) => l.productId === p)!;
      assert.equal(line.need, shopNeed(db, p), `product ${p} at ${grams} g: same need as the shopping list`);
      if (line.baseUnit !== 'pcs') assert.equal(line.amount.value, Math.round(shopNeed(db, p)), 'whole grams equal the rounded shopping need');
    }
  }
  const db = freshDb(); const r = withNapoleonRecipe(db);
  const id = order(db, { weightG: 1333 });
  const butter = cookingView(db, { kind: 'order', id }).lines.find((l) => l.productId === r.butter)!;
  assert.deepEqual([butter.amount.text, butter.amount.exact], ['400 г', '399,9 г']);
});

test('cooking_bake_sums_orders', () => {
  const db = freshDb(); const r = withNapoleonRecipe(db);
  const a = order(db, { weightG: 1000 }); const b = order(db, { weightG: 1200, clientName: 'Rita' });
  const { bakeId } = mergeOrders(db, [a, b], ctx);
  let v = cookingView(db, { kind: 'bake', id: bakeId });
  const butter = v.lines.find((l) => l.productId === r.butter)!;
  assert.ok(Math.abs(butter.need - 300 * 2.2) < 1e-9, `${butter.need} = 300 × 2,2`);
  assert.equal(butter.amount.text, '660 г');
  assert.equal(v.lines.find((l) => l.productId === r.eggs)!.amount.text, '11 шт', '5 × 2,2 = 11');
  for (const p of [r.butter, r.cream, r.eggs]) assert.equal(v.lines.find((l) => l.productId === p)!.need, shopNeed(db, p));
  assert.equal(v.ordersSumG, null, 'no note while the cake weight is the sum');
  assert.deepEqual(v.orders.map((o) => o.id), [a, b]);
  updateBake(db, bakeId, { weightG: 2500 }, mustBake(db, bakeId).version, ctx);
  v = cookingView(db, { kind: 'bake', id: bakeId });
  assert.equal(v.ordersSumG, 2200);
  assert.equal(v.lines.find((l) => l.productId === r.butter)!.need, shopNeed(db, r.butter), 'still the shopping-list amount');
});

test('cooking_rounding_rules', () => {
  const t = (n: number, u: string) => { const p = practical(n, u); return [p.text, p.exact]; };
  assert.deepEqual(t(9.94, 'g'), ['9,9 г', '9,94 г']);
  assert.deepEqual(t(9.95, 'g'), ['10 г', '9,95 г']);
  assert.deepEqual(t(10, 'g'), ['10 г', null]);
  assert.deepEqual(t(10.4, 'g'), ['10 г', '10,4 г']);
  assert.deepEqual(t(10.5, 'ml'), ['11 мл', '10,5 мл']);
  assert.deepEqual(t(9.9, 'g'), ['9,9 г', null]);
  assert.deepEqual(t(1250, 'g'), ['1\u00a0250 г', null]);
  assert.deepEqual(t(2, 'pcs'), ['2 шт', null]);
  assert.deepEqual(t(2.0000000001, 'pcs'), ['2 шт', null]);
  assert.deepEqual(t(2.01, 'pcs'), ['3 шт', '2,01 шт']);
  assert.deepEqual(t(0.3 * 3, 'g'), ['0,9 г', null], 'floating noise is not "rounded"');
});

test('cooking_ticks_follow_target', () => {
  const db = freshDb(); const r = withNapoleonRecipe(db);
  const a = order(db, { clientName: 'Ana' }); const b = order(db, { clientName: 'Ana' });
  setTick(db, { kind: 'order', id: a }, `p${r.butter}`, true, NOW);
  setTick(db, { kind: 'order', id: a }, `p${r.butter}`, true, NOW);
  assert.equal(tickCount(db), 1, 'the same tick twice is one row');
  assert.deepEqual([...ticksFor(db, { kind: 'order', id: b })], [], 'same cake, same client name, another order: no ticks');
  assert.equal(cookingView(db, { kind: 'order', id: a }).lines.find((l) => l.productId === r.butter)!.ticked, true);
  deleteOrder(db, a, getOrder(db, a)!.version);
  assert.equal(tickCount(db), 0, 'deleted with its order');
  const c = order(db); const d = order(db);
  setTick(db, { kind: 'order', id: c }, `p${r.eggs}`, true, NOW);
  const { bakeId } = mergeOrders(db, [c, d], ctx);
  assert.equal(cookingView(db, { kind: 'bake', id: bakeId }).lines.some((l) => l.ticked), false, 'a merged cake starts unticked');
  assert.throws(() => setTick(db, { kind: 'order', id: c }, `p${r.eggs}`, true, NOW), code('moved', 409), 'its orders are cooked through the bake');
  // a repeated product gets its own key; an unknown key is refused
  const flour = createProduct(db, { name: 'Борошно', base_unit: 'g', pack_qty: 1000, store: 'Lidl', price_cents: 99 }, NOW);
  saveRecipe(db, cakeId(db, 'kyivskiy'), { summary: '', steps: [], items: [{ productId: flour, rawName: '', qty: 100 }, { productId: flour, rawName: '', qty: 50 }] }, { manual: true }, NOW);
  const k = order(db, { cakeId: cakeId(db, 'kyivskiy') });
  assert.deepEqual(cookingView(db, { kind: 'order', id: k }).lines.map((l) => l.key), [`p${flour}`, `p${flour}#2`]);
  setTick(db, { kind: 'order', id: k }, `p${flour}#2`, true, NOW);
  assert.deepEqual(cookingView(db, { kind: 'order', id: k }).lines.map((l) => l.ticked), [false, true]);
  assert.throws(() => setTick(db, { kind: 'order', id: k }, 'p999999', true, NOW), code('item', 400));
  resetTicks(db, { kind: 'order', id: k });
  assert.equal(ticksFor(db, { kind: 'order', id: k }).size, 0);
  void getProduct;
});

// ---------- web

const snapshot = (w: Web) => JSON.stringify([
  w.db.prepare('SELECT id, version, weight_g, qty, updated_at FROM orders ORDER BY id').all(),
  w.db.prepare('SELECT id, version, weight_g, updated_at FROM bakes ORDER BY id').all(),
  w.db.prepare('SELECT * FROM cooking_ticks ORDER BY id').all(),
]);

test('cooking_whatif_saves_nothing', async () => {
  const w = await web(); withNapoleonRecipe(w.db);
  const id = order(w.db, { weightG: 1500 });
  const before = snapshot(w);
  const r = await w.get(`/cooking/order/${id}?w=3`);
  assert.equal(r.status, 200);
  assert.match(r.body, /900 г/, '300 g × 3 kg');
  assert.match(r.body, /нічого не збережено/);
  assert.equal(snapshot(w), before, 'the what-if wrote nothing');
  const plain = await w.get(`/cooking/order/${id}`);
  assert.match(plain.body, /450 г/); assert.doesNotMatch(plain.body, /900 г/);
});

test('cooking_whatif_bounds', async () => {
  const w = await web(); withNapoleonRecipe(w.db);
  const id = order(w.db);
  for (const [v, status] of [['0', 400], ['0,001', 200], ['1000', 200], ['1000,001', 400], ['abc', 400]] as const) {
    const r = await w.get(`/cooking/order/${id}?w=${encodeURIComponent(v)}`);
    assert.equal(r.status, status, `w=${v}`);
    if (status === 400) { assert.match(r.body, /id="e-w"/); assert.match(r.body, /450 г/, 'normal amounts stay'); assert.match(r.body, /<title>Помилка:/); }
  }
  const egg = createProduct(w.db, { name: 'Білок', base_unit: 'pcs', pack_qty: 10, store: 'Lidl', price_cents: 200 }, NOW);
  const pav = cakeId(w.db, 'mini-pavlova');
  saveRecipe(w.db, pav, { summary: '', steps: [], items: [{ productId: egg, rawName: '', qty: 0.5 }] }, { manual: true }, NOW);
  const p = createOrder(w.db, { cakeId: pav, qty: 6, dueDate: '2026-12-19', dueTime: '15:00', clientName: 'Rita' }, ctx).id;
  const page = await w.get(`/cooking/order/${p}`);
  assert.match(page.body, /Інша кількість, шт/); assert.match(page.body, /3 шт/);
  for (const [v, status] of [['0', 400], ['1', 200], ['1000', 200], ['1001', 400], ['1,5', 400]] as const) assert.equal((await w.get(`/cooking/order/${p}?w=${encodeURIComponent(v)}`)).status, status, `qty ${v}`);
  assert.match((await w.get(`/cooking/order/${p}?w=7`)).body, /4 шт/, '0,5 × 7 = 3,5 → 4');
});

test('cooking_header_and_notes', async () => {
  const w = await web(); withNapoleonRecipe(w.db);
  const id = order(w.db, { weightG: 1500, clientName: 'Ana Header' });
  const r = await w.get(`/cooking/order/${id}`);
  assert.match(r.body, /<h1>Наполеон класичний<\/h1>/);
  assert.match(r.body, /1,5\sкг/);
  assert.match(r.body, /15:00/);
  assert.match(r.body, new RegExp(`href="/orders/${id}">Ana Header`));
  assert.match(r.body, /Як готувати/); assert.match(r.body, /Спекти коржі/); assert.match(r.body, /Листкові коржі/);
  saveRecipe(w.db, cakeId(w.db, 'napoleao-classico'), { summary: '', steps: [], items: [{ productId: null, rawName: 'Цукор', qty: 100 }] }, { manual: true }, NOW);
  const r2 = await w.get(`/cooking/order/${id}`);
  assert.doesNotMatch(r2.body, /Як готувати/);
  assert.match(r2.body, /Цукор/); assert.match(r2.body, /150 г/);
  // a merged cake names and links each order
  const a = order(w.db, { weightG: 1000, clientName: 'Rita M' }); const b = order(w.db, { weightG: 1200, clientName: 'Joana M' });
  const { bakeId } = mergeOrders(w.db, [a, b], ctx);
  const rb = await w.get(`/cooking/bake/${bakeId}`);
  assert.match(rb.body, new RegExp(`href="/orders/${a}">Rita M`)); assert.match(rb.body, new RegExp(`href="/orders/${b}">Joana M`));
  assert.match(rb.body, new RegExp(`href="/bakes/${bakeId}"`)); assert.match(rb.body, /2,2\sкг/);
});

test('cooking_no_recipe', async () => {
  const w = await web();
  const kyiv = cakeId(w.db, 'kyivskiy');
  const id = order(w.db, { cakeId: kyiv });
  const r = await w.get(`/cooking/order/${id}`);
  assert.equal(r.status, 200);
  assert.match(r.body, /Рецепта ще немає/);
  assert.match(r.body, new RegExp(`href="/recipes/${kyiv}/edit"`));
  assert.doesNotMatch(r.body, /data-tick/);
});

test('cooking_ticks_persist_and_guard', async () => {
  const w = await web(); const r = withNapoleonRecipe(w.db);
  const a = order(w.db); const b = order(w.db);
  const page0 = await w.get(`/cooking/order/${a}`);
  assert.match(page0.body, /<button class="check" type="submit" aria-pressed="false" aria-label="Взято: Масло 82%"/, 'a 44 px tick button with the ingredient in its name');
  const t1 = await w.post(`/cooking/order/${a}/tick`, { item: `p${r.butter}`, value: '1' });
  assert.equal(t1.status, 303); assert.equal(t1.location, `/cooking/order/${a}`);
  assert.match((await w.get(`/cooking/order/${a}`)).body, /aria-pressed="true" aria-label="Зняти позначку: Масло 82%"/, 'read back after reload');
  assert.doesNotMatch((await w.get(`/cooking/order/${b}`)).body, /aria-pressed="true"/, 'another order keeps its own ticks');
  await w.post(`/cooking/order/${a}/tick`, { item: `p${r.butter}`, value: '1' });
  assert.equal(tickCount(w.db), 1, 'the same post twice is one tick');
  const json = await w.app.inject({ method: 'POST', url: `/cooking/order/${a}/tick`, headers: { cookie: w.cookie, origin: ORIGIN, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, payload: `item=p${r.eggs}&value=1` });
  assert.equal(json.statusCode, 200); assert.equal(JSON.parse(json.body).ticked, true);
  assert.equal((await w.post(`/cooking/order/${a}/tick`, { item: `p${r.eggs}`, value: '0' })).status, 303);
  assert.deepEqual([...ticksFor(w.db, { kind: 'order', id: a })], [`p${r.butter}`], 'value=0 unticks');
  assert.equal((await w.post(`/cooking/order/${a}/tick`, { item: 'p999999', value: '1' })).status, 400);
  assert.equal((await w.post(`/cooking/order/${a}/tick`, { item: `p${r.butter}`, value: '2' })).status, 400);
  assert.equal((await w.post('/cooking/bake/999999/tick', { item: `p${r.butter}`, value: '1' })).status, 404);
  assert.equal((await w.post(`/cooking/order/${a}/tick`, { item: `p${r.cream}`, value: '1' }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await w.post(`/cooking/order/${a}/tick`, { item: `p${r.cream}`, value: '1' }, { origin: null })).status, 403);
  assert.equal(ticksFor(w.db, { kind: 'order', id: a }).has(`p${r.cream}`), false, 'nothing stored by a forged post');
  // the what-if survives a no-JS tick
  assert.equal((await w.post(`/cooking/order/${a}/tick`, { item: `p${r.cream}`, value: '1', w: '2,5' })).location, `/cooking/order/${a}?w=2%2C5`);
  // «Скинути» clears only this cake
  await w.post(`/cooking/order/${b}/tick`, { item: `p${r.butter}`, value: '1' });
  assert.equal((await w.post(`/cooking/order/${a}/reset`, {})).status, 303);
  assert.equal(ticksFor(w.db, { kind: 'order', id: a }).size, 0); assert.equal(ticksFor(w.db, { kind: 'order', id: b }).size, 1);
  // cancelled: no ticks offered, a tick is refused
  cancelOrder(w.db, b, { kind: 'keep' }, getOrder(w.db, b)!.version, ctx);
  const cp = await w.get(`/cooking/order/${b}`);
  assert.match(cp.body, /скасовано/i); assert.doesNotMatch(cp.body, /data-tick/);
  assert.equal((await w.post(`/cooking/order/${b}/tick`, { item: `p${r.butter}`, value: '1' })).status, 409);
  assert.equal((await w.post(`/cooking/order/${b}/reset`, {})).status, 409);
});

test('cooking_buttons_present', async () => {
  const w = await web(); withNapoleonRecipe(w.db);
  const a = order(w.db); const b = order(w.db); const c = order(w.db);
  assert.match((await w.get(`/orders/${a}`)).body, new RegExp(`href="/cooking/order/${a}"[^>]*>.*Приготування`));
  const { bakeId } = mergeOrders(w.db, [b, c], ctx);
  assert.match((await w.get(`/bakes/${bakeId}`)).body, new RegExp(`href="/cooking/bake/${bakeId}"`));
  assert.match((await w.get('/more')).body, /href="\/cooking"/);
  const list = await w.get('/cooking');
  assert.equal(list.status, 200);
  assert.match(list.body, new RegExp(`href="/cooking/order/${a}"`)); assert.match(list.body, new RegExp(`href="/cooking/bake/${bakeId}"`));
  const empty = await (await web()).get('/cooking');
  assert.match(empty.body, /Нічого готувати/);
});

test('cooking_redirects', async () => {
  const w = await web(); withNapoleonRecipe(w.db);
  const a = order(w.db); const b = order(w.db);
  const single = getOrder(w.db, a)!.bake_id!;
  const r1 = await w.get(`/cooking/bake/${single}`);
  assert.equal(r1.status, 303); assert.equal(r1.headers.location, `/cooking/order/${a}`);
  const { bakeId } = mergeOrders(w.db, [a, b], ctx);
  const r2 = await w.get(`/cooking/order/${a}?w=3`);
  assert.equal(r2.status, 303); assert.equal(r2.headers.location, `/cooking/bake/${bakeId}?w=3`);
  assert.equal((await w.get('/cooking/order/999999')).status, 404);
  assert.equal((await w.get('/cooking/bake/999999')).status, 404);
  assert.equal((await w.get('/cooking/order/abc')).status, 404);
});

test('cooking_wakelock_hook', async () => {
  const w = await web(); withNapoleonRecipe(w.db);
  const id = order(w.db);
  const r = await w.get(`/cooking/order/${id}`);
  assert.match(r.body, /data-wakelock/);
  assert.doesNotMatch(String(r.headers['permissions-policy'] ?? ''), /screen-wake-lock=\(\)/);
  const js = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(js, /'wakeLock' in navigator/);
  assert.match(js, /navigator\.wakeLock\.request\('screen'\)/);
  assert.match(js, /visibilitychange/);
  assert.match(js, /try \{ if \(document\.visibilityState === 'visible'/, 'the request is inside a try');
});

// ---------- review F1 / F2

test('product_name_cap_200', async () => {
  const w = await web();
  const n200 = 'Б'.repeat(200); const n201 = 'Б'.repeat(201);
  const ok = await w.post('/prices', { name: n200, unit: 'g', pack: '100', store: 'Lidl' });
  assert.equal(ok.status, 303);
  const id = Number(/\/prices\/(\d+)/.exec(ok.location)![1]);
  assert.equal(getProduct(w.db, id)!.name, n200);
  const bad = await w.post('/prices', { name: n201, unit: 'g', pack: '100', store: 'Lidl' });
  assert.equal(bad.status, 400); assert.match(bad.body, /Назва до 200 символів/); assert.match(bad.body, /id="e-name"/);
  assert.equal((await w.post(`/prices/${id}`, { name: n201, pack: '100', store: 'Lidl' })).status, 400);
  const q = await w.post('/products/quick', { name: 'В'.repeat(201), unit: 'g' });
  assert.equal(q.status, 400);
  // a product stored with a longer name (before the cap) stays editable while its name is unchanged
  const long = 'Д'.repeat(250);
  const lid = createProduct(w.db, { name: long, base_unit: 'g', pack_qty: 500, store: 'Lidl', price_cents: 100 }, NOW);
  const form = await w.get(`/prices/${lid}`);
  assert.match(form.body, /maxlength="250"/);
  const edit = await w.post(`/prices/${lid}`, { name: long, pack: '500', store: 'Lidl', price: '1,99' });
  assert.equal(edit.status, 303);
  assert.deepEqual([getProduct(w.db, lid)!.name, getProduct(w.db, lid)!.price_cents], [long, 199]);
  assert.equal((await w.post(`/prices/${lid}`, { name: 'Е'.repeat(201), pack: '500', store: 'Lidl' })).status, 400, 'a changed name follows the cap');
  assert.equal(getProduct(w.db, lid)!.name, long);
});

test('product_price_cap', async () => {
  const w = await web();
  const ok = await w.post('/prices', { name: 'Шафран', unit: 'g', pack: '1', store: 'Lidl', price: '10 000,00' });
  assert.equal(ok.status, 303);
  const id = Number(/\/prices\/(\d+)/.exec(ok.location)![1]);
  assert.equal(getProduct(w.db, id)!.price_cents, 1_000_000);
  const n0 = (w.db.prepare('SELECT COUNT(*) n FROM products').get() as { n: number }).n;
  const bad = await w.post('/prices', { name: 'Ваніль', unit: 'g', pack: '1', store: 'Lidl', price: '10000,01' });
  assert.equal(bad.status, 400); assert.match(bad.body, /Ціна упаковки — до 10 000 €/); assert.match(bad.body, /id="e-price"/);
  assert.equal((w.db.prepare('SELECT COUNT(*) n FROM products').get() as { n: number }).n, n0, 'nothing stored');
  assert.equal((await w.post(`/prices/${id}`, { name: 'Шафран', pack: '1', store: 'Lidl', price: '10000,01' })).status, 400);
  assert.equal(getProduct(w.db, id)!.price_cents, 1_000_000);
  assert.equal((await w.post('/products/quick', { name: 'Ваніль', unit: 'g', pack: '1', price: '10000,01' })).status, 400);
});
