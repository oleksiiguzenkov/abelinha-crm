// Group A by voice: AI proposals from client chats and merged cakes, through their own domain functions.
import { getProposal, proposalInput, proposalFacts, confirmProposal, applyChange, acceptPaid, rejectProposal, snoozeProposal, type Proposal } from '../../domain/proposals.ts';
import { mergePreview, mergeOrders, unmergeBake, closeBake, getBake } from '../../domain/bakes.ts';
import { validateOrderInput, previewQuote, mustOrder, getOrder, bakeMode, type OrderInput } from '../../domain/orders.ts';
import { DomainError } from '../../domain/catalog.ts';
import type { AgreementT } from '../../ai/client.ts';
import { eur } from '../../lib/money.ts';
import { isOpen } from '../../domain/orderStates.ts';
import { sayDate, kgText, sayKg, nameCase } from '../words.ts';
import { clientChats, clientName } from '../match.ts';
import { type Act, type Step, type Handler, tell, isStep, grams, dctx, card, pickClient, pickOrder, orderWhat, orderLink, liveChat } from '../flow.ts';
import type { Draft } from '../dialogue.ts';

const KIND_SAY: Record<Proposal['kind'], string> = { new: 'нове замовлення', change: 'зміна замовлення', maybe_existing: 'можливо, вже є замовлення', paid: 'пише, що оплатила' };

/** The client's open AI proposals, only from chats Абелінья may touch (never a hidden chat). */
function pickProposal(a: Act, d: Draft, kinds: Proposal['kind'][]): Proposal | Step {
  if (d.picks.proposal) {
    const p = getProposal(a.db, d.picks.proposal);
    if (!p || (p.status !== 'open' && p.status !== 'snoozed')) return tell('Цю пропозицію вже оброблено.');
    return p;
  }
  const c = pickClient(a, d, { askSay: 'Від кого пропозиція?' });
  if (isStep(c)) return c;
  if (typeof c !== 'number') return tell(`${nameCase(c.unknown, 'gen')} немає серед клієнтів.`);
  const chats = clientChats(a.db, c);
  if (!chats.usable.length) return tell(chats.hidden ? 'Цей чат прихований — Абелінья його не читає.' : `${clientName(a.db, c)}: чату немає.`);
  const ids = chats.usable.map((x) => x.id);
  const list = (a.db.prepare(`SELECT * FROM proposals WHERE status = 'open' AND chat_id IN (${ids.map(() => '?').join(',')}) ORDER BY created_at DESC, id`).all(...ids) as Proposal[])
    .filter((p) => kinds.includes(p.kind));
  if (!list.length) return tell(`${clientName(a.db, c)}: нових пропозицій від ШІ немає.`, { href: `/chats/${ids[0]}`, label: 'Відкрити чат' });
  if (list.length === 1) { d.picks.proposal = list[0].id; return list[0]; }
  return { t: 'choose', key: 'proposal', say: 'Яка саме пропозиція?', choices: list.slice(0, 6).map((p) => { const f = proposalFacts(a.db, p); return { id: p.id, label: f.what, sub: `${KIND_SAY[p.kind]}${f.dueDate ? ` · ${sayDate(f.dueDate)}` : ''}` }; }) };
}
const propLink = (p: Proposal) => ({ href: p.kind === 'paid' ? `/chats/${p.chat_id}` : `/proposals/${p.id}`, label: 'Відкрити пропозицію' });

export const proposalConfirm: Handler = (a, d) => {
  const p = pickProposal(a, d, ['new', 'maybe_existing', 'change']);
  if (isStep(p)) return p;
  if (p.kind === 'change' && p.order_id) {
    const o = mustOrder(a.db, p.order_id);
    const ag = JSON.parse(p.payload) as AgreementT;
    const patch: Partial<OrderInput> = { clientId: o.client_id, chatId: o.chat_id };
    const what: string[] = [];
    if (ag.weightKg) { patch.weightG = Math.round(ag.weightKg * 1000); what.push(`вага ${kgText(patch.weightG)}`); }
    if (ag.dueDate) { patch.dueDate = ag.dueDate; what.push(sayDate(ag.dueDate)); }
    if (ag.dueTime) { patch.dueTime = ag.dueTime; what.push(ag.dueTime); }
    if (ag.decorEur !== null && ag.decorEur !== undefined) { patch.decorCents = Math.round(ag.decorEur * 100); what.push(`декор ${eur(patch.decorCents)}`); }
    if (ag.wishes && !o.notes.toLowerCase().includes(ag.wishes.toLowerCase())) { patch.notes = [o.notes.trimEnd(), `Побажання: ${ag.wishes}`].filter(Boolean).join('\n'); what.push('побажання'); }
    if (!what.length) return tell('У цій зміні нічого не змінюється — відкрийте її.', propLink(p));
    return {
      t: 'card', card: card('Зміна з чату', [orderWhat(o), clientName(a.db, o.client_id), `Нове: ${what.join(', ')}`]),
      say: `Застосувати зміну до ${o.cake_name}: ${what.join(', ')}?`,
      run: (b) => { liveChat(b.db, p.chat_id); applyChange(b.db, p.id, patch, o.version, dctx(b)); return { say: 'Зміну застосовано.', link: orderLink(o) }; },
    };
  }
  const i = proposalInput(a.db, p);
  const input: OrderInput = { ...i, chatId: p.chat_id };
  if (!i.cakeId || !i.dueDate) return tell('У пропозиції бракує торта або дати — відкрийте її й допишіть.', propLink(p));
  try { validateOrderInput(a.db, input, { ...dctx(a), creating: true }); } catch (e) { if (e instanceof DomainError) return tell(`${e.message} — відкрийте пропозицію.`, propLink(p)); throw e; }
  const q = previewQuote(a.db, input, a.settings);
  const f = proposalFacts(a.db, p);
  return {
    t: 'card', card: card('Створити замовлення з чату', [f.what, `${sayDate(input.dueDate)} · ${input.dueTime}${i.timeAgreed ? '' : ' (час не домовлено)'}`, `Ціна: ${eur(q.priceCents)}`, f.wishes ? `Побажання: ${f.wishes}` : '']),
    say: `Створити замовлення ${f.what}, ${sayDate(input.dueDate)}? Ціна ${eur(q.priceCents)}.`,
    run: (b, token) => {
      liveChat(b.db, p.chat_id);
      const r = confirmProposal(b.db, p.id, input, { ...dctx(b), formToken: token, expectedPriceCents: q.priceCents });
      return { say: 'Замовлення створено.', link: { href: `/orders/${r.orderId}`, label: 'Відкрити замовлення' } };
    },
  };
};
export const proposalPaid: Handler = (a, d) => {
  const p = pickProposal(a, d, ['paid']);
  if (isStep(p)) return p;
  return {
    t: 'card', card: card('Підтвердити оплату', [p.quote_text ? `«${p.quote_text.slice(0, 200)}»` : '', 'Суму запишіть у замовленні.']),
    say: 'Підтвердити, що клієнтка оплатила? Суму потім запишіть у замовленні.',
    run: (b) => { liveChat(b.db, p.chat_id); const id = acceptPaid(b.db, p.id, b.now); return { say: 'Оплату підтверджено. Запишіть суму в замовленні.', link: { href: `/orders/${id}#pay`, label: 'Відкрити замовлення' } }; },
  };
};
export const proposalReject: Handler = (a, d) => {
  const p = pickProposal(a, d, ['new', 'maybe_existing', 'change', 'paid']);
  if (isStep(p)) return p;
  return {
    t: 'card', card: card('Це не замовлення', [proposalFacts(a.db, p).what, 'ШІ більше не пропонуватиме цю домовленість.']),
    say: `Відхилити пропозицію ${proposalFacts(a.db, p).what}?`,
    run: (b) => { liveChat(b.db, p.chat_id); rejectProposal(b.db, p.id, b.now); return { say: 'Пропозицію відхилено.' }; },
  };
};
export const proposalSnooze: Handler = (a, d) => {
  const p = pickProposal(a, d, ['new', 'maybe_existing', 'change', 'paid']);
  if (isStep(p)) return p;
  return {
    t: 'card', card: card('Не зараз', [proposalFacts(a.db, p).what, 'Пропозиція сховається до нових повідомлень.']),
    say: `Відкласти пропозицію ${proposalFacts(a.db, p).what}?`,
    run: (b) => { liveChat(b.db, p.chat_id); snoozeProposal(b.db, p.id, b.now); return { say: 'Відклала.' }; },
  };
};

const sub = (d: Draft, key: 'client2'): Draft => ({ ...d, slots: { ...d.slots, client: d.slots[key], orderNo: null }, picks: { ...(d.picks.client2 ? { client: d.picks.client2 } : {}), ...(d.picks.order2 ? { order: d.picks.order2 } : {}) } });
const mergeWhy = (a: Act) => (o: import('../../domain/orders.ts').Order) =>
  o.unit !== 'kg' ? 'Обʼєднуються лише торти на вагу.' : !['new', 'prepaid', 'in_work'].includes(o.status) ? 'Закриті, видані чи скасовані замовлення не обʼєднуються.'
    : o.bake_id && bakeMode(a.db, o.bake_id) !== 'single' ? 'Це замовлення вже у спільному торті.' : null;
export const bakeMerge: Handler = (a, d) => {
  const o1 = pickOrder(a, d, mergeWhy(a));
  if (isStep(o1)) return o1;
  if (!d.slots.client2 && !d.picks.order2) return { t: 'ask', slot: 'client2', say: 'З чиїм замовленням обʼєднати?' };
  const d2 = sub(d, 'client2');
  const o2 = pickOrder(a, d2, (o) => o.id === o1.id ? 'Це те саме замовлення.' : o.cake_id !== o1.cake_id ? 'Обʼєднати можна лише замовлення одного торта.' : mergeWhy(a)(o));
  if (d2.picks.client) d.picks.client2 = d2.picks.client;
  if (d2.picks.order) d.picks.order2 = d2.picks.order;
  if (isStep(o2)) return o2.t === 'choose' ? { ...o2, key: o2.key === 'order' ? 'order2' : 'client2' } : o2;
  let pv;
  try { pv = mergePreview(a.db, [o1.id, o2.id]); } catch (e) { if (e instanceof DomainError) return tell(e.message); throw e; }
  return {
    t: 'card', card: card('Обʼєднати в один торт', [`${pv.cakeName} · ${kgText(pv.weightG)}`, `${sayDate(pv.dueDate)} · ${pv.dueTime}`,
      ...pv.orders.map((o) => `${orderWhat(o)} · ${clientName(a.db, o.client_id)}`), ...pv.warnings]),
    say: `Обʼєднати два замовлення ${pv.cakeName} в один торт ${sayKg(pv.weightG)}, ${sayDate(pv.dueDate)}?`,
    run: (b) => { const r = mergeOrders(b.db, [o1.id, o2.id], dctx(b)); return { say: 'Обʼєднала в один торт.', link: { href: `/bakes/${r.bakeId}`, label: 'Відкрити торт' } }; },
  };
};
const sharedWhy = (a: Act) => (o: import('../../domain/orders.ts').Order) => {
  if (!o.bake_id || bakeMode(a.db, o.bake_id) === 'single') return 'Це замовлення не в спільному торті.';
  const b = getBake(a.db, o.bake_id);
  return b && b.status === 'open' ? null : 'Цей спільний торт уже закрито.';
};
export const bakeUnmerge: Handler = (a, d) => {
  const o = pickOrder(a, d, sharedWhy(a));
  if (isStep(o)) return o;
  const bakeId = o.bake_id!;
  return {
    t: 'card', card: card('Розʼєднати торт', [`${o.cake_name} · спільний торт`, 'Кожне замовлення знову стане окремим тортом.']),
    say: `Розʼєднати спільний торт ${o.cake_name}?`,
    run: (b) => { unmergeBake(b.db, bakeId, dctx(b)); return { say: 'Розʼєднала.', link: orderLink(o) }; },
  };
};
export const bakeClose: Handler = (a, d) => {
  const o = pickOrder(a, d, sharedWhy(a));
  if (isStep(o)) return o;
  const bake = getBake(a.db, o.bake_id!)!;
  const g = grams(d.slots.weightKg);
  if (g === null) return { t: 'ask', slot: 'weight', say: 'Скільки важить спільний торт?' };
  if (!(g > 0 && g <= 50_000)) return tell('Вага спільного торта — більше нуля і до 50 кг.');
  return {
    t: 'card', card: card('Зважити спільний торт', [`${bake.cake_name} · план ${kgText(bake.weight_g ?? 0)}`, `Реальна вага: ${kgText(g)}`]),
    say: `Записати вагу спільного торта ${bake.cake_name}: ${sayKg(g)}?`,
    run: (b) => { closeBake(b.db, bake.id, g, bake.version, dctx(b)); return { say: 'Вагу записано, торт закрито.', link: { href: `/bakes/${bake.id}`, label: 'Відкрити торт' } }; },
  };
};
void getOrder; void isOpen;
