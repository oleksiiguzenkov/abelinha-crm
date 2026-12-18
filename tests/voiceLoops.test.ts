// The owner's live report (2026-12-18): «Обіліня, що за торт ми сьогодні закрили.» → «Чиє замовлення?» → «Ти маєш знати…» →
// «Чиє замовлення?» again. Questions by day are answered, no question is repeated, one fitting order is taken, her name is a call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NOW } from './helpers.ts';
import { vweb, shop } from './voicekit.ts';
import { closeOrder, mustOrder } from '../src/domain/orders.ts';
import { getSettings } from '../src/domain/settings.ts';
import { stripName } from '../src/voice/engine.ts';

const TODAY = '2026-12-11';
const norm = (s: string) => s.replace(/\u00a0/g, ' ');

test('her name at the start is stripped', () => {
  assert.equal(stripName('Обіліня, що за торт ми сьогодні закрили.'), 'що за торт ми сьогодні закрили.');
  assert.equal(stripName('Абеліня що сьогодні видали'), 'що сьогодні видали');
  assert.equal(stripName('Абелінья, які замовлення на завтра'), 'які замовлення на завтра');
  assert.equal(stripName('Абел\u0438нья — Міра дала 20 євро'), 'Міра дала 20 євро');
  assert.equal(stripName('Обіліня'), '');
  // not her name: unchanged
  assert.equal(stripName('Олена дала 20 євро'), 'Олена дала 20 євро');
  assert.equal(stripName('Абрикосовий торт на суботу'), 'Абрикосовий торт на суботу');
});

test('closed today is answered, never «Чиє замовлення?»', async () => {
  const w = await vweb(); const s = shop(w.db);
  closeOrder(w.db, s.olenaOrder, { realWeightG: 1200, method: 'cash' }, mustOrder(w.db, s.olenaOrder).version, { now: NOW, today: TODAY, settings: getSettings(w.db) });
  w.brain.queries.push({ subject: 'orders', status: 'closed', dateBy: 'closed', from: TODAY, to: TODAY, measure: 'list' });
  const r = await w.turn('Обіліня, що за торт ми сьогодні закрили.', { kind: 'question', action: 'q_order', relDays: 0 });
  assert.notEqual(r.say, 'Чиє замовлення?');
  assert.match(r.say, /^Замовлення \(закриті\), сьогодні: 1/);
  assert.ok(r.info!.lines.some((l) => l.startsWith('Олена — Медовик 1,2 кг')));
  assert.equal(r.listen, false);
  assert.equal(w.brain.inputs.at(-1)!.utterance, 'що за торт ми сьогодні закрили.', 'the name is not sent as part of the request');
  assert.equal(w.brain.queryInputs.at(-1)!.utterance, 'що за торт ми сьогодні закрили.');
});

test('what was issued today and what is due tomorrow are answered', async () => {
  const w = await vweb(); shop(w.db);
  w.brain.queries.push({ subject: 'orders', status: 'issued', from: TODAY, to: TODAY, measure: 'list' });
  const a = await w.turn('Абеліня, що сьогодні видали', { kind: 'free' });
  assert.match(a.say, /^Замовлення \(видані\), сьогодні/);
  const b = await w.turn('які замовлення на завтра', { kind: 'question', action: 'q_due', relDays: 1 });
  assert.ok(!/Чиє|Для кого/.test(b.say), b.say);
  assert.equal(b.listen, false);
});

test('prepayment question today', async () => {
  const w = await vweb(); shop(w.db);
  const r = await w.turn('Сьогодні отримала передоплату. Скільки вона складала?', { kind: 'question', action: 'q_paid', relDays: 0 });
  assert.match(norm(r.say), /^Сьогодні отримано 20,00 €: 1 передоплата/);
});

test('no question loop: choices, then she stops', async () => {
  const w = await vweb(); const s = shop(w.db);
  const q = await w.turn('відміть передоплату десять євро', { kind: 'action', action: 'order_prepay', amountEur: 10 });
  assert.equal(q.say, 'Чиє замовлення?');
  const m1 = await w.turn('Ти маєш знати, чи є це замовлення.', { kind: 'answer' }, q.dialog);
  assert.notEqual(m1.say, 'Чиє замовлення?');
  assert.match(m1.say, /^Почула: «Ти маєш знати, чи є це замовлення\.»\. Оберіть зі списку/);
  assert.ok(m1.choices && m1.choices.length >= 3, 'the open orders to tap');
  assert.ok(m1.choices!.some((c) => c.id === s.olenaOrder));
  assert.equal(m1.listen, true);
  const m2 = await w.turn('не знаю', { kind: 'unclear' }, q.dialog);
  assert.match(m2.say, /зупиняюсь\. Я можу, наприклад/);
  assert.equal(m2.listen, false);
  assert.ok(!w.said.slice(1).includes('Чиє замовлення?'), 'never asked twice');
});

test('a choice after a miss goes on to the card', async () => {
  const w = await vweb(); const s = shop(w.db);
  const q = await w.turn('передоплата десять євро', { kind: 'action', action: 'order_prepay', amountEur: 10 });
  const m1 = await w.turn('ну ти ж знаєш', { kind: 'unclear' }, q.dialog);
  assert.ok(m1.choices?.some((c) => c.id === s.miraOrder));
  const c = await w.choose(q.dialog, s.miraOrder);
  assert.match(norm(c.card!.title), /^Передоплата 10,00/);
});

test('a missed amount gets a hint, not the same question', async () => {
  const w = await vweb(); shop(w.db);
  const q = await w.turn('Міра дала передоплату', { kind: 'action', action: 'order_prepay', client: 'Міра' });
  const asked = q.say;
  const m1 = await w.turn('ну як завжди', { kind: 'answer' }, q.dialog);
  assert.notEqual(m1.say, asked);
  assert.match(m1.say, /Скажіть лише суму/);
  const m2 = await w.turn('ну як завжди', { kind: 'answer' }, q.dialog);
  assert.match(m2.say, /зупиняюсь/); assert.equal(m2.listen, false);
});

test('one order fits the day: taken and named', async () => {
  const w = await vweb(); const s = shop(w.db);
  const r = await w.turn('за неділю передоплата десять євро', { kind: 'action', action: 'order_prepay', amountEur: 10, date: '2026-12-20' });
  assert.match(r.say, /^Беру замовлення: Наполеон класичний · 1 кг · Олена, /);
  assert.match(norm(r.card!.title), /^Передоплата 10,00/);
  assert.equal(mustOrder(w.db, s.napOrder).prepaid_cents, 0, 'nothing before the tap');
  // two orders that day → the two to tap, not «Чиє замовлення?»
  const two = await w.turn('за суботу передоплата десять євро', { kind: 'action', action: 'order_prepay', amountEur: 10, date: '2026-12-19' });
  assert.equal(two.choices?.length, 2);
  assert.match(two.say, /^Підходить 2 замовлення\. Яке саме\?/);
});

// ---- review round 1 (2) F1: no loop through the choices list either
import { createClient } from '../src/domain/clients.ts';
import { createOrder, markPrepaid } from '../src/domain/orders.ts';
import { cakeId } from './helpers.ts';
import { zonedToUtc as zonedToUtcAt } from '../src/lib/time.ts';
import type { Intent } from '../src/voice/types.ts';

type Reply = { text: string; intent: Partial<Intent> };
const NON_FILLING: Reply[] = [
  { text: 'не знаю', intent: { kind: 'answer' } },
  { text: 'ну ти ж маєш знати', intent: { kind: 'unclear' } },
  { text: 'який виторг цього місяця', intent: { kind: 'question', action: 'q_month' } },
  { text: 'надрукуй чек', intent: { kind: 'cant' } },
  { text: 'яка погода', intent: { kind: 'outside' } },
  { text: 'так', intent: { kind: 'confirm' } },
  { text: 'девʼятий', intent: { kind: 'choose', choice: 9 } },
];

/** the two open questions of the review: «Чиє замовлення?» (order_prepay) and «Кого саме?» (q_owes, two clients with one name) */
async function opened(which: 'prepay' | 'owes') {
  const w = await vweb(); shop(w.db);
  createClient(w.db, 'Ана', '', NOW); createClient(w.db, 'Ана', '', NOW);
  const q = which === 'prepay'
    ? await w.turn('відміть передоплату десять євро', { kind: 'action', action: 'order_prepay', amountEur: 10 })
    : await w.turn('скільки винна Ана', { kind: 'question', action: 'q_owes', client: 'Ана' });
  assert.equal(q.listen, true, q.say);
  return { w, q, restate: (which === 'prepay' ? { kind: 'action', action: 'order_prepay', amountEur: 10 } : { kind: 'question', action: 'q_owes', client: 'Ана' }) as Partial<Intent> };
}

for (const which of ['prepay', 'owes'] as const) {
  for (const second of ['answer', 'unclear', 'question'] as const) {
    test(`no loop · ${which} · second miss ${second}`, async () => {
      const { w, q } = await opened(which);
      const m1 = await w.turn('не знаю', { kind: 'answer' }, q.dialog);
      assert.notEqual(m1.say, q.say); assert.equal(m1.listen, true); assert.ok(m1.choices?.length, 'choices to tap');
      const r = NON_FILLING.find((x) => x.intent.kind === second)!;
      const m2 = await w.turn(r.text, r.intent, q.dialog);
      assert.equal(m2.listen, false, m2.say);
      assert.notEqual(m2.say, q.say); assert.notEqual(m2.say, m1.say);
      if (second !== 'question') assert.match(m2.say, /зупиняюсь\. Я можу, наприклад/);
    });
  }
}

test('no loop · restating the request without the answer', async () => {
  for (const which of ['prepay', 'owes'] as const) {
    const { w, q, restate } = await opened(which);
    const m1 = await w.turn('ще раз', restate, q.dialog);
    assert.notEqual(m1.say, q.say); assert.equal(m1.listen, true);
    const m2 = await w.turn('ще раз', restate, q.dialog);
    assert.equal(m2.listen, false); assert.match(m2.say, /зупиняюсь/);
  }
});

test('no loop · any 5 non-filling replies (property)', async () => {
  let seed = 7;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let run = 0; run < 24; run++) {
    const which = run % 2 ? 'owes' : 'prepay';
    const { w, q, restate } = await opened(which);
    const pool = [...NON_FILLING.filter((x) => x.intent.kind !== 'question'), { text: 'ще раз', intent: restate }];
    const said = [q.say]; let stoppedAt = -1;
    for (let k = 0; k < 5; k++) {
      const r = pool[rnd(pool.length)];
      const a = await w.turn(r.text, r.intent, q.dialog);
      if (stoppedAt < 0) {
        assert.ok(!said.includes(a.say), `run ${run} reply ${k + 1}: «${a.say}» said twice`);
        said.push(a.say);
        if (!a.listen) stoppedAt = k;
      } else if (r.intent !== restate) {
        assert.ok(a.say !== q.say || !a.listen, `run ${run}: the question came back after she stopped`);
      }
    }
    assert.ok(stoppedAt >= 0 && stoppedAt <= 1, `run ${run}: listening stopped at reply ${stoppedAt + 1}`);
  }
});

// ---- F3: «хто ще не доплатив?» is answered, not «Про кого?»
test('who has not paid: all open balances', async () => {
  const w = await vweb(); shop(w.db);
  const r = await w.turn('хто ще не доплатив?', { kind: 'question', action: 'q_owes' });
  assert.notEqual(r.say, 'Про кого?');
  assert.equal(r.listen, false);
  assert.match(norm(r.say), /^Ще треба доплатити [\d ]+,\d{2} €: 3 замовлення від 2 клієнтів\.$/);
  assert.equal(r.info?.title, 'Не доплатили');
  assert.equal(r.info!.lines.length, 3);
  assert.ok(r.info!.lines.some((l) => /^Олена — Медовик 1,2 кг, 19 грудня: /.test(norm(l))));
  // the total is the sum of the lines (the same owedCents)
  const cents = (s: string) => Number(norm(s).match(/([\d ]+),(\d{2}) €/)!.slice(1).join('').replace(/ /g, ''));
  assert.equal(cents(r.say), r.info!.lines.reduce((t, l) => t + cents(l.split(': ').at(-1)!), 0));
});

// ---- F2: a prepayment changed later counts on each day by its change
test('prepayment changed later counts per day', async () => {
  const w = await vweb(); const s = shop(w.db);
  const day1 = zonedToUtcAt('2026-12-01', '10:00'); const day2 = zonedToUtcAt('2026-12-11', '10:00');
  const id = createOrder(w.db, { cakeId: cakeId(w.db, 'medovyk-chay'), weightG: 1500, dueDate: '2026-12-24', dueTime: '15:00', clientId: s.mira }, { now: day1, today: '2026-12-01' }).id;
  markPrepaid(w.db, id, 1000, mustOrder(w.db, id).version, { now: day1, today: '2026-12-01' });
  markPrepaid(w.db, id, 3000, mustOrder(w.db, id).version, { now: day2, today: '2026-12-11' });
  const on1 = await w.turn('скільки передоплат першого грудня', { kind: 'question', action: 'q_paid', date: '2026-12-01' });
  assert.match(norm(on1.say), /^1 грудня отримано 10,00 €: 1 передоплата\./);
  const today = await w.turn('скільки передоплат сьогодні від Міри', { kind: 'question', action: 'q_paid', client: 'Міра', relDays: 0 });
  assert.match(norm(today.say), /^Сьогодні від Міри отримано 20,00 €: 1 передоплата\./);
  // the free payments question agrees (A22)
  w.brain.queries.push({ subject: 'payments', from: '2026-12-01', to: '2026-12-01', measure: 'sum_paid' });
  const free = await w.turn('скільки грошей прийшло першого грудня', { kind: 'free' });
  assert.equal(norm(free.say).replace(/^.*?(\d[\d ]*,\d{2} €).*$/, '$1'), '10,00 €');
  // an old order (events without before/after, as written before this change) still counts by the text
  const old = createOrder(w.db, { cakeId: cakeId(w.db, 'medovyk-chay'), weightG: 1500, dueDate: '2026-12-24', dueTime: '15:00', clientName: 'Стара' }, { now: day1, today: '2026-12-01' }).id;
  markPrepaid(w.db, old, 1500, mustOrder(w.db, old).version, { now: day1, today: '2026-12-01' });
  w.db.prepare("UPDATE order_events SET before_json = NULL, after_json = NULL WHERE order_id = ? AND kind = 'prepaid'").run(old);
  const on1b = await w.turn('скільки передоплат першого грудня', { kind: 'question', action: 'q_paid', date: '2026-12-01' });
  assert.match(norm(on1b.say), /^1 грудня отримано 25,00 €: 2 передоплати\./);
  // no history at all (oldest data): the stored prepayment on its day
  w.db.prepare("DELETE FROM order_events WHERE order_id = ? AND kind = 'prepaid'").run(old);
  const on1c = await w.turn('скільки передоплат першого грудня', { kind: 'question', action: 'q_paid', date: '2026-12-01' });
  assert.match(norm(on1c.say), /^1 грудня отримано 25,00 €/);
});
