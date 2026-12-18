// One turn of a dialogue: the owner's words → stop words, the brain's slots, the action's next step → her reply.
// Nothing changes before the card's confirm; the confirm calls the domain function with the version the card was built from.
import { DomainError } from '../domain/catalog.ts';
import { withVia } from '../domain/via.ts';
import { weekdayName } from './words.ts';
import { EMPTY, type ActionName, type Intent, type Card, type Choice } from './types.ts';
import { newId, type Dialogue, type Dialogues, type Draft } from './dialogue.ts';
import type { VoiceBrain } from './brain.ts';
import type { ElevenLabs } from './speech.ts';
import { type Act, type Step, type Handler, type Link } from './flow.ts';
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
  q_due: Q.qDue, q_owes: Q.qOwes, q_buy: Q.qBuy, q_month: Q.qMonth, q_order: Q.qOrder,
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
};
const MANUAL_LINK: Record<string, Link> = {
  login: { href: '/more', label: 'Ще' }, password: { href: '/more', label: 'Ще' }, devices: { href: '/more/devices', label: 'Пристрої' },
  connections: { href: '/more/connections', label: 'Підключення' }, settings: { href: '/more/settings', label: 'Налаштування' },
  photos: { href: '/prices', label: 'Ціни' }, erase: { href: '/clients', label: 'Клієнти' }, other: { href: '/more', label: 'Ще' },
};
/** stop words: the whole utterance is one of them */
const CANCEL = /^(стоп|стій|скасуй|скасувати|скасуйте|ні|нє|відміна|відмінити|відміни|закрий|досить|не треба|stop|отмена|нет)$/;

export interface Out { say: string; card?: Card & { token: string }; choices?: Choice[]; link?: Link; listen: boolean; closed?: boolean }
export class AiDown extends Error { name = 'AiDown'; }

const words = (s: string) => s.normalize('NFC').toLowerCase().replace(/[.,!?…«»"'’ʼ]/g, ' ').replace(/\s+/g, ' ').trim();

function newDraft(action: ActionName): Draft { const { kind: _k, action: _a, ...slots } = EMPTY; return { action, slots, picks: {}, asked: null, choices: null }; }

/** The owner's answer goes into the draft; a bare number fills what she was asked. */
function merge(d: Draft, i: Intent): void {
  const s = d.slots as Record<string, unknown>; const x = i as unknown as Record<string, unknown>;
  const num = i.amountEur ?? i.qty ?? i.weightKg;
  if (d.asked === 'amount' && i.amountEur === null && num !== null) i = { ...i, amountEur: num };
  if (d.asked === 'weight' && i.weightKg === null && num !== null) i = { ...i, weightKg: num };
  if (d.asked === 'qty' && i.qty === null && num !== null) i = { ...i, qty: num };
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

function toOut(v: VoiceDeps, dlg: Dialogue, d: Draft, st: Step, prefix = ''): Out {
  const say = (t: string) => (prefix ? `${prefix} ${t}` : t);
  if (st.t === 'ask') { d.asked = st.slot; d.choices = null; dlg.draft = d; v.store.setPending(dlg, null); return { say: say(st.say), listen: true }; }
  if (st.t === 'choose') { d.asked = 'choice'; d.choices = { key: st.key, list: st.choices }; dlg.draft = d; v.store.setPending(dlg, null); return { say: say(st.say), choices: st.choices, listen: true }; }
  if (st.t === 'say') { dlg.draft = null; v.store.setPending(dlg, null); return { say: say(st.say), link: st.link, listen: false }; }
  const token = newId();
  d.asked = null; d.choices = null; dlg.draft = d;
  v.store.setPending(dlg, { token, card: st.card, draft: d, run: st.run });
  return { say: say(st.say), card: { ...st.card, token }, link: st.link, listen: false };
}

export async function voiceTurn(v: VoiceDeps, a: Act, dlg: Dialogue, utterance: string): Promise<Out> {
  const u = words(utterance);
  if (!u) return { say: SAY.unclear, listen: true };
  if (CANCEL.test(u)) { v.store.close(dlg); return { say: SAY.cancelled, listen: false, closed: true }; }
  const d0 = dlg.draft;
  let i: Intent;
  try { i = await v.brain.understand(utterance.slice(0, 1000), { today: a.today, weekday: weekdayName(a.today), action: d0?.action ?? null, asked: d0?.asked ?? null }); }
  catch { throw new AiDown(); }
  switch (i.kind) {
    case 'unclear': return { say: SAY.unclear, listen: true };
    case 'cancel': v.store.close(dlg); return { say: SAY.cancelled, listen: false, closed: true };
    case 'outside': return { say: SAY.outside, listen: false };
    case 'manual_only': return { say: SAY.manual, link: MANUAL_LINK[i.page ?? 'other'], listen: false };
    case 'confirm': return { say: dlg.pending ? SAY.tapToConfirm : SAY.nothingToConfirm, listen: false };
    case 'choose': {
      if (!d0?.choices) return { say: SAY.unclear, listen: true };
      const c = i.choice !== null ? d0.choices.list[i.choice - 1] : undefined;
      if (!c) return { say: SAY.noChoice, choices: d0.choices.list, listen: true };
      return pick(v, a, dlg, c.id);
    }
  }
  let d: Draft;
  if (i.action && (!d0 || i.action !== d0.action || !d0.asked)) d = newDraft(i.action);
  else if (d0) d = d0;
  else return { say: SAY.unclear, listen: true };
  merge(d, i);
  return toOut(v, dlg, d, await plan(a, d));
}

/** A tap on a choice (or «друге»): the record by id, then the next step. */
export async function pick(v: VoiceDeps, a: Act, dlg: Dialogue, id: number): Promise<Out> {
  const d = dlg.draft;
  if (!d?.choices) return { say: SAY.unclear, listen: true };
  const c = d.choices.list.find((x) => x.id === id);
  if (!c) return { say: SAY.noChoice, choices: d.choices.list, listen: true };
  d.picks[d.choices.key] = c.id;
  d.choices = null; d.asked = null;
  return toOut(v, dlg, d, await plan(a, d));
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
