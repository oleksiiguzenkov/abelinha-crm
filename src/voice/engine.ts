// One turn of a dialogue: the owner's words → stop words, the brain's slots, the action's next step → her reply.
// Nothing changes before the card's confirm; the confirm calls the domain function with the version the card was built from.
import { voiceCatalogue, guardCatalogue } from './catalogue.ts';
import { DomainError } from '../domain/catalog.ts';
import { withVia } from '../domain/via.ts';
import { weekdayName } from './words.ts';
import { EMPTY, type ActionName, type Intent, type Card, type Choice, type Info } from './types.ts';
import { freeAnswer, quote } from './free.ts';
import { newId, type Dialogue, type Dialogues, type Draft } from './dialogue.ts';
import type { VoiceBrain } from './brain.ts';
import type { ElevenLabs } from './speech.ts';
import { type Act, type Step, type Handler, type Link, orderChoice } from './flow.ts';
import type { Order } from '../domain/orders.ts';
import * as O from './actions/orders.ts';
import * as B from './actions/bakes.ts';
import * as S from './actions/shop.ts';
import * as C from './actions/catalog.ts';
import * as P from './actions/people.ts';
import * as Q from './questions.ts';

export interface VoiceDeps { brain: VoiceBrain; eleven: ElevenLabs; store: Dialogues }

const HANDLERS: Record<ActionName, Handler> = {
  order_create: O.orderCreate, order_prepay: O.orderPrepay, order_step: O.orderStep, order_close: O.orderClose, order_cancel: O.orderCancel,
  order_delete: O.orderDelete, order_edit: O.orderEdit, order_extra: O.orderExtra,
  proposal_confirm: B.proposalConfirm, proposal_reject: B.proposalReject, proposal_snooze: B.proposalSnooze, proposal_paid: B.proposalPaid,
  bake_merge: B.bakeMerge, bake_unmerge: B.bakeUnmerge, bake_close: B.bakeClose,
  shop_bought: S.shopBought, shop_home: S.shopHome, free_add: S.freeAdd, free_remove: S.freeRemove, lidl_send: S.lidlSend,
  product_add: C.productAdd, product_price: C.productPrice, product_delete: C.productDelete, cake_price: C.cakePrice, recipe_amount: C.recipeAmount, recipe_archive: C.recipeArchive,
  client_edit: P.clientEdit, client_merge: P.clientMerge, chat_reply: P.chatReply, chat_hide: P.chatHide, chat_link: P.chatLink,
  q_due: Q.qDue, q_owes: Q.qOwes, q_buy: Q.qBuy, q_month: Q.qMonth, q_order: Q.qOrder, q_paid: Q.qPaid,
};

export const SAY = {
  unclear: 'Не розчула, повторіть, будь ласка.',
  outside: 'Я допомагаю лише з CRM: замовлення, закупи, клієнти й рецепти.',
  manual: 'Це робиться вручну — ось сторінка.',
  cancelled: 'Добре, скасувала.',
  expired: 'Розмова закінчилась — почніть знову.',
  done: 'Це вже зроблено.',
  unknownCard: 'Цієї картки вже немає.',
  tapToConfirm: 'Щоб підтвердити, натисніть кнопку на картці.',
  nothingToConfirm: 'Поки немає чого підтверджувати.',
  noChoice: 'Такого варіанта немає — оберіть зі списку.',
  stale: 'Замовлення щойно змінили, ось нова версія.',
  priceChanged: 'Ціна змінилась, ось нова версія.',
  aiDown: 'Зараз не можу зрозуміти — спробуйте трохи пізніше.',
  busy: 'Забагато запитів, зачекайте хвилинку.',
  cant: 'Такого я поки не вмію. Я можу, наприклад, записати нове замовлення, відмітити передоплату, сказати, що купити, або скільки оплат прийшло сьогодні.',
};
/** A real phrase, not noise: at least two words with letters (spec: «Не розчула» only for silence or noise). */
const meaningful = (u: string) => u.split(' ').filter((w) => /\p{L}{2,}/u.test(w)).length >= 2;
const honest = (heard: string): Out => ({ say: `Почула: «${quote(heard)}». ${SAY.cant}`, listen: false });
const MANUAL_LINK: Record<string, Link> = {
  login: { href: '/more', label: 'Ще' }, password: { href: '/more', label: 'Ще' }, devices: { href: '/more/devices', label: 'Пристрої' },
  connections: { href: '/more/connections', label: 'Підключення' }, settings: { href: '/more/settings', label: 'Налаштування' },
  photos: { href: '/prices', label: 'Ціни' }, erase: { href: '/clients', label: 'Клієнти' }, other: { href: '/more', label: 'Ще' },
};
/** stop words: the whole utterance is one of them */
const CANCEL = /^(стоп|стій|скасуй|скасувати|скасуйте|ні|нє|відміна|відмінити|відміни|закрий|досить|не треба|stop|отмена|нет)$/;

export interface Out { say: string; card?: Card & { token: string }; choices?: Choice[]; link?: Link; info?: Info; listen: boolean; closed?: boolean }
export class AiDown extends Error { name = 'AiDown'; }

/** Her name said at the start («Обіліня, …», «Абеліня», «Абелінья,») is a call, not part of the request (owner 2026-12-18). */
const NAME = /^[\s«"'„]*[аоАО][бпБП][еєіиоыЕЄІИОЫ][лЛ][іиеїыІИЕЇЫ][нН]?[ьйіЬЙІ]?[яаоуюеЯАОУЮЕ]?(?=[\s,.!?:;—–-]|$)[\s,.!?:;—–-]*/u;
export function stripName(u: string): string { const t = u.replace(NAME, ''); return t === u ? u : t.trim(); }
const STOP_SAY = 'Не виходить зрозуміти — зупиняюсь. Я можу, наприклад, записати нове замовлення, відмітити передоплату, розповісти, що сьогодні видаємо, або скільки оплат прийшло.';
const HINT: Record<string, string> = {
  amount: 'Скажіть лише суму, наприклад «двадцять євро».', weight: 'Скажіть лише вагу, наприклад «півтора кілограма».', qty: 'Скажіть лише кількість, наприклад «дванадцять».',
  date: 'Скажіть день, наприклад «у суботу» або «двадцятого грудня».', client: 'Скажіть імʼя клієнта, наприклад «Міра».', client2: 'Скажіть імʼя клієнта, наприклад «Міра».',
};
const ORDER_PICK = (action: ActionName) => action === 'q_order' || (action.startsWith('order_') && action !== 'order_create');

const words = (s: string) => s.normalize('NFC').toLowerCase().replace(/[.,!?…«»"'’ʼ]/g, ' ').replace(/\s+/g, ' ').trim();

function newDraft(action: ActionName): Draft { const { kind: _k, action: _a, ...slots } = EMPTY; return { action, slots, picks: {}, asked: null, choices: null }; }

/** The owner's answer goes into the draft; a bare number fills what she was asked. */
function merge(d: Draft, i: Intent): void {
  const s = d.slots as Record<string, unknown>; const x = i as unknown as Record<string, unknown>;
  const num = i.amountEur ?? i.qty ?? i.weightKg;
  if (d.asked === 'amount' && i.amountEur === null && num !== null) i = { ...i, amountEur: num };
  if (d.asked === 'weight' && i.weightKg === null && num !== null) i = { ...i, weightKg: num };
  if (d.asked === 'qty' && i.qty === null && num !== null) i = { ...i, qty: num };
  // «Хто клієнт цього замовлення?» — «Марія»: the name answers the asked slot, not the order's lookup
  if (d.asked === 'client2' && i.client2 === null && i.client !== null) i = { ...i, client2: i.client, client: null };
  const y = i as unknown as Record<string, unknown>;
  if (i.date !== null || i.relDays !== null || i.weekday !== null) for (const k of ['date', 'relDays', 'weekday']) s[k] = y[k];
  if (i.hour !== null) for (const k of ['hour', 'minute', 'partOfDay']) s[k] = y[k];
  const drop: Record<string, string[]> = { client: ['client', 'order'], client2: ['client2', 'order2'], cake: ['cake'], product: ['product'], orderNo: ['order'] };
  for (const k of Object.keys(s)) {
    if (['date', 'relDays', 'weekday', 'hour', 'minute', 'partOfDay'].includes(k)) continue;
    if (y[k] !== null && y[k] !== undefined) { s[k] = y[k]; for (const p of drop[k] ?? []) delete d.picks[p]; }
  }
  void x;
}

async function plan(a: Act, d: Draft): Promise<Step> { return HANDLERS[d.action](a, d); }
/** the next step, with her note (which order she took) said first */
async function next(v: VoiceDeps, a: Act, dlg: Dialogue, d: Draft): Promise<Out> {
  d.note = undefined;
  const st = await plan(a, d);
  const note = d.note; d.note = undefined;
  return toOut(v, dlg, d, st, note ?? '');
}

/** What to offer when an answer did not fill her question: open orders, recent clients, cakes, or the same choices again. */
function candidates(a: Act, d: Draft, slot: string): { key: string; list: Choice[] } | null {
  if (slot === 'choice') return d.choices;
  if (slot === 'client' && ORDER_PICK(d.action)) {
    const open = a.db.prepare("SELECT * FROM orders WHERE status NOT IN ('closed','cancelled') ORDER BY abs(julianday(due_date) - julianday(?)), id LIMIT 6").all(a.today) as Order[];
    return open.length ? { key: 'order', list: open.map((o) => orderChoice(a.db, o)) } : null;
  }
  if (slot === 'client' || slot === 'client2') {
    const cl = a.db.prepare('SELECT c.id, c.name, max(o.updated_at) AS at FROM clients c LEFT JOIN orders o ON o.client_id = c.id WHERE c.erased_at IS NULL GROUP BY c.id ORDER BY at DESC NULLS LAST, c.id DESC LIMIT 6').all() as { id: number; name: string }[];
    return cl.length ? { key: slot, list: cl.map((c) => ({ id: c.id, label: c.name, sub: 'клієнт' })) } : null;
  }
  if (slot === 'cake') {
    const ck = a.db.prepare('SELECT id, name, unit FROM cakes WHERE archived = 0 ORDER BY name LIMIT 6').all() as { id: number; name: string; unit: string }[];
    return ck.length ? { key: 'cake', list: ck.map((c) => ({ id: c.id, label: c.name, sub: c.unit === 'kg' ? 'на вагу' : 'поштучно' })) } : null;
  }
  return null;
}
/** An answer that did not fill the asked slot: never the same question again (owner 2026-12-18). First miss → choices to tap
 *  (or a hint how to say it); second miss → what she can do, and she stops listening. */
function missed(v: VoiceDeps, a: Act, dlg: Dialogue, d: Draft, heard: string): Out {
  const w = d.wanted ?? d.asked ?? 'choice';
  const slot = w.startsWith('choose:') ? 'choice' : w;
  d.misses = (d.misses ?? 0) + 1;
  const h = `Почула: «${quote(heard)}».`;
  if (d.misses >= 2) { dlg.draft = null; v.store.setPending(dlg, null); return { say: `${h} ${STOP_SAY}`, listen: false }; }
  const c = candidates(a, d, slot);
  if (c && c.list.length) {
    d.asked = 'choice'; d.choices = c; dlg.draft = d; v.store.setPending(dlg, null);
    return { say: `${h} Оберіть зі списку або скажіть інакше.`, choices: c.list, listen: true };
  }
  dlg.draft = d;
  return { say: `${h} ${HINT[slot] ?? 'Скажіть, будь ласка, коротше.'}`, listen: true };
}

/** What a step asks: the slot, or the choice list (key and ids); null when it asks nothing. */
const stepKey = (st: Step): string | null => st.t === 'ask' ? st.slot : st.t === 'choose' ? `choose:${st.key}:${st.choices.map((c) => c.id).join(',')}` : null;

function toOut(v: VoiceDeps, dlg: Dialogue, d: Draft, st: Step, prefix = ''): Out {
  // misses count only while the same question stays open; a new question starts again from zero
  const k = stepKey(st);
  if (k !== d.wanted) d.misses = 0;
  d.wanted = k;
  const say = (t: string) => (prefix ? `${prefix} ${t}` : t);
  if (st.t === 'ask') { d.asked = st.slot; d.choices = null; dlg.draft = d; v.store.setPending(dlg, null); return { say: say(st.say), listen: true }; }
  if (st.t === 'choose') { d.asked = 'choice'; d.choices = { key: st.key, list: st.choices }; dlg.draft = d; v.store.setPending(dlg, null); return { say: say(st.say), choices: st.choices, listen: true }; }
  if (st.t === 'say') { dlg.draft = null; v.store.setPending(dlg, null); return { say: say(st.say), link: st.link, ...(st.info ? { info: st.info } : {}), listen: false }; }
  const token = newId();
  d.asked = null; d.choices = null; dlg.draft = d;
  v.store.setPending(dlg, { token, card: st.card, draft: d, run: st.run });
  return { say: say(st.say), card: { ...st.card, token }, link: st.link, listen: false };
}

export async function voiceTurn(v: VoiceDeps, a: Act, dlg: Dialogue, utterance: string): Promise<Out> {
  utterance = stripName(utterance);
  const u = words(utterance);
  if (!u) return { say: SAY.unclear, listen: true };
  if (CANCEL.test(u)) { v.store.close(dlg); return { say: SAY.cancelled, listen: false, closed: true }; }
  const d0 = dlg.draft;
  let i: Intent;
  // the model sees the shop's own names and returns the exact one she means; a name she did not say is dropped
  const catalogue = voiceCatalogue(a.db);
  try { i = await v.brain.understand(utterance.slice(0, 1000), { today: a.today, weekday: weekdayName(a.today), action: d0?.action ?? null, asked: d0?.asked ?? null, catalogue }); }
  catch { throw new AiDown(); }
  i = guardCatalogue(a.db, i, utterance);
  // while her question (or a list to pick from) is open, a reply that answers nothing is a miss — never the same question again
  const open = d0 && d0.asked ? d0 : null;
  switch (i.kind) {
    case 'unclear':
      if (open) return missed(v, a, dlg, open, utterance);
      if (!meaningful(u)) return { say: SAY.unclear, listen: true };
      return honest(utterance);
    case 'cant': return open ? missed(v, a, dlg, open, utterance) : honest(utterance);
    case 'cancel': v.store.close(dlg); return { say: SAY.cancelled, listen: false, closed: true };
    case 'outside': return open ? missed(v, a, dlg, open, utterance) : { say: SAY.outside, listen: false };
    case 'manual_only': return { say: SAY.manual, link: MANUAL_LINK[i.page ?? 'other'], listen: false };
    case 'confirm': return open ? missed(v, a, dlg, open, utterance) : { say: dlg.pending ? SAY.tapToConfirm : SAY.nothingToConfirm, listen: false };
    case 'choose': {
      if (!d0?.choices) return open ? missed(v, a, dlg, open, utterance) : meaningful(u) ? honest(utterance) : { say: SAY.unclear, listen: true };
      const c = i.choice !== null ? d0.choices.list[i.choice - 1] : undefined;
      if (!c) return missed(v, a, dlg, d0, utterance);
      return pick(v, a, dlg, c.id);
    }
  }
  // an order question by day or state, with no client and no number, is a free question — never «Чиє замовлення?» (owner 2026-12-18)
  const byDay = i.kind === 'question' && i.action === 'q_order' && !i.client && i.orderNo === null && !(d0?.asked && d0.action === 'q_order');
  if (i.kind === 'free' || (i.kind === 'question' && !i.action) || byDay) {
    let q;
    try { q = await v.brain.query(utterance.slice(0, 1000), { today: a.today, weekday: weekdayName(a.today), action: null, asked: null, catalogue }); }
    catch { throw new AiDown(); }
    return toOut(v, dlg, d0 ?? newDraft('q_order'), freeAnswer(a, q, utterance));
  }
  let d: Draft;
  if (i.action && (!d0 || i.action !== d0.action || !d0.asked)) d = newDraft(i.action);
  else if (d0) d = d0;
  // an «answer» with no open question (e.g. after she stopped): what she heard, not a new «Не розчула» loop
  else return meaningful(u) ? honest(utterance) : { say: SAY.unclear, listen: true };
  const same = d === d0 && !!d0.asked;
  merge(d, i);
  // the catalogue item the model picked by id (re-checked in guardCatalogue and again by pickCake/pickProduct); none → the words go to the old matcher
  if (i.cakeId !== null) d.picks.cake = i.cakeId;
  if (i.productId !== null) d.picks.product = i.productId;
  d.note = undefined;
  const st = await plan(a, d);
  const note = d.note; d.note = undefined;
  // her reply filled nothing: the step would ask what is already open (the slot, or the same list) → a miss, not the question again
  if (same && d.wanted && stepKey(st) === d.wanted) return missed(v, a, dlg, d, utterance);
  // a list offered after a miss stands for the slot she first asked: asking that slot again is a miss too
  if (same && d.asked === 'choice' && d.wanted && st.t === 'ask' && !d.wanted.startsWith('choose:') && st.slot === d.wanted) return missed(v, a, dlg, d, utterance);
  return toOut(v, dlg, d, st, note ?? '');
}

/** A tap on a choice (or «друге»): the record by id, then the next step. */
export async function pick(v: VoiceDeps, a: Act, dlg: Dialogue, id: number): Promise<Out> {
  const d = dlg.draft;
  if (!d?.choices) return { say: SAY.unclear, listen: true };
  const c = d.choices.list.find((x) => x.id === id);
  if (!c) return { say: SAY.noChoice, choices: d.choices.list, listen: true };
  d.picks[d.choices.key] = c.id;
  d.choices = null; d.asked = null;
  return next(v, a, dlg, d);
}

/** The card's button: single use; a record changed since the card → nothing written, a fresh card. */
export async function voiceConfirm(v: VoiceDeps, a: Act, owner: string, token: string): Promise<{ status: number; dlg: Dialogue | null; out: Out }> {
  const t = v.store.take(token, owner, a.now);
  if (t === null) return { status: 404, dlg: null, out: { say: SAY.unknownCard, listen: false } };
  if (t === 'used') return { status: 409, dlg: null, out: { say: SAY.done, listen: false } };
  if (t === 'expired') return { status: 410, dlg: null, out: { say: SAY.expired, listen: false, closed: true } };
  try {
    const done = await withVia('voice', () => t.p.run(a, token));
    v.store.close(t.d);
    return { status: 200, dlg: t.d, out: { say: done.say, link: done.link, listen: false, closed: true } };
  } catch (e) {
    if (!(e instanceof DomainError)) { v.store.release(t.d, t.p); throw e; }
    const code = (e as DomainError & { code?: string }).code;
    if (e.status === 409 && (code === 'stale' || code === 'quote_changed')) {
      const out = toOut(v, t.d, t.p.draft, await plan(a, t.p.draft), code === 'stale' ? SAY.stale : SAY.priceChanged);
      return { status: 409, dlg: t.d, out };
    }
    // refused: nothing was written, so the same card can be tapped again (it is not «вже зроблено»)
    v.store.release(t.d, t.p);
    return { status: 200, dlg: t.d, out: { say: e.message.endsWith('.') ? e.message : `${e.message}.`, card: { ...t.p.card, token: t.p.token }, listen: false } };
  }
}
