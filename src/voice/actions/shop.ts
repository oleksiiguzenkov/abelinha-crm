// Group B by voice: the shopping list, free items «Інше», Lidl Plus.
import { shoppingList, setMark, setHome, ALL_TO, ALL_HOME } from '../../domain/shopping.ts';
import { listFree, addFree, deleteFree, FREE_TEXT_MAX, FREE_AMOUNT_MAX } from '../../domain/shoppingFree.ts';
import { sendToLidl, lidlItemsFor, sendMessage } from '../../domain/lidlSend.ts';
import { cleanText } from '../../domain/orders.ts';
import { DomainError } from '../../domain/catalog.ts';
import { bestOf } from '../match.ts';
import { plural } from '../words.ts';
import { type Handler, ask, tell, isStep, card, pickProduct, inUnit, UNIT_WORD } from '../flow.ts';

const SHOP = { href: '/shopping', label: 'Відкрити закупи' };

export const shopBought: Handler = (a, d) => {
  const p = pickProduct(a, d, 'Що купили?');
  if (isStep(p)) return p;
  const it = shoppingList(a.db, a.today, ALL_TO).groups.flatMap((g) => g.items).find((x) => x.productId === p.id);
  if (!it || it.atHome) return tell(`«${p.name}» немає в закупах.`, SHOP);
  if (it.bought) return tell(`«${p.name}» уже відмічено як куплене.`, SHOP);
  return {
    t: 'card', card: card('Куплено', [`${p.name} — ${Math.round(it.toBuy * 100) / 100} ${UNIT_WORD[p.base_unit]}`]),
    say: `Відмітити ${p.name} як куплене?`,
    run: (b) => { setMark(b.db, p.id, 'all', 'bought', true, it.toBuy); return { say: 'Відмітила.', link: SHOP }; },
  };
};

export const shopHome: Handler = (a, d) => {
  const p = pickProduct(a, d, 'Що є вдома?');
  if (isStep(p)) return p;
  if (d.slots.qty === null) return ask('qty', `Скільки ${p.name} є вдома?`);
  const q = inUnit(d.slots.qty, d.slots.unit, p.base_unit);
  if (q === null) return tell(`«${p.name}» рахується в ${UNIT_WORD[p.base_unit]} — скажіть кількість у цих одиницях.`);
  if (!(q >= 0 && q <= 1_000_000)) return tell(`Скільки є вдома: від 0 до 1 000 000 ${UNIT_WORD[p.base_unit]}.`);
  return {
    t: 'card', card: card('Є вдома', [`${p.name} — ${q} ${UNIT_WORD[p.base_unit]}`]),
    say: `Записати, що вдома є ${q} ${UNIT_WORD[p.base_unit]} ${p.name}?`,
    run: (b) => { setHome(b.db, p.id, q >= ALL_HOME ? ALL_HOME : q); return { say: 'Записала.', link: SHOP }; },
  };
};

export const freeAdd: Handler = (a, d) => {
  if (!d.slots.text) return ask('text', 'Що додати в закупи?');
  let text: string; let amount: string;
  try {
    text = cleanText(d.slots.text, FREE_TEXT_MAX, 'freeText'); amount = cleanText(d.slots.amountText ?? '', FREE_AMOUNT_MAX, 'freeAmount');
  } catch (e) { if (e instanceof DomainError) return tell(`${e.message}.`); throw e; }
  if (!text) return ask('text', 'Що додати в закупи?');
  return {
    t: 'card', card: card('Додати в «Інше»', [amount ? `${text} — ${amount}` : text]),
    say: `Додати в закупи ${text}${amount ? `, ${amount}` : ''}?`,
    run: (b, token) => { addFree(b.db, { text, amount, formToken: token }, b.now); return { say: 'Додала в закупи.', link: { href: '/shopping#free', label: 'Відкрити закупи' } }; },
  };
};

export const freeRemove: Handler = (a, d) => {
  const items = listFree(a.db, a.now);
  let it = d.picks.free ? items.find((x) => x.id === d.picks.free) : undefined;
  if (!it) {
    if (!d.slots.text) return ask('text', 'Що прибрати з «Інше»?');
    const found = bestOf(d.slots.text, items, (x) => [x.text]);
    if (!found.length) return tell(`У «Інше» немає «${d.slots.text}».`, SHOP);
    if (found.length > 1) return { t: 'choose', key: 'free', say: 'Що саме прибрати?', choices: found.slice(0, 6).map((x) => ({ id: x.id, label: x.text, sub: x.amount || '' })) };
    it = found[0];
  }
  const x = it;
  return {
    t: 'card', card: card('Прибрати з «Інше»', [x.amount ? `${x.text} — ${x.amount}` : x.text]),
    say: `Прибрати ${x.text} із закупів?`,
    run: (b) => { deleteFree(b.db, x.id); return { say: 'Прибрала.', link: SHOP }; },
  };
};

export const lidlSend: Handler = (a) => {
  const n = lidlItemsFor(shoppingList(a.db, a.today, ALL_TO)).length;
  if (!n) return tell('Для Lidl зараз нічого купувати.', SHOP);
  return {
    t: 'card', card: card('Відправити в Lidl Plus', [`${n} ${plural(n, 'позиція', 'позиції', 'позицій')} з групи Lidl`, '«Інше» в Lidl не відправляється.']),
    say: `Відправити в Lidl Plus ${n} ${plural(n, 'позицію', 'позиції', 'позицій')}?`,
    run: async (b) => {
      const r = await sendToLidl(b.db, b.secretKey, b.lidlPlus(), { from: b.today, to: ALL_TO, now: b.now });
      const m = sendMessage(r);
      // not sent: the card stays usable, a second tap tries again (review 1 F4)
      if (r.error && r.error !== 'nothing') throw new DomainError(`lidl_${r.error}`, m.text, 409);
      return { say: m.text, link: { href: '/shopping?lidl=1', label: 'Відкрити закупи' } };
    },
  };
};
