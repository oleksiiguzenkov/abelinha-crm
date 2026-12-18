// Orders: the single validation and write path (R3). Every write runs in one transaction with a version check.
import { linkUpTo, maxMessageId } from './messageLinks.ts';
import type { DB } from '../db/index.ts';
import { tx } from '../db/index.ts';
import { DomainError, getCake, cakePhoto, getProduct } from './catalog.ts';
import { getSettings, type Settings } from './settings.ts';
import { quote, loadRecipe, type Quote, type Recipe, type RecipeLine } from './pricing.ts';
import { canStep, canCancel, canClose, isOpen, STATUS_LABEL, type Status } from './orderStates.ts';
import { createClient, getClient } from './clients.ts';
import { isValidDate, isValidTime, daysBetween, localDate, monthOf } from '../lib/time.ts';
import { eur, kg } from '../lib/money.ts';
import { weekLoad } from './load.ts';
import { viaText } from './via.ts';

export const MAX_WEIGHT_G = 50000; // bakes pages only; orders have no upper limit
export const MIN_ORDER_WEIGHT_G = 200;
/** technical cap only, to keep the maths sane (review F2); not a business limit */
export const MAX_ORDER_WEIGHT_G = 1_000_000;
export const MAX_QTY = 1000;
/** technical cap of an agreed price per kg or piece: 10 000 € */
export const MAX_UNIT_PRICE_CENTS = 1_000_000;
export const PAY_METHODS = { mbway: 'MB Way', cash: 'Готівка', card: 'Картка', transfer: 'Переказ' } as const;
export type PayMethod = keyof typeof PAY_METHODS;

export interface Order {
  id: number; client_id: number | null; chat_id: number | null; channel: string | null; cake_id: number | null; cake_name: string; cake_photo: string | null;
  unit: 'kg' | 'piece'; weight_g: number | null; qty: number | null; real_weight_g: number | null; unit_price_cents: number;
  packaging_label: string; packaging_cents: number; packaging_cost_cents: number; decor_label: string; decor_cents: number; decor_cost_cents: number;
  oven_minutes: number | null; due_date: string; due_time: string; recipient: string; notes: string; status: Status;
  prepaid_cents: number; prepaid_at: number | null; balance_paid_cents: number | null; balance_method: string | null;
  final_price_cents: number | null; final_cost_cents: number | null; cost_incomplete: number; snapshot: string | null;
  cancel_kind: string | null; refund_cents: number | null; cancelled_at: number | null; cancel_month: string | null; spent_cents: number;
  closed_at: number | null; created_at: number; updated_at: number; version: number; source: string; form_token: string | null;
  proposal_id: number | null; reference_media: string; anonymized: number; weight_asks: number; message_flag: string | null;
  bake_id: number | null; sale_kind: 'whole' | 'weight'; oven_surcharge: number;
  /** 1 = the full price is asked as prepayment (a former slice line keeps what it was quoted, migration 10) */
  prepay_full: number;
  /** «Непередбачені витрати» entered on close: cost only (migration 14) */
  extra_cost_cents: number;
}

/** Unexpected costs on close: 0 … 10 000 € (spec 2026-12-12-close-modal). */
export const MAX_EXTRA_COST_CENTS = 1_000_000;
/** Balance paid on close: |x| ≤ 1 000 000 € (only to protect the maths). */
export const MAX_BALANCE_CENTS = 100_000_000;
/** The one check for «Непередбачені витрати», used by the order close and the merged-cake weigh-in. */
export function checkExtraCost(cents: unknown): number {
  if (cents === undefined || cents === null) return 0;
  if (!Number.isInteger(cents) || (cents as number) < 0 || (cents as number) > MAX_EXTRA_COST_CENTS) {
    throw new DomainError('extra', 'Непередбачені витрати — число від 0 до 10 000 €, напр. 12,50', 400, 'extraCost');
  }
  return cents as number;
}
/** A quote with unexpected costs added to the cost only: the client price stays, the profit and margin drop. */
export function withExtra(q: Quote, extraCents: number): Quote {
  if (!extraCents) return q;
  const costCents = q.costCents + extraCents; const profitCents = q.priceCents - costCents;
  return { ...q, costCents, profitCents, marginPct: q.priceCents > 0 ? (profitCents / q.priceCents) * 100 : 0 };
}

export interface OrderInput {
  cakeId: number;
  weightG?: number | null;
  qty?: number | null;
  /** the price agreed for this order, per kg or per piece; empty = the catalogue price. Only on create: an edit keeps the order's own. */
  unitPriceCents?: number | null;
  packagingLabel?: string;
  packagingCents?: number;
  packagingCostCents?: number | null;
  decorLabel?: string;
  decorCents?: number;
  decorCostCents?: number | null;
  dueDate: string;
  dueTime: string;
  clientId?: number | null;
  clientName?: string;
  chatId?: number | null;
  recipient?: string;
  notes?: string;
  /** products outside the recipe, for this order only; undefined on an edit keeps the stored ones */
  extras?: ExtraItem[];
}
/** `qty` is for the whole order, in the product's unit. */
export interface ExtraItem { productId: number; qty: number }
export const MAX_EXTRAS = 30;
export interface Ctx { now: number; today: string; settings?: Settings }

const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
export function cleanText(v: string | undefined | null, max: number, field: string): string {
  const s = (v ?? '').normalize('NFC').trim();
  if (CONTROL.test(s)) throw new DomainError('bad_text', 'Недопустимі символи', 400, field);
  if (s.length > max) throw new DomainError('too_long', `Не більше ${max} символів`, 400, field);
  return s;
}

/** The stored products outside the recipe; a deleted product keeps its name and has no price. */
export function orderExtras(db: DB, orderId: number): RecipeLine[] {
  return (db.prepare(`SELECT i.product_id, COALESCE(p.name, i.name) AS name, i.qty, COALESCE(p.base_unit, i.base_unit) AS base_unit, p.pack_qty, p.price_cents,
      COALESCE(p.store, '') AS store, p.photo_url, COALESCE(p.group_name, 'Інше') AS group_name
    FROM order_items i LEFT JOIN products p ON p.id = i.product_id WHERE i.order_id = ? ORDER BY i.position, i.id`).all(orderId) as any[])
    .map((l) => ({ productId: l.product_id, name: l.name, qty: l.qty, baseUnit: l.base_unit, packQty: l.pack_qty, packPriceCents: l.price_cents, store: l.store, photo: l.photo_url, group: l.group_name }));
}
const badExtra = (db: DB, x: ExtraItem): string | null => !getProduct(db, x.productId) ? 'Оберіть продукт зі списку'
  : !(Number.isFinite(x.qty) && x.qty >= 0.001 && x.qty <= 100000) ? `Вкажіть, скільки потрібно: «${getProduct(db, x.productId)!.name}» (більше 0, до 100 000)` : null;
function checkExtras(db: DB, list: ExtraItem[]): void {
  if (list.length > MAX_EXTRAS) throw new DomainError('extras', `Не більше ${MAX_EXTRAS} продуктів не за рецептом`, 400, 'extras');
  for (const x of list) { const m = badExtra(db, x); if (m) throw new DomainError('extras', m, 400, 'extras'); }
}
/** Lines for a live price: a row still being filled in is left out. */
function extraLines(db: DB, list: ExtraItem[]): RecipeLine[] {
  return list.filter((x) => !badExtra(db, x)).map((x) => {
    const p = getProduct(db, x.productId)!;
    return { productId: p.id, name: p.name, qty: x.qty, baseUnit: p.base_unit, packQty: p.pack_qty, packPriceCents: p.price_cents, store: p.store, photo: p.photo_url, group: p.group_name };
  });
}
function saveExtras(db: DB, orderId: number, list: ExtraItem[]): void {
  db.prepare('DELETE FROM order_items WHERE order_id = ?').run(orderId);
  const ins = db.prepare('INSERT INTO order_items(order_id, product_id, name, base_unit, qty, position) SELECT ?, id, name, base_unit, ?, ? FROM products WHERE id = ?');
  list.forEach((x, n) => ins.run(orderId, x.qty, n, x.productId));
}

/** Validation for create and update (A6, A7, A10, A28). */
export function validateOrderInput(db: DB, i: OrderInput, ctx: Ctx & { creating: boolean; currentCakeId?: number | null; currentDueDate?: string; currentWeightG?: number | null; partOfBake?: boolean }): void {
  const s = ctx.settings ?? getSettings(db);
  const cake = getCake(db, i.cakeId);
  if (!cake) throw new DomainError('cake_missing', 'Оберіть торт', 400, 'cakeId');
  if (cake.archived && (ctx.creating || ctx.currentCakeId !== i.cakeId)) throw new DomainError('cake_archived', 'Цей торт в архіві', 409, 'cakeId');
  if (cake.unit === 'kg') {
    // an order weighs at least 200 g and at most the 1000 kg technical cap; a line of a merged cake
    // only needs a positive weight; an unchanged old weight on an update stays allowed
    const g = i.weightG as number;
    const min = ctx.partOfBake || (!ctx.creating && g === ctx.currentWeightG) ? 1 : MIN_ORDER_WEIGHT_G;
    if (!Number.isSafeInteger(g)) throw new DomainError('weight', 'Перевірте вагу — напр. 1,5', 400, 'weight');
    if (g > MAX_ORDER_WEIGHT_G) throw new DomainError('weight', 'Завелика вага — не більше 1000 кг', 400, 'weight');
    if (g < min) throw new DomainError('weight', min === MIN_ORDER_WEIGHT_G ? 'Вага від 200 г (0,2 кг)' : 'Вкажіть вагу', 400, 'weight');
  } else if (!Number.isInteger(i.qty) || (i.qty as number) < 1 || (i.qty as number) > MAX_QTY) {
    throw new DomainError('qty', 'Кількість від 1 до 1000', 400, 'qty');
  }
  const unitPrice = i.unitPriceCents ?? null;
  if (unitPrice !== null && !(Number.isInteger(unitPrice) && unitPrice > 0 && unitPrice <= MAX_UNIT_PRICE_CENTS)) {
    throw new DomainError('unit_price', 'Перевірте ціну — напр. 45 або 45,50', 400, 'unitPrice');
  }
  const decor = i.decorCents ?? 0;
  if (!Number.isInteger(decor) || decor < 0 || (decor > 0 && decor < s.decorMinCents)) {
    throw new DomainError('decor_min', `Декор — від ${eur(s.decorMinCents)} або без декору`, 400, 'decor');
  }
  const pack = i.packagingCents ?? 0;
  if (!Number.isInteger(pack) || pack < 0 || pack > 100000) throw new DomainError('packaging', 'Перевірте суму упаковки', 400, 'packaging');
  if (!isValidDate(i.dueDate)) throw new DomainError('date', 'Вкажіть дату видачі', 400, 'dueDate');
  // on create, and on an update that moves the date; an unchanged old date stays allowed
  if ((ctx.creating || i.dueDate !== ctx.currentDueDate) && daysBetween(ctx.today, i.dueDate) < 0) throw new DomainError('date_past', 'Дата видачі вже минула', 400, 'dueDate');
  if (!isValidTime(i.dueTime)) throw new DomainError('time', 'Вкажіть час у форматі 15:00', 400, 'dueTime');
  cleanText(i.recipient, 120, 'recipient'); cleanText(i.notes, 2000, 'notes');
  cleanText(i.packagingLabel, 60, 'packagingLabel'); cleanText(i.decorLabel, 200, 'decorLabel');
  if (i.clientName !== undefined) cleanText(i.clientName, 120, 'clientName');
  if (i.extras) checkExtras(db, i.extras);
}
/** The words for an order without a client: an erased client's order says so neutrally, any other asks for one (review F2). */
export const noClientLabel = (o: Pick<Order, 'anonymized'>): string => (o.anonymized ? 'Клієнта видалено' : 'Клієнт не вказано');
export const CLIENT_REQUIRED = 'Вкажіть клієнта — замовлення не може бути без клієнта';
/** An order is never without a client (owner 2026-12-18): a chosen client, the chat's client, or a typed name. Called by every
 *  place a person creates an order (the form, Абелінья; a chat proposal always carries its chat). createOrder itself stays
 *  permissive only for internal fixtures that predate the rule (see plan A34). */
export function requireClient(i: Pick<OrderInput, 'clientId' | 'chatId' | 'clientName'>): void {
  if (!i.clientId && !i.chatId && !(i.clientName ?? '').trim()) throw new DomainError('client', CLIENT_REQUIRED, 400, 'clientName');
}

/** The client typed by name: the one non-erased client with exactly this name, or a new one; several with this name → asked to tell them apart. */
export function clientByName(db: DB, name: string, now: number): number {
  const n = cleanText(name, 120, 'clientName').trim();
  if (!n) throw new DomainError('client', CLIENT_REQUIRED, 400, 'clientName');
  // SQLite lower() knows only ASCII: Cyrillic names are compared here
  const key = n.normalize('NFC').toLocaleLowerCase('uk');
  const same = (db.prepare('SELECT id, name FROM clients WHERE erased_at IS NULL').all() as { id: number; name: string }[]).filter((c) => c.name.trim().normalize('NFC').toLocaleLowerCase('uk') === key);
  if (same.length > 1) throw new DomainError('client_ambiguous', 'Кілька клієнтів мають таке імʼя — допишіть прізвище або змініть імʼя в «Клієнтах»', 400, 'clientName');
  return same.length ? same[0].id : createClient(db, n, '', now);
}

/** Sets or corrects an order's client — the only change a closed order still takes (owner 2026-12-18); prices, weights and payments stay. */
export function setOrderClient(db: DB, id: number, c: { clientId?: number; name?: string }, version: number, ctx: Ctx): Order {
  return tx(db, () => {
    const o = mustOrder(db, id);
    checkVersion(o, version);
    let clientId: number;
    if (c.clientId) {
      const cl = getClient(db, c.clientId);
      if (!cl || cl.erased_at) throw new DomainError('client_missing', 'Клієнта не знайдено', 409, 'clientName');
      clientId = cl.id;
    } else clientId = clientByName(db, c.name ?? '', ctx.now);
    if (clientId === o.client_id) return o;
    const name = getClient(db, clientId)!.name;
    bumped(db, o, 'client_id = ?', [clientId], ctx.now);
    const late = o.status === 'closed' || o.status === 'cancelled' ? ` (${o.client_id ? 'змінено' : 'додано'} після закриття)` : '';
    event(db, id, ctx.now, 'client', `клієнт: ${name}${late}.`, { clientId: o.client_id }, { clientId });
    return mustOrder(db, id);
  });
}

export function getOrder(db: DB, id: number): Order | undefined {
  return db.prepare('SELECT * FROM orders WHERE id = ?').get(id) as Order | undefined;
}
export function mustOrder(db: DB, id: number): Order {
  const o = getOrder(db, id);
  if (!o) throw new DomainError('order_gone', 'Замовлення видалено', 410);
  return o;
}

function event(db: DB, orderId: number, at: number, kind: string, text: string, before?: unknown, after?: unknown) {
  db.prepare('INSERT INTO order_events(order_id, at, kind, text, before_json, after_json) VALUES (?,?,?,?,?,?)')
    .run(orderId, at, kind, viaText(text), before === undefined ? null : JSON.stringify(before), after === undefined ? null : JSON.stringify(after));
}

/** Quote an order with the live recipe, or the snapshot once closed (A9). */
export function orderQuote(db: DB, o: Order, settings?: Settings, opts: { weightG?: number; extras?: RecipeLine[] } = {}): Quote {
  if (o.status === 'closed' && o.snapshot) return JSON.parse(o.snapshot).quote as Quote;
  const s = settings ?? getSettings(db);
  if (o.bake_id && bakeMode(db, o.bake_id) !== 'single') return lineQuote(o, s, loadRecipe(db, o.cake_id));
  return withPrepay(o, quote({
    unit: o.unit, weightG: opts.weightG ?? o.real_weight_g ?? o.weight_g, qty: o.qty, unitPriceCents: o.unit_price_cents,
    packagingCents: o.packaging_cents, packagingCostCents: o.packaging_cost_cents, decorCents: o.decor_cents,
    decorCostCents: o.decor_cost_cents, recipe: loadRecipe(db, o.cake_id), extras: opts.extras ?? orderExtras(db, o.id), settings: s,
  }));
}

/** An order quoted with full prepayment keeps it, whatever the % setting is now. */
function withPrepay(o: Order, q: Quote): Quote {
  return o.prepay_full === 1 ? { ...q, prepayCents: q.priceCents, prepayPct: 100 } : q;
}

export function bakeMode(db: DB, bakeId: number): string | undefined {
  return (db.prepare('SELECT mode FROM bakes WHERE id = ?').get(bakeId) as { mode: string } | undefined)?.mode;
}

/** Grams at a €/kg price, rounded once to the cent. */
export function weightPriceCents(grams: number, kgPriceCents: number): number {
  return Math.round((grams * kgPriceCents) / 1000);
}

/** A client line on a merged bake (A111): its own price; product cost belongs to the bake. */
export function lineQuote(o: Order, s: Settings, recipe: Recipe | null): Quote {
  const q = quote({
    unit: o.unit, weightG: o.weight_g, qty: o.qty, unitPriceCents: o.unit_price_cents, packagingCents: o.packaging_cents, packagingCostCents: o.packaging_cost_cents,
    decorCents: o.decor_cents, decorCostCents: o.decor_cost_cents, recipe, settings: s,
  });
  const own = o.packaging_cost_cents + (q.decorCostCents ?? 0);
  return { ...withPrepay(o, q), ingredients: [], ingredientsCents: 0, costCents: own, costIncomplete: false, missing: [],
    profitCents: q.priceCents - own, marginPct: q.priceCents ? ((q.priceCents - own) * 100) / q.priceCents : 0, workMinutes: 0 };
}

/** Quote for a not-yet-saved input (preview in the modal). */
export function previewQuote(db: DB, i: OrderInput, settings?: Settings): Quote {
  const s = settings ?? getSettings(db);
  const cake = getCake(db, i.cakeId);
  if (!cake) throw new DomainError('cake_missing', 'Оберіть торт', 400, 'cakeId');
  return quote({
    unit: cake.unit, weightG: i.weightG, qty: i.qty, unitPriceCents: i.unitPriceCents ?? cake.price_cents,
    packagingCents: i.packagingCents ?? 0, packagingCostCents: packagingCost(s, i), decorCents: i.decorCents ?? 0,
    decorCostCents: i.decorCostCents ?? null, recipe: loadRecipe(db, cake.id), extras: extraLines(db, i.extras ?? []), settings: s,
  });
}

function packagingCost(s: Settings, i: OrderInput): number {
  if (i.packagingCostCents !== undefined && i.packagingCostCents !== null) return i.packagingCostCents;
  const opt = s.packaging.find((p) => p.priceCents === (i.packagingCents ?? 0) && (!i.packagingLabel || p.label === i.packagingLabel))
    ?? s.packaging.find((p) => p.priceCents === (i.packagingCents ?? 0));
  return opt?.costCents ?? 0;
}

export interface CreateResult { id: number; existed: boolean; loadWarning: string | null }

export function createOrder(db: DB, i: OrderInput, ctx: Ctx & { formToken?: string | null; source?: 'manual' | 'ai'; proposalId?: number | null; expectedPriceCents?: number | null; linkUpTo?: number }): CreateResult {
  return tx(db, () => {
    if (ctx.formToken) {
      const ex = db.prepare('SELECT id FROM orders WHERE form_token = ?').get(ctx.formToken) as { id: number } | undefined;
      if (ex) return { id: ex.id, existed: true, loadWarning: null };
    }
    const s = ctx.settings ?? getSettings(db);
    validateOrderInput(db, i, { ...ctx, settings: s, creating: true });
    const cake = getCake(db, i.cakeId)!;
    if (ctx.expectedPriceCents !== undefined && ctx.expectedPriceCents !== null) {
      const q = previewQuote(db, i, s);
      if (q.priceCents !== ctx.expectedPriceCents) throw new DomainError('quote_changed', `Ціна змінилась: тепер ${eur(q.priceCents)}. Перевірте і підтвердіть ще раз.`, 409);
    }
    let clientId = i.clientId ?? null;
    let channel: string | null = null;
    if (i.chatId) {
      const chat = db.prepare('SELECT id, channel, client_id, title FROM chats WHERE id = ?').get(i.chatId) as { id: number; channel: string; client_id: number | null; title: string } | undefined;
      if (!chat) throw new DomainError('chat_missing', 'Чат не знайдено', 409);
      channel = chat.channel;
      if (!clientId) clientId = chat.client_id ?? createClient(db, chat.title || 'Клієнт', '', ctx.now);
      if (!chat.client_id) db.prepare('UPDATE chats SET client_id = ? WHERE id = ?').run(clientId, chat.id);
    }
    // a typed name: the same rule as the client edit (one match → that client, none → new, several → refused) (review F1)
    if (!clientId && i.clientName?.trim()) clientId = clientByName(db, i.clientName, ctx.now);
    if (clientId && !getClient(db, clientId)) throw new DomainError('client_missing', 'Клієнта не знайдено', 409);
    const decorCost = i.decorCostCents ?? Math.round(((i.decorCents ?? 0) * s.decorCostPct) / 100);
    const bakeId = Number(db.prepare(`INSERT INTO bakes(cake_id, cake_name, unit, mode, weight_g, qty, due_date, due_time, oven_minutes, created_at, updated_at)
      VALUES (?,?,?,'single',?,?,?,?,?,?,?)`).run(cake.id, cake.name, cake.unit, cake.unit === 'kg' ? i.weightG : null, cake.unit === 'piece' ? i.qty : null,
      i.dueDate, i.dueTime, null, ctx.now, ctx.now).lastInsertRowid);
    const r = db.prepare(`INSERT INTO orders(client_id, chat_id, channel, cake_id, cake_name, cake_photo, unit, weight_g, qty, unit_price_cents,
        packaging_label, packaging_cents, packaging_cost_cents, decor_label, decor_cents, decor_cost_cents, oven_minutes, due_date, due_time,
        recipient, notes, status, created_at, updated_at, source, form_token, proposal_id, bake_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'new',?,?,?,?,?,?)`).run(
      clientId, i.chatId ?? null, channel, cake.id, cake.name, cakePhoto(cake.photo_url), cake.unit,
      cake.unit === 'kg' ? i.weightG : null, cake.unit === 'piece' ? i.qty : null, i.unitPriceCents ?? cake.price_cents,
      cleanText(i.packagingLabel, 60, 'packagingLabel'), i.packagingCents ?? 0, packagingCost(s, i), cleanText(i.decorLabel, 200, 'decorLabel'),
      i.decorCents ?? 0, decorCost, null, i.dueDate, i.dueTime, cleanText(i.recipient, 120, 'recipient'),
      cleanText(i.notes, 2000, 'notes'), ctx.now, ctx.now, ctx.source ?? 'manual', ctx.formToken ?? null, ctx.proposalId ?? null,
      bakeId);
    const id = Number(r.lastInsertRowid);
    if (i.extras?.length) saveExtras(db, id, i.extras);
    event(db, id, ctx.now, 'created', ctx.source === 'ai' ? 'створено з чату. ШІ знайшов домовленість, ви підтвердили.' : 'створено вручну.');
    if (i.chatId) {
      // the conversation up to the moment of creation (a proposal's anchor) belongs to this order; later messages stay free
      const n = linkUpTo(db, i.chatId, id, ctx.linkUpTo ?? maxMessageId(db, i.chatId));
      event(db, id, ctx.now, 'linked', !n && ctx.proposalId ? 'переписка спільна з іншим замовленням із цього чату.' : `переписку прив'язано (${n} повід.).`);
    }
    const load = weekLoad(db, i.dueDate, s);
    return { id, existed: false, loadWarning: load.over ? `Тиждень: ${kg(load.grams)} при нормі ${s.weeklyNormKg} кг` : null };
  });
}

const EDITABLE: (keyof OrderInput)[] = ['cakeId', 'weightG', 'qty', 'packagingLabel', 'packagingCents', 'packagingCostCents', 'decorLabel', 'decorCents', 'decorCostCents', 'dueDate', 'dueTime', 'recipient', 'notes'];

export function orderToInput(o: Order): OrderInput {
  return {
    cakeId: o.cake_id ?? 0, weightG: o.weight_g, qty: o.qty, packagingLabel: o.packaging_label, packagingCents: o.packaging_cents,
    packagingCostCents: o.packaging_cost_cents, decorLabel: o.decor_label, decorCents: o.decor_cents, decorCostCents: o.decor_cost_cents,
    dueDate: o.due_date, dueTime: o.due_time, recipient: o.recipient, notes: o.notes, clientId: o.client_id, chatId: o.chat_id,
  };
}

function bumped(db: DB, o: Order, set: string, args: unknown[], now: number) {
  const r = db.prepare(`UPDATE orders SET ${set}, version = version + 1, updated_at = ? WHERE id = ? AND version = ?`).run(...args, now, o.id, o.version);
  if (!r.changes) throw new DomainError('stale', 'Замовлення змінено на іншому пристрої. Оновіть сторінку.', 409);
}
function checkVersion(o: Order, version: number) {
  if (o.version !== version) throw new DomainError('stale', 'Замовлення змінено на іншому пристрої. Оновіть сторінку.', 409);
}

/** Keeps the bake in step with its line(s) (A106): a one-line bake mirrors the order; a shared bake follows weight deltas and the earliest date. */
export function syncBake(db: DB, o: Order, before: Order | null, now: number): void {
  if (!o.bake_id) return;
  const b = db.prepare('SELECT * FROM bakes WHERE id = ?').get(o.bake_id) as { id: number; mode: string; weight_g: number | null } | undefined;
  if (!b) return;
  if (b.mode === 'single') {
    const st = o.status === 'closed' ? 'closed' : o.status === 'cancelled' ? 'cancelled' : 'open';
    db.prepare(`UPDATE bakes SET cake_id = ?, cake_name = ?, unit = ?, weight_g = ?, qty = ?, real_weight_g = ?, due_date = ?, due_time = ?, oven_minutes = ?, status = ?,
      final_cost_cents = ?, extra_cost_cents = ?, snapshot = ?, closed_at = ?, updated_at = ?, version = version + 1 WHERE id = ?`)
      .run(o.cake_id, o.cake_name, o.unit, o.weight_g, o.qty, o.real_weight_g, o.due_date, o.due_time, o.oven_minutes, st, o.final_cost_cents, o.extra_cost_cents ?? 0, o.snapshot, o.closed_at, now, b.id);
    return;
  }
  if (before && (o.weight_g ?? 0) !== (before.weight_g ?? 0)) {
    db.prepare('UPDATE bakes SET weight_g = COALESCE(weight_g, 0) + ?, updated_at = ?, version = version + 1 WHERE id = ?').run((o.weight_g ?? 0) - (before.weight_g ?? 0), now, b.id);
  }
  if (b.mode === 'shared') {
    db.prepare(`UPDATE bakes SET due_date = (SELECT MIN(due_date) FROM orders WHERE bake_id = ? AND status != 'cancelled') WHERE id = ? AND EXISTS (SELECT 1 FROM orders WHERE bake_id = ? AND status != 'cancelled')`).run(b.id, b.id, b.id);
  }
}

function mergePatch(o: Order, patch: Partial<OrderInput>): OrderInput {
  const next: OrderInput = { ...orderToInput(o) };
  for (const k of EDITABLE) if (patch[k] !== undefined) (next as any)[k] = patch[k];
  return next;
}
function extrasCost(s: Settings, next: OrderInput, patch: Partial<OrderInput>): { decorCost: number; packCost: number } {
  return {
    decorCost: patch.decorCents !== undefined && patch.decorCostCents === undefined ? Math.round(((next.decorCents ?? 0) * s.decorCostPct) / 100) : next.decorCostCents ?? 0,
    packCost: patch.packagingCents !== undefined && patch.packagingCostCents === undefined ? packagingCost(s, next) : next.packagingCostCents ?? 0,
  };
}

/** The quote an edit would save (live price block on the edit form): the order's own unit price unless changed. */
export function previewEditQuote(db: DB, o: Order, patch: Partial<OrderInput>, settings?: Settings): Quote {
  const s = settings ?? getSettings(db);
  const next = mergePatch(o, patch);
  const cake = getCake(db, next.cakeId);
  if (!cake) throw new DomainError('cake_missing', 'Оберіть торт', 400, 'cakeId');
  const { decorCost, packCost } = extrasCost(s, next, patch);
  const cakeChanged = next.cakeId !== o.cake_id;
  return orderQuote(db, {
    ...o, cake_id: cake.id, unit: cake.unit, unit_price_cents: cakeChanged ? cake.price_cents : o.unit_price_cents,
    weight_g: cake.unit === 'kg' ? next.weightG ?? null : null, qty: cake.unit === 'piece' ? next.qty ?? null : null,
    packaging_cents: next.packagingCents ?? 0, packaging_cost_cents: packCost, decor_cents: next.decorCents ?? 0, decor_cost_cents: decorCost,
  }, s, patch.extras ? { extras: extraLines(db, patch.extras) } : {});
}

/** "Зміна замовлення": writes one history event with before/after (A18, A26). */
export function updateOrder(db: DB, id: number, patch: Partial<OrderInput>, version: number, ctx: Ctx & { reason?: string }): Order {
  return tx(db, () => {
    const o = mustOrder(db, id);
    checkVersion(o, version);
    if (!isOpen(o.status)) throw new DomainError('closed', 'Закрите або скасоване замовлення не змінюється', 409);
    const cur = orderToInput(o);
    const next = mergePatch(o, patch);
    // products outside the recipe: the stored ones stay unless the form sent its own list
    const had = orderExtras(db, id).map((x) => ({ productId: x.productId, qty: x.qty }));
    const extras = patch.extras && JSON.stringify(patch.extras) !== JSON.stringify(had) ? patch.extras : undefined;
    if (extras) next.extras = extras;
    if (extras?.length && o.bake_id && bakeMode(db, o.bake_id) !== 'single') throw new DomainError('shared_bake', 'Це замовлення в спільному торті — спершу роз’єднайте, щоб додати свої продукти', 409, 'extras');
    validateOrderInput(db, next, { ...ctx, creating: false, currentCakeId: o.cake_id, currentDueDate: o.due_date, currentWeightG: o.weight_g, partOfBake: o.sale_kind !== 'whole' });
    const cake = getCake(db, next.cakeId)!;
    const s = ctx.settings ?? getSettings(db);
    const before: Record<string, unknown> = {}; const after: Record<string, unknown> = {};
    for (const k of EDITABLE) if (JSON.stringify((cur as any)[k]) !== JSON.stringify((next as any)[k])) { before[k] = (cur as any)[k]; after[k] = (next as any)[k]; }
    if (extras) { before.extras = had; after.extras = extras; }
    if (!Object.keys(after).length) return o;
    const { decorCost, packCost } = extrasCost(s, next, patch);
    const cakeChanged = next.cakeId !== o.cake_id;
    if (cakeChanged && o.bake_id && bakeMode(db, o.bake_id) !== 'single') throw new DomainError('shared_bake', 'Це замовлення в спільному торті — спершу роз’єднайте, щоб змінити торт', 409, 'cakeId');
    bumped(db, o, `cake_id=?, cake_name=?, cake_photo=?, unit=?, unit_price_cents=?, weight_g=?, qty=?, packaging_label=?, packaging_cents=?, packaging_cost_cents=?,
      decor_label=?, decor_cents=?, decor_cost_cents=?, oven_minutes=?, due_date=?, due_time=?, recipient=?, notes=?`, [
      cake.id, cakeChanged ? cake.name : o.cake_name, cakeChanged ? cakePhoto(cake.photo_url) : o.cake_photo, cake.unit,
      cakeChanged ? cake.price_cents : o.unit_price_cents, cake.unit === 'kg' ? next.weightG : null, cake.unit === 'piece' ? next.qty : null,
      cleanText(next.packagingLabel, 60, 'packagingLabel'), next.packagingCents ?? 0,
      packCost,
      cleanText(next.decorLabel, 200, 'decorLabel'), next.decorCents ?? 0, decorCost, null, next.dueDate, next.dueTime,
      cleanText(next.recipient, 120, 'recipient'), cleanText(next.notes, 2000, 'notes')], ctx.now);
    if (extras) saveExtras(db, id, extras);
    event(db, id, ctx.now, 'changed', ctx.reason ?? 'змінено вручну.', before, after);
    syncBake(db, mustOrder(db, id), o, ctx.now);
    return mustOrder(db, id);
  });
}

export function stepStatus(db: DB, id: number, to: Status, version: number, ctx: Ctx): Order {
  return tx(db, () => {
    const o = mustOrder(db, id);
    checkVersion(o, version);
    if (!canStep(o.status, to)) throw new DomainError('bad_transition', `Не можна перейти з «${STATUS_LABEL[o.status]}» у «${STATUS_LABEL[to] ?? to}»`, 409);
    bumped(db, o, 'status = ?', [to], ctx.now);
    event(db, id, ctx.now, 'status', `статус: ${STATUS_LABEL[to]}.`);
    return mustOrder(db, id);
  });
}

export function markPrepaid(db: DB, id: number, amountCents: number, version: number, ctx: Ctx): Order {
  return tx(db, () => {
    const o = mustOrder(db, id);
    checkVersion(o, version);
    if (!isOpen(o.status)) throw new DomainError('closed', 'Замовлення вже закрите', 409);
    if (!Number.isInteger(amountCents) || amountCents <= 0 || amountCents > 1000000) throw new DomainError('amount', 'Вкажіть суму передоплати', 400, 'amount');
    bumped(db, o, 'prepaid_cents = ?, prepaid_at = ?, status = ?', [amountCents, ctx.now, o.status === 'new' ? 'prepaid' : o.status], ctx.now);
    // before/after let «скільки передоплат за день» count each change on its own day (review 1 F2)
    event(db, id, ctx.now, 'prepaid', `передоплату отримано: ${eur(amountCents)}.`, { prepaidCents: o.prepaid_cents }, { prepaidCents: amountCents });
    return mustOrder(db, id);
  });
}

/** Cancel hint (A25): more than 3 calendar days before the due date → refund; otherwise keep. */
export function cancelHint(today: string, dueDate: string): 'refund' | 'keep' {
  return daysBetween(today, dueDate) > 3 ? 'refund' : 'keep';
}

export function cancelOrder(db: DB, id: number, c: { kind: 'keep' | 'refund_all' | 'refund_part'; refundCents?: number; spentCents?: number }, version: number, ctx: Ctx): Order {
  return tx(db, () => {
    const o = mustOrder(db, id);
    checkVersion(o, version);
    if (!canCancel(o.status)) throw new DomainError('closed', 'Це замовлення вже не можна скасувати', 409);
    let refund = 0;
    if (c.kind === 'refund_all') refund = o.prepaid_cents;
    else if (c.kind === 'refund_part') {
      const r = c.refundCents ?? -1;
      if (!Number.isInteger(r) || r <= 0 || r >= o.prepaid_cents) throw new DomainError('refund', `Сума повернення більше 0 і менше ${eur(o.prepaid_cents)}`, 400, 'refund');
      refund = r;
    }
    const spent = c.spentCents ?? 0;
    if (!Number.isInteger(spent) || spent < 0 || spent > 1000000) throw new DomainError('spent', 'Перевірте суму витрат', 400, 'spent');
    bumped(db, o, 'status = ?, cancel_kind = ?, refund_cents = ?, cancelled_at = ?, cancel_month = ?, spent_cents = ?',
      ['cancelled', c.kind, refund, ctx.now, monthOf(ctx.today), spent], ctx.now);
    event(db, id, ctx.now, 'cancelled', `скасовано. Повернено ${eur(refund)}, залишено ${eur(o.prepaid_cents - refund)}.`);
    db.prepare("UPDATE proposals SET status = 'dismissed' WHERE order_id = ? AND status = 'open'").run(id);
    syncBake(db, mustOrder(db, id), o, ctx.now);
    return mustOrder(db, id);
  });
}

/** "Створено помилково" (A23): only Нове without payment. */
export function deleteOrder(db: DB, id: number, version: number): void {
  tx(db, () => {
    const o = mustOrder(db, id);
    checkVersion(o, version);
    if (o.status !== 'new' || o.prepaid_cents > 0) throw new DomainError('paid', 'Після оплати замовлення можна лише скасувати', 409);
    db.prepare('UPDATE messages SET order_id = NULL WHERE order_id = ?').run(id);
    db.prepare("UPDATE proposals SET status = 'dismissed', order_id = NULL WHERE order_id = ?").run(id);
    db.prepare("UPDATE proposals SET status = 'dismissed' WHERE id = ?").run(o.proposal_id);
    db.prepare('DELETE FROM orders WHERE id = ?').run(id);
    // the bake goes with its last line (A106)
    if (o.bake_id) db.prepare('DELETE FROM bakes WHERE id = ? AND NOT EXISTS (SELECT 1 FROM orders WHERE bake_id = ?)').run(o.bake_id, o.bake_id);
  });
}

/** Close with the real weight (A27) and the unexpected costs (cost only): recalculates, stores a snapshot, status Закрито.
 *  A line of a merged cake takes no weight and no extra here: both belong to the cake's weigh-in (closeBake). */
export function closeOrder(db: DB, id: number, c: { realWeightG?: number | null; method: string; balancePaidCents?: number | null; extraCostCents?: number | null }, version: number, ctx: Ctx): Order {
  return tx(db, () => {
    const o = mustOrder(db, id);
    checkVersion(o, version);
    if (!canClose(o.status)) throw new DomainError('closed', 'Замовлення вже закрите або скасоване', 409);
    if (!(c.method in PAY_METHODS)) throw new DomainError('method', 'Оберіть, як отримали залишок', 400, 'method');
    let real: number | null = null;
    const shared = !!o.bake_id && bakeMode(db, o.bake_id) !== 'single';
    if (o.unit === 'kg' && !shared) {
      real = c.realWeightG ?? null;
      if (!Number.isSafeInteger(real) || (real as number) <= 0) throw new DomainError('weight', 'Вкажіть реальну вагу', 400, 'realWeight');
      if ((real as number) > MAX_ORDER_WEIGHT_G) throw new DomainError('weight', 'Завелика вага — не більше 1000 кг', 400, 'realWeight');
    }
    const extra = shared ? 0 : checkExtraCost(c.extraCostCents);
    const s = ctx.settings ?? getSettings(db);
    const q = orderQuote(db, o, s, real ? { weightG: real } : {});
    const balance = q.priceCents - o.prepaid_cents;
    const paid = c.balancePaidCents ?? balance;
    // The balance can legitimately exceed 10 000 € on a very large cake; the cap only guards the maths (owner run 20261213-125910).
    if (!Number.isInteger(paid) || Math.abs(paid) > MAX_BALANCE_CENTS) throw new DomainError('balance', 'Перевірте суму залишку', 400, 'balance');
    const recipe: Recipe | null = loadRecipe(db, o.cake_id);
    bumped(db, o, `status='closed', real_weight_g=?, final_price_cents=?, final_cost_cents=?, extra_cost_cents=?, cost_incomplete=?, snapshot=?, balance_paid_cents=?, balance_method=?, closed_at=?`,
      [real, q.priceCents, q.costCents + extra, extra, q.costIncomplete ? 1 : 0, JSON.stringify({ quote: q, recipe, extraCostCents: extra, at: ctx.now }), paid, c.method, ctx.now], ctx.now);
    event(db, id, ctx.now, 'closed', `закрито${real ? `: реальна вага ${kg(real)}` : ''}, остаточна ціна ${eur(q.priceCents)}, залишок ${eur(paid)} (${PAY_METHODS[c.method as PayMethod]})${extra ? `, непередбачені витрати ${eur(extra)}` : ''}.`);
    syncBake(db, mustOrder(db, id), o, ctx.now);
    return mustOrder(db, id);
  });
}

export function addReference(db: DB, id: number, mediaPath: string, now: number): void {
  const o = mustOrder(db, id);
  const refs = JSON.parse(o.reference_media) as string[];
  if (!refs.includes(mediaPath)) refs.push(mediaPath);
  db.prepare('UPDATE orders SET reference_media = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(refs), now, id);
  event(db, id, now, 'reference', 'додано фото-референс з чату.');
}

export function orderEvents(db: DB, id: number) {
  return db.prepare('SELECT * FROM order_events WHERE order_id = ? ORDER BY at, id').all(id) as { id: number; at: number; kind: string; text: string; before_json: string | null; after_json: string | null }[];
}

export function todayOf(now: number): string { return localDate(now); }
