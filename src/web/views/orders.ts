// Order form, quote panel and order rows (canvas: NewOrder, EditOrder, Order, Orders).
import type { DB } from '../../db/index.ts';
import { html, raw, type Raw } from '../../lib/html.ts';
import { field, stepperField, errorSummary, moneyLine, cakeThumb, statusChip, channelTag, button, chip, section, productThumb, smallSrc, videoBlock, type FieldErr } from '../ui.ts';
import type { Ingredients } from '../../domain/cooking.ts';
import { listCakes, getProduct, type Cake } from '../../domain/catalog.ts';
import { getSettings } from '../../domain/settings.ts';
import type { Quote } from '../../domain/pricing.ts';
import { withExtra, orderExtras, noClientLabel, type Order, type OrderInput } from '../../domain/orders.ts';
import { ptNameFor } from '../../domain/receipts.ts';
import { extrasField, extraRows } from './productRows.ts';
import { eur, kg, num, parseEur, parseKgToGrams, parseQty } from '../../lib/money.ts';
import { ukDayShort } from '../../lib/time.ts';

export const PACKAGING_LABEL = 'Упаковка';
/** Wrapper attributes for the weight / quantity field: both are rendered, the one for the other unit is hidden (app.js toggles it). */
const unitWrap = (unit: 'kg' | 'piece', hide: boolean) => `data-unit-field="${unit}"${hide ? ' hidden' : ''}`;

export interface FormVals {
  cakeId: string; weight: string; qty: string; packaging: string; decor: string;
  dueDate: string; dueTime: string; clientName: string; clientId: string; chatId: string; notes: string;
  /** the price agreed in the chat and the cake it was agreed for (AI confirm form only) */
  unitPrice?: string; unitPriceFor?: string;
  /** products outside the recipe: the rows as JSON (productRows.ts); missing = the form had no such block */
  extras?: string;
}

/** What the decor is has no field of its own (owner 2026-12-16): found by the AI or kept on an older order, it is a line of the notes. */
export function withDecorNote(notes: string, label: string | undefined): string {
  const l = (label ?? '').replace(/\s+/g, ' ').trim();
  if (!l || /^(декор|decor|decoração)$/i.test(l) || notes.toLowerCase().includes(l.toLowerCase())) return notes;
  return [notes.trimEnd(), `Декор: ${l}`].filter(Boolean).join('\n');
}

export function valsFromInput(i: Partial<OrderInput> & { cakeName?: string }, clientName = ''): FormVals {
  return {
    cakeId: i.cakeId ? String(i.cakeId) : '', weight: i.weightG ? num(i.weightG / 1000, 3).replace(/,?0+$/, '') : '', qty: i.qty ? String(i.qty) : '',
    packaging: i.packagingCents ? num(i.packagingCents / 100) : '',
    decor: i.decorCents ? num(i.decorCents / 100) : '',
    dueDate: i.dueDate ?? '', dueTime: i.dueTime ?? '12:00', clientName, clientId: i.clientId ? String(i.clientId) : '', chatId: i.chatId ? String(i.chatId) : '',
    notes: withDecorNote(i.notes ?? '', i.decorLabel),
    extras: JSON.stringify((i.extras ?? []).map((x) => ({ product: String(x.productId), qty: num(x.qty, 3) }))),
    ...(i.unitPriceCents ? { unitPrice: num(i.unitPriceCents / 100), unitPriceFor: i.cakeId ? String(i.cakeId) : '' } : {}),
  };
}

export function valsFromOrder(db: DB, o: Order): FormVals {
  const client = o.client_id ? (db.prepare('SELECT name FROM clients WHERE id = ?').get(o.client_id) as { name: string } | undefined)?.name ?? '' : '';
  return valsFromInput({
    cakeId: o.cake_id ?? 0, weightG: o.weight_g, qty: o.qty, packagingLabel: o.packaging_label, packagingCents: o.packaging_cents, decorLabel: o.decor_label,
    decorCents: o.decor_cents, dueDate: o.due_date, dueTime: o.due_time, clientId: o.client_id, chatId: o.chat_id, recipient: o.recipient, notes: o.notes,
    extras: orderExtras(db, o.id).filter((x) => x.productId !== null).map((x) => ({ productId: x.productId!, qty: x.qty })),
  }, client);
}

/**
 * Form body → OrderInput. Unparseable numbers become NaN so the domain rejects them with a field message.
 * The form has no recipient field: it stays undefined, so an edit keeps the stored value.
 * Packaging is one price, passed through at cost (spec 2026-12-11-new-order-form §3).
 */
export function inputFromBody(b: Record<string, string>): OrderInput {
  const packCents = b.packaging?.trim() ? parseEur(b.packaging) ?? NaN : 0;
  const decor = b.decor?.trim() ? parseEur(b.decor) ?? NaN : 0;
  const weight = b.weight?.trim() ? parseKgToGrams(b.weight) ?? NaN : null;
  // an agreed price belongs to its cake: for another cake, or left empty, the catalogue price applies
  const own = !!b.unitPrice?.trim() && (!b.unitPriceFor || b.unitPriceFor === b.cakeId);
  return {
    ...(own ? { unitPriceCents: parseEur(b.unitPrice) ?? NaN } : {}),
    cakeId: Number(b.cakeId) || 0, weightG: weight, qty: b.qty?.trim() ? Number(b.qty) : null,
    packagingLabel: packCents ? PACKAGING_LABEL : '', packagingCents: packCents, packagingCostCents: Number.isNaN(packCents) ? null : packCents,
    decorLabel: '', decorCents: decor,
    dueDate: b.dueDate ?? '', dueTime: b.dueTime ?? '', clientId: b.clientId ? Number(b.clientId) : null, clientName: b.clientName ?? '',
    chatId: b.chatId ? Number(b.chatId) : null, notes: b.notes ?? '',
    // a row left quite empty is no row; one half filled is refused by the domain with a message
    ...(b.extras ? { extras: extraRows(b.extras).filter((r) => r.product || r.qty.trim()).map((r) => ({ productId: Number(r.product) || 0, qty: Math.round((parseQty(r.qty) ?? NaN) * 1000) / 1000 })) } : {}),
  };
}

export function valsFromBody(b: Record<string, string>): FormVals {
  const k = ['cakeId', 'weight', 'qty', 'packaging', 'decor', 'dueDate', 'dueTime', 'clientName', 'clientId', 'chatId', 'notes', 'unitPrice', 'unitPriceFor', 'extras'] as const;
  return Object.fromEntries(k.map((x) => [x, b[x] ?? ''])) as unknown as FormVals;
}

function cakePicker(cakes: Cake[], selected: string, errors: FieldErr[]): Raw {
  const err = errors.find((e) => e.field === 'cakeId');
  return html`<fieldset class="field" id="f-cakeId"><legend>Торт</legend>
<div class="scroll-x cakepick">${cakes.map((c) => html`<label class="cakeopt"><input type="radio" name="cakeId" value="${c.id}" ${String(c.id) === selected ? raw('checked') : ''} data-unit="${c.unit}">
${cakeThumb(c.photo_url, c.name, 'thumb')}<span class="nm">${c.name}</span><span class="pr num">${eur(c.price_cents)}${c.unit === 'kg' ? ' / кг' : ' / шт'}</span></label>`)}</div>
${err ? html`<span class="err" id="e-cakeId">${err.message}</span>` : ''}</fieldset>`;
}

export interface OrderFieldOpts {
  lockCake?: boolean;
  /** the chat has another price than the catalogue: its field and the sentence that says so */
  agreedPrice?: { hint: string; unit: 'kg' | 'piece'; /** not clear that it was agreed: «check the price» */ doubt?: boolean };
  /** shown under the time when the chat has none */
  timeHint?: string;
  /** an order inside a merged cake takes no products of its own */
  noExtras?: boolean;
}
export function orderFields(db: DB, v: FormVals, errors: FieldErr[], opts: OrderFieldOpts = {}): Raw {
  const s = getSettings(db);
  const cakes = listCakes(db);
  const cake = cakes.find((c) => String(c.id) === v.cakeId);
  const piece = cake?.unit === 'piece';
  const clients = db.prepare('SELECT id, name FROM clients ORDER BY name COLLATE NOCASE LIMIT 500').all() as { id: number; name: string }[];
  return html`${errorSummary(errors)}
${opts.lockCake ? html`<input type="hidden" name="cakeId" value="${v.cakeId}">` : cakePicker(cakes, v.cakeId, errors)}
${opts.agreedPrice ? html`${field({ name: 'unitPrice', label: `${opts.agreedPrice.doubt ? 'Перевірте ціну' : 'Домовлена ціна'} за 1 ${opts.agreedPrice.unit === 'kg' ? 'кг' : 'шт'}, €`, value: v.unitPrice ?? '', inputmode: 'decimal', errors, hint: opts.agreedPrice.hint, wrap: v.unitPriceFor ? `data-price-for="${Number(v.unitPriceFor) || 0}"${v.cakeId !== v.unitPriceFor ? ' hidden' : ''}` : '' })}<input type="hidden" name="unitPriceFor" value="${v.unitPriceFor ?? ''}">` : ''}
<div class="grid2">
${stepperField({ name: 'weight', label: 'Вага, кг', value: v.weight, inputmode: 'decimal', errors, hint: 'Від 0,2 кг. Напр. 1,5', step: 0.5, unit: 'кг', wrap: unitWrap('kg', piece) })}
${field({ name: 'qty', label: 'Кількість, шт', value: v.qty, inputmode: 'numeric', errors, wrap: unitWrap('piece', !piece) })}
${field({ name: 'dueDate', label: 'Дата видачі', type: 'date', value: v.dueDate, errors })}
${field({ name: 'dueTime', label: 'Час', type: 'time', value: v.dueTime, errors, hint: opts.timeHint })}
${field({ name: 'clientName', label: 'Клієнт', value: v.clientName, errors, attrs: 'list="clients-list"', autocomplete: 'off', cls: 'wide-m' })}
</div>
<datalist id="clients-list">${clients.map((c) => html`<option value="${c.name}"></option>`)}</datalist>
${v.clientId ? html`<input type="hidden" name="clientId" value="${v.clientId}">` : ''}${v.chatId ? html`<input type="hidden" name="chatId" value="${v.chatId}">` : ''}
<div class="grid2">
${field({ name: 'packaging', label: 'Упаковка, €', value: v.packaging, inputmode: 'decimal', errors, optional: true, hint: 'Ціна упаковки — і в ціну, і в собівартість' })}
${field({ name: 'decor', label: 'Декор, €', value: v.decor, inputmode: 'decimal', errors, optional: true, hint: s.decorMinCents > 0 ? `Від ${eur(s.decorMinCents)}` : undefined })}
</div>
${opts.noExtras ? '' : extrasField(db, v.extras, errors)}
<div class="field"><label for="f-notes">Нотатки <span class="opt">· необовʼязково</span></label><textarea id="f-notes" name="notes" rows="2" maxlength="2000" class="grow1">${v.notes}</textarea></div>`;
}

/** Price, cost and the shopping list for one order (spec: shown on confirm). */
/** `extraCostCents`: «Непередбачені витрати» of a closed order (or its part of a merged cake's): a cost line; the price stays. */
export function quotePanel(db: DB, q0: Quote, opts: { unitLabel?: string; extraCostCents?: number; extraLabel?: string } = {}): Raw {
  const s = getSettings(db);
  const extra = opts.extraCostCents ?? 0;
  const q = withExtra(q0, extra);
  return html`<div class="card pad stack quote">
<h2 class="serif">Ціна для клієнта</h2>
<div class="lines">
${moneyLine(opts.unitLabel ?? 'Торт', q.baseCents)}
${q.decorCents ? moneyLine('Декор', q.decorCents) : ''}
${q.packagingCents ? moneyLine('Упаковка', q.packagingCents) : ''}
${moneyLine('Разом', q.priceCents, { total: true })}
${moneyLine('Передоплата', q.prepayCents, { sub: `${q.prepayPct ?? s.prepayPct}%` })}
</div>
<h2 class="serif">Собівартість</h2>
<div class="lines">
${moneyLine('Продукти', q.ingredientsCents)}
${q.packagingCostCents ? moneyLine('Упаковка', q.packagingCostCents) : ''}
${q.decorCostCents ? moneyLine('Декор', q.decorCostCents) : ''}
${extra > 0 ? moneyLine(opts.extraLabel ?? 'Непередбачені витрати', extra) : ''}
${moneyLine('Собівартість', q.costCents, { total: true })}
${moneyLine('Прибуток', q.profitCents, { sub: `${Math.round(q.marginPct)}%` })}
</div>
${q.costIncomplete ? html`<p class="small" role="status">${chip('Неповна собівартість', 'warn')} Немає ціни: ${q.missing.join(', ')}. <a href="/prices">Додати ціни</a></p>` : ''}
${q.ingredients.length ? html`<details open><summary><strong>Що купити</strong> · ${q.ingredients.length} позицій</summary>${ingredientList(db, q)}</details>` : html`<p class="small muted">Рецепта ще немає — собівартість лише з упаковки й декору. <a href="/recipes">Додати рецепт</a></p>`}
</div>`;
}

function ingredientList(db: DB, q: Quote): Raw {
  return html`<ul class="shop amounts">${q.ingredients.map((i) => {
    const p = i.productId ? getProduct(db, i.productId) : undefined;
    const pt = i.productId ? ptNameFor(db, i.productId, p?.store) : null;
    return html`<li class="row">${i.photo ? html`<img class="thumb sm" src="${smallSrc(i.photo)}" alt="" loading="lazy" width="40" height="40">` : html`<span class="thumb sm ini" aria-hidden="true">${i.name.slice(0, 2).toUpperCase()}</span>`}
<span class="grow"><strong>${i.name}</strong>${pt ? html` <span class="small muted pt" lang="pt">${pt}</span>` : ''}<span class="sub">${fmtNeed(i.need, i.baseUnit)}${i.store ? ` · ${i.store}` : ''}</span>${i.extra ? html`<span class="sub">не за рецептом</span>` : ''}</span>
<span class="num">${i.costCents === null ? '—' : eur(i.costCents)}</span></li>`;
  })}</ul>`;
}

/** Under 10 g or ml one decimal stays: 0,5 г of gelatine is not 1 г. */
const small = (n: number) => (n < 10 ? num(n, n < 0.1 ? 2 : 1) : String(Math.round(n)));
export function fmtNeed(n: number, unit: string): string {
  if (unit === 'g') return n >= 1000 ? `${num(n / 1000)} кг` : `${small(n)} г`;
  if (unit === 'ml') return n >= 1000 ? `${num(n / 1000)} л` : `${small(n)} мл`;
  return `${num(n, n % 1 ? 1 : 0)} шт`;
}

export function orderAmount(o: Order): string {
  return o.unit === 'kg' ? kg(o.real_weight_g ?? o.weight_g ?? 0) : `${o.qty} шт`;
}

/** «+ Вишня заморожена»: what this order has outside the recipe, wherever the order is named. */
export function extrasNote(db: DB, o: Order): Raw | '' {
  const x = orderExtras(db, o.id);
  return x.length ? html` <span class="plus-extra">+ ${x.map((i) => i.name).join(', ')}</span>` : '';
}

/** `mergeWith`: another open order of the same cake and date — marks this small order «можна обʼєднати» (no AI needed). */
export function orderRow(db: DB, o: Order, opts: { showDate?: boolean; mergeWith?: number } = {}): Raw {
  const client = o.client_id ? (db.prepare('SELECT name FROM clients WHERE id = ?').get(o.client_id) as { name: string } | undefined)?.name : null;
  const bits = [orderAmount(o), client ?? noClientLabel(o)].filter(Boolean).join(' · ');
  return html`<a class="ocard row${o.status === 'issued' || o.status === 'closed' ? ' gone' : ''}" href="/orders/${o.id}">${cakeThumb(o.cake_photo, o.cake_name)}
<span class="grow"><strong>${o.cake_name}</strong>${extrasNote(db, o)}${o.sale_kind !== 'whole' ? html` ${chip('спільний торт')}` : ''}
<span class="sub">${opts.showDate ? `${ukDayShort(o.due_date)}, ` : ''}${o.due_time} · ${bits}</span>
<span class="hstack">${statusChip(o.status)}${o.channel ? channelTag(o.channel) : ''}${o.message_flag ? chip('Нове в чаті', 'warn') : ''}${opts.mergeWith ? html`<span class="chip ok" data-merge-with="${opts.mergeWith}">можна обʼєднати</span>` : ''}</span></span>${raw('<svg class="chev" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m9 6 6 6-6 6"/></svg>')}</a>`;
}

/** «Інгредієнти на <вага>»: the recipe scaled to this cake, read-only (owner, 2026-12-12). Shared by the order and the
 *  merged-cake pages; an order of a merged cake shows the whole bake with «спільний торт: N кг» and a link. */
export function ingredientsBlock(v: Ingredients, o: { fromOrder?: boolean } = {}): Raw {
  const amount = v.unit === 'kg' ? kg(v.weightG ?? 0) : `${v.qty ?? 0} шт`;
  const note = v.bake && o.fromOrder ? html`<p class="small muted ingnote">Спільний торт: <a href="/bakes/${v.bake.id}">${kg(v.bake.weightG ?? 0)}</a> — кількості на весь торт.</p>` : '';
  const none = html`<p class="small muted">Рецепта ще немає.${v.cakeId ? html` <a href="/recipes/${v.cakeId}/edit">Додати рецепт</a>` : ''}</p>`;
  const body = v.lines.length
    ? html`${note}${v.lines.every((l) => l.extra) ? none : ''}<ul class="ings-ro">${v.lines.map((l) => html`<li class="row">${productThumb(l.photo, l.name)}<span class="grow"><strong>${l.name}</strong>${l.extra ? html`<span class="sub extra-note">не за рецептом, лише для цього замовлення</span>` : ''}${l.amount.exact ? html`<span class="sub">точно ${l.amount.exact}</span>` : ''}</span><span class="amt num">${l.amount.text}</span></li>`)}</ul>`
    : html`${note}${none}`;
  return html`<div class="ingblock" id="ingredients">${section(`Інгредієнти на ${amount}`, html`<div class="card pad">${body}</div>`)}</div>${videoBlock(v.videos, v.cakeName)}`;
}
