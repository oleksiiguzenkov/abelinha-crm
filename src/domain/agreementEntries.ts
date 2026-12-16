// The AI's list of orders, checked by the server (spec 2026-12-16-several-cakes): one cake per entry, the cake only from
// the catalogue, the agreed price only from the owner's own words; and which open card each entry belongs to. No DB here.
import type { AgreementT, ChatLine } from '../ai/client.ts';
import type { Cake } from './catalog.ts';
import { isValidDate, isValidTime } from '../lib/time.ts';

export const MAX_ENTRIES = 10;
/** An OUT message with this many prices per kg or piece is a price list, not an agreement. */
const LIST_PRICES = 4;

/** A stored card: the agreement plus the messages it was read from (absent on cards stored before 2026-12-16). */
export type StoredAgreement = AgreementT & { src?: { msgs: number[]; quoteMsg: number | null };
  /** the model named a price, but it is not clear that the owner agreed it: the form asks to check it */ priceCheck?: boolean };

const norm = (s: string) => s.normalize('NFC').toLowerCase().replace(/[’ʼ`´]/g, "'").replace(/[«»"“”.,;:!?()]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^торт /, '');
const line = (s: string | undefined, max: number) => (s ?? '').replace(/[\s\u0000-\u001F\u007F]+/g, ' ').trim().slice(0, max);
const positive = (n: number | null | undefined) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null);

/** Listed cakes named in a text; «Наполеон з вишнею» is not also «Наполеон». */
function cakesIn(text: string, cakes: Cake[]): Cake[] {
  let t = ` ${norm(text)} `;
  const out: { c: Cake; at: number }[] = [];
  for (const c of [...cakes].sort((a, b) => b.name.length - a.name.length)) {
    const n = norm(c.name); const at = n ? t.indexOf(n) : -1;
    if (at >= 0) { out.push({ c, at }); t = t.replace(n, ' '.repeat(n.length)); }
  }
  return out.sort((a, b) => a.at - b.at).map((x) => x.c);
}

const PER_UNIT = /^\s*(?:€|eur\w*|евро|євро)?\s*(?:\/|за|per|por|o|a)\s*(?:1\s*)?(?:кг|kg|кило|кіло|килограмм|кілограм|quilo|шт|un\b|piece)/i;
/** what else has an amount in such a message */
const NOT_A_PRICE = /итог|разом|всего|всього|вместе|предопл|передопл|аванс|залог|короб|упаков|доставк|декор|total|prepay|deposit|sinal|caixa|box|entrega|delivery|=/i;

/** Prices (cents) the owner clearly named for a cake: «45€/кг», or «45 €» that is no total, prepayment, box or delivery; price lists left out. */
function ownerPrices(lines: ChatLine[], cakes: Cake[]): Set<number> {
  const out = new Set<number>();
  for (const l of lines) {
    if (l.dir !== 'out') continue;
    const bare = !/\p{L}{2}/u.test(l.text.replace(/eur\w*|евро|євро/gi, '')); // «50€» alone may be anything, a prepayment too
    const nums = [...l.text.matchAll(/\d+(?:[.,]\d{1,2})?/g)].map((m) => {
      const after = l.text.slice(m.index + m[0].length, m.index + m[0].length + 24);
      // the words between the previous amount and this one
      const before = l.text.slice(0, m.index).split(/\d|[;\n]|, /).at(-1)!;
      const perUnit = PER_UNIT.test(after);
      const euro = /^\s*(?:€|eur|евро|євро)/i.test(after) || /€\s*$/.test(before);
      return { cents: Math.round(Number(m[0].replace(',', '.')) * 100), perUnit, plain: euro && !bare && !NOT_A_PRICE.test(before) };
    });
    const unitPrices = nums.filter((n) => n.perUnit).length;
    const list = unitPrices >= LIST_PRICES || (/прайс|price ?list|lista de pre|меню/i.test(l.text) && (unitPrices > 1 || cakesIn(l.text, cakes).length > 1));
    if (!list) for (const n of nums) if (n.perUnit || n.plain) out.add(n.cents);
  }
  return out;
}

/** The model's entries → what the CRM may believe. `cakes` = the current catalogue, archived ones left out. */
export function checkEntries(raw: AgreementT[], cakes: Cake[], lines: ChatLine[]): StoredAgreement[] {
  const named = ownerPrices(lines, cakes);
  const out: StoredAgreement[] = []; const fromGlued: StoredAgreement[] = [];
  for (const a of raw.slice(0, 50)) {
    if (a.kind === 'none' || (!a.ownerAgreed && a.kind !== 'paid')) continue;
    const listed = cakes.find((c) => c.id === a.cakeId) ?? cakes.find((c) => norm(a.cakeName) !== '' && (norm(c.name) === norm(a.cakeName) || norm(c.name_pt) === norm(a.cakeName)));
    // «Червоний оксамит і Медовик»: never one entry with two cakes
    const glued = listed ? [] : cakesIn(a.cakeName, cakes);
    const split = glued.length > 1 && a.kind !== 'paid';
    for (const cake of split ? glued : [listed]) {
      const price = positive(a.agreedPriceEur); const cents = price === null ? null : Math.round(price * 100);
      const shown = !split && cents !== null && cents !== cake?.price_cents;
      const e: StoredAgreement = {
        ...a, cakeId: cake?.id ?? null, cakeName: cake?.name ?? line(a.cakeName, 120),
        weightKg: cake?.unit === 'piece' ? null : positive(a.weightKg), qty: cake?.unit === 'kg' ? null : positive(a.qty),
        dueDate: a.dueDate && isValidDate(a.dueDate) ? a.dueDate : null, dueTime: a.dueTime && isValidTime(a.dueTime) ? a.dueTime : null,
        wishes: line(a.wishes, 500), copy: a.copy && a.copy > 1 ? a.copy : 1,
        recipient: line(a.recipient, 120), agreedPriceEur: shown ? cents / 100 : null, priceCheck: shown && !named.has(cents),
      };
      if (split) fromGlued.push(e); else if (!out.some((x) => duplicate(x, e))) out.push(e);
    }
  }
  // taken apart from a glued name: only cakes that have no entry of their own
  for (const e of fromGlued) if (!out.some((x) => x.kind === e.kind && sameCake(x, e) && sameDate(x, e))) out.push(e);
  return out.slice(0, MAX_ENTRIES);
}

export function sameCake(a: Pick<AgreementT, 'cakeId' | 'cakeName'>, b: Pick<AgreementT, 'cakeId' | 'cakeName'>): boolean {
  return a.cakeId || b.cakeId ? a.cakeId === b.cakeId : norm(a.cakeName) === norm(b.cakeName);
}
const eq = <T>(a: T | null | undefined, b: T | null | undefined) => a == null || b == null || a === b;
const sameDate = (a: AgreementT, b: AgreementT) => eq(a.dueDate, b.dueDate);
const sameAmount = (a: AgreementT, b: AgreementT) => eq(a.weightKg, b.weightKg) && eq(a.qty, b.qty);
const copyOf = (a: AgreementT) => a.copy ?? 1;

/** The model said the very same thing twice. Any difference (an inscription, who collects, the hour) makes it another cake: an extra card
 *  can be dismissed, a missing one cannot be seen. */
function duplicate(a: AgreementT, b: AgreementT): boolean {
  const key = (x: AgreementT) => JSON.stringify([x.kind, x.orderId ?? null, x.cakeId ?? norm(x.cakeName), x.dueDate, x.dueTime, x.weightKg, x.qty, copyOf(x),
    norm(x.wishes ?? ''), norm(x.recipient), norm(x.decorLabel), x.decorEur, norm(x.packagingLabel), x.packagingEur]);
  return key(a) === key(b);
}

/** 0…1: how much two wishes say the same; «з вишнею, білий крем» and «з вишнею та білим кремом» = 1. */
export function wordsAlike(a: string, b: string): number {
  const stems = (t: string) => new Set(norm(t).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2 || /\d/.test(w)).map((w) => w.slice(0, 4)));
  const [x, y] = [stems(a), stems(b)];
  if (!x.size || !y.size) return norm(a) === norm(b) ? 1 : 0;
  return [...x].filter((w) => y.has(w)).length / Math.min(x.size, y.size);
}
const alike = (a: string | undefined, b: string | undefined) => !a || !b || wordsAlike(a, b) > 0.5;
/** Nothing in the details speaks against one and the same cake (the wording may differ, a detail may be missing). */
const detailsFit = (a: AgreementT, b: AgreementT) => sameAmount(a, b) && alike(a.wishes, b.wishes) && alike(a.recipient, b.recipient) && alike(a.decorLabel, b.decorLabel) && alike(a.packagingLabel, b.packagingLabel) && eq(a.dueTime, b.dueTime);

/** `e` only repeats `known` (an order already made or turned down): same cake and day, and no detail that `known` does not have. */
export function repeats(e: AgreementT, known: AgreementT): boolean {
  return sameCake(e, known) && sameDate(e, known) && detailsFit(e, known) && copyOf(e) <= copyOf(known)
    && !(e.wishes && !known.wishes) && !(e.recipient && !known.recipient) && !(e.decorLabel && !known.decorLabel);
}

/** «И ещё один медовик» in the messages the AI has just read: one more cake, not the known one again. */
export function asksForMore(e: AgreementT, known: { quote: string }, quoteMsg: number | null): boolean {
  return !!e.separateFromLinked && quoteMsg !== null && norm(e.quote) !== norm(known.quote)
    && /(?:^|[^\p{L}])(?:ещ[её]|ще|друг(?:ий|ой|у|ую)|втор(?:ой|ую)|mais|outr[oa]|another|second|one more)(?![\p{L}])/iu.test(e.quote);
}

export interface Card { id: number; a: StoredAgreement; /** its conversation already belongs to an order (or was turned down) */ waiting: boolean }

/** How well an entry fits a card; null = it must not touch that card. */
function fit(e: AgreementT, c: Card, quoteMsg: number | null): number | null {
  const a = c.a;
  if (!sameCake(e, a)) return null;
  // only a change the model calls a change moves a card to another day; a new order on another day is another card
  if (!sameDate(e, a) && e.kind !== 'change') return null;
  // the model does not see what this card was made from: when unsure, the card stays as it is and the entry gets its own
  if (c.waiting && e.kind === 'new_order' && (copyOf(e) > copyOf(a) || (e.separateFromLinked && !detailsFit(e, a)) || asksForMore(e, a, quoteMsg))) return null;
  const both = (x: unknown, y: unknown, same: boolean, w: number) => (x == null || x === '' || y == null || y === '' ? 0 : same ? w : -w);
  return (e.dueDate === a.dueDate ? 100 : sameDate(e, a) ? 50 : 0)
    + both(e.weightKg ?? e.qty, a.weightKg ?? a.qty, sameAmount(e, a), 40) + both(e.recipient, a.recipient, alike(e.recipient, a.recipient), 40)
    + (e.wishes && a.wishes ? wordsAlike(e.wishes, a.wishes) * 40 : !e.wishes && !a.wishes ? 20 : 0)
    + both(e.dueTime, a.dueTime, e.dueTime === a.dueTime, 20) + both(e.decorLabel, a.decorLabel, alike(e.decorLabel, a.decorLabel), 10) + both(e.packagingLabel, a.packagingLabel, alike(e.packagingLabel, a.packagingLabel), 10) + (copyOf(e) === copyOf(a) ? 5 : 0);
}

/** Which open card each entry updates: every card at most once, the closest pair first. */
export function matchCards(entries: AgreementT[], cards: Card[], quoteMsg: (e: AgreementT) => number | null): Map<AgreementT, Card> {
  const pairs = entries.flatMap((e) => cards.map((c) => ({ e, c, n: fit(e, c, quoteMsg(e)) }))).filter((x) => x.n !== null).sort((x, y) => y.n! - x.n!);
  const out = new Map<AgreementT, Card>(); const used = new Set<number>();
  for (const { e, c } of pairs) if (!out.has(e) && !used.has(c.id)) { out.set(e, c); used.add(c.id); }
  return out;
}

/** The entry was not made into a card: is this card about the same cake (also a glued one that names it)? */
export function aboutSameCake(e: AgreementT, card: AgreementT): boolean {
  return sameCake(e, card) || (!card.cakeId && !!norm(e.cakeName) && norm(card.cakeName).includes(norm(e.cakeName)));
}

/** A newer reading of the same card. When the model did not see all of the card's messages, what it left out is kept. */
export function mergeEntry(old: StoredAgreement, e: StoredAgreement, o: { whole: boolean; waiting: boolean }): StoredAgreement {
  // the number a card got when it was made stays with it, however the model counts this time
  const known = { dueDate: e.dueDate ?? old.dueDate, dueTime: e.dueTime ?? old.dueTime, copy: old.copy ?? 1 };
  // a price once clearly agreed is not replaced by a doubtful one
  const keepPrice = !!old.agreedPriceEur && (!e.agreedPriceEur || (!!e.priceCheck && !old.priceCheck));
  const price = { agreedPriceEur: (keepPrice ? old : e).agreedPriceEur ?? null, priceCheck: !!(keepPrice ? old : e).priceCheck };
  if (o.whole) return { ...e, ...known, ...(e.priceCheck ? price : {}) };
  const oldWish = old.wishes ?? ''; const wish = e.wishes ?? '';
  return {
    ...e, ...known, ...price, weightKg: e.weightKg ?? old.weightKg, qty: e.qty ?? old.qty,
    packagingLabel: e.packagingLabel || old.packagingLabel, packagingEur: e.packagingEur ?? old.packagingEur,
    decorLabel: e.decorLabel || old.decorLabel, decorEur: e.decorEur ?? old.decorEur, recipient: e.recipient || old.recipient,
    quote: e.quote || old.quote, quoteUk: e.quoteUk || old.quoteUk,
    // the AI no longer sees where the old wish came from: a new one is added, a reworded one is not
    wishes: !wish || !oldWish || !o.waiting ? wish || oldWish : wordsAlike(wish, oldWish) === 1 ? (wish.length > oldWish.length ? wish : oldWish) : `${oldWish}; ${wish}`.slice(0, 500),
  };
}

/** The message that holds the quoted sentence, if it can be found. */
export function quoteMessage(quote: string, msgs: { id: number; text: string; transcript: string | null }[]): number | null {
  const q = norm(quote);
  if (q.length < 3) return null;
  return msgs.findLast((m) => norm(`${m.text} ${m.transcript ?? ''}`).includes(q))?.id ?? null;
}
