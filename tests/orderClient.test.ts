// An order is never without a client (owner 2026-12-18, spec 2026-12-18-abelinha-questions «Added by the owner during the build»). A34–A40.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { eraseClient } from '../src/domain/privacy.ts';
import { NOW, freshDb, cakeId } from './helpers.ts';
import { web, ORIGIN } from './webkit.ts';
import { vweb, shop } from './voicekit.ts';
import { createOrder, closeOrder, mustOrder, orderEvents, setOrderClient, requireClient } from '../src/domain/orders.ts';
import { createClient } from '../src/domain/clients.ts';
import { getSettings } from '../src/domain/settings.ts';
import { DomainError } from '../src/domain/catalog.ts';

const TODAY = '2026-12-11';
const ctx = { now: NOW, today: TODAY };
const form = (cake: number, extra: Record<string, string> = {}) => ({ form_token: crypto.randomUUID(), cakeId: String(cake), weight: '1,5', dueDate: '2026-12-19', clientName: 'Rita', packaging: '', decor: '', decorLabel: '', notes: '', op: 'save', ...extra });
const orders = (db: ReturnType<typeof freshDb>) => (db.prepare('SELECT COUNT(*) AS n FROM orders').get() as { n: number }).n;
const clientOf = (db: ReturnType<typeof freshDb>, id: number) => (db.prepare('SELECT c.name FROM orders o LEFT JOIN clients c ON c.id = o.client_id WHERE o.id = ?').get(id) as { name: string | null }).name;
/** a closed order whose client was lost (as order № 6 on the server) */
function closedWithoutClient(db: ReturnType<typeof freshDb>): number {
  const id = createOrder(db, { cakeId: cakeId(db, 'medovyk-chay'), weightG: 1500, dueDate: '2026-12-19', clientName: 'Тимчасова' }, ctx).id;
  closeOrder(db, id, { realWeightG: 1500, method: 'cash' }, mustOrder(db, id).version, { ...ctx, settings: getSettings(db) });
  db.prepare('UPDATE orders SET client_id = NULL WHERE id = ?').run(id);
  return id;
}

test('client required on create', async () => {
  const w = await web(); const cake = cakeId(w.db, 'medovyk-chay');
  for (const blank of ['', '   ']) {
    const r = await w.post('/orders', form(cake, { clientName: blank }));
    assert.equal(r.status, 400);
    assert.match(r.body, /Вкажіть клієнта — замовлення не може бути без клієнта/);
    assert.match(r.body, /<title>Помилка: /);
  }
  assert.equal(orders(w.db), 0, 'nothing was created');
  const ok = await w.post('/orders', form(cake, { clientName: 'Rita' }));
  assert.equal(ok.status, 303);
  assert.equal(clientOf(w.db, Number(ok.location.split('/')[2].split('?')[0])), 'Rita');
  // the one rule every entry point calls
  assert.throws(() => requireClient({ clientName: ' ' }), (e: unknown) => e instanceof DomainError && e.code === 'client' && e.field === 'clientName');
  assert.doesNotThrow(() => requireClient({ chatId: 3 }));
  assert.doesNotThrow(() => requireClient({ clientId: 1 }));
});

test('edit requires and changes the client', async () => {
  const w = await web(); const cake = cakeId(w.db, 'medovyk-chay');
  const id = createOrder(w.db, { cakeId: cake, weightG: 1500, dueDate: '2026-12-19', clientName: 'Rita' }, ctx).id;
  const edit = (extra: Record<string, string>) => w.post(`/orders/${id}`, { ...form(cake), version: String(mustOrder(w.db, id).version), ...extra });
  const bad = await edit({ clientName: '' });
  assert.equal(bad.status, 400); assert.match(bad.body, /Вкажіть клієнта/);
  assert.equal(clientOf(w.db, id), 'Rita');
  assert.equal((await edit({ clientName: 'Марія' })).status, 303);
  const o = mustOrder(w.db, id);
  assert.equal(clientOf(w.db, id), 'Марія'); assert.equal(o.due_date.length, 10); assert.equal((w.db.prepare('SELECT due_time FROM orders WHERE id = ?').get(id) as { due_time: string }).due_time, '', 'orders have no time (2026-12-18)');
  assert.ok(orderEvents(w.db, id).some((e) => e.text === 'клієнт: Марія.'));
});

test('closed order client can be set', async () => {
  const w = await web(); const id = closedWithoutClient(w.db);
  const before = mustOrder(w.db, id);
  const page = (await w.get(`/orders/${id}`)).body;
  assert.match(page, new RegExp(`<a href="/orders/${id}/client">Клієнт не вказано — додати</a>`));
  assert.ok(!page.includes('без клієнта'));
  assert.equal((await w.get(`/orders/${id}/edit`)).status, 303, 'the rest of a closed order stays locked');
  const form1 = (await w.get(`/orders/${id}/client`)).body;
  assert.match(form1, /ціна, вага й оплати закритого замовлення не змінюються/);
  const r = await w.post(`/orders/${id}/client`, { clientName: 'Марія', version: String(before.version) });
  assert.equal(r.status, 303); assert.equal(r.location, `/orders/${id}?t=updated`);
  const after = mustOrder(w.db, id);
  assert.equal(clientOf(w.db, id), 'Марія');
  for (const k of ['status', 'final_price_cents', 'final_cost_cents', 'real_weight_g', 'prepaid_cents', 'balance_paid_cents', 'snapshot', 'closed_at'] as const) assert.deepEqual(after[k], before[k], k);
  assert.ok(orderEvents(w.db, id).some((e) => e.text === 'клієнт: Марія (додано після закриття).'));
  // with a client a closed order still offers the change
  assert.match((await w.get(`/orders/${id}`)).body, new RegExp(`href="/orders/${id}/client">Змінити клієнта`));
  // an old version (another device) writes nothing
  const stale = await w.post(`/orders/${id}/client`, { clientName: 'Олена', version: String(before.version) });
  assert.equal(stale.status, 409); assert.equal(clientOf(w.db, id), 'Марія');
  // blank → refused, nothing changes
  const blank = await w.post(`/orders/${id}/client`, { clientName: ' ', version: String(after.version) });
  assert.equal(blank.status, 400); assert.equal(clientOf(w.db, id), 'Марія');
});

test('client by name links or asks', () => {
  const db = freshDb();
  const id = createOrder(db, { cakeId: cakeId(db, 'medovyk-chay'), weightG: 1500, dueDate: '2026-12-19', clientName: 'Rita' }, ctx).id;
  const olena = createClient(db, 'Олена', '', NOW);
  const n = (db.prepare('SELECT COUNT(*) AS n FROM clients').get() as { n: number }).n;
  setOrderClient(db, id, { name: 'олена' }, mustOrder(db, id).version, ctx);
  assert.equal(mustOrder(db, id).client_id, olena, 'the existing client, matched without case');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM clients').get() as { n: number }).n, n, 'no duplicate client');
  createClient(db, 'Ана', '', NOW); createClient(db, 'Ана', '', NOW);
  assert.throws(() => setOrderClient(db, id, { name: 'Ана' }, mustOrder(db, id).version, ctx), (e: unknown) => e instanceof DomainError && e.code === 'client_ambiguous');
  assert.equal(mustOrder(db, id).client_id, olena);
  // the same client again: nothing written
  const v = mustOrder(db, id).version;
  setOrderClient(db, id, { clientId: olena }, v, ctx);
  assert.equal(mustOrder(db, id).version, v);
});

test('no clientless wording anywhere', async () => {
  const w = await web(); const id = closedWithoutClient(w.db);
  const open = createOrder(w.db, { cakeId: cakeId(w.db, 'medovyk-chay'), weightG: 1500, dueDate: '2026-12-19', clientName: 'X' }, ctx).id;
  w.db.prepare('UPDATE orders SET client_id = NULL WHERE id = ?').run(open);
  for (const url of ['/', '/orders', '/orders?status=closed', `/orders/${id}`, `/orders/${open}`, `/orders/${open}/close`]) {
    const b = (await w.get(url)).body;
    assert.ok(!b.includes('без клієнта'), url);
  }
  assert.match((await w.get('/orders?status=all')).body, /Клієнт не вказано/);
});

test('voice sets the client of a closed order', async () => {
  const w = await vweb(); const s = shop(w.db);
  const id = closedWithoutClient(w.db);
  const r = await w.turn('впиши клієнтку Марія в замовлення', { action: 'order_edit', orderNo: id, field: 'client', client2: 'Марія' });
  assert.equal(r.card?.title, 'Змінити клієнта');
  assert.ok(r.card!.lines.includes('Новий клієнт — Марія (новий запис у клієнтах)'));
  assert.equal(clientOf(w.db, id), null, 'nothing before the tap');
  const c = await w.confirm(r.card!.token);
  assert.equal(c.say, 'Клієнта записано.');
  assert.equal(clientOf(w.db, id), 'Марія');
  assert.ok(orderEvents(w.db, id).some((e) => e.text === 'клієнт: Марія (додано після закриття) — через Абелінью.'));
  // asked when the name is missing; the answer fills it
  const q = await w.turn('зміни клієнта', { action: 'order_edit', orderNo: s.miraOrder, field: 'client' });
  assert.equal(q.say, 'Хто клієнт цього замовлення?');
  const a = await w.turn('Олена', { kind: 'answer', client: 'Олена' }, q.dialog);
  assert.ok(a.card!.lines.includes('Новий клієнт — Олена'));
  // a new order without a client: she asks for whom
  const n = await w.turn('новий заказ медовик', { action: 'order_create', cake: 'Медовик', weightKg: 1, relDays: 2 });
  assert.equal(n.say, 'Для кого замовлення?');
});

// review round 1 F1: a typed name on create goes through the same rule as the client edit
test('create links the existing client by name', async () => {
  const w = await vweb(); const cake = cakeId(w.db, 'medovyk-chay');
  const count = () => (w.db.prepare('SELECT COUNT(*) AS n FROM clients').get() as { n: number }).n;
  const id1 = Number((await w.post('/orders', form(cake, { clientName: 'Міра' }))).location.split('/')[2].split('?')[0]);
  const n = count();
  const r2 = await w.post('/orders', form(cake, { clientName: '  міра ' }));
  assert.equal(r2.status, 303);
  const id2 = Number(r2.location.split('/')[2].split('?')[0]);
  assert.equal(count(), n, 'no second «Міра»');
  assert.equal(mustOrder(w.db, id2).client_id, mustOrder(w.db, id1).client_id);
  // two clients with one name → refused with the edit's message, nothing stored
  createClient(w.db, 'Ана', '', NOW); createClient(w.db, 'Ана', '', NOW);
  const orders0 = orders(w.db); const c0 = count();
  const amb = await w.post('/orders', form(cake, { clientName: 'Ана' }));
  assert.equal(amb.status, 400);
  assert.match(amb.body, /Кілька клієнтів мають таке імʼя — допишіть прізвище/);
  assert.equal(orders(w.db), orders0); assert.equal(count(), c0);
  // an erased client never matches: a new one is made
  const dir = path.dirname(w.mediaDir);
  const miraId = mustOrder(w.db, id1).client_id!;
  eraseClient(w.db, miraId, { mediaDir: w.mediaDir, ledger: path.join(dir, 'erasures.jsonl') }, NOW);
  const r3 = await w.post('/orders', form(cake, { clientName: 'Міра' }));
  assert.equal(r3.status, 303);
  const c3 = mustOrder(w.db, Number(r3.location.split('/')[2].split('?')[0])).client_id!;
  assert.notEqual(c3, miraId);
  // Абелінья: a said name that is one existing client → that client
  const s = await w.turn('нове замовлення', { action: 'order_create', cake: 'Медовик', weightKg: 1.5, relDays: 8, hour: 15, client: 'Міра' });
  assert.ok(s.card, s.say);
  await w.confirm(s.card!.token);
  const last = (w.db.prepare('SELECT client_id FROM orders ORDER BY id DESC LIMIT 1').get() as { client_id: number }).client_id;
  assert.equal(last, c3);
});

// review round 1 F2: an erased client's open order is still edited and closed, without «додати»
test('erased client order still editable', async () => {
  const w = await vweb(); const cake = cakeId(w.db, 'medovyk-chay');
  const id = createOrder(w.db, { cakeId: cake, weightG: 1500, dueDate: '2026-12-19', clientName: 'Зоя' }, ctx).id;
  eraseClient(w.db, mustOrder(w.db, id).client_id!, { mediaDir: w.mediaDir, ledger: path.join(path.dirname(w.mediaDir), 'erasures.jsonl') }, NOW);
  assert.equal(mustOrder(w.db, id).anonymized, 1);
  const page = (await w.get(`/orders/${id}`)).body;
  assert.match(page, /Клієнта видалено/);
  assert.ok(!page.includes('Клієнт не вказано — додати'));
  assert.match((await w.get('/orders')).body, /Клієнта видалено/);
  const r = await w.post(`/orders/${id}`, { ...form(cake, { clientName: '' }), version: String(mustOrder(w.db, id).version) });
  assert.equal(r.status, 303, r.body.slice(0, 200));
  assert.equal((w.db.prepare('SELECT due_time FROM orders WHERE id = ?').get(id) as { due_time: string }).due_time, '');
  assert.equal(mustOrder(w.db, id).client_id, null);
  // a normal order still needs one
  const other = createOrder(w.db, { cakeId: cake, weightG: 1500, dueDate: '2026-12-19', clientName: 'Ліля' }, ctx).id;
  assert.equal((await w.post(`/orders/${other}`, { ...form(cake, { clientName: '' }), version: String(mustOrder(w.db, other).version) })).status, 400);
  // Абелінья: a time is answered honestly, nothing changes (2026-12-18); then close it
  const v0 = mustOrder(w.db, id).version;
  const e = await w.turn('перенеси на шосту', { action: 'order_edit', orderNo: id, field: 'time', hour: 18 });
  assert.equal(e.card, undefined); assert.equal(e.say, 'Час у замовленнях не ведемо — лише дату.');
  assert.equal(mustOrder(w.db, id).version, v0); assert.equal((w.db.prepare('SELECT due_time FROM orders WHERE id = ?').get(id) as { due_time: string }).due_time, '');
  const c = await w.turn('закрий замовлення', { action: 'order_close', orderNo: id, weightKg: 1.5, method: 'cash' });
  assert.ok(c.card, c.say);
  assert.equal((await w.confirm(c.card!.token)).status, 200);
  assert.equal(mustOrder(w.db, id).status, 'closed');
});

// review round 1 (2) F4: a form body that does not decode is refused, for every form, nothing stored
test('undecodable form body refused', async () => {
  const w = await web(); const id = closedWithoutClient(w.db);
  const v = mustOrder(w.db, id).version;
  const send = (url: string, payload: string) => w.app.inject({ method: 'POST', url, headers: { cookie: w.cookie, origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, payload });
  const r = await send(`/orders/${id}/client`, `clientName=%E0%A4%A&version=${v}`);
  assert.equal(r.statusCode, 400);
  assert.equal(clientOf(w.db, id), null);
  assert.equal((w.db.prepare("SELECT COUNT(*) AS n FROM clients WHERE name LIKE '%\\%%' ESCAPE '\\'").get() as { n: number }).n, 0);
  // another form too (the parser is shared)
  const before = orders(w.db);
  assert.equal((await send('/orders', 'cakeId=1&clientName=%ZZ')).statusCode, 400);
  assert.equal(orders(w.db), before);
  // a valid body still works, «+» and %-escapes decoded, repeated keys kept
  const ok = await send(`/orders/${id}/client`, `clientName=%D0%9C%D0%B0%D1%80%D1%96%D1%8F+%D0%9A.&version=${v}`);
  assert.equal(ok.statusCode, 303); assert.equal(clientOf(w.db, id), 'Марія К.');
});

// review round 1 (2) F5: the new client route has the guards of its siblings
test('order client route guards', async () => {
  const w = await web(); const id = closedWithoutClient(w.db);
  for (const method of ['PUT', 'DELETE', 'PATCH'] as const) {
    const r = await w.app.inject({ method, url: `/orders/${id}/client`, headers: { cookie: w.cookie, origin: ORIGIN } });
    assert.equal(r.statusCode, 405, method); assert.match(String(r.headers.allow), /GET/); assert.match(String(r.headers.allow), /POST/);
  }
  const anon = await web({ login: false });
  const g = await anon.app.inject({ method: 'GET', url: `/orders/${id}/client` });
  assert.equal(g.statusCode, 303); assert.match(String(g.headers.location), /^\/login/);
  const p = await anon.app.inject({ method: 'POST', url: `/orders/${id}/client`, headers: { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, payload: 'clientName=X&version=1' });
  assert.equal(p.statusCode, 401);
  const v = String(mustOrder(w.db, id).version);
  assert.equal((await w.post(`/orders/${id}/client`, { clientName: 'Чужа', version: v }, { origin: null })).status, 403);
  assert.equal((await w.post(`/orders/${id}/client`, { clientName: 'Чужа', version: v }, { origin: 'https://evil.example' })).status, 403);
  assert.equal(clientOf(w.db, id), null, 'nothing written by a refused request');
  assert.equal((await w.get(`/orders/${id}/client`)).status, 200);
});
