// Order form, quote panel and order rows (canvas: NewOrder, EditOrder, Order, Orders).
import type { DB } from '../../db/index.ts';
import { html, raw, type Raw } from '../../lib/html.ts';
import { field, stepperField, errorSummary, moneyLine, cakeThumb, statusChip, channelTag, button, chip, type FieldErr } from '../ui.ts';
import { listCakes, getProduct, type Cake } from '../../domain/catalog.ts';
import { getSettings } from '../../domain/settings.ts';
import type { Quote } from '../../domain/pricing.ts';
import type { Order, OrderInput } from '../../domain/orders.ts';
import { ptNameFor } from '../../domain/receipts.ts';
import { eur, kg, num, parseEur, parseKgToGrams } from '../../lib/money.ts';
import { ukDayShort } from '../../lib/time.ts';

export interface FormVals {
  cakeId: string; weight: string; qty: string; pack: string; packCustom: string; decorLabel: string; decor: string; oven: string;
  dueDate: string; dueTime: string; clientName: string; clientId: string; chatId: string; recipient: string; notes: string;
}

export function valsFromInput(i: Partial<OrderInput> & { cakeName?: string }, clientName = ''): FormVals {
  return {
    cakeId: i.cakeId ? String(i.cakeId) : '', weight: i.weightG ? num(i.weightG / 1000, 3).replace(/,?0+$/, '') : '', qty: i.qty ? String(i.qty) : '',
    pack: i.packagingLabel ? i.packagingLabel : '', packCustom: i.packagingCents ? num(i.packagingCents / 100) : '',
    decorLabel: i.decorLabel ?? '', decor: i.decorCents ? num(i.decorCents / 100) : '', oven: i.ovenMinutes ? String(i.ovenMinutes) : '',
    dueDate: i.dueDate ?? '', dueTime: i.dueTime ?? '12:00', clientName, clientId: i.clientId ? String(i.clientId) : '', chatId: i.chatId ? String(i.chatId) : '',
    recipient: i.recipient ?? '', notes: i.notes ?? '',
  };
}

export function valsFromOrder(db: DB, o: Order): FormVals {
  const client = o.client_id ? (db.prepare('SELECT name FROM clients WHERE id = ?').get(o.client_id) as { name: string } | undefined)?.name ?? '' : '';
  return valsFromInput({
    cakeId: o.cake_id ?? 0, weightG: o.weight_g, qty: o.qty, packagingLabel: o.packaging_label, packagingCents: o.packaging_cents, decorLabel: o.decor_label,
    decorCents: o.decor_cents, ovenMinutes: o.oven_minutes, dueDate: o.due_date, dueTime: o.due_time, clientId: o.client_id, chatId: o.chat_id, recipient: o.recipient, notes: o.notes,
  }, client);
}

/** Form body → OrderInput. Unparseable numbers become NaN so the domain rejects them with a field message. */
export function inputFromBody(db: DB, b: Record<string, string>): OrderInput {
  const s = getSettings(db);
  const preset = s.packaging.find((p) => p.label === b.pack);
  const custom = b.pack === '__custom';
  const packCents = preset ? preset.priceCents : custom ? parseEur(b.packCustom) ?? NaN : 0;
  const decor = b.decor?.trim() ? parseEur(b.decor) ?? NaN : 0;
  const weight = b.weight?.trim() ? parseKgToGrams(b.weight) ?? NaN : null;
  return {
    cakeId: Number(b.cakeId) || 0, weightG: weight, qty: b.qty?.trim() ? Number(b.qty) : null,
    packagingLabel: preset ? preset.label : custom ? (b.packCustomLabel?.trim() || 'Своя упаковка') : '', packagingCents: packCents, packagingCostCents: preset ? preset.costCents : null,
    decorLabel: b.decorLabel ?? '', decorCents: decor, ovenMinutes: b.oven?.trim() ? Number(b.oven.replace(',', '.')) : null,
    dueDate: b.dueDate ?? '', dueTime: b.dueTime ?? '', clientId: b.clientId ? Number(b.clientId) : null, clientName: b.clientName ?? '',
    chatId: b.chatId ? Number(b.chatId) : null, recipient: b.recipient ?? '', notes: b.notes ?? '',
  };
}

export function valsFromBody(b: Record<string, string>): FormVals {
  const k = ['cakeId', 'weight', 'qty', 'pack', 'packCustom', 'decorLabel', 'decor', 'oven', 'dueDate', 'dueTime', 'clientName', 'clientId', 'chatId', 'recipient', 'notes'] as const;
  return Object.fromEntries(k.map((x) => [x, b[x] ?? ''])) as unknown as FormVals;
}

function cakePicker(cakes: Cake[], selected: string, errors: FieldErr[]): Raw {
  const err = errors.find((e) => e.field === 'cakeId');
  return html`<fieldset class="field" id="f-cakeId"><legend>Торт</legend>
<div class="scroll-x cakepick">${cakes.map((c) => html`<label class="cakeopt"><input type="radio" name="cakeId" value="${c.id}" ${String(c.id) === selected ? raw('checked') : ''} data-unit="${c.unit}">
${cakeThumb(c.photo_url, c.name, 'thumb')}<span class="nm">${c.name}</span><span class="pr num">${eur(c.price_cents)}${c.unit === 'kg' ? ' / кг' : ' / шт'}</span></label>`)}</div>
${err ? html`<span class="err" id="e-cakeId">${err.message}</span>` : ''}</fieldset>`;
}

export function orderFields(db: DB, v: FormVals, errors: FieldErr[], opts: { lockCake?: boolean } = {}): Raw {
  const s = getSettings(db);
  const cakes = listCakes(db);
  const cake = cakes.find((c) => String(c.id) === v.cakeId);
  const isCustom = v.pack && v.pack !== '__none' && !s.packaging.some((p) => p.label === v.pack);
  const packVal = !v.pack ? '__none' : isCustom ? '__custom' : v.pack;
  const clients = db.prepare('SELECT id, name FROM clients ORDER BY name COLLATE NOCASE LIMIT 500').all() as { id: number; name: string }[];
  return html`${errorSummary(errors)}
${opts.lockCake ? html`<input type="hidden" name="cakeId" value="${v.cakeId}">` : cakePicker(cakes, v.cakeId, errors)}
<div class="grid2">
${!cake || cake.unit === 'kg' ? stepperField({ name: 'weight', label: 'Вага, кг', value: v.weight, inputmode: 'decimal', errors, hint: 'Напр. 1,5', step: 0.5, unit: 'кг' }) : field({ name: 'qty', label: 'Кількість, шт', value: v.qty, inputmode: 'numeric', errors })}
${field({ name: 'dueDate', label: 'Дата видачі', type: 'date', value: v.dueDate, errors })}
${field({ name: 'dueTime', label: 'Час', type: 'time', value: v.dueTime, errors })}
${field({ name: 'clientName', label: 'Клієнт', value: v.clientName, errors, attrs: 'list="clients-list"', autocomplete: 'off' })}
</div>
<datalist id="clients-list">${clients.map((c) => html`<option value="${c.name}"></option>`)}</datalist>
${v.clientId ? html`<input type="hidden" name="clientId" value="${v.clientId}">` : ''}${v.chatId ? html`<input type="hidden" name="chatId" value="${v.chatId}">` : ''}
<fieldset class="field" id="f-packaging"><legend>Упаковка <span class="opt">· необовʼязково</span></legend>
<div class="seg grid" role="radiogroup">
<label><input type="radio" name="pack" value="__none" ${packVal === '__none' ? raw('checked') : ''}><span>Без</span></label>
${s.packaging.map((p) => html`<label><input type="radio" name="pack" value="${p.label}" ${packVal === p.label ? raw('checked') : ''}><span>${p.label} · ${eur(p.priceCents)}</span></label>`)}
<label><input type="radio" name="pack" value="__custom" ${packVal === '__custom' ? raw('checked') : ''}><span>Своя</span></label></div>
${field({ name: 'packCustom', label: 'Своя упаковка, €', value: isCustom ? v.packCustom : '', inputmode: 'decimal', errors, optional: true })}</fieldset>
<div class="grid2">
${field({ name: 'decorLabel', label: 'Декор', value: v.decorLabel, errors, optional: true, hint: 'Напр. квіти, напис' })}
${field({ name: 'decor', label: 'Декор, €', value: v.decor, inputmode: 'decimal', errors, optional: true, hint: `Від ${eur(s.decorMinCents)}` })}
${field({ name: 'oven', label: 'Духовка, хв', value: v.oven, inputmode: 'numeric', errors, optional: true, hint: 'Порожньо — з рецепта' })}
${field({ name: 'recipient', label: 'Хто забере', value: v.recipient, errors, optional: true })}
</div>
<div class="field"><label for="f-notes">Нотатки <span class="opt">· необовʼязково</span></label><textarea id="f-notes" name="notes" rows="2" maxlength="2000">${v.notes}</textarea></div>`;
}

/** Price, cost and the shopping list for one order (spec: shown on confirm). */
export function quotePanel(db: DB, q: Quote, opts: { unitLabel?: string } = {}): Raw {
  const s = getSettings(db);
  return html`<div class="card pad stack quote" aria-live="polite">
<h2 class="serif">Ціна для клієнта</h2>
<div class="lines">
${moneyLine(opts.unitLabel ?? 'Торт', q.baseCents)}
${q.decorCents ? moneyLine('Декор', q.decorCents) : ''}
${q.packagingCents ? moneyLine('Упаковка', q.packagingCents) : ''}
${q.ovenClientCents ? moneyLine('Духовка', q.ovenClientCents, { sub: q.ovenMinutes ? `${Math.round(q.ovenMinutes)} хв` : '' }) : ''}
${moneyLine('Разом', q.priceCents, { total: true })}
${moneyLine('Передоплата', q.prepayCents, { sub: `${s.prepayPct}%` })}
</div>
<h2 class="serif">Собівартість</h2>
<div class="lines">
${moneyLine('Продукти', q.ingredientsCents)}
${q.packagingCostCents ? moneyLine('Упаковка', q.packagingCostCents) : ''}
${q.decorCostCents ? moneyLine('Декор', q.decorCostCents) : ''}
${moneyLine('Електрика духовки', q.ovenCostCents, { sub: `${num(q.ovenKwh)} кВт·год` })}
${moneyLine('Собівартість', q.costCents, { total: true })}
${moneyLine('Прибуток', q.profitCents, { sub: `${Math.round(q.marginPct)}%` })}
</div>
${q.costIncomplete ? html`<p class="small" role="status">${chip('Неповна собівартість', 'warn')} Немає ціни: ${q.missing.join(', ')}. <a href="/prices">Додати ціни</a></p>` : ''}
${q.ingredients.length ? html`<details open><summary><strong>Що купити</strong> · ${q.ingredients.length} позицій</summary>${ingredientList(db, q)}</details>` : html`<p class="small muted">Рецепта ще немає — собівартість лише з упаковки й духовки. <a href="/recipes">Додати рецепт</a></p>`}
</div>`;
}

function ingredientList(db: DB, q: Quote): Raw {
  return html`<ul class="shop">${q.ingredients.map((i) => {
    const p = i.productId ? getProduct(db, i.productId) : undefined;
    const pt = i.productId ? ptNameFor(db, i.productId, p?.store) : null;
    return html`<li class="row">${i.photo ? html`<img class="thumb sm" src="${i.photo}" alt="" loading="lazy" width="40" height="40">` : html`<span class="thumb sm ini" aria-hidden="true">${i.name.slice(0, 2).toUpperCase()}</span>`}
<span class="grow"><strong>${i.name}</strong>${pt ? html` <span class="small muted pt" lang="pt">${pt}</span>` : ''}<span class="sub">${fmtNeed(i.need, i.baseUnit)} · ${i.store}</span></span>
<span class="num">${i.costCents === null ? '—' : eur(i.costCents)}</span></li>`;
  })}</ul>`;
}

export function fmtNeed(n: number, unit: string): string {
  if (unit === 'g') return n >= 1000 ? `${num(n / 1000)} кг` : `${Math.round(n)} г`;
  if (unit === 'ml') return n >= 1000 ? `${num(n / 1000)} л` : `${Math.round(n)} мл`;
  return `${num(n, n % 1 ? 1 : 0)} шт`;
}

export function orderAmount(o: Order): string {
  if (o.sale_kind === 'slices') return `${o.slices} шм.`;
  return o.unit === 'kg' ? kg(o.real_weight_g ?? o.weight_g ?? 0) : `${o.qty} шт`;
}

export function orderRow(db: DB, o: Order, opts: { showDate?: boolean } = {}): Raw {
  const client = o.client_id ? (db.prepare('SELECT name FROM clients WHERE id = ?').get(o.client_id) as { name: string } | undefined)?.name : null;
  const bits = [orderAmount(o), client ?? 'без клієнта'].filter(Boolean).join(' · ');
  return html`<a class="ocard row" href="/orders/${o.id}">${cakeThumb(o.cake_photo, o.cake_name)}
<span class="grow"><strong>${o.cake_name}</strong>${o.sale_kind !== 'whole' ? html` ${chip(o.sale_kind === 'slices' ? 'шматочки' : 'спільний торт')}` : ''}
<span class="sub">${opts.showDate ? `${ukDayShort(o.due_date)}, ` : ''}${o.due_time} · ${bits}</span>
<span class="hstack">${statusChip(o.status)}${o.channel ? channelTag(o.channel) : ''}${o.message_flag ? chip('Нове в чаті', 'warn') : ''}</span></span>${raw('<svg class="chev" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m9 6 6 6-6 6"/></svg>')}</a>`;
}
