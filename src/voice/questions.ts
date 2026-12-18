// Questions by voice (spec 2026-12-18 decision 12): a short Ukrainian answer and a link; nothing is written.
import { orderQuote, type Order } from '../domain/orders.ts';
import { STATUS_LABEL, isOpen } from '../domain/orderStates.ts';
import { shoppingList, ALL_TO } from '../domain/shopping.ts';
import { listFree } from '../domain/shoppingFree.ts';
import { monthTotals } from '../domain/analytics.ts';
import { eur } from '../lib/money.ts';
import { resolveDate, sayOnDate, sayDate, plural, kgText, nameCase } from './words.ts';
import { clientOrders, clientName } from './match.ts';
import { type Handler, ask, tell, isStep, pickClient, pickOrder, orderLink } from './flow.ts';

const MONTH_IN = ['', 'січні', 'лютому', 'березні', 'квітні', 'травні', 'червні', 'липні', 'серпні', 'вересні', 'жовтні', 'листопаді', 'грудні'];
const amountOf = (o: Order) => o.unit === 'kg' ? kgText(o.weight_g ?? 0) : `${o.qty ?? 0} шт`;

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
  const c = pickClient(a, d, { askSay: 'Про кого?' });
  if (isStep(c)) return c;
  if (typeof c !== 'number') return tell(`${nameCase(c.unknown, 'gen')} немає серед клієнтів.`);
  const name = clientName(a.db, c);
  const open = clientOrders(a.db, c, { open: true });
  const owes = open.map((o) => orderQuote(a.db, o, a.settings).priceCents - o.prepaid_cents).filter((x) => x > 0);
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
