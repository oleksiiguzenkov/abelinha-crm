import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createOrder, getOrder, updateOrder, stepStatus, markPrepaid, cancelOrder, deleteOrder, closeOrder, cancelHint,
  orderQuote, orderEvents, addReference, previewQuote, previewEditQuote,
} from '../src/domain/orders.ts';
import { updateProduct, DomainError } from '../src/domain/catalog.ts';
import { getSettings, saveSettings } from '../src/domain/settings.ts';
import { createClient } from '../src/domain/clients.ts';
import { freshDb, cakeId, NOW, TODAY, withNapoleonRecipe } from './helpers.ts';
import { MIGRATIONS } from '../src/db/migrations.ts';

const ctx = { now: NOW, today: TODAY };
const base = (db: any, extra: object = {}) => ({ cakeId: cakeId(db, 'kyivskiy'), weightG: 1500, dueDate: '2026-12-19', dueTime: '15:00', ...extra });
const code = (c: string) => (e: unknown) => e instanceof DomainError && e.code === c;

test('decor_any_price_by_default', () => {
  // owner 2026-12-13: «Від 15,00 €» removed — no minimum unless set in settings
  const db = freshDb();
  assert.equal(getSettings(db).decorMinCents, 0);
  for (const c of [1, 500, 1499]) assert.ok(createOrder(db, base(db, { decorCents: c }), ctx).id);
});

test('decor_min_boundary', () => {
  const db = freshDb();
  saveSettings(db, { decorMinCents: 1500 });
  assert.throws(() => createOrder(db, base(db, { decorCents: 1499 }), ctx), code('decor_min'));
  assert.ok(createOrder(db, base(db, { decorCents: 1500 }), ctx).id);
  assert.ok(createOrder(db, base(db, { decorCents: 1501 }), ctx).id);
  assert.ok(createOrder(db, base(db, { decorCents: 0 }), ctx).id);
});

test('packaging_options_and_manual', () => {
  const db = freshDb();
  const s = getSettings(db);
  const box = s.packaging.find((p) => p.priceCents === 400)!;
  const a = getOrder(db, createOrder(db, base(db, { packagingLabel: box.label, packagingCents: 400 }), ctx).id)!;
  assert.equal(a.packaging_cents, 400); assert.equal(a.packaging_cost_cents, box.costCents);
  const b = getOrder(db, createOrder(db, base(db, { packagingLabel: 'Своя', packagingCents: 350, packagingCostCents: 90 }), ctx).id)!;
  assert.equal(b.packaging_cents, 350); assert.equal(b.packaging_cost_cents, 90);
});

test('closed_order_snapshot_frozen', () => {
  const db = freshDb(); const { cake, butter } = withNapoleonRecipe(db);
  const open = createOrder(db, { cakeId: cake, weightG: 2000, dueDate: '2026-12-19', dueTime: '15:00' }, ctx).id;
  const closed = createOrder(db, { cakeId: cake, weightG: 2000, dueDate: '2026-12-19', dueTime: '15:00' }, ctx).id;
  closeOrder(db, closed, { realWeightG: 2100, method: 'mbway' }, 1, ctx);
  const c0 = orderQuote(db, getOrder(db, closed)!).costCents; const o0 = orderQuote(db, getOrder(db, open)!).costCents;
  updateProduct(db, butter, { price_cents: 399 }, TODAY, NOW);
  assert.equal(orderQuote(db, getOrder(db, closed)!).costCents, c0);
  assert.ok(orderQuote(db, getOrder(db, open)!).costCents > o0);
  assert.equal(getOrder(db, closed)!.final_cost_cents, c0);
});

test('status_transitions', () => {
  const db = freshDb();
  const id = createOrder(db, base(db), ctx).id;
  assert.throws(() => stepStatus(db, id, 'ready', 1, ctx), code('bad_transition'));
  assert.equal(getOrder(db, id)!.status, 'new');
  let o = stepStatus(db, id, 'prepaid', 1, ctx);
  o = stepStatus(db, id, 'in_work', o.version, ctx);
  assert.throws(() => stepStatus(db, id, 'prepaid', o.version, ctx), code('bad_transition'));
  assert.throws(() => stepStatus(db, id, 'closed', o.version, ctx), code('bad_transition'));
  o = stepStatus(db, id, 'ready', o.version, ctx);
  o = stepStatus(db, id, 'issued', o.version, ctx);
  assert.equal(getOrder(db, id)!.status, 'issued');
  o = closeOrder(db, id, { realWeightG: 1500, method: 'cash' }, o.version, ctx);
  assert.throws(() => cancelOrder(db, id, { kind: 'keep' }, o.version, ctx), code('closed'));
  assert.equal(getOrder(db, id)!.status, 'closed');
});

test('prepayment_received', () => {
  const db = freshDb();
  const id = createOrder(db, base(db), ctx).id;
  assert.throws(() => markPrepaid(db, id, 0, 1, ctx), code('amount'));
  const o = markPrepaid(db, id, 2590, 1, ctx);
  assert.equal(o.status, 'prepaid'); assert.equal(o.prepaid_cents, 2590); assert.equal(o.prepaid_at, NOW);
});

test('delete_only_new_unpaid', () => {
  const db = freshDb();
  const a = createOrder(db, base(db), ctx).id;
  deleteOrder(db, a, 1);
  assert.equal(getOrder(db, a), undefined);
  const b = createOrder(db, base(db), ctx).id;
  markPrepaid(db, b, 1000, 1, ctx);
  assert.throws(() => deleteOrder(db, b, 2), code('paid'));
  assert.ok(getOrder(db, b));
});

test('cancel_options', () => {
  const db = freshDb();
  const mk = () => { const id = createOrder(db, base(db), ctx).id; markPrepaid(db, id, 3000, 1, ctx); return id; };
  const keep = mk(); assert.equal(cancelOrder(db, keep, { kind: 'keep', spentCents: 800 }, 2, ctx).refund_cents, 0);
  assert.equal(getOrder(db, keep)!.spent_cents, 800); assert.equal(getOrder(db, keep)!.cancel_month, '2026-12');
  const all = mk(); assert.equal(cancelOrder(db, all, { kind: 'refund_all' }, 2, ctx).refund_cents, 3000);
  const part = mk();
  assert.throws(() => cancelOrder(db, part, { kind: 'refund_part', refundCents: 0 }, 2, ctx), code('refund'));
  assert.throws(() => cancelOrder(db, part, { kind: 'refund_part', refundCents: 3000 }, 2, ctx), code('refund'));
  assert.equal(getOrder(db, part)!.status, 'prepaid');
  assert.equal(cancelOrder(db, part, { kind: 'refund_part', refundCents: 1000 }, 2, ctx).refund_cents, 1000);
  assert.equal(getOrder(db, part)!.status, 'cancelled');
});

test('cancel_hint_boundary', () => {
  assert.equal(cancelHint('2026-12-11', '2026-12-15'), 'refund'); // 4 days
  assert.equal(cancelHint('2026-12-11', '2026-12-14'), 'keep'); // 3 days
  assert.equal(cancelHint('2026-12-11', '2026-12-13'), 'keep'); // 2 days
  // crosses the DST change: calendar days, not hours
  assert.equal(cancelHint('2027-03-24', '2027-03-28'), 'refund');
});

test('stale_version_conflict', () => {
  const db = freshDb();
  const id = createOrder(db, base(db), ctx).id;
  updateOrder(db, id, { weightG: 2000 }, 1, ctx);
  assert.throws(() => updateOrder(db, id, { weightG: 2500 }, 1, ctx), (e: DomainError) => e.code === 'stale' && /іншому пристрої/.test(e.message));
  assert.equal(getOrder(db, id)!.weight_g, 2000);
  assert.equal(getOrder(db, id)!.version, 2);
});

test('close_recalculates', () => {
  const db = freshDb(); const { cake } = withNapoleonRecipe(db);
  const id = createOrder(db, { cakeId: cake, weightG: 2000, packagingLabel: 'Коробка', packagingCents: 400, dueDate: '2026-12-19', dueTime: '15:00' }, ctx).id;
  markPrepaid(db, id, 4720, 1, ctx);
  assert.throws(() => closeOrder(db, id, { realWeightG: 2100, method: 'bitcoin' }, 2, ctx), code('method'));
  const o = closeOrder(db, id, { realWeightG: 2100, method: 'mbway' }, 2, ctx);
  const expected = 7350 + 400; // 2,1 kg × 35 € + box; no oven surcharge since 2026-12-11
  assert.equal(o.status, 'closed'); assert.equal(o.real_weight_g, 2100);
  assert.equal(o.final_price_cents, expected);
  assert.equal(o.balance_paid_cents, o.final_price_cents! - 4720);
  assert.equal(o.balance_method, 'mbway');
  assert.ok(orderEvents(db, id).some((e) => e.kind === 'closed'));
});

test('weight_min_200', () => {
  const db = freshDb();
  const n = () => (db.prepare('SELECT COUNT(*) AS n FROM orders').get() as { n: number }).n;
  assert.throws(() => createOrder(db, base(db, { weightG: 199 }), ctx), (e: unknown) => code('weight')(e) && (e as DomainError).message.includes('200 г'));
  assert.throws(() => createOrder(db, base(db, { weightG: 0 }), ctx), code('weight'));
  assert.equal(n(), 0);
  const a = createOrder(db, base(db, { weightG: 200 }), ctx).id;
  const b = createOrder(db, base(db, { weightG: 201 }), ctx).id;
  assert.deepEqual([getOrder(db, a)!.weight_g, getOrder(db, b)!.weight_g], [200, 201]);
});

test('weight_no_upper_limit', () => {
  const db = freshDb();
  for (const g of [50001, 1000000]) assert.equal(getOrder(db, createOrder(db, base(db, { weightG: g }), ctx).id)!.weight_g, g);
  assert.throws(() => createOrder(db, base(db, { weightG: 2 ** 60 }), ctx), code('weight'));
  assert.throws(() => createOrder(db, base(db, { weightG: NaN }), ctx), code('weight'));
  const id = createOrder(db, base(db, { weightG: 60000 }), ctx).id;
  assert.throws(() => closeOrder(db, id, { realWeightG: 0, method: 'cash' }, 1, ctx), code('weight'));
  closeOrder(db, id, { realWeightG: 61000, method: 'cash' }, 1, ctx);
  assert.equal(getOrder(db, id)!.real_weight_g, 61000);
});

test('edit_keeps_old_small_weight', () => {
  const db = freshDb();
  const id = createOrder(db, base(db, { weightG: 500 }), ctx).id;
  db.prepare('UPDATE orders SET weight_g = 150 WHERE id = ?').run(id); // stored before the 200 g rule
  const o = getOrder(db, id)!;
  updateOrder(db, id, { weightG: 150, notes: 'нова нотатка' }, o.version, ctx);
  assert.deepEqual([getOrder(db, id)!.weight_g, getOrder(db, id)!.notes], [150, 'нова нотатка']);
  assert.throws(() => updateOrder(db, id, { weightG: 199 }, getOrder(db, id)!.version, ctx), code('weight'));
  assert.equal(getOrder(db, id)!.weight_g, 150);
});

test('closed_order_keeps_snapshot', () => {
  const db = freshDb(); const { cake } = withNapoleonRecipe(db);
  const id = createOrder(db, { cakeId: cake, weightG: 2000, dueDate: '2026-12-19', dueTime: '15:00' }, ctx).id;
  closeOrder(db, id, { realWeightG: 2000, method: 'cash' }, 1, ctx);
  const snap = JSON.parse(getOrder(db, id)!.snapshot!).quote;
  snap.costCents += 35; snap.ovenClientCents = 35; // a snapshot stored when the oven still counted
  db.prepare('UPDATE orders SET snapshot = ? WHERE id = ?').run(JSON.stringify({ quote: snap }), id);
  const q = orderQuote(db, getOrder(db, id)!);
  assert.deepEqual([q.costCents, q.ovenClientCents], [snap.costCents, 35]);
});

test('edit_quote_uses_stored_order', () => {
  const db = freshDb(); const { cake } = withNapoleonRecipe(db);
  const id = createOrder(db, { cakeId: cake, weightG: 2000, dueDate: '2026-12-19', dueTime: '15:00', ovenMinutes: 90 }, ctx).id;
  db.prepare('UPDATE orders SET unit_price_cents = 3000 WHERE id = ?').run(id); // catalogue price is 35 €/kg
  const o = getOrder(db, id)!;
  const q = previewEditQuote(db, o, { cakeId: cake, weightG: 1000 });
  assert.equal(q.baseCents, 3000);
  assert.equal(q.ovenMinutes, 90);
  assert.equal(previewQuote(db, { cakeId: cake, weightG: 1000, dueDate: '', dueTime: '' }).baseCents, 3500);
});

test('recipient_notes_reference', () => {
  const db = freshDb();
  const client = createClient(db, 'Olena', 'алергія на горіхи', NOW);
  const id = createOrder(db, base(db, { clientId: client, recipient: 'Для бабусі Марії', notes: 'напис «З днем народження» 🎂' }), ctx).id;
  addReference(db, id, 'media/ref1.jpg', NOW);
  const o = getOrder(db, id)!;
  assert.equal(o.recipient, 'Для бабусі Марії');
  assert.deepEqual(JSON.parse(o.reference_media), ['media/ref1.jpg']);
  assert.throws(() => createOrder(db, base(db, { notes: 'bad\u0007bell' }), ctx), code('bad_text'));
  assert.ok(previewQuote(db, base(db)).priceCents > 0);
});

test('update_refuses_past_date_when_changed', () => {
  const db = freshDb(); const { cake } = withNapoleonRecipe(db);
  const ctx0 = { now: NOW, today: '2026-12-01' };
  const id = createOrder(db, { cakeId: cake, weightG: 1500, dueDate: '2026-12-05', dueTime: '15:00' }, ctx0).id;
  const ctx = { now: NOW, today: TODAY }; // 2026-12-11: the order's date is now in the past
  const o1 = updateOrder(db, id, { weightG: 1600 }, 1, ctx);
  assert.equal(o1.weight_g, 1600, 'an unchanged old date stays allowed');
  assert.throws(() => updateOrder(db, id, { dueDate: '2026-12-10' }, o1.version, ctx), (e: DomainError) => e.code === 'date_past' && e.message === 'Дата видачі вже минула');
  assert.equal(getOrder(db, id)!.due_date, '2026-12-05', 'nothing saved');
  assert.equal(updateOrder(db, id, { dueDate: TODAY }, o1.version, ctx).due_date, TODAY, 'today is allowed');
});

test('open_order_keeps_old_surcharge', () => {
  const db = freshDb(); const { cake } = withNapoleonRecipe(db);
  const mk = () => createOrder(db, { cakeId: cake, weightG: 2000, dueDate: '2026-12-19', dueTime: '15:00', ovenMinutes: 90 }, ctx).id;
  const old = mk(); const fresh = mk(); const closed = mk(); const cancelled = mk();
  closeOrder(db, closed, { realWeightG: 2000, method: 'cash' }, 1, ctx);
  cancelOrder(db, cancelled, { kind: 'keep' }, 1, ctx);
  // migration 9 marks the orders still open at the cut-over
  db.prepare('UPDATE orders SET oven_surcharge = 0').run();
  db.exec(MIGRATIONS[8].split('\n').filter((l) => l.startsWith('UPDATE')).join('\n'));
  const flag = (id: number) => getOrder(db, id)!.oven_surcharge;
  assert.deepEqual([flag(old), flag(closed), flag(cancelled)], [1, 0, 0]);
  db.prepare('UPDATE orders SET oven_surcharge = 0 WHERE id = ?').run(fresh); // created after the change
  const qOld = orderQuote(db, getOrder(db, old)!); const qNew = orderQuote(db, getOrder(db, fresh)!);
  assert.ok(qOld.ovenClientCents > 0, 'the old open order keeps «Духовка»');
  assert.equal(qOld.priceCents, qNew.priceCents + qOld.ovenClientCents);
  assert.equal(qNew.ovenClientCents, 0);
  assert.equal(qOld.costCents, qNew.costCents, 'oven electricity in neither cost');
  // a new order is created without the surcharge; the old one keeps it through edit and close
  assert.equal(getOrder(db, createOrder(db, base(db), ctx).id)!.oven_surcharge, 0);
  updateOrder(db, old, { weightG: 2500 }, getOrder(db, old)!.version, ctx);
  assert.ok(orderQuote(db, getOrder(db, old)!).ovenClientCents > 0);
  const c = closeOrder(db, old, { realWeightG: 2500, method: 'cash' }, getOrder(db, old)!.version, ctx);
  assert.ok(JSON.parse(c.snapshot!).quote.ovenClientCents > 0, 'closing freezes the price that was quoted');
});

test('weight_cap_and_messages', () => {
  const db = freshDb();
  const msg = (g: number) => { try { createOrder(db, base(db, { weightG: g }), ctx); return 'ok'; } catch (e) { return (e as DomainError).message; } };
  assert.match(msg(1000001), /Завелика вага/);
  assert.match(msg(2 ** 60), /Перевірте вагу/);
  assert.match(msg(NaN), /Перевірте вагу/);
  assert.match(msg(199), /Вага від 200 г/);
  assert.equal(msg(1000000), 'ok');
  const id = createOrder(db, base(db), ctx).id;
  assert.throws(() => closeOrder(db, id, { realWeightG: 1000001, method: 'cash' }, 1, ctx), (e: unknown) => /Завелика вага/.test((e as Error).message));
});
