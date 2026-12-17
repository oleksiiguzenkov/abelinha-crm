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

const KG = '(?:кг|kg|кило|кіло|килограмм|кілограм|quilo)'; const PIECE = '(?:шт|un\\b|piece)'; const EUR = '(?:€|eur\\p{L}*|евро|євро)';
/** «45€/кг», «45 за кг» after an amount; «за кг 45€» before it */
const AFTER = (u: string) => new RegExp(`^\\s*${EUR}?\\s*(?:/|за|per|por|o|a)\\s*(?:1\\s*)?${u}`, 'iu');
const BEFORE = (u: string) => new RegExp(`(?:^|[^\\p{L}])(?:за|per|por)\\s*(?:1\\s*)?${u}\\p{L}*\\.?\\s*[-–—:=]?\\s*(?:буде|будет|é)?\\s*$`, 'iu');
const UNIT_RE = { kg: [AFTER(KG), BEFORE(KG)], piece: [AFTER(PIECE), BEFORE(PIECE)] } as const;
/** «не 45€/кг», «раньше было 45€/кг» */
const NOT_NOW = /(?:^|[^\p{L}])(?:не|раньше|раніше|было|було|була|была)\s*$/iu;
const CLAUSE = /[;\n!?]|,\s|\.\s/;
const stems = (t: string) => new Set(norm(t).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2 || /\d/.test(w)).map((w) => w.slice(0, 4)));

interface UnitPrice { cents: number; unit: 'kg' | 'piece'; /** the words on both sides, up to the neighbouring price */ around: string; msg: string; /** the message has other prices too */ several: boolean }
/** Prices per kg or piece in the owner's own messages. Every other amount (a total, a prepayment, «45 €» without «за кг») is never a clear price. */
function ownerPrices(lines: ChatLine[], cakes: Cake[]): UnitPrice[] {
  const out: UnitPrice[] = [];
  for (const l of lines) {
    if (l.dir !== 'out') continue;
    const nums = [...l.text.matchAll(/\d+(?:[.,]\d{1,2})?/g)].map((m) => {
      const end = m.index + m[0].length; const after = l.text.slice(end); const before = l.text.slice(0, m.index);
      const euro = new RegExp(`^\\s*${EUR}`, 'iu').test(after) || /€\s*$/.test(before);
      const unit = (['kg', 'piece'] as const).find((u) => UNIT_RE[u][0].test(after) || (euro && UNIT_RE[u][1].test(before))) ?? null;
      return { at: m.index, end, cents: Math.round(Number(m[0].replace(',', '.')) * 100), unit: NOT_NOW.test(before) ? null : unit, money: euro || unit !== null };
    });
    const money = nums.filter((n) => n.money); const units = nums.filter((n) => n.unit !== null);
    if (units.length >= LIST_PRICES || (/прайс|price ?list|lista de pre|меню/i.test(l.text) && (units.length > 1 || cakesIn(l.text, cakes).length > 1))) continue;
    for (const n of units) {
      const prev = money[money.indexOf(n) - 1]; const next = money[money.indexOf(n) + 1];
      const left = l.text.slice(prev?.end ?? 0, n.at).split(CLAUSE).at(-1)!;
      const right = l.text.slice(n.end, next?.at).split(CLAUSE)[0].split(/\s(?:и|і|й|та|а|e)\s/i)[0];
      out.push({ cents: n.cents, unit: n.unit!, around: `${left} ${right}`, msg: l.text, several: new Set(units.map((x) => x.cents)).size > 1 });
    }
  }
  return out;
}

/** Did the owner clearly name this price for this very cake? Anything unclear is «check the price». */
function clearPrice(e: StoredAgreement, cents: number, cake: Cake | undefined, prices: UnitPrice[], cakes: Cake[], all: StoredAgreement[]): boolean {
  const own = (x: StoredAgreement) => { const c = cakes.find((y) => y.id === x.cakeId); return stems(`${x.cakeName} ${c?.name_pt ?? ''} ${x.wishes ?? ''} ${x.quote}`); };
  const mine = own(e); const others = all.filter((x) => x !== e && !sameCake(x, e)).map(own);
  const ties = (words: Set<string>, text: string, not: Set<string>[]) => [...stems(text)].some((w) => !/^\d/.test(w) && words.has(w) && !not.some((o) => o.has(w)));
  return prices.some((p) => {
    if (p.cents !== cents || (cake && cake.unit !== p.unit)) return false;
    for (const text of [p.around, p.msg]) {
      const named = cakesIn(text, cakes);
      // the whole message counts only when it names one cake or none
      if (named.length && (text === p.around || named.length === 1)) return named.some((c) => c.id === e.cakeId);
      if (named.length) return false;
      if (ties(mine, text, others)) return true;
      if (others.some((o, i) => ties(o, text, [mine, ...others.filter((_, j) => j !== i)]))) return false;
      if (p.several) return false; // which of the prices is this cake's?
    }
    return true;
  });
}

/** The model's entries → what the CRM may believe. `cakes` = the current catalogue, archived ones left out. */
export function checkEntries(raw: AgreementT[], cakes: Cake[], lines: ChatLine[]): StoredAgreement[] {
  const out: StoredAgreement[] = []; const fromGlued: StoredAgreement[] = [];
  for (const a of raw.slice(0, 50)) {
    if (a.kind === 'none' || (!a.ownerAgreed && a.kind !== 'paid')) continue;
    const listed = cakes.find((c) => c.id === a.cakeId) ?? cakes.find((c) => norm(a.cakeName) !== '' && (norm(c.name) === norm(a.cakeName) || norm(c.name_pt) === norm(a.cakeName)));
    // «Червоний оксамит і Медовик»: never one entry with two cakes
    const glued = listed ? [] : cakesIn(a.cakeName, cakes);
    const split = glued.length > 1 && a.kind !== 'paid';
    for (const cake of split ? glued : [listed]) {
      const price = positive(a.agreedPriceEur); const cents = price === null ? null : Math.round(price * 100);
      const shown = cents !== null && cents !== cake?.price_cents;
      const e: StoredAgreement = {
        ...a, cakeId: cake?.id ?? null, cakeName: cake?.name ?? line(a.cakeName, 120),
        weightKg: cake?.unit === 'piece' ? null : positive(a.weightKg), qty: cake?.unit === 'kg' ? null : positive(a.qty),
        dueDate: a.dueDate && isValidDate(a.dueDate) ? a.dueDate : null, dueTime: a.dueTime && isValidTime(a.dueTime) ? a.dueTime : null,
        wishes: line(a.wishes, 500), copy: a.copy && a.copy > 1 ? a.copy : 1,
        recipient: line(a.recipient, 120), agreedPriceEur: shown ? cents / 100 : null, priceCheck: shown,
      };
      if (split) fromGlued.push(e); else if (!out.some((x) => duplicate(x, e))) out.push(e);
    }
  }
  // taken apart from a glued name: only cakes that have no entry of their own
  for (const e of fromGlued) if (!out.some((x) => x.kind === e.kind && sameCake(x, e) && sameDate(x, e))) out.push(e);
  const prices = ownerPrices(lines, cakes);
  for (const e of out) if (e.agreedPriceEur && !fromGlued.includes(e)) e.priceCheck = !clearPrice(e, Math.round(e.agreedPriceEur * 100), cakes.find((c) => c.id === e.cakeId), prices, cakes, out);
  return out.slice(0, MAX_ENTRIES);
}

export function sameCake(a: Pick<AgreementT, 'cakeId' | 'cakeName'>, b: Pick<AgreementT, 'cakeId' | 'cakeName'>): boolean {
  return a.cakeId || b.cakeId ? a.cakeId === b.cakeId : norm(a.cakeName) === norm(b.cakeName);
}
const eq = <T>(a: T | null | undefined, b: T | null | undefined) => a == null || b == null || a === b;
const sameDate = (a: AgreementT, b: AgreementT) => eq(a.dueDate, b.dueDate);
const sameAmount = (a: AgreementT, b: AgreementT) => eq(a.weightKg, b.weightKg) && eq(a.qty, b.qty);
const copyOf = (a: AgreementT) => a.copy ?? 1;

/** The model said the very same thing twice. Any difference (an inscription, who collects, the hour, another sentence of the client) makes it another cake: an extra card
 *  can be dismissed, a missing one cannot be seen. */
function duplicate(a: AgreementT, b: AgreementT): boolean {
  const key = (x: AgreementT) => JSON.stringify([x.kind, x.orderId ?? null, x.cakeId ?? norm(x.cakeName), x.dueDate, x.dueTime, x.weightKg, x.qty, copyOf(x),
    norm(x.wishes ?? ''), norm(x.recipient), norm(x.decorLabel), x.decorEur, norm(x.packagingLabel), x.packagingEur, norm(x.quote)]);
  return key(a) === key(b);
}

/** 0…1: how much two wishes say the same; «з вишнею, білий крем» and «з вишнею та білим кремом» = 1. */
export function wordsAlike(a: string, b: string): number {
  const [x, y] = [stems(a), stems(b)];
  if (!x.size || !y.size) return norm(a) === norm(b) ? 1 : 0;
  return [...x].filter((w) => y.has(w)).length / Math.min(x.size, y.size);
}
/** names inside a wish: «З днем народження, Анна» and «З днем народження, Марко» share most words and are two cakes */
const names = (t: string) => new Set([...t.normalize('NFC').matchAll(/(?<=[^\p{L}])\p{Lu}\p{L}{2,}/gu)].map((m) => m[0].toLowerCase().slice(0, 4)));
const alike = (a: string | undefined, b: string | undefined) => {
  if (!a || !b) return true;
  const [x, y] = [names(` ${a}`.replace(/^ \p{Lu}/u, (c) => c.toLowerCase())), names(` ${b}`.replace(/^ \p{Lu}/u, (c) => c.toLowerCase()))];
  return wordsAlike(a, b) > 0.5 && !(x.size && y.size && ![...x].some((w) => y.has(w)));
};
export type Details = Pick<AgreementT, 'wishes' | 'recipient' | 'decorLabel' | 'packagingLabel' | 'dueTime'>;
/** Both say something about the wish, the recipient, the hour, decor or packaging, and it is not the same thing. */
export const conflicts = (a: Details, b: Details): boolean => !(alike(a.wishes, b.wishes) && alike(a.recipient, b.recipient) && alike(a.decorLabel, b.decorLabel) && alike(a.packagingLabel, b.packagingLabel) && eq(a.dueTime, b.dueTime));
/** May the second entry of one reading go into the card the first one has just filled? */
export const compatible = (a: AgreementT, b: AgreementT): boolean => sameDate(a, b) && sameAmount(a, b) && !conflicts(a, b);

/** Where the client's sentence stands: in a message the card was not made from, in one it was, or nowhere (the AI reworded it). */
export type Source = 'new' | 'known' | 'unknown';
export interface Card { id: number; a: StoredAgreement; /** its conversation already belongs to an order (or was turned down) */ waiting: boolean;
  /** the AI did not see all the messages this card was made from, so it cannot say whether an entry is this cake or one more */ unseen: boolean }

/** How well an entry fits a card; null = it must not touch that card. */
function fit(e: AgreementT, c: Card, from: Source, only: boolean): number | null {
  const a = c.a;
  // «давайте лучше на 20-е» without a cake and without an order: the one card there is
  if (only && e.kind === 'change' && !e.cakeId && !e.cakeName) return 1;
  if (!sameCake(e, a)) return null;
  // only a change the model calls a change moves a card to another day; a new order on another day is another card
  if (!sameDate(e, a) && e.kind !== 'change') return null;
  // unsure: the card stays as it is and the entry gets its own. No list of words decides, only the flag, the details and the message
  if (c.unseen && e.kind === 'new_order' && (copyOf(e) > copyOf(a) || (from === 'new' && (e.separateFromLinked || conflicts(e, a)))
    || (from === 'unknown' && e.separateFromLinked && (conflicts(e, a) || !sameAmount(e, a))))) return null;
  const both = (x: unknown, y: unknown, same: boolean, w: number) => (x == null || x === '' || y == null || y === '' ? 0 : same ? w : -w);
  return (e.dueDate === a.dueDate ? 100 : sameDate(e, a) ? 50 : 0)
    + both(e.weightKg ?? e.qty, a.weightKg ?? a.qty, sameAmount(e, a), 40) + both(e.recipient, a.recipient, alike(e.recipient, a.recipient), 40)
    + (e.wishes && a.wishes ? wordsAlike(e.wishes, a.wishes) * 40 : !e.wishes && !a.wishes ? 20 : 0)
    + both(e.dueTime, a.dueTime, e.dueTime === a.dueTime, 20) + both(e.decorLabel, a.decorLabel, alike(e.decorLabel, a.decorLabel), 10) + both(e.packagingLabel, a.packagingLabel, alike(e.packagingLabel, a.packagingLabel), 10) + (copyOf(e) === copyOf(a) ? 5 : 0);
}

/** Which open card each entry updates: every card at most once, the closest pair first. */
export function matchCards(entries: AgreementT[], cards: Card[], from: (e: AgreementT, c: Card) => Source, noOrders = false): Map<AgreementT, Card> {
  const pairs = entries.flatMap((e) => cards.map((c) => ({ e, c, n: fit(e, c, from(e, c), noOrders && cards.length === 1) }))).filter((x) => x.n !== null).sort((x, y) => y.n! - x.n!);
  const out = new Map<AgreementT, Card>(); const used = new Set<number>();
  for (const { e, c } of pairs) if (!out.has(e) && !used.has(c.id)) { out.set(e, c); used.add(c.id); }
  return out;
}

/** Is this card about the same cake, also a glued one that names it? */
export function aboutSameCake(e: AgreementT, card: AgreementT): boolean { return sameCake(e, card) || gluedWith(e, card); }
export function gluedWith(e: AgreementT, card: AgreementT): boolean { return !card.cakeId && !!norm(e.cakeName) && norm(card.cakeName) !== norm(e.cakeName) && norm(card.cakeName).includes(norm(e.cakeName)); }
/** An entry with nothing in it: no cake, no amount, no day, no words of the client. */
export function saysNothing(e: AgreementT): boolean {
  return !e.cakeId && !e.cakeName && !e.weightKg && !e.qty && !e.dueDate && !e.dueTime && !e.wishes && !e.recipient && !e.decorLabel && !e.packagingLabel && !e.agreedPriceEur && !norm(e.quote);
}

/** A newer reading of the same card. When the model did not see all of the card's messages, what it left out is kept. */
export function mergeEntry(old: StoredAgreement, e: StoredAgreement, o: { whole: boolean; waiting: boolean }): StoredAgreement {
  // the number a card got when it was made stays with it, however the model counts this time
  const known = { dueDate: e.dueDate ?? old.dueDate, dueTime: e.dueTime ?? old.dueTime, copy: old.copy ?? 1 };
  // an agreed price once found is never lost: not for a doubtful one, and when the AI saw everything and names none, she is asked to check it
  const keepPrice = !!old.agreedPriceEur && (!e.agreedPriceEur || (!!e.priceCheck && !old.priceCheck));
  const price = { agreedPriceEur: (keepPrice ? old : e).agreedPriceEur ?? null, priceCheck: keepPrice ? !!old.priceCheck || (o.whole && !e.agreedPriceEur) : !!e.priceCheck };
  // what the AI left out this time is still on the card for her to see; what it says now counts
  if (o.whole) return { ...e, ...known, ...price, wishes: e.wishes || old.wishes, weightKg: e.weightKg ?? (e.qty ? null : old.weightKg), qty: e.qty ?? (e.weightKg ? null : old.qty), cakeId: e.cakeId ?? old.cakeId, cakeName: e.cakeName || old.cakeName };
  const oldWish = old.wishes ?? ''; const wish = e.wishes ?? '';
  return {
    ...e, ...known, ...price, cakeId: e.cakeId ?? old.cakeId, cakeName: e.cakeName || old.cakeName, weightKg: e.weightKg ?? old.weightKg, qty: e.qty ?? old.qty,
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
