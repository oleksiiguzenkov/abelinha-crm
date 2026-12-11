import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NOW, TODAY, withNapoleonRecipe, cakeId } from './helpers.ts';
import { tick, waitingWeight } from '../src/jobs/reminders.ts';
import { createOrder, closeOrder, getOrder, orderQuote, previewQuote, orderToInput } from '../src/domain/orders.ts';
import { createClient } from '../src/domain/clients.ts';
import { saveSettings } from '../src/domain/settings.ts';
import { zonedToUtc } from '../src/lib/time.ts';
import type { DB } from '../src/db/index.ts';

const at = (d: string, t: string, plusMs = 0) => zonedToUtc(d, t) + plusMs;
const kinds = (db: DB, k: string) => (db.prepare('SELECT dedupe FROM notifications WHERE kind = ? ORDER BY id').all(k) as { dedupe: string }[]).map((r) => r.dedupe);

test('no_weight_push_for_piece', () => {
  const db = freshDb();
  const piece = (db.prepare("SELECT id FROM cakes WHERE unit = 'piece' AND price_cents > 0 LIMIT 1").get() as { id: number }).id;
  createOrder(db, { cakeId: piece, qty: 12, dueDate: TODAY, dueTime: '15:00', clientName: 'Rita' }, { now: NOW, today: TODAY });
  tick(db, at(TODAY, '20:00'));
  tick(db, at('2026-12-12', '08:30'));
  tick(db, at('2026-12-12', '20:00'));
  assert.deepEqual(kinds(db, 'weight'), []);
  assert.deepEqual(waitingWeight(db, at('2026-12-12', '20:00')), []);
});

test('weight_push_and_repeat', () => {
  const db = freshDb(); const { cake } = withNapoleonRecipe(db);
  const id = createOrder(db, { cakeId: cake, weightG: 2000, dueDate: TODAY, dueTime: '15:00', clientName: 'Olena' }, { now: NOW, today: TODAY }).id;
  tick(db, at(TODAY, '19:59', 59_000));
  assert.deepEqual(kinds(db, 'weight'), []);
  assert.equal(waitingWeight(db, at(TODAY, '19:59', 59_000)).length, 0);
  tick(db, at(TODAY, '20:00'));
  assert.deepEqual(kinds(db, 'weight'), [`weight:${id}:1`]);
  assert.deepEqual(waitingWeight(db, at(TODAY, '20:00')).map((o) => o.id), [id], 'listed "Чекає ваги"');
  tick(db, at(TODAY, '22:00'));
  tick(db, at('2026-12-12', '08:29', 59_000));
  assert.deepEqual(kinds(db, 'weight'), [`weight:${id}:1`], 'no repeat before 08:30');
  tick(db, at('2026-12-12', '08:30'));
  assert.deepEqual(kinds(db, 'weight'), [`weight:${id}:1`, `weight:${id}:2`]);
  tick(db, at('2026-12-12', '20:00'));
  tick(db, at('2026-12-13', '08:30'));
  assert.equal(kinds(db, 'weight').length, 2, 'one repeat only');
  const o = getOrder(db, id)!;
  assert.equal(o.weight_asks, 2);
  const n = db.prepare("SELECT title, link FROM notifications WHERE dedupe = ?").get(`weight:${id}:1`) as { title: string; link: string };
  assert.match(n.title, /Наполеон класичний для Olena видано\?/);
  assert.equal(n.link, `/orders/${id}/close`);
  // priced by the ordered weight meanwhile
  assert.equal(orderQuote(db, o).priceCents, previewQuote(db, orderToInput(o)).priceCents);
  closeOrder(db, id, { realWeightG: 2100, method: 'cash' }, o.version, { now: at('2026-12-12', '09:00'), today: '2026-12-12' });
  assert.deepEqual(waitingWeight(db, at('2026-12-12', '09:00')), []);
});

function setupReminders(db: DB) {
  const { cake } = withNapoleonRecipe(db);
  const created = NOW;
  const prepay = createOrder(db, { cakeId: cake, weightG: 1000, dueDate: '2026-12-20', dueTime: '12:00', clientName: 'Inês' }, { now: created, today: TODAY }).id;
  const today = createOrder(db, { cakeId: cake, weightG: 1500, dueDate: '2026-12-12', dueTime: '11:00', clientName: 'Rui' }, { now: created, today: TODAY }).id;
  const client = createClient(db, 'Sofia', '', NOW);
  const lastYearCtx = { now: zonedToUtc('2025-12-01', '10:00'), today: '2025-12-01' };
  const old = createOrder(db, { cakeId: cakeId(db, 'medovyk-chay'), weightG: 1000, dueDate: '2025-12-19', dueTime: '12:00', clientId: client }, lastYearCtx).id;
  closeOrder(db, old, { realWeightG: 1000, method: 'cash' }, getOrder(db, old)!.version, { now: zonedToUtc('2025-12-19', '20:00'), today: '2025-12-19' });
  const notYet = createOrder(db, { cakeId: cakeId(db, 'medovyk-chay'), weightG: 1000, dueDate: '2025-12-20', dueTime: '12:00', clientId: client }, lastYearCtx).id;
  closeOrder(db, notYet, { realWeightG: 1000, method: 'cash' }, getOrder(db, notYet)!.version, { now: zonedToUtc('2025-12-20', '20:00'), today: '2025-12-20' });
  return { created, prepay, today, old, notYet };
}

test('reminders_boundaries', () => {
  const db = freshDb();
  const r = setupReminders(db);
  // "Сьогодні видача" at 08:30 on 12 December
  tick(db, at('2026-12-12', '08:29', 59_000));
  assert.deepEqual(kinds(db, 'today'), []);
  tick(db, at('2026-12-12', '08:30'));
  assert.deepEqual(kinds(db, 'today'), ['today:2026-12-12']);
  const t = db.prepare("SELECT title, body FROM notifications WHERE kind = 'today'").get() as { title: string; body: string };
  assert.equal(t.title, 'Сьогодні видача: 1');
  assert.match(t.body, /11:00 Наполеон класичний 1,5 кг/);
  // prepayment: 23:59:59 after creation no, 24:00:00 yes
  tick(db, r.created + 24 * 3600_000 - 1000);
  assert.equal(kinds(db, 'prepay').includes(`prepay:${r.prepay}`), false);
  tick(db, r.created + 24 * 3600_000);
  assert.equal(kinds(db, 'prepay').includes(`prepay:${r.prepay}`), true);
  // anniversary 7 days ahead: 2025-12-19 is announced on 2026-12-12, 2025-12-20 not yet
  assert.deepEqual(kinds(db, 'anniversary'), [`anniv:${r.old}`]);
  tick(db, at('2026-12-13', '08:30'));
  assert.deepEqual(kinds(db, 'anniversary'), [`anniv:${r.old}`, `anniv:${r.notYet}`]);
});

test('reminders_disable', () => {
  const db = freshDb();
  saveSettings(db, { remindToday: false, remindPrepay: false, remindAnniversary: false });
  const r = setupReminders(db);
  tick(db, at('2026-12-12', '08:30'));
  tick(db, at('2026-12-12', '20:00'));
  assert.deepEqual([kinds(db, 'today'), kinds(db, 'prepay'), kinds(db, 'anniversary')], [[], [], []]);
  assert.equal(kinds(db, 'weight').length, 1, 'the weight question is not a reminder and stays on');
});

test('reminders_once', () => {
  const db = freshDb();
  setupReminders(db);
  for (const t of ['08:30', '08:45', '12:00', '20:00', '23:00']) tick(db, at('2026-12-12', t));
  const all = db.prepare('SELECT kind, COUNT(*) AS n FROM notifications GROUP BY kind ORDER BY kind').all() as { kind: string; n: number }[];
  assert.deepEqual(all, [{ kind: 'anniversary', n: 1 }, { kind: 'prepay', n: 2 }, { kind: 'today', n: 1 }, { kind: 'weight', n: 1 }]);
});

test('weight_push_per_bake', async () => {
  const { mergeOrders, createSliceBake, addSliceLine } = await import('../src/domain/bakes.ts');
  const { waitingBakes } = await import('../src/jobs/reminders.ts');
  const db = freshDb(); const { cake } = withNapoleonRecipe(db);
  const ctx = { now: NOW, today: TODAY };
  const mk = (g: number) => createOrder(db, { cakeId: cake, weightG: g, dueDate: TODAY, dueTime: '15:00', clientName: 'Olena' }, ctx).id;
  const { bakeId } = mergeOrders(db, [mk(1000), mk(1200), mk(800)], { mode: 'shared' }, ctx);
  const sale = createSliceBake(db, { cakeId: cake, weightG: 2400, dueDate: TODAY, dueTime: '12:00' }, ctx);
  addSliceLine(db, sale, { slices: 4 }, ctx); addSliceLine(db, sale, { slices: 2 }, ctx);
  tick(db, at(TODAY, '20:00'));
  assert.deepEqual(kinds(db, 'weight').sort(), [`bakeweight:${bakeId}:1`, `bakeweight:${sale}:1`].sort(), 'one ask per bake, none per line');
  assert.deepEqual(waitingWeight(db, at(TODAY, '20:00')), [], 'lines are not listed one by one');
  assert.deepEqual(waitingBakes(db, at(TODAY, '20:00')).map((b) => b.id).sort(), [bakeId, sale].sort());
  tick(db, at('2026-12-12', '08:30'));
  assert.equal(kinds(db, 'weight').length, 4);
  tick(db, at('2026-12-13', '08:30'));
  assert.equal(kinds(db, 'weight').length, 4, 'at most two asks');
});
