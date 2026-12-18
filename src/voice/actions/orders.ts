// Group A by voice: every action goes through the order's own write function (validation, version, status rules inside its
// transaction). The card shows exactly what that function will be called with; confirm calls it with the version read here.
import {
  validateOrderInput, previewQuote, createOrder, markPrepaid, stepStatus, closeOrder, cancelOrder, cancelHint, deleteOrder, updateOrder, orderQuote,
  orderExtras, bakeMode, PAY_METHODS, setOrderClient, mustOrder, requireClient, type Order, type OrderInput, type PayMethod,
} from '../../domain/orders.ts';
import { DomainError } from '../../domain/catalog.ts';
import { FLOW, STATUS_LABEL, isOpen, canClose, canCancel } from '../../domain/orderStates.ts';
import { eur } from '../../lib/money.ts';
import { resolveDate, sayDate, sayOnDate, sayMoney, sayKg, kgText, nameCase, isFeminine } from '../words.ts';
import { clientName } from '../match.ts';
import {
  type Act, type Step, type Handler, ask, tell, isStep, cents, grams, dctx, card, pickClient, pickOrder, pickCake, pickProduct, orderWhat, orderLink, inUnit, UNIT_WORD, staleUnless,
} from '../flow.ts';
import type { Draft } from '../dialogue.ts';

const closedWhy = (o: Order, what: string): string | null =>
  o.status === 'cancelled' ? `Це замовлення скасоване — ${what}.` : o.status === 'closed' ? `Це замовлення вже закрите — ${what}.` : null;
const lines = (a: Act, o: Order) => [orderWhat(o), sayDate(o.due_date), clientName(a.db, o.client_id)];
/** Orders have a date only (owner 2026-12-18): a time she says is answered once, never asked for. */
export const NO_TIME = 'Час у замовленнях не ведемо — лише дату.';
const whose = (a: Act, o: Order) => { const n = clientName(a.db, o.client_id); return n ? ` для ${nameCase(n, 'gen')}` : ''; };
const domainSay = (e: unknown): Step => { if (e instanceof DomainError) return tell(e.message); throw e; };

export const orderCreate: Handler = (a, d) => {
  const cake = pickCake(a, d, 'Який торт?');
  if (isStep(cake)) return cake;
  const date = resolveDate(d.slots, a.today);
  if (!date) return ask('date', 'На коли?');
  const weightG = cake.unit === 'kg' ? grams(d.slots.weightKg) : null;
  const qty = cake.unit === 'piece' ? d.slots.qty : null;
  if (cake.unit === 'kg' && weightG === null) return ask('weight', 'Яка вага?');
  if (cake.unit === 'piece' && qty === null) return ask('qty', 'Скільки штук?');
  const c = pickClient(a, d, { askSay: 'Для кого замовлення?' });
  if (isStep(c)) return c;
  const newName = typeof c === 'number' ? null : c.unknown.trim();
  const name = typeof c === 'number' ? clientName(a.db, c) : newName!;
  const input: OrderInput = {
    cakeId: cake.id, weightG, qty: qty === null ? null : qty, dueDate: date, unitPriceCents: cents(d.slots.amountEur),
    ...(typeof c === 'number' ? { clientId: c } : { clientName: newName! }), notes: d.slots.text ?? '',
  };
  try { validateOrderInput(a.db, input, { ...dctx(a), creating: true }); requireClient(input); } catch (e) { return domainSay(e); }
  const q = previewQuote(a.db, input, a.settings);
  const amount = cake.unit === 'kg' ? kgText(weightG!) : `${qty} шт`;
  const offer = newName ? `${nameCase(newName, 'gen')} немає серед клієнтів. Створити ${isFeminine(newName) ? 'нову клієнтку' : 'нового клієнта'} ${nameCase(newName, 'acc')}? ` : '';
  return {
    t: 'card',
    card: card('Нове замовлення', [`${cake.name} · ${amount}`, sayDate(date), newName ? `Новий клієнт: ${newName}` : name,
      `Ціна: ${eur(q.priceCents)}${input.unitPriceCents ? ' (своя ціна)' : ''}`, input.notes ? `Побажання: ${input.notes}` : '']),
    say: `${offer}Нове замовлення: ${cake.name}, ${cake.unit === 'kg' ? sayKg(weightG!) : `${qty} шт`}, ${sayOnDate(date)}, для ${nameCase(name, 'gen')}. Ціна ${sayMoney(q.priceCents)}. Підтвердити?`,
    run: (b, token) => {
      const r = createOrder(b.db, input, { ...dctx(b), formToken: token, expectedPriceCents: q.priceCents });
      return { say: r.loadWarning ? `Замовлення створено. ${r.loadWarning}.` : 'Замовлення створено.', link: { href: `/orders/${r.id}`, label: 'Відкрити замовлення' } };
    },
  };
};

export const orderPrepay: Handler = (a, d) => {
  const o = pickOrder(a, d, (x) => closedWhy(x, 'передоплату вже не внести'));
  if (isStep(o)) return o;
  const amt = cents(d.slots.amountEur);
  if (amt === null) return ask('amount', 'Скільки передоплати?');
  if (!(amt > 0 && amt <= 1_000_000)) return tell('Сума передоплати — більше нуля і до 10 000 євро.');
  return {
    t: 'card', card: card(`Передоплата ${eur(amt)}`, [...lines(a, o), o.prepaid_cents ? `Було: ${eur(o.prepaid_cents)}` : '']),
    say: `Передоплата ${sayMoney(amt)}${whose(a, o)}: ${o.cake_name}, ${sayOnDate(o.due_date)}. Підтвердити?`,
    run: (b) => { markPrepaid(b.db, o.id, amt, o.version, dctx(b)); return { say: 'Передоплату записано.', link: orderLink(o) }; },
  };
};

export const orderStep: Handler = (a, d) => {
  const o = pickOrder(a, d, (x) => closedWhy(x, 'статус не змінити'));
  if (isStep(o)) return o;
  const next = FLOW[FLOW.indexOf(o.status) + 1];
  if (next === 'prepaid') { d.action = 'order_prepay'; d.picks.order = o.id; return orderPrepay(a, d); }
  if (next === 'closed') { d.action = 'order_close'; d.picks.order = o.id; return orderClose(a, d); }
  return {
    t: 'card', card: card(`Статус: ${STATUS_LABEL[next]}`, [...lines(a, o), `Зараз: ${STATUS_LABEL[o.status]}`]),
    say: `Перевести ${o.cake_name}${whose(a, o)} у статус «${STATUS_LABEL[next]}»?`,
    run: (b) => { stepStatus(b.db, o.id, next, o.version, dctx(b)); return { say: `Статус змінено: ${STATUS_LABEL[next]}.`, link: orderLink(o) }; },
  };
};

const METHOD_SAY = 'Як отримали залишок: MB Way, готівка, картка чи переказ?';
export const orderClose: Handler = (a, d) => {
  const o = pickOrder(a, d, (x) => canClose(x.status) ? null : 'Замовлення вже закрите або скасоване.');
  if (isStep(o)) return o;
  const shared = !!o.bake_id && bakeMode(a.db, o.bake_id) !== 'single';
  let real: number | null = null;
  if (o.unit === 'kg' && !shared) {
    real = grams(d.slots.weightKg);
    if (real === null) return ask('weight', 'Яка реальна вага?');
    if (!(real > 0 && real <= 1_000_000)) return tell('Реальна вага — більше нуля і до 1000 кг.');
  }
  const method = d.slots.method;
  if (!method) return ask('method', METHOD_SAY);
  const q = orderQuote(a.db, o, a.settings, real ? { weightG: real } : {});
  const paid = cents(d.slots.amountEur) ?? q.priceCents - o.prepaid_cents;
  const m = PAY_METHODS[method as PayMethod];
  return {
    t: 'card', card: card('Закрити замовлення', [...lines(a, o), real ? `Реальна вага: ${kgText(real)}` : '', `Остаточна ціна: ${eur(q.priceCents)}`,
      `Передоплата: ${eur(o.prepaid_cents)}`, `Залишок: ${eur(paid)} · ${m}`]),
    say: `Закрити ${o.cake_name}${whose(a, o)}${real ? `, реальна вага ${sayKg(real)}` : ''}? Остаточна ціна ${sayMoney(q.priceCents)}, залишок ${sayMoney(paid)}, ${m}.`,
    run: (b) => { closeOrder(b.db, o.id, { realWeightG: real, method, balancePaidCents: paid }, o.version, dctx(b)); return { say: 'Замовлення закрито.', link: orderLink(o) }; },
  };
};

export const orderCancel: Handler = (a, d) => {
  const o = pickOrder(a, d, (x) => canCancel(x.status) ? null : 'Це замовлення вже не можна скасувати.');
  if (isStep(o)) return o;
  let kind: 'keep' | 'refund_all' | 'refund_part'; let refund = 0;
  if (!o.prepaid_cents) kind = 'keep';
  else if (!d.slots.refund) {
    const hint = cancelHint(a.today, o.due_date) === 'refund'
      ? `До видачі більше трьох днів — передоплату зазвичай повертають. Повернути все, частину чи залишити ${sayMoney(o.prepaid_cents)}?`
      : `До видачі три дні або менше — передоплату зазвичай залишають. Залишити ${sayMoney(o.prepaid_cents)}, повернути все чи частину?`;
    return ask('refund', hint);
  } else if (d.slots.refund === 'none') kind = 'keep';
  else if (d.slots.refund === 'all') { kind = 'refund_all'; refund = o.prepaid_cents; }
  else {
    kind = 'refund_part';
    const r = cents(d.slots.amountEur);
    if (r === null) return ask('amount', 'Скільки повернути?');
    if (!(r > 0 && r < o.prepaid_cents)) return tell(`Сума повернення — більше нуля і менше ${sayMoney(o.prepaid_cents)}.`);
    refund = r;
  }
  return {
    t: 'card', card: card('Скасувати замовлення', [...lines(a, o), `Повернути: ${eur(refund)}`, `Залишити: ${eur(o.prepaid_cents - refund)}`], { confirm: 'Так, скасувати', danger: true }),
    say: `Скасувати ${o.cake_name}${whose(a, o)}, ${sayOnDate(o.due_date)}? Повернути ${sayMoney(refund)}, залишити ${sayMoney(o.prepaid_cents - refund)}.`,
    run: (b) => { cancelOrder(b.db, o.id, { kind, refundCents: kind === 'refund_part' ? refund : undefined }, o.version, dctx(b)); return { say: 'Замовлення скасовано.', link: orderLink(o) }; },
  };
};

export const orderDelete: Handler = (a, d) => {
  const o = pickOrder(a, d, (x) => x.status !== 'new' || x.prepaid_cents > 0 ? 'Після оплати замовлення можна лише скасувати.' : null);
  if (isStep(o)) return o;
  return {
    t: 'card', card: card('Видалити замовлення', [...lines(a, o), 'Замовлення зникне назавжди.'], { confirm: 'Так, видалити', danger: true }),
    say: `Видалити замовлення ${o.cake_name}${whose(a, o)}, ${sayOnDate(o.due_date)}? Його не можна буде повернути.`,
    run: (b) => { deleteOrder(b.db, o.id, o.version); return { say: 'Замовлення видалено.', link: { href: '/orders', label: 'Замовлення' } }; },
  };
};

function editField(d: Draft): string | null {
  const s = d.slots;
  if (s.field) return s.field;
  if (s.amountEur !== null) return 'price';
  if (s.date || s.weekday || s.relDays !== null) return 'date';
  if (s.hour !== null) return 'time';
  if (s.weightKg !== null) return 'weight';
  if (s.qty !== null) return 'qty';
  if (s.cake) return 'filling';
  if (s.client2) return 'client';
  if (s.text) return 'notes';
  return null;
}
/** The order's client (owner 2026-12-18): set or corrected in any state, closed included — the same function as the order page's «Клієнт». */
function orderClient(a: Act, d: Draft): Step {
  const o = pickOrder(a, d, (x) => x.status === 'cancelled' ? 'Скасоване замовлення не змінюється.' : null);
  if (isStep(o)) return o;
  const c = pickClient(a, d, { key: 'client2', askSay: 'Хто клієнт цього замовлення?' });
  if (isStep(c)) return c;
  const name = typeof c === 'number' ? clientName(a.db, c) : c.unknown.trim();
  if (typeof c === 'number' && c === o.client_id) return tell(`${name} вже клієнт цього замовлення.`, orderLink(o));
  return {
    t: 'card', card: card('Змінити клієнта', [...lines(a, o), `Новий клієнт — ${name}${typeof c === 'number' ? '' : ' (новий запис у клієнтах)'}`]),
    say: `Записати клієнтом ${nameCase(name, 'acc')}?`,
    run: (b) => {
      const cur = mustOrder(b.db, o.id);
      staleUnless(cur.version === o.version);
      setOrderClient(b.db, o.id, typeof c === 'number' ? { clientId: c } : { name }, o.version, dctx(b));
      return { say: 'Клієнта записано.', link: orderLink(o) };
    },
  };
}
export const orderEdit: Handler = (a, d) => {
  const named = editField(d);
  // «перенеси на суботу о 15:00» moves the day; a time alone is answered honestly and nothing changes (spec 2026-12-18)
  const hasDay = !!(d.slots.date || d.slots.weekday || d.slots.relDays !== null);
  const field = named === 'time' && hasDay ? 'date' : named;
  if (field === 'time') return tell(NO_TIME);
  // the edit form does not change these (plan C7): «the same rules as the form»
  if (field === 'price') return tell('Ціну вже створеного замовлення змінити не можна — так само, як у формі. Можна скасувати його й створити нове.');
  if (field === 'client') return orderClient(a, d);
  const o = pickOrder(a, d, (x) => isOpen(x.status) ? null : 'Закрите або скасоване замовлення не змінюється.');
  if (isStep(o)) return o;
  if (!field) return ask('field', 'Що змінити: дату, вагу, начинку чи побажання?');
  const patch: Partial<OrderInput> = {}; let what = '';
  if (field === 'date') { const x = resolveDate(d.slots, a.today); if (!x) return ask('date', 'На яку дату?'); patch.dueDate = x; what = `дата: ${sayDate(x)}`; }
  else if (field === 'weight') { const x = grams(d.slots.weightKg); if (x === null) return ask('weight', 'Яка нова вага?'); patch.weightG = x; what = `вага: ${kgText(x)}`; }
  else if (field === 'qty') { if (d.slots.qty === null) return ask('qty', 'Скільки штук?'); patch.qty = d.slots.qty; what = `кількість: ${d.slots.qty} шт`; }
  else if (field === 'filling') { const c = pickCake(a, d, 'Яка начинка?'); if (isStep(c)) return c; patch.cakeId = c.id; what = `торт: ${c.name}`; }
  else if (field === 'notes' || field === 'name') { if (!d.slots.text) return ask('text', 'Що записати?'); patch.notes = [o.notes.trimEnd(), d.slots.text].filter(Boolean).join('\n'); what = `побажання: ${d.slots.text}`; }
  else return ask('field', 'Що змінити: дату, вагу, начинку чи побажання?');
  try {
    const next = { ...patch };
    validateOrderInput(a.db, { cakeId: o.cake_id ?? 0, weightG: o.weight_g, qty: o.qty, dueDate: o.due_date, notes: o.notes, ...next },
      { ...dctx(a), creating: false, currentCakeId: o.cake_id, currentDueDate: o.due_date, currentWeightG: o.weight_g, partOfBake: o.sale_kind !== 'whole' });
  } catch (e) { return domainSay(e); }
  return {
    t: 'card', card: card('Змінити замовлення', [...lines(a, o), `Нове — ${what}`]),
    say: `Змінити ${o.cake_name}${whose(a, o)}: ${what}?`,
    run: (b) => { updateOrder(b.db, o.id, patch, o.version, dctx(b)); return { say: 'Замовлення змінено.', link: orderLink(o) }; },
  };
};

/** «Продукти не за рецептом» for one order (spec 2026-12-17): added to the stored ones through updateOrder. */
export const orderExtra: Handler = (a, d) => {
  const o = pickOrder(a, d, (x) => isOpen(x.status) ? null : 'Закрите або скасоване замовлення не змінюється.');
  if (isStep(o)) return o;
  const p = pickProduct(a, d, 'Який продукт додати?');
  if (isStep(p)) return p;
  if (d.slots.qty === null) return ask('qty', `Скільки ${p.base_unit === 'pcs' ? 'штук' : p.base_unit === 'ml' ? 'мілілітрів' : 'грамів'}?`);
  const qty = inUnit(d.slots.qty, d.slots.unit, p.base_unit);
  if (qty === null) return tell(`«${p.name}» рахується в ${UNIT_WORD[p.base_unit]} — скажіть кількість у цих одиницях.`);
  const had = orderExtras(a.db, o.id).filter((x) => x.productId !== null).map((x) => ({ productId: x.productId as number, qty: x.qty }));
  const list = [...had.filter((x) => x.productId !== p.id), { productId: p.id, qty }];
  return {
    t: 'card', card: card('Продукт не за рецептом', [...lines(a, o), `Додати: ${p.name} — ${qty} ${UNIT_WORD[p.base_unit]}`]),
    say: `Додати до замовлення ${o.cake_name}${whose(a, o)} ${p.name}, ${qty} ${UNIT_WORD[p.base_unit]}?`,
    run: (b) => { updateOrder(b.db, o.id, { extras: list }, o.version, dctx(b)); return { say: 'Продукт додано до замовлення.', link: orderLink(o) }; },
  };
};
