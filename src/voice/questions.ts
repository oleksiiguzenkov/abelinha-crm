// Questions by voice (spec 2026-12-18 decision 12): a short Ukrainian answer and a link; nothing is written.
import { orderQuote, type Order } from '../domain/orders.ts';
import { STATUS_LABEL, isOpen } from '../domain/orderStates.ts';
import type { Settings } from '../domain/settings.ts';
import type { DB } from '../db/index.ts';
import { localDate, addDays, monthEnd } from '../lib/time.ts';
import { shoppingList, ALL_TO } from '../domain/shopping.ts';
import { listFree } from '../domain/shoppingFree.ts';
import { monthTotals } from '../domain/analytics.ts';
import { eur } from '../lib/money.ts';
import { resolveDate, resolvePastDate, sayOnDate, sayDate, sayPeriod, dayMonth, plural, kgText, nameCase } from './words.ts';
import { clientOrders, clientName } from './match.ts';
import { type Handler, type Step, type Link, ask, tell, isStep, pickClient, pickOrder, orderLink } from './flow.ts';
import type { Info } from './types.ts';

const MONTH_IN = ['', 'січні', 'лютому', 'березні', 'квітні', 'травні', 'червні', 'липні', 'серпні', 'вересні', 'жовтні', 'листопаді', 'грудні'];
export const amountOf = (o: Order) => o.unit === 'kg' ? kgText(o.weight_g ?? 0) : `${o.qty ?? 0} шт`;

export const qDue: Handler = (a, d) => {
  const date = resolveDate(d.slots, a.today);
  if (!date) return ask('date', 'На який день?');
  const list = a.db.prepare("SELECT * FROM orders WHERE due_date = ? AND status != 'cancelled' ORDER BY due_time, id").all(date) as Order[];
  const on = sayOnDate(date);
  if (!list.length) return tell(`${on[0].toUpperCase()}${on.slice(1)} замовлень немає.`, { href: '/orders', label: 'Замовлення' });
  const parts = list.slice(0, 8).map((o) => { const n = clientName(a.db, o.client_id); return `${o.cake_name} ${amountOf(o)}${n ? ` для ${nameCase(n, 'gen')}` : ''} о ${o.due_time}`; });
  return tell(`${on[0].toUpperCase()}${on.slice(1)} ${list.length} ${plural(list.length, 'замовлення', 'замовлення', 'замовлень')}: ${parts.join('; ')}${list.length > 8 ? ' і ще інші' : ''}.`, { href: '/orders', label: 'Замовлення' });
};

export const qOwes: Handler = (a, d) => {
  // «хто ще не доплатив?»: no client said → every open order with something left to pay (review 1 F3)
  if (!d.slots.client && !d.picks.client) {
    const open = (a.db.prepare("SELECT * FROM orders WHERE status NOT IN ('closed','cancelled') ORDER BY due_date, due_time, id").all() as Order[])
      .map((o) => ({ o, left: owedCents(a.db, o, a.settings) })).filter((x) => x.left > 0);
    const link = { href: '/orders', label: 'Замовлення' };
    if (!open.length) return tell('Ніхто нічого не винен: усі відкриті замовлення оплачені.', link);
    const total = open.reduce((t, x) => t + x.left, 0);
    const who = new Set(open.map((x) => x.o.client_id ?? -x.o.id)).size;
    const lines = open.map(({ o, left }) => `${clientName(a.db, o.client_id) || 'Клієнт не вказано'} — ${o.cake_name} ${amountOf(o)}, ${dayMonth(o.due_date)}: ${eur(left)}`);
    return tell(`Ще треба доплатити ${eur(total)}: ${open.length} ${plural(open.length, 'замовлення', 'замовлення', 'замовлень')} від ${who} ${plural(who, 'клієнта', 'клієнтів', 'клієнтів')}.`, link, info('Не доплатили', lines));
  }
  const c = pickClient(a, d, { askSay: 'Про кого?' });
  if (isStep(c)) return c;
  if (typeof c !== 'number') return tell(`${nameCase(c.unknown, 'gen')} немає серед клієнтів.`);
  const name = clientName(a.db, c);
  const open = clientOrders(a.db, c, { open: true });
  const owes = open.map((o) => owedCents(a.db, o, a.settings)).filter((x) => x > 0);
  const total = owes.reduce((t, x) => t + x, 0);
  const link = { href: `/clients/${c}`, label: 'Відкрити клієнта' };
  if (!total) return tell(`${name}: доплачувати нічого не треба.`, link);
  return tell(`${name}: ще треба доплатити ${eur(total)} за ${owes.length} ${plural(owes.length, 'замовлення', 'замовлення', 'замовлень')}.`, link);
};

export const qBuy: Handler = (a) => {
  const items = shoppingList(a.db, a.today, ALL_TO).groups.flatMap((g) => g.items).filter((i) => !i.atHome && !i.bought);
  const free = listFree(a.db, a.now).filter((f) => !f.bought_day);
  const link = { href: '/shopping', label: 'Відкрити закупи' };
  if (!items.length && !free.length) return tell('Купувати зараз нічого не треба.', link);
  const said = items.slice(0, 8).map((i) => `${i.name}${i.packs ? ` — ${i.packs} уп.` : ''}`);
  const more = items.length > 8 ? ` і ще ${items.length - 8}` : '';
  const freeSay = free.length ? ` В «Інше»: ${free.slice(0, 5).map((f) => f.amount ? `${f.text}, ${f.amount}` : f.text).join('; ')}.` : '';
  return tell(`${items.length ? `Купити ${items.length} ${plural(items.length, 'позицію', 'позиції', 'позицій')}: ${said.join('; ')}${more}.` : ''}${freeSay}`.trim(), link);
};

export const qMonth: Handler = (a, d) => {
  const ym = d.slots.month && /^\d{4}-(0[1-9]|1[0-2])$/.test(d.slots.month) ? d.slots.month : a.today.slice(0, 7);
  const m = monthTotals(a.db, ym);
  const when = `У ${MONTH_IN[Number(ym.slice(5, 7))]}${ym.slice(0, 4) !== a.today.slice(0, 4) ? ` ${ym.slice(0, 4)} року` : ''}`;
  return tell(`${when} виручка ${eur(m.revenue)}, прибуток ${eur(m.profit)}, закрито ${m.orders} ${plural(m.orders, 'замовлення', 'замовлення', 'замовлень')}.`, { href: '/analytics', label: 'Аналітика' });
};

export const qOrder: Handler = (a, d) => {
  const o = pickOrder(a, d, () => null);
  if (isStep(o)) return o;
  const n = clientName(a.db, o.client_id);
  const pay = o.prepaid_cents ? `, передоплата ${eur(o.prepaid_cents)}` : isOpen(o.status) ? ', без передоплати' : '';
  return tell(`${o.cake_name} ${amountOf(o)}${n ? ` для ${nameCase(n, 'gen')}` : ''}, ${sayDate(o.due_date)} о ${o.due_time} — статус «${STATUS_LABEL[o.status]}»${pay}.`, orderLink(o));
};

/** What is still to pay on an order: the quoted price minus the prepayment, open orders only (the one place q_owes and free questions use). */
export function owedCents(db: DB, o: Order, s: Settings): number {
  if (!isOpen(o.status)) return 0;
  return Math.max(0, orderQuote(db, o, s).priceCents - o.prepaid_cents);
}

/** One payment received: a prepayment change on its own day (from the order's history), a balance paid on close on the day of
 *  `closed_at` (Lisbon days). A prepayment lowered later is a negative change on that later day. */
export interface Payment { order: Order; kind: 'prepay' | 'final'; cents: number; day: string }

/** «передоплату отримано: 1 234,50 €.» → 123450 (old events carry only the text) */
function centsInText(t: string): number | null {
  const m = /отримано:\s*([\d\s\u00a0\u202f.]+,\d{2})/.exec(t);
  return m ? Number(m[1].replace(/[\s\u00a0\u202f.,]/g, '')) : null;
}
/** Each prepayment change of an order as {cents, at}: from its 'prepaid' events (after − before; old events: the amount in the
 *  text minus the running total). Null when the history is missing or does not add up to the stored prepayment (old data). */
export function prepayChanges(db: DB, o: Order): { cents: number; at: number }[] | null {
  const ev = db.prepare("SELECT at, text, before_json, after_json FROM order_events WHERE order_id = ? AND kind = 'prepaid' ORDER BY at, id").all(o.id) as { at: number; text: string; before_json: string | null; after_json: string | null }[];
  if (!ev.length) return null;
  let total = 0; const out: { cents: number; at: number }[] = [];
  for (const e of ev) {
    let after: number | null = null; let before = total;
    try {
      const A = e.after_json ? JSON.parse(e.after_json) as { prepaidCents?: unknown } : null;
      const B = e.before_json ? JSON.parse(e.before_json) as { prepaidCents?: unknown } : null;
      if (A && Number.isInteger(A.prepaidCents)) after = A.prepaidCents as number;
      if (B && Number.isInteger(B.prepaidCents)) before = B.prepaidCents as number;
    } catch { /* old or odd row: the text below */ }
    if (after === null) after = centsInText(e.text);
    if (after === null) return null;
    if (after - before) out.push({ cents: after - before, at: e.at });
    total = after;
  }
  return total === o.prepaid_cents ? out : null;
}

/** Payments received between two Lisbon days (inclusive; null = open end), of the given clients (null = all), oldest first.
 *  Read from what markPrepaid and closeOrder write; a cancelled order's prepayment still counts on its day (plan O2). */
export function paymentsIn(db: DB, from: string | null, to: string | null, clientIds: number[] | null): Payment[] {
  const rows = db.prepare("SELECT * FROM orders WHERE prepaid_cents > 0 OR prepaid_at IS NOT NULL OR (status = 'closed' AND balance_paid_cents > 0 AND closed_at IS NOT NULL) ORDER BY id").all() as Order[];
  const inRange = (d: string) => (!from || d >= from) && (!to || d <= to);
  const out: Payment[] = [];
  for (const o of rows) {
    if (clientIds && (o.client_id === null || !clientIds.includes(o.client_id))) continue;
    const changes = prepayChanges(db, o);
    if (changes) for (const c of changes) { const day = localDate(c.at); if (inRange(day)) out.push({ order: o, kind: 'prepay', cents: c.cents, day }); }
    else if (o.prepaid_cents > 0 && o.prepaid_at !== null) { const day = localDate(o.prepaid_at); if (inRange(day)) out.push({ order: o, kind: 'prepay', cents: o.prepaid_cents, day }); }
    if (o.status === 'closed' && (o.balance_paid_cents ?? 0) > 0 && o.closed_at !== null) { const day = localDate(o.closed_at); if (inRange(day)) out.push({ order: o, kind: 'final', cents: o.balance_paid_cents!, day }); }
  }
  return out.sort((x, y) => x.day.localeCompare(y.day) || x.order.id - y.order.id);
}

export const MAX_LINES = 12;
export function info(title: string, lines: string[]): Info {
  return { title, lines: lines.length > MAX_LINES ? [...lines.slice(0, MAX_LINES), `і ще ${lines.length - MAX_LINES}`] : lines };
}

/** «Сьогодні отримано 70,00 €: 2 передоплати і 1 остаточна оплата.» + one line per payment. */
export function paidAnswer(db: DB, list: Payment[], from: string | null, to: string | null, today: string, who: string, link: Link): Step {
  const period = sayPeriod(from, to, today);
  const from_ = who ? ` від ${nameCase(who, 'gen')}` : '';
  if (!list.length) return tell(`${period}${from_} оплат не було.`, link);
  const pre = list.filter((p) => p.kind === 'prepay').length; const fin = list.length - pre;
  const total = list.reduce((t, p) => t + p.cents, 0);
  const parts = [pre ? `${pre} ${plural(pre, 'передоплата', 'передоплати', 'передоплат')}` : '', fin ? `${fin} ${plural(fin, 'остаточна оплата', 'остаточні оплати', 'остаточних оплат')}` : ''].filter(Boolean);
  const oneDay = !!from && from === to;
  const lines = list.map((p) => {
    const n = clientName(db, p.order.client_id) || 'без імені';
    return `${n} — ${p.order.cake_name} ${amountOf(p.order)}, на ${dayMonth(p.order.due_date)}: ${p.kind === 'prepay' ? 'передоплата' : 'остаточна оплата'} ${eur(p.cents)}${oneDay ? '' : ` (${dayMonth(p.day)})`}`;
  });
  return tell(`${period}${from_} отримано ${eur(total)}: ${parts.join(' і ')}.`, link, info('Оплати', lines));
}

/** «Скільки передоплат сьогодні / за тиждень?», «Скільки заплатила Міра?» (spec 2026-12-18 questions [call]). */
export const qPaid: Handler = (a, d) => {
  let clientIds: number[] | null = null; let who = '';
  let link: Link = { href: '/orders', label: 'Замовлення' };
  if (d.slots.client || d.picks.client) {
    const c = pickClient(a, d, { askSay: 'Від кого?' });
    if (isStep(c)) return c;
    if (typeof c !== 'number') return tell(`${nameCase(c.unknown, 'gen')} немає серед клієнтів.`);
    clientIds = [c]; who = clientName(a.db, c); link = { href: `/clients/${c}`, label: 'Відкрити клієнта' };
  }
  let from: string | null; let to: string | null;
  const p = d.slots.period;
  if (p === 'all') { from = null; to = null; }
  else if (p === 'week') { to = a.today; from = addDays(a.today, -6); }
  else if (p === 'month' || (p === null && d.slots.month)) {
    const ym = d.slots.month && /^\d{4}-(0[1-9]|1[0-2])$/.test(d.slots.month) ? d.slots.month : a.today.slice(0, 7);
    from = `${ym}-01`; to = monthEnd(ym);
  } else {
    const day = resolvePastDate(d.slots, a.today);
    if (day) { from = day; to = day; } else if (clientIds) { from = null; to = null; } else { from = a.today; to = a.today; }
  }
  return paidAnswer(a.db, paymentsIn(a.db, from, to, clientIds), from, to, a.today, who, link);
};
