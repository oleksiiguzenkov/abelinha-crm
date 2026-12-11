import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createOrder, getOrder, updateOrder, stepStatus, markPrepaid, cancelOrder, deleteOrder, closeOrder, cancelHint,
  orderQuote, orderEvents, addReference, previewQuote,
} from '../src/domain/orders.ts';
import { updateProduct, DomainError } from '../src/domain/catalog.ts';
import { getSettings } from '../src/domain/settings.ts';
import { createClient } from '../src/domain/clients.ts';
import { freshDb, cakeId, NOW, TODAY, withNapoleonRecipe } from './helpers.ts';

const ctx = { now: NOW, today: TODAY };
const base = (db: any, extra: object = {}) => ({ cakeId: cakeId(db, 'kyivskiy'), weightG: 1500, dueDate: '2026-12-19', dueTime: '15:00', ...extra });
const code = (c: string) => (e: unknown) => e instanceof DomainError && e.code === c;

test('decor_min_boundary', () => {
  const db = freshDb();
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
  const expected = 7350 + 400 + 37; // 2,1 kg × 35 € + box + oven 98 min (1,77 kWh × 0,207)
  assert.equal(o.status, 'closed'); assert.equal(o.real_weight_g, 2100);
  assert.equal(o.final_price_cents, expected);
  assert.equal(o.balance_paid_cents, o.final_price_cents! - 4720);
  assert.equal(o.balance_method, 'mbway');
  assert.ok(orderEvents(db, id).some((e) => e.kind === 'closed'));
});

test('weight_bounds', () => {
  const db = freshDb();
  assert.throws(() => createOrder(db, base(db, { weightG: 0 }), ctx), code('weight'));
  assert.throws(() => createOrder(db, base(db, { weightG: 50001 }), ctx), code('weight'));
  assert.ok(createOrder(db, base(db, { weightG: 1 }), ctx).id);
  const id = createOrder(db, base(db, { weightG: 50000 }), ctx).id;
  assert.throws(() => closeOrder(db, id, { realWeightG: 0, method: 'cash' }, 1, ctx), code('weight'));
  assert.throws(() => closeOrder(db, id, { realWeightG: 50001, method: 'cash' }, 1, ctx), code('weight'));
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
