// The pieces every voice action uses: what the action needs (Act), the next step of a dialogue, and the resolvers that turn a
// said name or number into one record — or ask which one. A record is always picked by id (plan D4) and re-read here.
import { tx, type DB } from '../db/index.ts';
import type { Settings } from '../domain/settings.ts';
import type { AiClient } from '../ai/client.ts';
import type { LidlShoppingApi } from '../integrations/lidlShopping.ts';
import { getOrder, type Order } from '../domain/orders.ts';
import { STATUS_LABEL } from '../domain/orderStates.ts';
import { getCake, getProduct, DomainError, type Cake, type Product } from '../domain/catalog.ts';
import { getClient } from '../domain/clients.ts';
import type { Draft } from './dialogue.ts';
import type { Card, Choice, Done, Info } from './types.ts';
import { findClients, findCakes, findProducts, clientOrders, clientName } from './match.ts';
import { sayDate, kgText, plural, nameCase, resolveDate } from './words.ts';
import { addDays, isValidDate, localDate } from '../lib/time.ts';

export interface Act {
  db: DB; now: number; today: string; settings: Settings; ai: AiClient; secretKey: Buffer; lidlPlus: () => LidlShoppingApi; mediaDir: string; onQueued?: () => void;
}
export type Link = { href: string; label: string };
export type Step =
  | { t: 'ask'; slot: string; say: string }
  | { t: 'choose'; key: string; say: string; choices: Choice[] }
  | { t: 'say'; say: string; link?: Link; info?: Info }
  | { t: 'card'; card: Card; say: string; run: (a: Act, token: string) => Done | Promise<Done>; link?: Link };
export type Handler = (a: Act, d: Draft) => Step | Promise<Step>;

export const dctx = (a: Act) => ({ now: a.now, today: a.today, settings: a.settings });
export const ask = (slot: string, say: string): Step => ({ t: 'ask', slot, say });
export const tell = (say: string, link?: Link, info?: Info): Step => (info ? { t: 'say', say, link, info } : { t: 'say', say, link });
export const isStep = (x: unknown): x is Step => !!x && typeof x === 'object' && 't' in (x as object);
export const cents = (eur: number | null): number | null => eur === null || !Number.isFinite(eur) ? null : Math.round(eur * 100);
export const grams = (kg: number | null): number | null => kg === null || !Number.isFinite(kg) ? null : Math.round(kg * 1000);

/** «Медовик · 1,5 кг» */
export function orderWhat(o: Order): string { return `${o.cake_name} · ${o.unit === 'kg' ? kgText(o.weight_g ?? 0) : `${o.qty ?? 0} шт`}`; }
export function orderChoice(db: DB, o: Order): Choice {
  const who = clientName(db, o.client_id);
  return { id: o.id, label: `${orderWhat(o)}${who ? ` · ${who}` : ''}`, sub: `${sayDate(o.due_date)} · ${STATUS_LABEL[o.status]}` };
}
export const orderLink = (o: Order): Link => ({ href: `/orders/${o.id}`, label: 'Відкрити замовлення' });

/** A client by the said name: one id, a question, or «немає серед клієнтів». */
export function pickClient(a: Act, d: Draft, o: { key?: 'client' | 'client2'; askSay?: string } = {}): number | Step | { unknown: string } {
  const key = o.key ?? 'client';
  const picked = d.picks[key];
  if (picked) {
    const c = getClient(a.db, picked);
    if (c && !c.erased_at) return c.id;
    delete d.picks[key];
  }
  const said = d.slots[key];
  if (!said) return ask(key, o.askSay ?? 'Для кого?');
  const found = findClients(a.db, said);
  if (!found.length) return { unknown: said };
  if (found.length === 1) return found[0].id;
  const choices = found.slice(0, 6).map((c) => {
    const last = clientOrders(a.db, c.id).at(-1);
    return { id: c.id, label: c.name, sub: last ? `${orderWhat(last)} · ${sayDate(last.due_date)}` : 'без замовлень' };
  });
  return { t: 'choose', key, say: `Знайшла ${choices.length} клієнтів з іменем ${said}. Кого саме?`, choices };
}

/**
 * The order the owner means: by a picked id, a said number, or the client's orders. `why` says why an order cannot take this action
 * (null = it can); with no usable order she says the reason of the latest one.
 */
export function pickOrder(a: Act, d: Draft, why: (o: Order) => string | null): Order | Step {
  const check = (o: Order | undefined): Order | Step => {
    if (!o) return tell('Такого замовлення немає.');
    const w = why(o);
    return w ? tell(w, orderLink(o)) : o;
  };
  if (d.picks.order) return check(getOrder(a.db, d.picks.order));
  if (d.slots.orderNo !== null) return check(getOrder(a.db, d.slots.orderNo));
  // no client said, but a date or a cake: the one order that fits is taken (and named), several are offered (owner 2026-12-18)
  if (!d.slots.client && !d.picks.client) {
    const fit = ordersBy(a, d, why);
    if (fit && fit.length === 1) { d.picks.order = fit[0].id; d.note = `Беру замовлення: ${orderChoice(a.db, fit[0]).label}, ${sayDate(fit[0].due_date)}.`; return fit[0]; }
    if (fit && fit.length > 1) return { t: 'choose', key: 'order', say: `Підходить ${fit.length} ${plural(fit.length, 'замовлення', 'замовлення', 'замовлень')}. Яке саме?`, choices: fit.slice(0, 6).map((o) => orderChoice(a.db, o)) };
  }
  const c = pickClient(a, d, { askSay: 'Чиє замовлення?' });
  if (isStep(c)) return c;
  if (typeof c !== 'number') return tell(`${nameCase(c.unknown, 'gen')} немає серед клієнтів.`);
  const all = clientOrders(a.db, c);
  const name = clientName(a.db, c);
  if (!all.length) return tell(`${name}: замовлень немає.`, { href: `/clients/${c}`, label: 'Відкрити клієнта' });
  const ok = all.filter((o) => !why(o));
  if (!ok.length) return check(all.sort((x, y) => y.updated_at - x.updated_at)[0]);
  if (ok.length === 1) { d.picks.order = ok[0].id; return ok[0]; }
  return { t: 'choose', key: 'order', say: `${name}: ${ok.length} ${plural(ok.length, 'замовлення', 'замовлення', 'замовлень')}. Яке саме?`, choices: ok.slice(0, 6).map((o) => orderChoice(a.db, o)) };
}

/** The day said in the draft, past days included («вчора» −1); null when none. */
export function saidDay(d: Draft, today: string): string | null {
  const s = d.slots;
  if (s.date && isValidDate(s.date)) return s.date;
  if (s.relDays !== null && Number.isInteger(s.relDays) && Math.abs(s.relDays) <= 366) return addDays(today, s.relDays);
  return resolveDate({ date: null, relDays: null, weekday: s.weekday }, today);
}
/** Orders that can take the action and fit the said day (due day or the day closed) and cake; null when neither was said. */
function ordersBy(a: Act, d: Draft, why: (o: Order) => string | null): Order[] | null {
  // in an edit the said date and cake are the new values, not the way to find the order
  if (d.action === 'order_edit') return null;
  const day = saidDay(d, a.today); const cake = d.slots.cake?.trim().toLocaleLowerCase('uk') || null;
  if (!day && !cake) return null;
  const all = a.db.prepare("SELECT * FROM orders WHERE status != 'cancelled' ORDER BY due_date, due_time, id").all() as Order[];
  return all.filter((o) => !why(o)
    && (!day || o.due_date === day || (o.closed_at !== null && localDate(o.closed_at) === day))
    && (!cake || o.cake_name.toLocaleLowerCase('uk').includes(cake) || cake.includes(o.cake_name.toLocaleLowerCase('uk'))));
}

export function pickCake(a: Act, d: Draft, askSay = 'Який торт?', o: { archivedOk?: boolean } = {}): Cake | Step {
  if (d.picks.cake) { const c = getCake(a.db, d.picks.cake); if (c && (o.archivedOk || !c.archived)) return c; delete d.picks.cake; }
  if (!d.slots.cake) return ask('cake', askSay);
  const found = findCakes(a.db, d.slots.cake, { archived: o.archivedOk });
  if (!found.length) {
    const arch = findCakes(a.db, d.slots.cake, { archived: true }).filter((c) => c.archived);
    if (arch.length) return tell(`Торт ${arch[0].name} в архіві — його не можна замовити.`, { href: `/recipes/${arch[0].id}`, label: 'Відкрити рецепт' });
    return tell(`Торта «${d.slots.cake}» немає в каталозі.`, { href: '/recipes', label: 'Рецепти' });
  }
  if (found.length === 1) return found[0];
  return { t: 'choose', key: 'cake', say: 'Який саме торт?', choices: found.slice(0, 6).map((c) => ({ id: c.id, label: c.name, sub: c.unit === 'kg' ? 'на вагу' : 'поштучно' })) };
}

export function pickProduct(a: Act, d: Draft, askSay = 'Який продукт?'): Product | Step {
  if (d.picks.product) { const p = getProduct(a.db, d.picks.product); if (p) return p; delete d.picks.product; }
  if (!d.slots.product) return ask('product', askSay);
  const found = findProducts(a.db, d.slots.product);
  if (!found.length) return tell(`Продукту «${d.slots.product}» немає в цінах.`, { href: '/prices', label: 'Ціни' });
  if (found.length === 1) return found[0];
  return { t: 'choose', key: 'product', say: 'Який саме продукт?', choices: found.slice(0, 6).map((p) => ({ id: p.id, label: p.name, sub: p.store || 'без магазину' })) };
}

export const UNIT_WORD: Record<string, string> = { g: 'г', ml: 'мл', pcs: 'шт' };
/** A said amount in the product's own unit: kg → g, l → ml. Null when the units do not fit. */
export function inUnit(qty: number | null, unit: string | null, base: 'g' | 'ml' | 'pcs'): number | null {
  if (qty === null || !Number.isFinite(qty)) return null;
  const u = unit ?? base;
  if (base === 'g') return u === 'kg' ? qty * 1000 : u === 'g' ? qty : null;
  if (base === 'ml') return u === 'l' ? qty * 1000 : u === 'ml' ? qty : null;
  return u === 'pcs' ? qty : null;
}
export const card = (title: string, lines: string[], o: { confirm?: string; danger?: boolean } = {}): Card => ({ title, lines: lines.filter(Boolean), confirm: o.confirm ?? 'Підтвердити', danger: !!o.danger });

/** The real write inside a transaction that is always rolled back: the same rules as the confirm, nothing kept (plan A3). Null = allowed. */
export function dryRun(a: Act, fn: () => void): string | null {
  const STOP = new Error('dry-run');
  try { tx(a.db, () => { fn(); throw STOP; }); } catch (e) { if (e === STOP) return null; if (e instanceof DomainError) return e.message; throw e; }
  return null;
}

/** At the card's button: the chat must still exist and be neither hidden nor erased (it may have changed since the card). */
export function liveChat(db: DB, chatId: number | null): void {
  if (chatId === null) return;
  const c = db.prepare('SELECT hidden, erased FROM chats WHERE id = ?').get(chatId) as { hidden: number; erased: number } | undefined;
  if (!c || c.erased) throw new DomainError('chat_gone', 'Цього чату вже немає', 409);
  if (c.hidden) throw new DomainError('chat_hidden', 'Цей чат прихований — Абелінья його не читає і нічого туди не пише', 409);
}
/** At the card's button: what the card showed is no longer what is stored → nothing written, a fresh card. */
export function staleUnless(same: boolean): void {
  if (!same) throw new DomainError('stale', 'Запис щойно змінили', 409);
}
