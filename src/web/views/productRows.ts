// The product picker and the «Новий продукт» panel, shared by the recipe form and the order form (app.js turns the select into a combobox).
import type { DB } from '../../db/index.ts';
import { html, raw, type Raw } from '../../lib/html.ts';
import { field, button, chipRadios, icon, type FieldErr } from '../ui.ts';
import { listProducts, type Product } from '../../domain/catalog.ts';
import { localPhoto } from '../../domain/productPhotos.ts';
import { ptNameFor } from '../../domain/receipts.ts';
import { MAX_EXTRAS } from '../../domain/orders.ts';

export const UNIT_LABEL = { g: 'г', ml: 'мл', pcs: 'шт' } as const;
/** The unit a recipe row offers first (owner 2026-12-13: grams by default, not pieces): a product whose «шт» was only
 *  guessed (a receipt line with no unit) is offered in grams; piece goods and any unit the owner chose keep theirs. */
export function defaultUnit(p: Product): 'g' | 'ml' | 'pcs' { return p.base_unit === 'pcs' && p.unit_guessed ? 'g' : p.base_unit; }
/** All products as picker options: name, unit, Portuguese receipt name and the local photo ride on data-attributes (app.js builds the combobox from them). */
export const pickerOptions = (db: DB) => listProducts(db).map((p) => ({ id: String(p.id), name: p.name, unit: p.base_unit, unitDefault: defaultUnit(p), pt: ptNameFor(db, p.id) ?? '', photo: localPhoto(p.photo_url) ?? '' }));
export type PickerOption = ReturnType<typeof pickerOptions>[number];

export const productSelect = (o: { id: string; name: string; opts: PickerOption[]; selected: string; focus?: boolean }): Raw =>
  html`<select id="${o.id}" name="${o.name}" data-picker ${o.focus ? raw('autofocus') : ''}><option value="">— оберіть продукт —</option>${o.opts.map((x) => html`<option value="${x.id}" data-name="${x.name}" data-unit="${x.unit}" data-unit-default="${x.unitDefault}" data-pt="${x.pt}" data-photo="${x.photo}" ${x.id === o.selected ? raw('selected') : ''}>${x.name} (${UNIT_LABEL[x.unit]})${x.pt ? ` · ${x.pt}` : ''}</option>`)}</select>`;

/** `jsOnly`: hidden until app.js opens it from the picker's «Новий продукт», and its button never submits the form around it. */
export const newProductPanel = (b: Record<string, string>, errors: FieldErr[], o: { open?: boolean; jsOnly?: boolean } = {}): Raw =>
  html`<details class="newprod" id="f-new" ${o.open ? raw('open') : ''}${o.jsOnly ? raw(' hidden') : ''}><summary>Немає в списку? Новий продукт</summary>
<div class="stack" data-newprod><div role="alert" class="err" data-newprod-err hidden></div>
${field({ name: 'new_name', label: 'Назва нового продукту', value: b.new_name ?? '', errors, multiline: true, attrs: 'maxlength="400"' })}
${chipRadios({ name: 'new_unit', legend: 'Одиниця', options: [['g', 'грами'], ['ml', 'мілілітри'], ['pcs', 'штуки']], selected: ['g', 'ml', 'pcs'].includes(b.new_unit) ? b.new_unit : 'g', id: 'f-new_unit' })}
<div class="grid2">${field({ name: 'new_pack', label: 'Упаковка', value: b.new_pack ?? '', inputmode: 'decimal', errors, optional: true, hint: 'г, мл або шт в одній упаковці' })}${field({ name: 'new_price', label: 'Ціна упаковки, €', value: b.new_price ?? '', inputmode: 'decimal', errors, optional: true })}</div>
<p class="small muted">Магазин — Lidl. Фото з lidl.pt знайдеться саме за кілька хвилин.</p>
${button('Створити продукт', { ...(o.jsOnly ? { type: 'button' as const } : { name: 'op', value: 'newproduct' }), sm: true, attrs: 'data-new-product formnovalidate' })}</div></details>`;

// ---------- «Продукти не за рецептом» of an order (owner 2026-12-17: «Красный бархат, но с вишней… исключительно к этому заказу»)
export interface ExtraRow { product: string; qty: string }
/** The rows travel as one string beside the other form values. */
export function extraRows(s: string | undefined): ExtraRow[] {
  try { const v = JSON.parse(s || '[]'); return Array.isArray(v) ? v.slice(0, 200).map((x) => ({ product: String(x?.product ?? ''), qty: String(x?.qty ?? '').slice(0, 30) })) : []; } catch { return []; }
}
const extraRow = (r: ExtraRow, i: number | string, opts: PickerOption[]) => {
  const n = typeof i === 'number' ? String(i + 1) : '__N__'; const chosen = opts.find((x) => x.id === r.product);
  return html`<li class="ing" data-ing><div class="ing-p"><label class="sr-only" for="xp-${i}" data-n="Продукт">Продукт ${n}</label>${productSelect({ id: `xp-${i}`, name: 'x_product', opts, selected: r.product })}</div>
<div class="ing-q"><label class="sr-only" for="xq-${i}" data-n="Кількість на все замовлення">Кількість на все замовлення ${n}</label><input id="xq-${i}" name="x_qty" data-qty inputmode="decimal" value="${r.qty}" placeholder="к-сть" autocomplete="off"><span class="ing-unit" data-unit-out>${chosen ? UNIT_LABEL[chosen.unit] : ''}</span>
<button type="button" class="iconbtn ghost" aria-label="Прибрати рядок ${n}" data-remove-row>${icon('x', 18)}</button></div></li>`;
};
export function extrasField(db: DB, value: string | undefined, errors: FieldErr[]): Raw {
  const opts = pickerOptions(db); const err = errors.find((e) => e.field === 'extras');
  const blank = { product: '', qty: '' };
  return html`<fieldset class="field extras" id="f-extras" ${err ? raw('aria-describedby="e-extras"') : ''}><legend>Продукти не за рецептом <span class="opt">· необовʼязково</span></legend><input type="hidden" name="x_form" value="1">
<p class="small muted" style="margin:0">Лише для цього замовлення. Кількість — на все замовлення, а не на 1 кг. Ціна замовлення не зміниться.</p>
${err ? html`<span class="err" id="e-extras">${err.message}</span>` : ''}
<ol class="ings" data-ings data-empty-ok data-max="${MAX_EXTRAS}">${extraRows(value).map((r, i) => extraRow(r, i, opts))}<noscript>${extraRow(blank, 'n', opts)}</noscript></ol>
<template id="ing-tpl">${extraRow(blank, '__I__', opts)}</template>
<div class="hstack" data-js-only hidden>${button(html`${icon('plus', 18)} Додати продукт`, { type: 'button', sm: true, attrs: 'data-add-row' })}</div>
${newProductPanel({}, [], { jsOnly: true })}<p class="sr-only" role="status" aria-live="polite" data-live></p></fieldset>`;
}
