// Абелінья never asks for, shows or stores a time (owner 2026-12-18, spec 2026-12-18-no-order-time). A13–A18.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NOW } from './helpers.ts';
import { vweb, shop, proposal, snapshot } from './voicekit.ts';
import { RATE_WINDOW_MS } from '../src/voice/dialogue.ts';
import { getOrder, mustOrder } from '../src/domain/orders.ts';
import type { DB } from '../src/db/index.ts';

const NO_TIME = 'Час у замовленнях не ведемо — лише дату.';
const CLOCK = /\d{1,2}:\d{2}|котру годину|час не домовлено| о \d/;
const timeOf = (db: DB, id: number) => (db.prepare('SELECT due_time FROM orders WHERE id = ?').get(id) as { due_time: string }).due_time;

test('voice_create_never_asks_time', async () => {
  const w = await vweb(); const s = shop(w.db); void s;
  // without a time: the card at once
  let r = await w.turn('новий медовик півтора кіло на суботу для Міри', { action: 'order_create', cake: 'Медовик', weightKg: 1.5, weekday: 6, client: 'Міра' });
  assert.ok(r.card, r.say); assert.equal(r.card!.title, 'Нове замовлення');
  assert.equal(r.card!.lines[1], 'субота, 12 грудня');
  for (const t of [...r.card!.lines, r.say]) assert.doesNotMatch(t, CLOCK, t);
  let c = await w.confirm(r.card!.token);
  let id = Number(c.link!.href.split('/').pop());
  assert.equal(timeOf(w.db, id), ''); assert.equal(getOrder(w.db, id)!.due_date, '2026-12-12');
  // with a time said: ignored, the same card
  w.app.voice.store.skewMs += RATE_WINDOW_MS;
  r = await w.turn('новий медовик кіло на неділю для Міри на п’ятнадцяту', { action: 'order_create', cake: 'Медовик', weightKg: 1, weekday: 7, hour: 15, minute: 0, client: 'Міра' });
  assert.ok(r.card, r.say);
  for (const t of [...r.card!.lines, r.say]) assert.doesNotMatch(t, CLOCK, t);
  c = await w.confirm(r.card!.token);
  id = Number(c.link!.href.split('/').pop());
  assert.equal(timeOf(w.db, id), '');
});

test('voice_time_edit_is_refused_honestly', async () => {
  const w = await vweb(); const s = shop(w.db);
  const before = snapshot(w.db);
  for (const i of [{ field: 'time' as const, hour: 15, minute: 0 }, { hour: 15 }, { field: 'time' as const }]) {
    w.app.voice.store.skewMs += RATE_WINDOW_MS;
    const r = await w.turn('перенеси Міру на 15:00', { action: 'order_edit', client: 'Міра', ...i });
    assert.equal(r.say, NO_TIME, JSON.stringify(i)); assert.equal(r.card, undefined); assert.equal(r.listen, false, 'she does not ask again');
  }
  assert.equal(snapshot(w.db), before, 'nothing changed');
  // a day with a time moves the day only
  w.app.voice.store.skewMs += RATE_WINDOW_MS;
  const r = await w.turn('перенеси Міру на неділю о 15:00', { action: 'order_edit', client: 'Міра', field: 'time', weekday: 7, hour: 15 });
  assert.ok(r.card, r.say); assert.doesNotMatch(r.card!.lines.join(' '), CLOCK);
  await w.confirm(r.card!.token);
  assert.equal(mustOrder(w.db, s.miraOrder).due_date, '2026-12-13'); assert.equal(timeOf(w.db, s.miraOrder), '');
  // the question lists no «час»
  w.app.voice.store.skewMs += RATE_WINDOW_MS;
  const q = await w.turn('зміни замовлення Міри', { action: 'order_edit', client: 'Міра' });
  assert.equal(q.say, 'Що змінити: дату, вагу, начинку чи побажання?');
});

test('voice_answers_have_no_time', async () => {
  const w = await vweb(); const s = shop(w.db);
  w.db.prepare("UPDATE orders SET due_time = '18:00'").run(); // old rows keep their time; it is never said
  for (const [said, i] of [['що на суботу', { action: 'q_due', date: '2026-12-19' }], ['що з замовленням Міри', { action: 'q_order', client: 'Міра' }],
    ['передоплата Міри', { action: 'order_prepay', client: 'Міра', amountEur: 10 }]] as const) {
    w.app.voice.store.skewMs += RATE_WINDOW_MS;
    const r = await w.turn(said, i);
    for (const t of [r.say, ...(r.card?.lines ?? [])]) assert.doesNotMatch(t, CLOCK, `${said}: ${t}`);
  }
  void s;
});

test('voice_proposal_and_merge_cards_have_no_time', async () => {
  const w = await vweb(); const s = shop(w.db);
  w.db.prepare("UPDATE orders SET due_time = '18:00'").run();
  // merge card (before Міра has a second order)
  let r = await w.turn('обʼєднай Міру з Оленою', { action: 'bake_merge', client: 'Міра', client2: 'Олена' });
  assert.ok(r.card, r.say);
  for (const t of [r.say, ...r.card!.lines]) assert.doesNotMatch(t, CLOCK, t);
  proposal(w.db, s.chat, 'new', { cakeId: s.medovyk, cakeName: 'Медовик', weightKg: 2, dueDate: '2026-12-24', dueTime: '15:00' });
  w.app.voice.store.skewMs += RATE_WINDOW_MS;
  r = await w.turn('підтверди пропозицію Міри', { action: 'proposal_confirm', client: 'Міра' });
  assert.ok(r.card, r.say);
  for (const t of [r.say, ...r.card!.lines]) assert.doesNotMatch(t, CLOCK, t);
  const c = await w.confirm(r.card!.token);
  assert.equal(timeOf(w.db, Number(c.link!.href.split('/').pop())), '');
  // a change that only names a time changes nothing
  const pc = proposal(w.db, s.chat, 'change', { dueTime: '11:00' }, s.miraOrder);
  w.app.voice.store.skewMs += RATE_WINDOW_MS;
  r = await w.turn('застосуй зміну Міри', { action: 'proposal_confirm', client: 'Міра' });
  assert.equal(r.card, undefined); assert.match(r.say, /нічого не змінюється/); void pc;
  void NOW;
});
