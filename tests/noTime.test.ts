// Orders and cakes have a date only (owner 2026-12-18, spec 2026-12-18-no-order-time). A1–A12, A19–A21.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { NOW, cakeId, freshDb } from './helpers.ts';
import { web } from './webkit.ts';
import { vweb, shop, proposal } from './voicekit.ts';
import { createOrder, mustOrder, updateOrder } from '../src/domain/orders.ts';
import { mergeOrders, mergePreview, unmergeBake, updateBake, mustBake } from '../src/domain/bakes.ts';
import { compatible, checkEntries } from '../src/domain/agreementEntries.ts';
import { confirmProposal, getProposal, proposalInput, jevState } from '../src/domain/proposals.ts';
import { draftReply } from '../src/domain/reply.ts';
import { agreementSchema, SYS_AGREEMENT } from '../src/ai/openai.ts';
import { tick } from '../src/jobs/reminders.ts';
import { listCakes } from '../src/domain/catalog.ts';
import { zonedToUtc } from '../src/lib/time.ts';
import type { AgreementT } from '../src/ai/client.ts';
import type { DB } from '../src/db/index.ts';

const TODAY = '2026-12-11';
const ctx = { now: NOW, today: TODAY };
const timeOf = (db: DB, id: number, table = 'orders') => (db.prepare(`SELECT due_time FROM ${table} WHERE id = ?`).get(id) as { due_time: string }).due_time;
const bakeOf = (db: DB, id: number) => mustOrder(db, id).bake_id!;
const form = (cake: number, extra: Record<string, string> = {}) => ({ form_token: crypto.randomUUID(), cakeId: String(cake), weight: '1,5', dueDate: '2026-12-19', clientName: 'Rita', packaging: '', decor: '', notes: '', op: 'save', ...extra });
const idFrom = (location: string) => Number(/\/orders\/(\d+)/.exec(location)![1]);
/** an order saved before 2026-12-18, with its time still in the row */
function oldOrder(db: DB, o: { cake: number; date?: string; time?: string; client?: string }): number {
  const id = createOrder(db, { cakeId: o.cake, weightG: 1500, dueDate: o.date ?? '2026-12-19', clientName: o.client ?? 'Стара' }, ctx).id;
  db.prepare('UPDATE orders SET due_time = ? WHERE id = ?').run(o.time ?? '14:00', id);
  db.prepare('UPDATE bakes SET due_time = ? WHERE id = ?').run(o.time ?? '14:00', bakeOf(db, id));
  return id;
}

test('order_form_has_no_time', async () => {
  const w = await web(); const cake = cakeId(w.db, 'medovyk-chay');
  const id = oldOrder(w.db, { cake });
  for (const url of ['/orders/new', `/orders/${id}/edit`]) {
    const b = (await w.get(url)).body;
    assert.doesNotMatch(b, /name="dueTime"|type="time"|>Час<|про час/, url);
    assert.match(b, /name="dueDate"/, url);
    assert.match(b, /class="field wide"[^>]*id="f-clientName"|id="f-clientName"/, url);
  }
  // the AI confirm form, also for a card stored with a time
  const s = shop(w.db);
  const pid = proposal(w.db, s.chat, 'new', { cakeId: s.medovyk, cakeName: 'Медовик', weightKg: 2, dueDate: '2026-12-24', dueTime: '15:00' });
  const p = (await w.get(`/proposals/${pid}`)).body;
  assert.doesNotMatch(p, /name="dueTime"|15:00|про час не домовлялись/);
});

test('create_without_time_stores_empty', async () => {
  const w = await web(); const cake = cakeId(w.db, 'medovyk-chay');
  const r = await w.post('/orders', form(cake));
  assert.equal(r.status, 303, r.body.slice(0, 300));
  const id = idFrom(r.location);
  assert.equal(timeOf(w.db, id), ''); assert.equal(timeOf(w.db, bakeOf(w.db, id), 'bakes'), '');
  assert.equal(mustOrder(w.db, id).due_date, '2026-12-19');
});

test('posted_time_is_ignored', async () => {
  const w = await web(); const cake = cakeId(w.db, 'medovyk-chay');
  for (const t of ['15:00', 'xx', '']) {
    const r = await w.post('/orders', form(cake, { dueTime: t, clientName: `T ${t}` }));
    assert.equal(r.status, 303, `${t}: ${r.body.slice(0, 200)}`);
    assert.equal(timeOf(w.db, idFrom(r.location)), '', t);
  }
});

test('edit_old_order_clears_time', async () => {
  const w = await web(); const cake = cakeId(w.db, 'medovyk-chay');
  const id = oldOrder(w.db, { cake });
  const r = await w.post(`/orders/${id}`, { ...form(cake, { weight: '2' }), version: String(mustOrder(w.db, id).version) });
  assert.equal(r.status, 303, r.body.slice(0, 300));
  assert.equal(mustOrder(w.db, id).weight_g, 2000);
  assert.equal(timeOf(w.db, id), ''); assert.equal(timeOf(w.db, bakeOf(w.db, id), 'bakes'), '');
  // the domain too: a patch without a time saves
  updateOrder(w.db, id, { notes: 'ще' }, mustOrder(w.db, id).version, ctx);
  assert.equal(mustOrder(w.db, id).notes, 'ще');
});

test('no_time_on_order_screens', async () => {
  const w = await web({ now: zonedToUtc('2026-12-19', '09:00') }); const cake = cakeId(w.db, 'medovyk-chay');
  const s = shop(w.db);
  const id = oldOrder(w.db, { cake, time: '14:37' });
  // an overdue one shows its date on «Сьогодні» without a time
  const late = oldOrder(w.db, { cake, date: '2026-12-18', time: '14:37', client: 'Пізня' });
  w.db.prepare("UPDATE orders SET due_time = '14:37' WHERE id IN (?, ?)").run(s.miraOrder, s.olenaOrder);
  const pid = proposal(w.db, s.chat, 'change', { dueTime: '16:45', weightKg: 2 }, id);
  for (const url of ['/', '/orders', '/orders?status=all', '/orders?view=calendar&month=2026-12', `/orders/${id}`, `/orders/${id}/edit`, `/proposals/${pid}`]) {
    const b = (await w.get(url)).body;
    assert.doesNotMatch(b, /14:37|16:45/, url);
    assert.doesNotMatch(b, /<span class="sub"> · |<span class="v">[^<]* · <\/span>/, url);
  }
  assert.match((await w.get('/')).body, new RegExp(`href="/orders/${late}"[\\s\\S]*?<span class="sub">пт, 18\\.12 · 1,5`));
  assert.match((await w.get(`/orders/${id}`)).body, /<span class="k">Видача<\/span><span class="v">Сб, 19 грудня<\/span>/);
});

test('same_day_orders_by_id', async () => {
  const w = await web(); const cake = cakeId(w.db, 'medovyk-chay');
  const first = oldOrder(w.db, { cake, time: '18:00', client: 'Перша' });
  const second = oldOrder(w.db, { cake, time: '09:00', client: 'Друга' });
  for (const url of ['/orders', '/orders?view=calendar&month=2026-12']) {
    const b = (await w.get(url)).body;
    assert.ok(b.indexOf(`/orders/${first}"`) < b.indexOf(`/orders/${second}"`), url);
  }
  const v = await vweb(); const s = shop(v.db);
  v.db.prepare("UPDATE orders SET due_time = '23:00' WHERE id = ?").run(s.miraOrder);
  v.db.prepare("UPDATE orders SET due_time = '08:00' WHERE id = ?").run(s.olenaOrder);
  const r = await v.turn('що на суботу', { action: 'q_due', date: '2026-12-19' });
  assert.ok(r.say.indexOf('Міри') < r.say.indexOf('Олени'), r.say);
});

test('bake_without_time', () => {
  const db = freshDb(); const cake = cakeId(db, 'medovyk-chay');
  const a = oldOrder(db, { cake, date: '2026-12-20', time: '09:00' });
  const b = oldOrder(db, { cake, date: '2026-12-19', time: '18:00' });
  const pv = mergePreview(db, [a, b]);
  assert.equal(pv.dueDate, '2026-12-19'); assert.equal('dueTime' in pv, false);
  const { bakeId } = mergeOrders(db, [a, b], ctx);
  assert.equal(timeOf(db, bakeId, 'bakes'), ''); assert.equal(mustBake(db, bakeId).due_date, '2026-12-19');
  // an old window and time on the shared cake: the weight edit works and clears them
  db.prepare("UPDATE bakes SET due_time = '15:00', due_time_end = '17:00' WHERE id = ?").run(bakeId);
  updateBake(db, bakeId, { weightG: 3200 }, mustBake(db, bakeId).version, ctx);
  assert.equal(mustBake(db, bakeId).weight_g, 3200);
  assert.deepEqual(db.prepare('SELECT due_time, due_time_end FROM bakes WHERE id = ?').get(bakeId), { due_time: '', due_time_end: null });
  updateBake(db, bakeId, { weightG: 3300 }, mustBake(db, bakeId).version, ctx); // and again with '' stored
  assert.equal(mustBake(db, bakeId).weight_g, 3300);
  for (const nb of unmergeBake(db, bakeId, ctx)) assert.equal(timeOf(db, nb, 'bakes'), '');
});

test('bake_pages_have_no_time', async () => {
  const w = await web(); const cake = cakeId(w.db, 'medovyk-chay');
  const a = oldOrder(w.db, { cake, time: '13:13' }); const b = oldOrder(w.db, { cake, time: '13:14' });
  const merge = (await w.get(`/bakes/merge?cake=${cake}&ids=${a}&ids=${b}`)).body;
  assert.doesNotMatch(merge, /13:1[34]/); assert.match(merge, /Субота, 19 грудня/);
  const { bakeId } = mergeOrders(w.db, [a, b], ctx);
  w.db.prepare("UPDATE bakes SET due_time = '15:00', due_time_end = '17:00' WHERE id = ?").run(bakeId);
  const page = (await w.get(`/bakes/${bakeId}`)).body;
  assert.doesNotMatch(page, /15:00|17:00|13:1[34]/); assert.match(page, /Субота, 19 грудня/);
});

test('today_push_has_no_time', () => {
  const db = freshDb(); const cake = cakeId(db, 'medovyk-chay');
  oldOrder(db, { cake, date: '2026-12-12', time: '11:00', client: 'А' });
  createOrder(db, { cakeId: cake, weightG: 1000, dueDate: '2026-12-12', clientName: 'Б' }, ctx);
  tick(db, zonedToUtc('2026-12-12', '08:30'));
  const t = db.prepare("SELECT title, body FROM notifications WHERE kind = 'today'").get() as { title: string; body: string };
  assert.equal(t.title, 'Сьогодні видача: 2');
  assert.equal(t.body, 'Медовик 1,5\u00a0кг, Медовик 1\u00a0кг');
});

test('agreement_schema_has_no_time', () => {
  const js = JSON.stringify(agreementSchema([1, 2]));
  assert.doesNotMatch(js, /dueTime/); assert.match(js, /dueDate/);
  assert.doesNotMatch(SYS_AGREEMENT, /HH:MM|date, time|or times/); assert.match(SYS_AGREEMENT, /date only: no hand-over time/);
});

test('old_proposal_with_time_confirms_without_time', async () => {
  const w = await vweb(); const s = shop(w.db);
  const pid = proposal(w.db, s.chat, 'new', { cakeId: s.medovyk, cakeName: 'Медовик', weightKg: 2, dueDate: '2026-12-24', dueTime: '15:00' });
  const input = proposalInput(w.db, getProposal(w.db, pid)!);
  assert.equal('dueTime' in input, false); assert.equal('timeAgreed' in input, false);
  const r = confirmProposal(w.db, pid, { ...input, clientId: s.mira }, { ...ctx, formToken: `t-${pid}`, expectedPriceCents: null });
  assert.equal(timeOf(w.db, r.orderId), ''); assert.equal(mustOrder(w.db, r.orderId).due_date, '2026-12-24');
});

test('time_does_not_split_cards', () => {
  const db = freshDb(); const honey = cakeId(db, 'medovyk-chay');
  const e = (t: string) => ({ kind: 'new_order', cakeName: 'Медовик', cakeId: honey, weightKg: 1.5, qty: null, packagingLabel: '', packagingEur: null, decorLabel: '', decorEur: null,
    dueDate: '2026-12-19', recipient: '', quote: 'q', quoteUk: 'q', separateFromLinked: false, ownerAgreed: true, clientLang: 'pt', dueTime: t }) as unknown as AgreementT;
  assert.equal(compatible(e('10:00'), e('18:00')), true);
  const out = checkEntries([e('10:00'), e('18:00')], listCakes(db), []);
  assert.equal(out.length, 1, 'an old time does not make a second card');
});

test('ai_context_has_no_time', async () => {
  const w = await vweb(); const s = shop(w.db);
  w.db.prepare("UPDATE orders SET due_time = '19:19'").run();
  assert.doesNotMatch(jevState([], [mustOrder(w.db, s.miraOrder)]), /19:19/);
  w.ai.calls.length = 0;
  await draftReply(w.db, w.ai, s.chat, { now: NOW });
  assert.ok(w.ai.calls.length > 0);
  assert.doesNotMatch(JSON.stringify(w.ai.calls), /19:19/);
});

test('no_code_reads_due_time', () => {
  // only the column definitions, the '' writes and the privacy export may name the column; nothing takes a time as input
  const allowed: Record<string, RegExp> = {
    'src/db/migrations.ts': /due_time/,
    'src/domain/orders.ts': /INSERT INTO bakes\(|due_date, due_time,$|due_date = \?, due_time = \?|due_date=\?, due_time=\?/,
    'src/domain/bakes.ts': /INSERT INTO bakes\(|due_time = ''/,
    'src/domain/privacy.ts': /SELECT id, cake_name/,
  };
  const bad: string[] = [];
  const walk = (dir: string) => { for (const f of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, f.name); if (f.isDirectory()) walk(p); else if (p.endsWith('.ts')) check(p); } };
  const check = (p: string) => fs.readFileSync(p, 'utf8').split('\n').forEach((l, n) => {
    if (!/due_time|dueTime|timeAgreed|timeHint|isValidTime\(|resolveTime\(|котру годину/.test(l) || /^\s*(\/\/|\*|\/\*\*)/.test(l)) return; // comments say why, they read nothing
    const rel = path.relative(process.cwd(), p).split(path.sep).join('/');
    if (rel === 'src/lib/time.ts' || rel === 'src/voice/words.ts') return; // the helpers themselves (settings and words tests)
    if (allowed[rel]?.test(l)) return;
    bad.push(`${rel}:${n + 1}: ${l.trim().slice(0, 120)}`);
  });
  walk(path.resolve('src'));
  assert.deepEqual(bad, []);
});
