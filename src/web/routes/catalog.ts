// Recipes and cakes, product prices (PT receipt names, history), receipts (any shop, online orders), shopping list.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { type Ctx, body, bodyAll, q, idParam, sendHtml, see, seeBack, wantsJson, type Req, type Rep } from '../app.ts';
import { html, raw, type Raw } from '../../lib/html.ts';
import { shell, fieldErrors } from '../views/common.ts';
import { fileDrop, photoShot, topbar, section, videoBlock, button, postButton, field, errorSummary, banner, chip, chipRadios, icon, empty, moneyLine, cakeThumb, productThumb, type FieldErr } from '../ui.ts';
import { listCakes, getCake, saveCake, setCakeArchived, saveRecipe, getRecipeRow, missingRecipes, listProducts, getProduct, createProduct, updateProduct, DomainError, cakePhoto, cakesByProduct, type Product, type ProductCake } from '../../domain/catalog.ts';
import { storeFor, withStore } from '../../domain/stores.ts';
import { parseVideos, loadVideos, linkText, MAX_VIDEOS, TOO_MANY_VIDEOS } from '../../domain/videos.ts';
import { lidlSearchByName, ukNameFor } from '../../domain/lidlSearch.ts';
import { isLidlPlusHost, sniffImage, type LidlCandidate } from '../../integrations/lidlSite.ts';
import { localPhoto, plusSearcher, plusPricer, adoptPlusCandidate, findPhoto, chooseCandidate, setNoPhoto, saveOwnPhoto, storeOwnPhoto, preparePhoto, deleteProductWithPhoto, candidatesOf, MAX_OWN_BYTES, type PreparedPhoto } from '../../domain/productPhotos.ts';
import { UNREAD, readingFrom, fillForm, formValues, storedValues, knownProducts, keepShot, loadShot, typedIn, noteRead, netOf, shotBytes, dropShot, shotProduct, markShotSaved, waitingDir, SHOT, WAITING, FORM_FIELDS, type Reading, type Filled, type FormValues, type Shot } from '../../domain/photoProduct.ts';
import { searchPhotos, searching, foundFor, cardAt, takePicture, takenPicture, unusable, dropKept, productHolder, shotQuery, productQuery, hold, type PhotoSearchDeps } from '../../domain/photoSearch.ts';
import { findLidlCards, lidlAsks, takeCard, keepCard, settlePrice, putBack, sheEmptied, sameAsCard, withoutNet, type Taken, type Source } from '../../domain/lidlCards.ts';
import { photoFindBody, photoPair, lidlCards, foundSays, SAYS, BACK, FORM } from '../views/photoFind.ts';
import { pickerOptions, productSelect, newProductPanel, defaultUnit, UNIT_LABEL, type PickerOption } from '../views/productRows.ts';
import { storePicker } from '../views/storePicker.ts';
import { SerpApiImages } from '../../integrations/imageSearch.ts';
import { packFromText } from '../../integrations/lidlShopping.ts';
import { secretGet } from '../../domain/kv.ts';
import { loadRecipe, quote } from '../../domain/pricing.ts';
import { getSettings } from '../../domain/settings.ts';
import {
  draftFromUpload, getReceipt, editDraft, applyReceipt, priceHistory, isStale, storeGroup, ptNames, ptNameFor, MAIN_STORES, OTHER_STORES,
} from '../../domain/receipts.ts';
import { periodRange, shoppingList, setMark, setHome, ALL_TO, ALL_HOME, PERIODS, type ShopList } from '../../domain/shopping.ts';
import { listFree, addFree, editFree, setFreeBought, deleteFree, FREE_TEXT_MAX, FREE_AMOUNT_MAX } from '../../domain/shoppingFree.ts';
import { sendToLidl, lidlItemsFor, hasLidlItems, lastSend, sendMessage } from '../../domain/lidlSend.ts';
import { sniff, IMAGE_OR_PDF, MIME, AUDIO } from '../security.ts';
import { productPhoto, safeGet, MAX_WEB_IMAGE_BYTES } from '../../integrations/webShop.ts';
import { fmtNeed } from '../views/orders.ts';
import { eur, parseEur, parseQty, num } from '../../lib/money.ts';
import { localDate, ukDayShort, isValidDate } from '../../lib/time.ts';
import { log, errCode } from '../../lib/log.ts';
import { heicToJpeg } from '../../lib/heic.ts';
import { readUpload } from '../upload.ts';

const RECEIPT_MAX_BYTES = 31 * 1024 * 1024;
/** Ingredient rows per recipe: a protective cap (builder's call), far above any real recipe. */
export const MAX_ROWS = 200;
interface IngRow { product: string; qty: string; raw: string; unit?: string; orig?: string }
const EMPTY_ROW: IngRow = { product: '', qty: '', raw: '', unit: '', orig: '' };
const isEmptyRow = (r: IngRow) => !r.product && !r.raw;
/** Names come from auto-growing textareas: any line break or run of spaces becomes one space. */
export const oneLine = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
const hasControl = (s: string) => /[\u0000-\u001f\u007f]/.test(s);
/** A product name is up to 200 characters (review F1); a stored longer name may be kept unchanged. */
export const PRODUCT_NAME_MAX = 200;
/** Characters as people count them: code points, so an emoji is one, not two UTF-16 units (review of run 20261212-220946, low 2). */
export const charCount = (t: string) => [...t].length;
/** The HTML maxlength counts UTF-16 units: twice the cap lets 200 emoji in; the server checks the real count. */
const HTML_MAX = PRODUCT_NAME_MAX * 2;
/** A package price is up to 10 000 € (review F2); a stored higher price may be kept unchanged. */
export const PRODUCT_PRICE_MAX_CENTS = 1_000_000;

/** One validation for every product write (product page, recipe picker, no-JS panel). `prefix` names the form fields (`new_name` …); `current` is the stored product on an edit. */
export function productInput(b: Record<string, string>, o: { prefix?: string; create?: boolean; defaultPack?: boolean; defaultStore: string; current?: { name: string; price_cents: number | null } }) {
  const k = (n: string) => (o.prefix ?? '') + n;
  let unit: 'g' | 'ml' | 'pcs' | undefined;
  if (o.create) {
    const u = b[k('unit')] ?? '';
    if (u !== 'g' && u !== 'ml' && u !== 'pcs') throw new DomainError('unit', 'Оберіть одиницю: грами, мілілітри або штуки', 400, k('unit'));
    unit = u;
  } else if (o.current) {
    // an existing product may change its unit (a receipt line with no pack size arrives as «штуки»)
    const u = b[k('unit')];
    if (u !== undefined && u !== '') {
      if (u !== 'g' && u !== 'ml' && u !== 'pcs') throw new DomainError('unit', 'Оберіть одиницю: грами, мілілітри або штуки', 400, k('unit'));
      unit = u;
    }
  }
  const priceTxt = (b[k('price')] ?? '').trim();
  const packTxt = (b[k('pack')] ?? '').replace(/[\s\u00a0\u202f]/g, '').replace(',', '.');
  let pack: number;
  if (!packTxt && o.defaultPack && !priceTxt) pack = unit === 'pcs' ? 10 : 1000;
  else {
    pack = /^\d+(\.\d+)?$/.test(packTxt) ? Number(packTxt) : NaN;
    if (!(pack > 0 && pack <= 100000)) throw new DomainError('pack', !packTxt && priceTxt ? 'Вкажіть розмір упаковки — без нього ціна не рахується' : 'Вкажіть розмір упаковки (більше 0, до 100 000)', 400, k('pack'));
  }
  const price = priceTxt ? parseEur(priceTxt) : null;
  if (priceTxt && (price === null || price < 0)) throw new DomainError('price', 'Перевірте ціну', 400, k('price'));
  if (price !== null && price > PRODUCT_PRICE_MAX_CENTS && price !== o.current?.price_cents) throw new DomainError('price', 'Ціна упаковки — до 10 000 €', 400, k('price'));
  const name = oneLine(b[k('name')]);
  if (!name) throw new DomainError('name', 'Вкажіть назву', 400, k('name'));
  if (charCount(name) > PRODUCT_NAME_MAX && !(o.current && name === oneLine(o.current.name))) throw new DomainError('name', `Назва до ${PRODUCT_NAME_MAX} символів`, 400, k('name'));
  if (hasControl(name)) throw new DomainError('name', 'Назва без службових символів', 400, k('name'));
  const store = (b[k('store')] ?? '').trim().slice(0, 40);
  if (!store && b.store_other === '1') throw new DomainError('store', 'Впишіть назву магазину', 400, k('store'));
  return { name, unit, pack, price, store: store || o.defaultStore };
}

export function registerCatalog(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  /** A posted product form; the shop is the picked or the typed one. */
  const posted = (req: Req) => withStore(body(req));
  const today = () => localDate(ctx.now());

  // ---------- Recipes
  app.get('/recipes', async (req, reply) => {
    const qs = q(req); const arch = qs.archived === '1';
    const cakes = listCakes(db, { includeArchived: true }).filter((c) => !!c.archived === arch);
    const s = getSettings(db);
    const missing = new Set(missingRecipes(db).map((m) => m.id));
    const body = html`${topbar('Рецепти', { back: '/more' })}
<div class="seg"><a href="/recipes" class="${arch ? '' : 'on'}">Активні</a><a href="/recipes?archived=1" class="${arch ? 'on' : ''}">Архів</a></div>
${cakes.length ? html`<div class="grid-cards">${cakes.map((c) => {
      const r = loadRecipe(db, c.id);
      const cost = r ? quote({ unit: c.unit, weightG: 1000, qty: 1, unitPriceCents: c.price_cents, packagingCents: 0, packagingCostCents: 0, decorCents: 0, decorCostCents: 0, recipe: r, settings: s }) : null;
      return html`<a class="card" href="/recipes/${c.id}">${cakeThumb(c.photo_url, c.name, 'cover')}<div class="pad stack"><strong class="serif">${c.name}</strong>
<span class="small muted">${eur(c.price_cents)} ${c.unit === 'kg' ? '/кг' : '/шт'}${cost ? ` · собівартість ${eur(cost.costCents)}` : ''}</span>
${missing.has(c.id) ? chip('Немає рецепта', 'warn') : cost?.costIncomplete ? chip('Неповні ціни', 'warn') : ''}</div></a>`;
    })}</div>` : empty('Тортів немає', arch ? 'Архів порожній.' : 'Каталог завантажується з сайту при першому запуску.')}`;
    return sendHtml(reply, shell(db, { title: 'Рецепти', active: 'more', body, toast: qs.t }));
  });

  const recipePage = (req: Req, reply: Rep, id: number, errors: FieldErr[] = [], status = 200, edit = false, o: { rows?: IngRow[]; focusRow?: number; notice?: string; openNew?: boolean; videos?: string[]; focusVideo?: number } = {}) => {
    const c = getCake(db, id); if (!c) throw new DomainError('not_found', 'Торт не знайдено', 404);
    const row = getRecipeRow(db, id); const r = loadRecipe(db, id); const s = getSettings(db);
    const items = db.prepare('SELECT * FROM recipe_items WHERE cake_id = ? ORDER BY position, id').all(id) as { product_id: number | null; raw_name: string; qty: number }[];
    const qt = r ? quote({ unit: c.unit, weightG: 1000, qty: 1, unitPriceCents: c.price_cents, packagingCents: 0, packagingCostCents: 0, decorCents: 0, decorCostCents: 0, recipe: r, settings: s }) : null;
    const steps = row ? (JSON.parse(row.steps) as string[]) : [];
    const videos = loadVideos(db, id);
    const photo = html`<div class="card">${cakeThumb(c.photo_url, c.name, 'cover')}<div class="pad stack"><span class="small muted" lang="pt">${c.name_pt}</span>${row?.summary ? html`<p>${row.summary}</p>` : ''}
</div></div>`;
    const ingredients = section(`Склад на 1 ${c.unit === 'kg' ? 'кг' : 'шт'}`, r && r.lines.length ? html`<ul class="shop amounts">${r.lines.map((l) => html`<li class="row"><span class="grow"><strong>${l.name}</strong>${l.productId ? html` <span class="small muted pt" lang="pt">${ptNameFor(db, l.productId) ?? ''}</span>` : ''}</span><span class="num">${fmtNeed(l.qty, l.baseUnit)}</span></li>`)}</ul>` : html`<p class="small muted">Рецепта ще немає.</p>`);
    const how = steps.length ? section('Кроки', html`<ol class="stack">${steps.map((x) => html`<li>${x}</li>`)}</ol>`) : '';
    const side = html`<div class="stack r-side">${qt ? html`<div class="card pad lines">${moneyLine('Ціна', c.price_cents)}${moneyLine('Продукти', qt.ingredientsCents)}${moneyLine('Прибуток', c.price_cents - qt.ingredientsCents, { total: true })}${qt.costIncomplete ? html`<p class="small">${chip('Немає ціни', 'warn')} ${qt.missing.join(', ')}</p>` : ''}</div>` : ''}
${button('Змінити рецепт', { href: `/recipes/${id}/edit`, kind: 'primary' })}${button('Нове замовлення', { href: `/orders/new?cake=${id}` })}
${postButton(`/recipes/${id}/archive`, c.archived ? 'Повернути з архіву' : 'В архів', { fields: { archived: c.archived ? 0 : 1 }, kind: 'ghost', sm: true })}</div>`;
    // with videos: photo | price on top, the player across both columns, then ingredients | steps; on a phone the video follows the photo
    const view = videos.length
      ? html`<div class="cols withvideo"><div class="r-photo">${photo}</div>${videoBlock(videos, c.name)}<div class="r-items">${ingredients}</div>${how ? html`<div class="r-steps">${how}</div>` : ''}${side}</div>`
      : html`<div class="cols"><div class="stack">${photo}${ingredients}${how}</div>${side}</div>`;
    const b = req.method === 'POST' ? body(req) : {};
    const rows = o.rows ?? [...items.map((it) => ({ product: it.product_id ? String(it.product_id) : '', qty: it.qty ? num(it.qty, 3) : '', raw: it.product_id ? '' : it.raw_name })), EMPTY_ROW];
    if (!rows.some(isEmptyRow)) rows.push(EMPTY_ROW);
    // what was typed; else the stored videos (also for a form opened before videos existed: its next save must not drop them)
    const typed = o.videos ?? (req.method === 'POST' ? bodyAll(req, 'video') : []);
    const links = typed.length || o.videos ? typed : videos.map(linkText);
    const vids = links.length ? links : [''];
    const videosErr = errors.find((e) => e.field === 'videos');
    const opts = pickerOptions(db);
    const per = c.unit === 'kg' ? 'кг' : 'шт';
    const newErr = errors.some((e) => e.field.startsWith('new_'));
    const editForm = html`<form method="post" action="/recipes/${id}" class="card pad stack recipe-form">${errorSummary(errors)}
<button type="submit" name="op" value="save" class="vh" tabindex="-1" aria-hidden="true">Зберегти</button>
${o.notice ? banner('ok', o.notice) : ''}
${field({ name: 'name', label: 'Назва', value: b.name ?? c.name, errors, multiline: true, attrs: `maxlength="${HTML_MAX}"` })}
<div class="grid2">${field({ name: 'price', label: `Ціна, € ${c.unit === 'kg' ? 'за кг' : 'за шт'}`, value: b.price ?? num(c.price_cents / 100), inputmode: 'decimal', errors })}</div>
<div class="field"><label for="f-summary">Опис</label><textarea id="f-summary" name="summary" rows="2" maxlength="500" class="grow1">${b.summary ?? row?.summary ?? ''}</textarea></div>
<fieldset class="field" id="f-videos"><legend>Відео</legend>
<p class="small muted" style="margin:0">Посилання з YouTube, зокрема Shorts. До ${MAX_VIDEOS} відео, на сторінці — у цьому ж порядку.</p>
<ol class="vids" data-videos data-max="${MAX_VIDEOS}">${vids.map((v, i) => videoRow(v, i, errors, o.focusVideo === i))}</ol>
<template id="video-tpl">${videoRow('', '__I__', [], false)}</template>
<span class="err" id="e-videos" role="alert" data-videos-err ${videosErr ? '' : raw('hidden')}>${videosErr?.message ?? TOO_MANY_VIDEOS}</span>
<div class="hstack">${button(html`${icon('plus', 18)} Додати відео`, { name: 'op', value: 'addvideo', sm: true, attrs: 'data-add-video formnovalidate' })}</div></fieldset>
<fieldset class="field" id="f-items"><legend>Склад на 1 ${per}</legend>
${errors.find((e) => e.field === 'items') ? html`<span class="err" id="e-items">${errors.find((e) => e.field === 'items')!.message}</span>` : ''}
<p class="small muted" style="margin:0">Одиниця — властивість продукту: якщо її змінити, вона зміниться в усіх рецептах, а ціну буде взято з наступного чека.</p>
<ol class="ings" data-ings>${rows.map((r, i) => ingRow(r, i, opts, o.focusRow === i))}</ol>
<template id="ing-tpl">${ingRow(EMPTY_ROW, '__I__', opts, false)}</template>
<div class="hstack">${button(html`${icon('plus', 18)} Додати інгредієнт`, { name: 'op', value: 'addrow', sm: true, attrs: 'data-add-row formnovalidate' })}</div>
${newProductPanel(b, errors, { open: newErr || !!o.openNew })}
</fieldset>
<div class="field"><label for="f-steps">Кроки (кожен з нового рядка)</label><textarea id="f-steps" name="steps" rows="5" maxlength="5000">${b.steps ?? steps.join('\n')}</textarea></div>
<p class="sr-only" role="status" aria-live="polite" data-live></p>
${button('Зберегти рецепт', { kind: 'primary', name: 'op', value: 'save' })}</form>`;
    const body2 = html`${topbar(c.name, { back: edit ? `/recipes/${id}` : '/recipes' })}${edit ? editForm : view}`;
    return sendHtml(reply, shell(db, { title: (errors.length ? 'Помилка: ' : '') + c.name, active: 'more', body: body2, toast: q(req).t, error: errors.length > 0 }), status);
  };

  const ingRow = (r: IngRow, i: number | '__I__', opts: PickerOption[], focus: boolean) => {
    const n = typeof i === 'number' ? String(i + 1) : '__N__';
    const chosen = opts.find((x) => x.id === r.product);
    // the unit of the chosen product, or the one picked on this row; a changed unit asks for the pack size next to it
    // a saved row shows the product's stored unit (an untouched save never changes a product, review F3); grams first only
    // for an empty row and for a product picked just now (app.js uses data-unit-default then)
    const submitted = (['g', 'ml', 'pcs'] as string[]).includes(r.unit ?? '') ? r.unit! : '';
    // a re-rendered row that had no product before (picked without JS) keeps the submitted unit only when it is the product's
    // grams default; the empty row's «г» never sticks to eggs (review F1, add-row path)
    const fresh = !!chosen && !r.orig;
    const unitNow = !chosen ? submitted || 'g' : fresh ? (submitted === chosen.unitDefault ? submitted : chosen.unit) : submitted || chosen.unit;
    // the unit the row was shown with: a save changes a product's unit only when the owner changed it on this row
    const orig = r.orig !== undefined && r.orig !== '' ? r.orig : chosen?.unit ?? '';
    return html`<li class="ing" data-ing><div class="ing-p">
<label class="sr-only" for="p-${i}" data-n="Продукт">Продукт ${n}</label>${productSelect({ id: `p-${i}`, name: 'product', opts, selected: r.product, focus })}
${r.raw ? html`<span class="small muted">З імпорту: «${r.raw}»</span>` : ''}<input type="hidden" name="raw" value="${r.raw}"></div>
<div class="ing-q"><label class="sr-only" for="q-${i}" data-n="Кількість">Кількість ${n}</label><input id="q-${i}" name="qty" inputmode="decimal" value="${r.qty}" placeholder="к-сть" autocomplete="off">
<label class="sr-only" for="u-${i}" data-n="Одиниця">Одиниця ${n}</label><select id="u-${i}" name="unit" class="ing-u" data-unit-out data-for="${chosen ? chosen.id : ''}">${(['g', 'ml', 'pcs'] as const).map((u) => html`<option value="${u}" ${unitNow === u ? raw('selected') : ''}>${UNIT_LABEL[u]}</option>`)}</select><input type="hidden" name="unit_orig" value="${orig}" data-unit-orig>
<button type="submit" class="iconbtn ghost" name="remove" value="${i}" formnovalidate aria-label="Прибрати рядок ${n}" data-remove-row>${icon('x', 18)}</button></div></li>`;
  };

  /** One link of the «Відео» block. A field, not type=url: «youtu.be/…» without https:// is fine. */
  const videoRow = (link: string, i: number | '__I__', errors: FieldErr[], focus: boolean) => {
    const n = typeof i === 'number' ? String(i + 1) : '__N__';
    const err = errors.find((e) => e.field === `video-${i}`);
    return html`<li class="vid" data-vid><label class="sr-only" for="f-video-${i}">Посилання на відео ${n}</label>
<input id="f-video-${i}" name="video" type="text" inputmode="url" value="${link}" placeholder="https://youtu.be/…" autocomplete="off" autocapitalize="none" spellcheck="false" ${err ? raw(`aria-invalid="true" aria-describedby="e-video-${i}"`) : ''} ${focus ? raw('autofocus') : ''}>
<button type="submit" class="iconbtn ghost" name="rmvideo" value="${i}" formnovalidate aria-label="Прибрати відео ${n}" data-remove-video>${icon('x', 18)}</button>
${err ? html`<span class="err" id="e-video-${i}">${err.message}</span>` : ''}</li>`;
  };

  app.get('/recipes/:id', async (req, reply) => recipePage(req, reply, idParam(req)));
  app.get('/recipes/:id/edit', async (req, reply) => recipePage(req, reply, idParam(req), [], 200, true));
  app.post('/recipes/:id', async (req, reply) => {
    const id = idParam(req); const b = body(req); const c = getCake(db, id);
    if (!c) throw new DomainError('not_found', 'Торт не знайдено', 404);
    const prods = bodyAll(req, 'product'); const qtys = bodyAll(req, 'qty'); const raws = bodyAll(req, 'raw');
    const units = bodyAll(req, 'unit'); const origs = bodyAll(req, 'unit_orig');
    const rows: IngRow[] = prods.map((p, i) => ({ product: p.trim(), qty: (qtys[i] ?? '').slice(0, 30), raw: (raws[i] ?? '').slice(0, 200), unit: (units[i] ?? '').slice(0, 10), orig: (origs[i] ?? '').slice(0, 10) }));
    // no-JS row edits: «+ Додати інгредієнт», «×», «Створити продукт» re-render the form with every value kept and save nothing
    if (b.op === 'addrow') {
      if (rows.length >= MAX_ROWS + 1) return recipePage(req, reply, id, [{ field: 'items', message: `Не більше ${MAX_ROWS} інгредієнтів` }], 400, true, { rows });
      rows.push(EMPTY_ROW);
      return recipePage(req, reply, id, [], 200, true, { rows, focusRow: rows.length - 1 });
    }
    if (b.remove !== undefined && b.op !== 'save' && b.op !== 'newproduct') {
      const k = Number(b.remove);
      if (Number.isInteger(k) && k >= 0 && k < rows.length) rows.splice(k, 1);
      return recipePage(req, reply, id, [], 200, true, { rows });
    }
    const links = bodyAll(req, 'video');
    if (b.op === 'addvideo') {
      if (links.length >= MAX_VIDEOS) return recipePage(req, reply, id, [{ field: 'videos', message: TOO_MANY_VIDEOS }], 400, true, { rows });
      return recipePage(req, reply, id, [], 200, true, { rows, videos: [...links, ''], focusVideo: links.length });
    }
    if (b.rmvideo !== undefined && b.op !== 'save' && b.op !== 'newproduct') {
      const k = Number(b.rmvideo);
      return recipePage(req, reply, id, [], 200, true, { rows, videos: links.filter((_, i) => i !== k) });
    }
    if (b.op === 'newproduct') {
      try {
        const r = quickProduct(b, 'new_');
        const k = rows.findIndex(isEmptyRow);
        const at = k >= 0 ? k : rows.push(EMPTY_ROW) - 1;
        rows[at] = { ...rows[at], product: String(r.product.id) };
        for (const f of ['new_name', 'new_pack', 'new_price']) delete (req.body as Record<string, unknown>)[f];
        return recipePage(req, reply, id, [], 200, true, { rows, focusRow: at, notice: r.existed ? `Продукт «${r.product.name}» уже є — його обрано. Вкажіть кількість.` : `Продукт «${r.product.name}» додано. Вкажіть кількість.` });
      } catch (e) { const f = fieldErrors(e, 'new_name'); return recipePage(req, reply, id, f.errors, f.status, true, { rows, openNew: true }); }
    }
    try {
      const name = oneLine(b.name);
      if (!name) throw new DomainError('name', 'Вкажіть назву', 400, 'name');
      if (charCount(name) > PRODUCT_NAME_MAX) throw new DomainError('name', `Назва до ${PRODUCT_NAME_MAX} символів`, 400, 'name');
      if (hasControl(name)) throw new DomainError('name', 'Назва без службових символів', 400, 'name');
      const price = parseEur(b.price);
      if (price === null || price <= 0) throw new DomainError('price', 'Вкажіть ціну', 400, 'price');
      // checked before any write. No video field at all: a form opened before videos existed, the stored ones stay
      const videos = links.length ? parseVideos(links) : undefined;
      const items: { productId: number | null; rawName: string; qty: number }[] = [];
      rows.forEach((r, i) => {
        if (!r.product && !r.raw) return;
        const qv = parseQty(r.qty);
        if (qv === null || !(qv > 0) || qv > 100000) throw new DomainError('qty', `Вкажіть кількість для рядка ${i + 1} (більше 0, до 100 000)`, 400, 'items');
        if (r.product) {
          const pid = Number(r.product);
          if (!Number.isInteger(pid) || !getProduct(db, pid)) throw new DomainError('product', `Продукт у рядку ${i + 1} не знайдено — оберіть інший`, 400, 'items');
          items.push({ productId: pid, rawName: '', qty: qv });
        } else items.push({ productId: null, rawName: r.raw, qty: qv });
      });
      if (items.length > MAX_ROWS) throw new DomainError('items', `Не більше ${MAX_ROWS} інгредієнтів`, 400, 'items');
      // a unit changed on a row changes the product itself (owner 2026-12-13: right here, not on the product page)
      // the recipe is quantity + unit only (owner 2026-12-13). A unit changed here changes the product's unit; its pack
      // price was per the old unit, so it is cleared: cost shows «Немає ціни» until the next receipt or a manual price.
      const unitEdits = new Map<number, 'g' | 'ml' | 'pcs'>();
      const unitsOf = new Map<number, Set<string>>();
      const confirmed = new Set<number>();
      rows.forEach((r) => {
        if (!r.product || !(['g', 'ml', 'pcs'] as string[]).includes(r.unit ?? '')) return;
        const p = getProduct(db, Number(r.product)); if (!p) return;
        // a row that had no product when shown (picked without JS): only the grams default of a guessed product counts;
        // otherwise its unit is the product's own (the empty row's «г» must not turn eggs into grams)
        const unit = !r.orig && r.unit !== defaultUnit(p) ? p.base_unit : r.unit!;
        // one product, one unit: two rows with different units are refused even when one of them is untouched
        const set = unitsOf.get(p.id) ?? new Set<string>(); set.add(unit); unitsOf.set(p.id, set);
        if (set.size > 1) throw new DomainError('unit', `«${p.name}» у двох рядках з різними одиницями — залиште одну`, 400, 'items');
        // untouched on this row (it still shows the unit it was opened with): never undo a change made elsewhere
        // a guessed «шт» kept on a row the owner saw it on is now the owner's choice: grams are not offered for it again
        if (p.unit_guessed && unit === p.base_unit && r.orig) confirmed.add(p.id);
        if (unit === p.base_unit || (r.orig && unit === r.orig)) return;
        unitEdits.set(p.id, unit as 'g' | 'ml' | 'pcs');
      });
      // the pack price was per the old unit: cleared; the pack becomes 1 kg / 1 l (1 for pieces) so a later receipt price is
      // normalised to a sane pack instead of «per gram» (review F1)
      // products, cake, recipe and videos are saved together or not at all
      db.transaction(() => {
        for (const pid of confirmed) if (!unitEdits.has(pid)) db.prepare('UPDATE products SET unit_guessed = 0 WHERE id = ?').run(pid);
        for (const [pid, unit] of unitEdits) updateProduct(db, pid, { base_unit: unit, pack_qty: unit === 'pcs' ? 1 : 1000, price_cents: null }, today(), ctx.now());
        saveCake(db, { id, name, name_pt: c.name_pt, unit: c.unit, price_cents: price, photo_url: c.photo_url, description: c.description }, ctx.now());
        // bake / assembly minutes are not on the form any more: saveRecipe keeps the stored values
        saveRecipe(db, id, { summary: (b.summary ?? '').slice(0, 500), steps: (b.steps ?? '').split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 50), items, videos }, { manual: true }, ctx.now());
      })();
      return see(reply, `/recipes/${id}?t=saved`);
    } catch (e) { const f = fieldErrors(e, 'items'); return recipePage(req, reply, id, f.errors, f.status, true, { rows }); }
  });

  // ---------- Inline new product (recipe picker, JS): same validation and write path as «Новий продукт», JSON answer
  // what a phone's browser did in the Lidl search (owner 2026-12-14: «На айфоне… поиском после пробела не работает»):
  // event kinds, input types and lengths only — never the typed text
  // exactly these kinds and states reach the log (review 101720 F1)
  const CLIENT_KINDS = new Set(['lidl_input', 'lidl_compositionend', 'lidl_keyup', 'lidl_change', 'lidl_search', 'lidl_result', 'lidl_fail', 'pick_input', 'pick_compositionend', 'pick_keyup', 'list_input', 'list_compositionend', 'list_keyup', 'js_error']);
  const CLIENT_STATUS = new Set(['', 'composing', 'ok', 'not_connected', 'failed', 'empty']);
  let clientLogWindow = { at: 0, n: 0 };
  app.post('/client-log', async (req, reply) => {
    const b = body(req);
    // at most 60 lines a minute, known kinds only, no free text (review 100650 F3)
    const t = ctx.now();
    if (t - clientLogWindow.at > 60_000) clientLogWindow = { at: t, n: 0 };
    if (!CLIENT_KINDS.has(String(b.kind ?? '')) || ++clientLogWindow.n > 60) return reply.code(204).send();
    const pick = (v: unknown, ok: Set<string>) => (ok.has(String(v ?? '')) ? String(v) : '');
    const code = /^(insert|delete|history|format)[A-Za-z]{0,30}$/.test(String(b.code ?? '')) || /^\d{3}$/.test(String(b.code ?? '')) ? String(b.code) : (b.code ? 'other' : '');
    log('client_event', { kind: String(b.kind), code, status: pick(b.status, CLIENT_STATUS), count: Math.min(Number(b.count) || 0, 999), method: pick(b.ua, new Set(['ios', 'android', 'desktop'])) });
    return reply.code(204).send();
  });
  app.post('/products/quick', async (req, reply) => {
    try {
      const b = body(req);
      { const pk = plusPick(b); if (pk && !String(b.name ?? '').trim()) b.name = ukNameFor(db, pk.title, b.plus_q);
        // the same name in another unit is a different product: the Lidl title tells them apart (review 110318 F3)
        const key = oneLine(String(b.name ?? '')).toLocaleLowerCase('uk');
        const same = listProducts(db).filter((p) => oneLine(p.name).toLocaleLowerCase('uk') === key);
        // only when no product of that name has the picked unit: one that has it is reused (review 111145)
        if (pk && same.length && !same.some((p) => p.base_unit === b.unit)) b.name = `${oneLine(String(b.name))} (${pk.title})`.slice(0, 120); }
      const r = quickProduct(b, '');
      // a product picked from the recipe's Lidl list brings its Lidl Plus photo (owner 2026-12-14)
      // an existing product of that name with no photo yet takes the pick too (review 100650 F2)
      const pick = r.existed && r.product.photo_url ? null : plusPick(b);
      if (pick) await adoptPlusCandidate(photoDeps(), r.product.id, pick);
      const p = pick ? getProduct(db, r.product.id)! : r.product;
      return reply.code(r.existed ? 200 : 201).send({ id: p.id, name: p.name, unit: p.base_unit, unitLabel: UNIT_LABEL[p.base_unit], pt: ptNameFor(db, p.id) ?? '', photo: localPhoto(p.photo_url) ?? '', existed: r.existed });
    } catch (e) {
      if (!(e instanceof DomainError)) throw e;
      return reply.code(e.status).send({ errors: [{ field: e.field ?? 'name', message: e.message }] });
    }
  });
  /** Creates a product from the picker (store Lidl unless given, so the background lidl.pt search finds its photo); the same name and unit again returns the existing one. */
  const quickProduct = (b: Record<string, string>, prefix: string): { product: Product; existed: boolean } => {
    const x = productInput(b, { prefix, create: true, defaultPack: true, defaultStore: 'Lidl' });
    return db.transaction(() => {
      const key = x.name.toLocaleLowerCase('uk');
      const ex = listProducts(db).find((p) => p.base_unit === x.unit && oneLine(p.name).toLocaleLowerCase('uk') === key);
      if (ex) return { product: ex, existed: true };
      const pid = createProduct(db, { name: x.name, base_unit: x.unit!, pack_qty: x.pack, store: x.store, price_cents: x.price, price_date: x.price !== null ? today() : null }, ctx.now());
      return { product: getProduct(db, pid)!, existed: false };
    })();
  };
  app.post('/recipes/:id/archive', async (req, reply) => {
    const id = idParam(req); setCakeArchived(db, id, body(req).archived === '1');
    return see(reply, `/recipes/${id}?t=saved`);
  });

  // ---------- Prices
  /** One line of a list row: up to two names, or one and how many more; the product's page has them all. */
  const cakesLine = (cakes: ProductCake[]) => !cakes.length ? 'Немає в рецептах'
    : `Торти: ${(cakes.length <= 2 ? cakes : cakes.slice(0, 1)).map((c) => c.name).join(', ')}${cakes.length > 2 ? ` і ще ${cakes.length - 1}` : ''}`;
  app.get('/prices', async (req, reply) => {
    const qs = q(req); const s = getSettings(db);
    const groups = [...MAIN_STORES, OTHER_STORES];
    const store = groups.includes(qs.store) ? qs.store : '';
    const stale = qs.stale === '1'; const term = (qs.q ?? '').trim().toLowerCase().slice(0, 60);
    const list = listProducts(db).filter((p) => (!store || storeGroup(db, p.store) === store) && (!stale || isStale(p.price_date, today(), s.staleDays))
      && (!term || p.name.toLowerCase().includes(term) || ptNames(db, p.id).some((n) => n.pt_name.toLowerCase().includes(term))));
    const inCakes = cakesByProduct(db);
    const lidl = db.prepare("SELECT value FROM kv WHERE key = 'lidl'").get() as { value: string } | undefined;
    const lidlExpired = lidl ? (JSON.parse(lidl.value) as { status?: string }).status === 'expired' : false;
    const body2 = html`${topbar('Ціни продуктів', { back: '/more', right: html`<div class="hstack">${button('Завантажити чек', { href: '/receipts/new', sm: true })}${button('Додати продукт', { href: '/prices/new', sm: true })}</div>` })}
${lidlExpired ? banner('alert', 'Lidl Plus: увійдіть знову, щоб ціни оновлювались.', { href: '/more/connections#lidl', label: 'Підключити' }) : ''}
${photoShot({ id: 'shot', kind: 'new', action: '/prices/shot', name: 'photo', camera: 'Сфотографувати товар', busy: 'Читаю упаковку…', primary: true })}
<form method="get" action="/prices" class="hstack" role="search"><label class="sr-only" for="pq">Пошук</label><input id="pq" name="q" value="${qs.q ?? ''}" placeholder="Назва українською або з чека — пробіл шукає в Lidl" autocomplete="off" data-lidl-list>${store ? html`<input type="hidden" name="store" value="${store}">` : ''}${button('Знайти', { sm: true })}</form>
<div class="seg wrap" role="group" aria-label="Магазин"><a href="/prices" class="${!store && !stale ? 'on' : ''}">Усі</a>${groups.map((g) => html`<a href="/prices?store=${encodeURIComponent(g)}" class="${store === g ? 'on' : ''}">${g}</a>`)}<a href="/prices?stale=1" class="${stale ? 'on' : ''}">Давно не оновлювались</a></div>
${keptBanner(qs.kept)}
<div class="lidl-find" data-lidl-list-find aria-live="polite"></div>
${list.length ? html`<form method="post" action="/prices/delete" class="stack" data-bulk data-confirm="Видалити вибрані продукти? Це не можна скасувати."><div class="list">${list.map((p) => { const pt = ptNameFor(db, p.id, p.store); return html`<div class="pickrow"><input type="checkbox" class="pick" name="id" value="${p.id}" aria-label="Вибрати: ${p.name}"><a class="row" href="/prices/${p.id}">${productThumb(p.photo_url, p.name, 'md')}
<span class="grow"><strong>${p.name}</strong>${pt ? html` <span class="small muted pt" lang="pt">${pt}</span>` : ''}<span class="sub">${fmtNeed(p.pack_qty, p.base_unit)}${p.store ? ` · ${p.store}` : ''}${p.price_date ? ` · ${ukDayShort(p.price_date)}` : ''}</span><span class="sub in-cakes">${cakesLine(inCakes.get(p.id) ?? [])}</span></span>
<span class="stack" style="align-items:end"><span class="num">${p.price_cents === null ? '—' : eur(p.price_cents)}</span>${isStale(p.price_date, today(), s.staleDays) ? chip('давно', 'warn') : ''}</span></a></div>`; })}</div>
<div class="hstack sticky-actions"><label class="pickall"><input type="checkbox" data-pick-all> Вибрати всі</label>${button('Видалити вибрані', { kind: 'danger', attrs: 'data-bulk-btn' })}</div></form>` : empty('Нічого не знайдено', 'Завантажте чек — ціни й продукти додадуться самі.', button('Завантажити чек', { href: '/receipts/new' }))}`;
    return sendHtml(reply, shell(db, { title: 'Ціни продуктів', active: 'more', body: body2, toast: qs.t }));
  });
  const productForm = (reply: Rep, p: Product | null, errors: FieldErr[], status = 200, v: Record<string, string> = {}, toast?: string, say?: ShotSay, note: { find?: string | Raw; card?: string } = {}) => {
    // a snapshot waits for this form: it is shown on top and saved with the product
    const shot = SHOT.test(v.web_pick ?? '') && loadShot(ctx.paths.mediaDir, v.web_pick) ? v.web_pick : '';
    const notes = shot ? loadShot(ctx.paths.mediaDir, shot) : null; const took = !!pictureIn(p, shot, v);
    // the price tag wins over a price from a Lidl card, so its button stays beside one
    const tag = !!shot && ((!!v.price && v.price === netOf(v).price) || (p ? (v.price ?? '') === storedValues(p).price && !say?.priced : !(v.price ?? '').trim()));
    const sayBlock = say ? html`<span class="grow shot-say" role="status" data-shot-say>${sayText(say)}</span>` : '';
    const lidl = notes ? lidlCards(notes.lidl, v.lidl ?? '', lidlSmall) : '';
    const find = photoFind(p, shot, v, note.find);
    const store = v.store_other === '1' && !v.store ? '+' : v.store === undefined ? p?.store ?? 'Lidl' : v.store === p?.store ? v.store : storeFor(db, v.store);
    const hist = p ? priceHistory(db, p.id) : [];
    // a listed product with only a name (no price, no shop): its Lidl search starts by itself
    const bare = !!p && p.price_cents === null && !p.store.trim();
    const lidlSearch = (unit = '') => html`<div class="lidl-find" data-lidl-find data-listed="${unit}" aria-live="polite"></div>${(['plus_id', 'plus_title', 'plus_image', 'plus_pack', 'plus_q'] as const).map((k) => html`<input type="hidden" name="${k}" value="${v[k] ?? ''}">`)}`;
    const names = p ? ptNames(db, p.id) : [];
    const cakes = p ? cakesByProduct(db, p.id).get(p.id) ?? [] : [];
    const body2 = html`${topbar(p ? p.name : 'Новий продукт', { back: '/prices' })}
${shot ? html`<div class="stack shot-top"><div class="lidl-chosen web-chosen"><span class="pic"><img src="/prices/web-pick/${shot}" alt="Ваш знімок" data-zoom="Ваш знімок"></span>${sayBlock || html`<span class="grow shot-say" role="status" data-shot-say>${sayText(took ? { head: 'Ваш знімок', lines: [] } : SNAPSHOT)}</span>`}</div>
${p ? '' : photoShot({ id: 'shot', kind: 'new', action: '/prices/shot', name: 'photo', camera: 'Сфотографувати ще раз', busy: 'Читаю упаковку…', errors, jsOnly: true })}</div>`
      : html`${say ? html`<div class="banner warn">${sayBlock}</div>` : ''}${p ? '' : photoShot({ id: 'shot', kind: 'new', action: '/prices/shot', name: 'photo', camera: 'Сфотографувати товар', busy: 'Читаю упаковку…', errors, jsOnly: true })}`}<div class="cols">
<form method="post" action="${p ? `/prices/${p.id}` : '/prices'}" class="card pad stack" id="pform">${shot || find ? raw(ENTER_SAVES) : ''}${errorSummary(errors)}
${shot ? html`<div class="find" data-lidl-cards ${notes && !notes.lidl && lidlAsks(notes.reading) && secretGet(db, ctx.secretKey, 'lidl_refresh_token') ? raw('data-look') : ''}>${lidl}</div>${find}` : ''}
${field({ name: 'name', label: 'Назва українською', value: v.name ?? p?.name ?? '', errors, multiline: true, attrs: `maxlength="${Math.max(HTML_MAX, p?.name.length ?? 0)}"${shot ? '' : ` data-lidl-search${bare ? '="now"' : ''} autocomplete="off"`}`, hint: shot ? undefined : 'Напишіть назву й поставте пробіл — покажу товари з Lidl' })}
${shot ? html`<input type="hidden" name="web_pick" value="${shot}">${p ? html`<input type="hidden" name="product" value="${p.id}">` : html`<input type="hidden" name="web_pt" value="${v.web_pt ?? ''}">`}<input type="hidden" name="net" value="${JSON.stringify(netOf(v))}"><input type="hidden" name="lidl" value="${v.lidl ?? ''}"><input type="hidden" name="lidl_gone" value="${/^(own|photo|tag|1(:.{0,200})?)$/.test(v.lidl_gone ?? '') ? v.lidl_gone : ''}"><input type="hidden" name="lidl_off" value="${offOf(v)}">`
      : p ? html`<input type="hidden" name="product" value="${p.id}">${lidlSearch(p.base_unit)}` : html`${lidlSearch()}${(['web_pick', 'web_pt'] as const).map((k) => html`<input type="hidden" name="${k}" value="${v[k] ?? ''}">`)}
<div class="webfind" data-web-find hidden><p class="small muted">Немає в Lidl? Надиктуйте або напишіть, що шукати (марка, вага), — знайду в португальських інтернет-магазинах і заповню форму.</p>
<div class="hstack wrap"><button type="button" class="btn mic" data-web-mic aria-pressed="false" hidden>${icon('mic', 18)} <span class="lbl">Надиктувати</span></button><button type="button" class="btn" data-web-text>${icon('search', 18)} Знайти в інтернеті</button></div>
<p class="small" data-web-status role="status" aria-live="polite"></p><div data-web-card></div></div>`}
<div class="grid2"><div class="field"><label for="f-unit">Одиниця</label><select id="f-unit" name="unit" ${p ? raw('aria-describedby="f-unit-h"') : ''}>${shot && !v.unit ? html`<option value="" selected>Оберіть</option>` : ''}${(['g', 'ml', 'pcs'] as const).map((u) => html`<option value="${u}" ${(v.unit ?? p?.base_unit) === u ? raw('selected') : ''}>${u === 'g' ? 'грами' : u === 'ml' ? 'мілілітри' : 'штуки'}</option>`)}</select>${p ? html`<span class="small muted" id="f-unit-h">Кількості в рецептах не перераховуються — перевірте їх після зміни</span>` : ''}${errors.some((e) => e.field === 'unit') ? html`<span class="err" id="e-unit">${errors.find((e) => e.field === 'unit')!.message}</span>` : ''}</div>
${field({ name: 'pack', label: `Упаковка${p ? `, ${UNIT_LABEL[p.base_unit]}` : ''}`, value: v.pack ?? (p ? num(p.pack_qty, p.pack_qty % 1 ? 2 : 0) : ''), inputmode: 'decimal', errors })}
${field({ name: 'price', label: 'Ціна упаковки, €', value: v.price ?? (p?.price_cents != null ? num(p.price_cents / 100) : ''), inputmode: 'decimal', errors, optional: true })}
${storePicker(db, { value: store, errors })}</div>${shot || find ? html`<input type="hidden" name="photo_pick" value="${took ? v.photo_pick : ''}">${p ? html`<input type="hidden" name="photo_was" value="${v.photo_was ?? localPhoto(p.photo_url) ?? ''}">` : ''}` : ''}
${shot ? html`<p class="small card-src" role="status" data-card-src data-back="${JSON.stringify(sourcesOf(p, notes, v.lidl, v.store ?? '', offOf(v)))}">${note.card ?? (v.price && v.price === netOf(v).price ? CARD_PRICE : '')}</p>` : ''}
${shot && p && p.photo_source !== 'own' ? html`<label class="hstack shot-own"><input type="checkbox" name="shot_photo" value="1" ${v.shot_photo === '1' ? raw('checked') : ''}><span>Зробити цей знімок фотографією продукту</span></label>` : ''}
${tag ? photoShot({ id: 'tag', kind: 'tag', action: '/prices/tag', name: 'tag', camera: 'Сфотографувати цінник', busy: 'Читаю цінник…', errors }) : ''}
${button('Зберегти', { kind: 'primary' })}${tag || !p ? html`<noscript>${tag ? button('Прочитати цінник', { formaction: '/prices/tag', attrs: 'formenctype="multipart/form-data"' }) : html`<label class="field">Фото товару<input type="file" name="photo" accept="image/*" capture="environment"></label>`}${p ? '' : button(tag ? 'Це фото товару' : 'Надіслати фото товару', { formaction: '/prices/shot', attrs: 'formenctype="multipart/form-data"' })}</noscript>` : ''}</form>
${p ? html`<div class="stack">${photoSection(p, errors, shot ? '' : find)}
${section('У яких тортах', cakes.length ? html`<ul class="list small used-in">${cakes.map((c) => html`<li><a class="row" href="/recipes/${c.id}">${cakeThumb(c.photo_url, '')}<span class="grow"><strong>${c.name}</strong>${c.archived ? html` ${chip('архів')}` : ''}</span><span class="num">${fmtNeed(c.qty, p.base_unit)} <span class="muted">на 1 ${c.unit === 'kg' ? 'кг' : 'шт'}</span></span></a></li>`)}</ul>` : html`<p class="small muted">Цього продукту ще немає в жодному рецепті.</p>`)}
${section('Назви в чеках', names.length ? html`<ul class="list small">${names.map((n) => html`<li class="row"><span class="grow" lang="pt"><strong>${n.pt_name}</strong></span><span class="muted">${n.store}</span></li>`)}</ul>` : html`<p class="small muted">Зʼявляться після першого чека з цим продуктом.</p>`)}
${section('Історія цін', hist.length ? html`<ul class="list small">${hist.map((h) => html`<li class="row"><span class="grow">${ukDayShort(h.purchased_at)} · ${h.store}${h.pt_name ? html` · <span lang="pt" class="muted">${h.pt_name}</span>` : ''}</span><span class="num">${eur(h.price_cents)}</span></li>`)}</ul>` : html`<p class="small muted">Історії ще немає.</p>`)}
${postButton(`/prices/${p.id}/delete`, 'Видалити продукт', { kind: 'danger', sm: true, confirm: 'Видалити продукт?' })}</div>` : ''}</div>`;
    return sendHtml(reply, shell(db, { title: (errors.length ? 'Помилка: ' : '') + (p ? p.name : 'Новий продукт'), active: 'more', body: body2, error: errors.length > 0, toast }), status);
  };
  /** Enter in a field saves: the cards and the search stand before «Зберегти», and a browser presses the form's first button. */
  const ENTER_SAVES = '<button type="submit" class="sr-only" tabindex="-1" aria-hidden="true">Зберегти продукт</button>';
  const CARD_PRICE = 'Ціна з Lidl.';
  const lidlSmall = (u: string) => `/prices/lidl-img?u=${encodeURIComponent(u.replace('Resize%3D%28768%29', 'Resize%3D%28384%29'))}`;
  const imageSearch = () => { const key = secretGet(db, ctx.secretKey, 'photo_search_key'); return key ? new SerpApiImages(key, ctx.photoSearch?.fetchFn) : null; };
  const searchDeps = (): PhotoSearchDeps => ({ db, mediaDir: ctx.paths.mediaDir, now: ctx.now, images: imageSearch(), web: ctx.web, lidl: ctx.lidl, limitMs: ctx.photoSearch?.limitMs });
  const holderOf = (p: Product | null, shot: string) => shot || (p ? productHolder(p.id) : '');
  const pictureIn = (p: Product | null, shot: string, v: Record<string, string>) => holderOf(p, shot) ? takenPicture(ctx.paths.mediaDir, holderOf(p, shot), v.photo_pick) : null;
  /** The photo that a taken one replaces: the snapshot, or the listed product's photo. */
  const pairOf = (p: Product | null, shot: string, v: Record<string, string>): Raw | '' => {
    const took = pictureIn(p, shot, v); if (!took) return '';
    const own = p?.photo_source === 'own' && localPhoto(p.photo_url); const mine = own || (shot ? `/prices/web-pick/${shot}` : localPhoto(p?.photo_url));
    const hers = !!own || !!shot;
    return photoPair({ mine, mineLabel: hers ? 'Ваше фото' : 'Теперішнє фото', back: !mine ? 'Не брати це фото' : hers ? BACK : 'Повернути теперішнє фото', taken: took.name, save: !shot });
  };
  const findBody = (p: Product | null, shot: string, v: Record<string, string>) => {
    const of = holderOf(p, shot); return photoFindBody({ of, found: foundFor(searchDeps(), of), taken: pictureIn(p, shot, v)?.key ?? null, bad: unusable(ctx.paths.mediaDir, of), words: v.photo_q });
  };
  /** The search and the taken picture; nothing at all without a key (a picture taken before the key went away stays). */
  const photoFind = (p: Product | null, shot: string, v: Record<string, string>, say?: string | Raw): Raw | '' => {
    if (!p && !shot) return '';
    const on = !!secretGet(db, ctx.secretKey, 'photo_search_key'); const pair = pairOf(p, shot, v); if (!on && !pair && !shot) return '';
    const f = on ? foundFor(searchDeps(), holderOf(p, shot)) : undefined;
    return html`<div class="find" data-find data-state="${f?.state ?? 'idle'}"><div data-find-pics>${pair}</div><p class="small find-say" role="status" data-find-say>${say || (pair ? '' : foundSays(f))}</p>${on ? html`<div data-find-body>${findBody(p, shot, v)}</div>` : ''}</div>`;
  };
  const photoSection = (p: Product, errors: FieldErr[], find: Raw | '') => {
    const cands = candidatesOf(p);
    const state = p.photo_source === 'own' ? 'Своє фото' : p.photo_off ? 'Без фото — шукається лише кнопкою' : p.photo_source === 'lidl' ? 'Фото з lidl.pt' : p.photo_url ? 'Фото з Lidl Plus' : 'Фото ще немає';
    return section('Фото', html`<div class="card pad stack" id="photo">
<div class="prodphoto">${productThumb(p.photo_url, p.name, 'lg')}<div class="grow stack" style="gap:4px"><strong data-photo-state>${state}</strong>
${p.lidl_title && p.lidl_url ? html`<span class="small muted lidl-t">${p.lidl_plus_id ? 'Lidl Plus' : 'lidl.pt'}: <a href="${p.lidl_url}" target="_blank" rel="noopener noreferrer" lang="pt">${p.lidl_title}</a></span>` : html`<span class="small muted">lidl.pt показує не весь асортимент — частина товарів без фото.</span>`}</div></div>
<div class="hstack wrap">${postButton(`/prices/${p.id}/photo/find`, 'Знайти фото', { sm: true })}${p.photo_url ? postButton(`/prices/${p.id}/photo/none`, 'Без фото', { sm: true, kind: 'ghost' }) : ''}</div>
${find}
${cands.length ? html`<details ${errors.some((e) => e.field === 'url') ? raw('open') : ''}><summary class="small">Це не той товар — інші результати (${cands.length})</summary>
<form method="post" action="/prices/${p.id}/photo/choose" class="stack" style="margin-top:10px" id="f-url"><fieldset class="field"><legend class="sr-only">Оберіть товар Lidl</legend><div class="cands">
${cands.map((c, i) => html`<label class="pick"><input type="radio" name="url" value="${c.url}" ${c.url === p.lidl_url || (!p.lidl_url && i === 0) ? raw('checked') : ''}><strong class="small" lang="pt">${c.title}</strong>${c.pack ? html`<span class="small muted" lang="pt">${c.pack}</span>` : ''}${c.url === p.lidl_url ? chip('зараз') : ''}</label>`)}</div></fieldset>
${button('Взяти фото цього товару', { sm: true, kind: 'primary' })}</form></details>` : ''}
${photoShot({ id: 'pf', kind: 'own', action: `/prices/${p.id}/photo/upload`, name: 'photo', camera: 'Сфотографувати', busy: 'Зберігаю фото…', errors })}</div>`);
  };
  // ?name= comes from the «Ціни продуктів» Lidl search when a pick's pack could not be read: the form opens with the name and searches at once
  app.get('/prices/new', async (req, reply) => { if (q(req).shot) return shotForm(reply, q(req).shot, q(req).new === '1'); return productForm(reply, null, [], 200, q(req).name ? { name: String(q(req).name).replace(/\s+/g, ' ').trim().slice(0, 120) } : {}); });
  /** A product picked in the form's Lidl search (hidden fields): only a Lidl Plus CDN image, short texts. */
  const plusPick = (b: Record<string, string>): LidlCandidate | null => {
    const id = String(b.plus_id ?? '').trim(); const title = String(b.plus_title ?? '').trim(); const image = String(b.plus_image ?? '').trim();
    if (!/^[\w.-]{1,64}$/.test(id) || !title || title.length > 120) return null;
    let u: URL; try { u = new URL(image); } catch { return null; }
    if (u.protocol !== 'https:' || !isLidlPlusHost(u.hostname)) return null;
    const pack = String(b.plus_pack ?? '').trim().slice(0, 40) || null;
    return { title, url: `https://www.lidl.pt/q/search?q=${encodeURIComponent(title)}#lp-${encodeURIComponent(id)}`, image: u.toString(), pack, plusId: id };
  };
  // the typed name → Portuguese → the Lidl Plus catalog (JSON for app.js); images go through /prices/lidl-img (no hotlinking)
  app.get('/prices/lidl-search', { exposeHeadRoute: false }, async (req, reply) => {
    const r = await lidlSearchByName(db, ctx.ai, plusSearcher(db, ctx.lidlPlus(), ctx.secretKey, ctx.now), String(q(req).q ?? ''), ctx.now());
    if (typeof r === 'string') return reply.code(r === 'failed' ? 502 : 200).send({ error: r, items: [] });
    // the list shows the 384 px version (a 768 px PNG is ~600 KB; owner 2026-12-14: «где изображения?» while 12 loaded); saving keeps 768
    return reply.send({ pt: r.pt, items: r.items.map((c) => ({ id: c.plusId, title: c.title, pack: c.pack, priceCents: c.priceCents ?? null, image: c.image, img: lidlSmall(c.image) })) });
  });
  // ---------- «Знайти в інтернеті» (owner 2026-12-14: «надиктовал параметры и получил заполненную форму»; model: gpt-6-luna)
  // the owner's words (typed, or a voice note transcribed) → the AI's web search → one shop product; its photo waits in
  // media/lidl-cache (out of backups) as web-<uuid>.<ext> until the form is saved
  const webPickPath = (f: string) => WAITING.test(f) ? path.join(waitingDir(ctx.paths.mediaDir), f) : null;
  app.post('/prices/web-find', async (req, reply) => {
    let query = ''; let transcript = '';
    if (req.isMultipart()) {
      const up = await readUpload(req, 10 * 1024 * 1024);
      if ('error' in up) return reply.code(up.error).send({ error: up.error === 413 ? 'Запис задовгий — до 10 МБ' : 'Не вдалося прочитати запис' });
      const kind = sniff(up.buf);
      if (!up.buf.length || !kind || !AUDIO.includes(kind)) return reply.code(415).send({ error: 'Запишіть голос ще раз' });
      try { transcript = (await ctx.ai.transcribe(up.buf, MIME[kind])).text.trim(); }
      catch (e) { log('web_find_stt_failed', { err: errCode(e) }); return reply.code(503).send({ error: 'Не вдалося розпізнати голос — спробуйте ще раз або напишіть' }); }
      query = transcript;
    } else query = String(body(req).q ?? '');
    query = query.replace(/\s+/g, ' ').trim().slice(0, 400);
    if (query.length < 3) return reply.code(400).send({ error: 'Скажіть або напишіть, що шукати', transcript });
    let r;
    try { r = await ctx.ai.webProduct(query); }
    catch (e) { log('web_find_failed', { err: errCode(e) }); return reply.code(503).send({ error: 'Пошук в інтернеті не вдався — спробуйте ще раз', transcript }); }
    if (!r.found || !r.nameUk.trim()) return reply.send({ found: false, transcript, note: r.note || 'Не знайшов такого товару в португальських магазинах' });
    const okUrl = (u: string) => { try { const x = new URL(u); return x.protocol === 'https:' ? x.toString() : ''; } catch { return ''; } };
    const productUrl = okUrl(r.productUrl);
    let pick = '';
    try {
      const img = await productPhoto(productUrl, okUrl(r.imageUrl), { ...(ctx.web ?? {}), more: r.photoPages.map(okUrl).filter(Boolean) });
      if (img) {
        const dir = path.join(ctx.paths.mediaDir, 'lidl-cache');
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        pick = `web-${randomUUID()}.${img.ext}`;
        fs.writeFileSync(path.join(dir, pick), img.bytes, { mode: 0o600 });
      }
    } catch (e) { log('web_find_photo_failed', { err: errCode(e) }); }
    const pack = r.packQty && r.packQty > 0 && r.packQty <= 1_000_000 ? Math.round(r.packQty * 100) / 100 : null;
    const price = r.priceEur && r.priceEur > 0 && r.priceEur < 10000 ? Math.round(r.priceEur * 100) : null;
    return reply.send({ found: true, transcript, name: r.nameUk.trim().slice(0, 120), namePt: r.namePt.trim().slice(0, 120), unit: r.unit, pack, priceCents: price,
      store: storeFor(db, r.store.trim().slice(0, 40)), url: productUrl, note: r.note.trim().slice(0, 300), pick });
  });
  app.get('/prices/web-pick/:file', { exposeHeadRoute: false }, async (req, reply) => {
    const f = webPickPath(String((req.params as { file: string }).file));
    if (!f) return reply.code(404).send('');
    try { const b = fs.readFileSync(f); const ext = path.extname(f).slice(1); return reply.header('Content-Type', ext === 'jpg' ? 'image/jpeg' : `image/${ext}`).header('Cache-Control', 'private, max-age=86400').header('X-Content-Type-Options', 'nosniff').send(b); }
    catch { return reply.code(404).send(''); }
  });
  // ---------- «Сфотографувати товар» (owner 2026-12-16: «Вариант с ИИ - лучше»): shot → the AI reads it → the form, filled; only «Зберегти» writes
  interface ShotSay { head: string; lines: (string | Raw)[]; /** the reading gave this product a price: no tag shot is needed */ priced?: boolean }
  const sayText = (s: ShotSay) => html`<strong>${s.head}</strong>${s.lines.map((l) => html`<span class="small">${l}</span>`)}`;
  const SNAPSHOT: ShotSay = { head: 'Ваш знімок', lines: ['Збережеться разом із продуктом.'] };
  const photoError = (status: number) => status === 413 ? 'Фото завелике — до 8 МБ' : 'Не вдалося прочитати файл — оберіть фото ще раз';
  const TURN: Record<number, 90 | 180 | 270> = { 3: 180, 4: 180, 5: 90, 6: 90, 7: 270, 8: 270 };
  /** One AI call; a failure or the time limit gives an empty reading, never an error page. */
  const readPhoto = async (photo: PreparedPhoto, look: 'pack' | 'tag', want = ''): Promise<Reading> => {
    const ctl = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<never>((_ok, no) => { timer = setTimeout(() => { ctl.abort(); no(new Error('photo_time_limit')); }, ctx.photoLimitMs ?? 40_000); });
    try {
      return readingFrom(db, await Promise.race([limit, ctx.ai.productPhoto(photo.bytes, photo.ext === 'jpg' ? 'image/jpeg' : `image/${photo.ext}`,
        { look, want, products: look === 'pack' ? knownProducts(db) : [], turn: TURN[photo.orientation] ?? 0, signal: ctl.signal })]));
    } catch (e) { log('photo_read_failed', { stage: look, err: errCode(e) }); return UNREAD; }
    finally { clearTimeout(timer); }
  };
  const FIELD_WORD = { name: 'назва', unit: 'одиниця', pack: 'упаковка', price: 'ціна', store: 'магазин' } as const;
  /** Why a price is missing or which lower one was left out, in plain words. */
  const priceLines = (r: Reading, f: Filled, pack: string): string[] => {
    const out: string[] = [];
    if (f.otherPack) out.push(`На фото ${r.pack !== null && r.unit ? `${fmtNeed(r.pack, r.unit)} за ${eur(r.priceCents!)}` : `інша одиниця, ціна ${eur(r.priceCents!)}`}, а в формі ${pack} — тому ціну не вписано.`);
    if (r.doubt) out.push('Ціни на ціннику не сходяться між собою, тому ціну не вписано.');
    if (r.cheaper) {
      const c = eur(r.cheaper.cents); const card = r.cheaper.why === 'card';
      out.push(r.priceCents === null ? `${c} — ціна лише ${card ? 'з карткою магазину' : 'за кілька штук'}. Впишіть звичайну.` : `${card ? 'З карткою магазину' : 'Якщо взяти кілька'} дешевше: ${c}. Тут звичайна ціна.`);
    }
    if (r.loose && f.filled.includes('price')) out.push('Товар на вагу: ціна за 1 кг.');
    return out;
  };
  const packSaid = (v: FormValues) => { const n = parseQty(v.pack); return n && (v.unit === 'g' || v.unit === 'ml' || v.unit === 'pcs') ? fmtNeed(n, v.unit) : v.pack || 'інша одиниця'; };
  const newSay = (r: Reading, f: Filled): ShotSay => {
    if (r.status === 'failed') return { head: 'Не вдалося прочитати фото', lines: ['Впишіть назву, упаковку й ціну самі. Знімок збережеться разом із продуктом.'] };
    if (r.status === 'blank') return { head: 'На фото нічого не прочиталось', lines: ['Сфотографуйте ближче або впишіть дані самі.'] };
    if (r.status === 'other') return { head: 'На фото не видно продукту', lines: ['Сфотографуйте ще раз або впишіть дані самі.'] };
    if (r.status === 'receipt') return { head: 'Схоже, це чек', lines: [html`Щоб узяти з нього ціни: <a href="/receipts/new">Завантажити чек</a>`] };
    const miss = FORM_FIELDS.filter((k) => !f.v[k].trim()).map((k) => FIELD_WORD[k]);
    const lines = priceLines(r, f, packSaid(f.v));
    if (r.priceCents !== null && !f.otherPack && f.v.price.trim() && !f.filled.includes('price') && parseEur(f.v.price) !== r.priceCents) lines.push(`На фото інша ціна: ${eur(r.priceCents)}. Залишено вашу.`);
    if (r.several) lines.unshift(r.name ? 'На фото кілька товарів — узято найпомітніший.' : 'На фото кілька товарів, і не видно, який потрібен. Сфотографуйте один.');
    if (miss.length) lines.unshift(`Не прочиталось: ${miss.join(', ')}. Впишіть самі${f.v.price.trim() ? '' : ' або сфотографуйте цінник'}.`);
    return { head: miss.length ? 'Допишіть, чого не видно на фото' : 'Перевірте й натисніть «Зберегти»', lines };
  };
  const editSay = (r: Reading, f: Filled, was: FormValues): ShotSay => {
    const lines = priceLines(r, f, packSaid(was));
    if (r.priceCents === null && f.v.price.trim() && f.v.price !== was.price) return { head: 'Нову ціну вписано — натисніть «Зберегти»', lines: [was.price ? `Було ${was.price} €, стане ${f.v.price} €.` : `Ціна: ${f.v.price} €.`, ...lines], priced: true };
    if (f.otherPack || r.priceCents === null) return { head: 'Нову ціну не вписано', lines: lines.length ? lines : ['Її не видно на фото. Впишіть самі або сфотографуйте цінник.'], priced: f.otherPack };
    if (f.filled.includes('price')) lines.unshift(was.price ? `Було ${was.price} €, стане ${f.v.price} €.` : `Ціна: ${f.v.price} €.`);
    if (f.filled.includes('pack')) lines.push(`Упаковка: було ${packSaid(was)}, стане ${packSaid(f.v)}.`);
    if (f.filled.includes('store')) lines.push(`Магазин: був ${was.store}, стане ${f.v.store}.`);
    if (r.pack === null) lines.push(`Розмір упаковки на фото не видно — перевірте, що це ${packSaid(f.v)}.`);
    return { head: f.filled.includes('price') ? 'Нову ціну вписано — натисніть «Зберегти»' : f.v.price === was.price ? `Ціна не змінилась: ${was.price} €` : 'Ваша ціна залишилась', lines, priced: true };
  };
  /** A listed product's form as a snapshot opens it: what she typed on «Новий продукт», and what a price tag said there. */
  const onListed = (was: FormValues, s: Shot): FormValues => {
    const tagged = s.reading.priceCents === null && s.read.price ? s.read : {};
    const v = { ...was };
    for (const k of ['unit', 'pack', 'price', 'store'] as const) { const x = s.typed[k] || tagged[k]; if (x) v[k] = x; }
    return v;
  };
  const nameNote = (was: FormValues, typed: Partial<FormValues>) => typed.name && typed.name !== was.name ? [`Вашу назву «${typed.name}» не вписано: у списку цей продукт уже має назву.`] : [];
  // ---------- Lidl cards and found pictures (domain/lidlCards.ts, domain/photoSearch.ts): nothing is taken without a tap, nothing is saved before «Зберегти»
  /** Whose form this is; null when its snapshot is gone, saved already, or its product was deleted. */
  const formOf = (b: Record<string, string>): { p: Product | null; shot: string; s: Shot | null; of: string } | null => {
    const p = /^\d{1,9}$/.test(b.product ?? '') ? getProduct(db, Number(b.product)) ?? null : null; if (b.product && !p) return null;
    if (!b.web_pick) return p ? { p, shot: '', s: null, of: productHolder(p.id) } : null;
    const s = shotProduct(db, b.web_pick) ? null : loadShot(ctx.paths.mediaDir, b.web_pick); return s && { p, shot: b.web_pick, s, of: b.web_pick };
  };
  const lidlAt = (s: Shot | null, at: string | undefined): LidlCandidate | undefined => /^[0-3]$/.test(at ?? '') ? s?.lidl?.[Number(at)] : undefined;
  const gone = (reply: Rep, json: boolean, b: Record<string, string>) => json ? reply.code(410).send({ state: 'gone', say: sayText(GONE).s })
    : productForm(reply, /^\d{1,9}$/.test(b.product ?? '') ? getProduct(db, Number(b.product)) ?? null : null, [], 410, b, undefined, GONE);
  /** What is still missing once a card is in the form. */
  const cardSay = (p: Product | null, v: FormValues): ShotSay => {
    const was = p && storedValues(p);
    if (was) return v.price === was.price || !v.price.trim() ? { head: 'Перевірте й натисніть «Зберегти»', lines: [] }
      : { head: 'Нову ціну вписано — натисніть «Зберегти»', lines: [was.price ? `Було ${was.price} €, стане ${v.price} €.` : `Ціна: ${v.price} €.`, ...(v.pack !== was.pack ? [`Упаковка: було ${packSaid(was)}, стане ${packSaid(v)}.`] : []), ...(v.store !== was.store ? [`Магазин: був ${was.store}, стане ${v.store}.`] : [])] };
    const miss = FORM_FIELDS.filter((k) => !v[k].trim()).map((k) => FIELD_WORD[k]);
    return miss.length ? { head: `Залишилось вписати: ${miss.join(', ')}`, lines: v.price.trim() ? [] : ['Ціну можна сфотографувати на ціннику.'] } : { head: 'Перевірте й натисніть «Зберегти»', lines: [] };
  };
  const shopGone = (store: string, onTag = false) => `${onTag ? 'На ціннику магазин' : 'Обрано магазин'} ${store}, тому ціну з Lidl прибрано.`;
  const cardSrc = (t: Taken, c: LidlCandidate, onTag = false): string => {
    const pk = packFromText(c.pack);
    return t.left === 'photo' ? 'Ціну залишено з фото.' : t.left === 'typed' ? 'Вашу ціну залишено.' : t.left === 'none' ? (t.v.price ? 'Lidl не показує ціни цього товару, тому ціну залишено.' : 'Lidl не показує ціни цього товару. Впишіть її самі або сфотографуйте цінник.')
      : t.left === 'pack' ? `У Lidl ціна за ${fmtNeed(pk!.qty, pk!.unit)}, а в формі ${packSaid(t.v)}, тому ціну не вписано.` : t.left === 'shop' ? shopGone(t.v.store, onTag) : t.net.price ? CARD_PRICE : '';
  };
  const ownShop = (p: Product | null, store: string) => !!p && (store === p.store || storeFor(db, store) === storeFor(db, p.store));
  /** Every price the form may take, the surest for its shop first (settlePrice): the last tag's, the product's own, the tapped card's, the photo's.
   *  `off` = the ones she emptied herself before a card or a tag: they do not come back. */
  const sourcesOf = (p: Product | null, s: Shot | null, at: string | undefined, store: string, off = ''): Source[] => {
    const part = (v: Partial<FormValues>) => ({ unit: v.unit ?? '', pack: v.pack ?? '', price: v.price ?? '' }); const low = (xs: string[]) => [...new Set(xs.map((x) => x.trim().toLowerCase()))];
    const not = (what: string, v: { price: string; unit: string; pack: string }) => `${what} ${v.price} € лише за ${packSaid(v as FormValues)}, тому ціну не вписано.`; const on = (k: string) => !off.split(' ').includes(k);
    const was = p && storedValues(p); const c = lidlAt(s, at); const pk = packFromText(c?.pack); const out: Source[] = []; const shops = (x: string | undefined) => x ? low([x, storeFor(db, x)]) : null;
    if (s?.tag && on('tag')) { const v = part(s.tag); out.push({ kind: 'tag', ...v, shops: shops(s.tag.store), say: `тому повернуто ціну з цінника: ${v.price} €.`, other: v.pack ? not('ціна з цінника', v) : '' }); }
    if (p && was) out.push({ kind: 'own', ...part(was), price: on('own') ? was.price : '', shops: !p.store.trim() ? null : low([p.store, storeFor(db, p.store), ...(ownShop(p, store) ? [store] : [])]), say: `тому повернуто його ціну: ${was.price} € за ${packSaid(was)}.`, other: not('його ціна', was) });
    // a listed product keeps its unit: recipes count in it
    if (c?.priceCents && !(was && pk && pk.unit !== was.unit)) { const v = { unit: pk?.unit ?? '', pack: pk ? num(pk.qty, pk.qty % 1 ? 2 : 0) : '', price: (c.priceCents / 100).toFixed(2).replace('.', ',') }; out.push({ kind: 'card', shops: ['lidl'], ...v, say: '', other: pk ? not('ціна там', v) : '' }); }
    // a tag's price is noted among the photo's values too: it is one source, not two
    const r = s?.tag ? null : s?.read; if (r?.price && on('photo') && !(was && r.unit && r.unit !== was.unit)) { const v = { ...part(r), unit: r.unit || was?.unit || '' }; out.push({ kind: 'photo', ...v, shops: shops(r.store), say: `тому повернуто ціну з фото: ${v.price} €.`, other: r.pack ? not('ціна з фото', v) : '' }); }
    return out;
  };
  const offOf = (b: Record<string, string>) => /^(own|photo|tag)( (own|photo|tag)){0,2}$/.test(b.lidl_off ?? '') ? b.lidl_off : '';
  /** Before a card or a tag fills the price in: the known prices she has emptied. */
  const emptied = (b: Record<string, string>, p: Product | null, s: Shot): string => {
    const off = offOf(b); if (!sheEmptied(formValues(b), b.lidl_gone ?? '')) return off;
    return [...new Set([...off.split(' '), ...sourcesOf(p, s, undefined, b.store ?? '', off).filter((x) => x.price).map((x) => x.kind)])].filter(Boolean).join(' ');
  };
  /** The stored and the photographed values, without a price she emptied. */
  const known = (p: Product | null, s: Shot, off: string) => {
    const gone = off.split(' '); const was = p ? storedValues(p) : undefined; const read = { ...s.read }; if (gone.includes('tag') || (gone.includes('photo') && !s.tag)) delete read.price;
    return { was: was && (gone.includes('own') ? { ...was, price: '' } : was), read };
  };
  /** Who gave a price that stands in the form without a card. */
  const giver = (p: Product | null, s: Shot, price: string) => s.tag?.price === price ? 'tag' : p ? 'own' : 'photo';
  interface Put { t: Taken; gone: string; off: string; src: string }
  /** A card just tapped: no price of another shop or pack is left beside the values. */
  const settled = (t: Taken, b: Record<string, string>, p: Product | null, s: Shot, at: string, off: string, onTag: boolean): Put => {
    const before = putBack(formValues(b), netOf(b), t.v.price, giver(p, s, t.v.price), b.lidl_gone ?? '');
    if (!t.v.store.trim()) return { t, gone: t.net.price ? '' : before, off, src: cardSrc(t, lidlAt(s, at)!, onTag) }; // she emptied the shop: nothing to go by until she picks one
    const r = settlePrice(t.v, t.net, before, sourcesOf(p, s, at, t.v.store, off));
    return { t: { ...t, v: r.v, net: r.net }, gone: r.gone, off, src: FORM_FIELDS.some((k) => r.v[k] !== t.v[k]) ? r.line : cardSrc(t, lidlAt(s, at)!, onTag) };
  };
  // The free Lidl lookup, asked by the page itself; the form never waits for it.
  app.post('/prices/shot/lidl', async (req, reply) => {
    const b = posted(req); const f = formOf(b); if (!f?.s) return gone(reply, wantsJson(req), b);
    await findLidlCards({ db, mediaDir: ctx.paths.mediaDir, plus: plusSearcher(db, ctx.lidlPlus(), ctx.secretKey, ctx.now), limitMs: ctx.photoSearch?.lidlMs }, f.shot);
    if (!wantsJson(req)) return productForm(reply, f.p, [], 200, b);
    return reply.send({ html: String(lidlCards(loadShot(ctx.paths.mediaDir, f.shot)?.lidl, b.lidl ?? '', lidlSmall)) });
  });
  // «Знайти фото в інтернеті»: only a tap gets here. `wait` = the page asks for the search that is already running (a phone drops a long
  // silent request), it never starts one.
  app.post('/prices/photo/search', async (req, reply) => {
    const b = posted(req); const json = wantsJson(req); const f = formOf(b); if (!f) return gone(reply, json, b);
    const d = searchDeps(); const words = oneLine(b.photo_q ?? (f.s ? shotQuery(f.s.reading, oneLine(b.name)) : await productQuery(db, ctx.ai, f.p!, ctx.now())));
    let say: string | Raw = ''; const holdMs = ctx.photoSearch?.holdMs ?? 20_000;
    if (charCount(words) > 400) return json ? reply.code(400).send({ error: SAYS.words }) : productForm(reply, f.p, [], 400, b);
    if (!d.images) say = SAYS.key;
    else if (b.wait === '1') await hold(searching(f.of), holdMs);
    else if (!words) say = SAYS.words;
    else await hold(searchPhotos({ ...d, images: d.images }, f.of, words), json ? holdMs : (ctx.photoSearch?.limitMs ?? 30_000) + 1000);
    if (f.shot && !loadShot(ctx.paths.mediaDir, f.shot)) return gone(reply, json, b);
    const { photo_q: _typed, ...rest } = b; const v = say ? b : rest; const now = foundFor(d, f.of); say ||= foundSays(now);
    if (!json) return productForm(reply, f.p, [], 200, v, undefined, undefined, { find: say });
    return reply.send({ state: now?.state ?? 'idle', html: String(findBody(f.p, f.shot, v)), say: String(html`${say}`) });
  });
  /** A tap on a card (its place, never an address), or «Повернути моє фото». */
  app.post('/prices/photo/take', async (req, reply) => {
    const b = posted(req); const json = wantsJson(req); const f = formOf(b); if (!f) return gone(reply, json, b);
    const answer = (state: 'ok' | 'bad' | 'stale', say: string, over: Record<string, string> = {}, card?: Put) => {
      const v: Record<string, string> = { ...b, ...over };
      const top = card && cardSay(f.p, card.t.v);
      if (!json) return productForm(reply, f.p, [], state === 'stale' ? 409 : 200, v, undefined, top, { find: say, card: card?.src });
      return reply.code(state === 'stale' ? 409 : 200).send({ state, say, pick: v.photo_pick ?? '', on: pictureIn(f.p, f.shot, v)?.key ?? '', pics: String(pairOf(f.p, f.shot, v)),
        ...(card ? { card: { v: card.t.v, net: v.net, lidl: v.lidl, gone: card.gone, off: card.off, back: sourcesOf(f.p, f.s, v.lidl, v.store, card.off), src: card.src, say: String(sayText(top!)) } } : {}) });
    };
    if (b.take === 'mine') return answer('ok', '', { photo_pick: '' });
    const card = cardAt(searchDeps(), f.of, b.take ?? ''); if (!card) return answer('stale', SAYS.stale);
    const name = await takePicture(searchDeps(), f.of, card); const pick: Record<string, string> = name ? { photo_pick: name } : {};
    if (!card.lidl) return name ? answer('ok', 'Нове фото стоїть у формі. Натисніть «Зберегти».', pick) : answer('bad', SAYS.bad);
    const at = card.key.slice(1); const c = lidlAt(f.s, at)!;
    const off = emptied(b, f.p, f.s!); const is = known(f.p, f.s!, off); const onTag = !!b.store && b.store === f.s!.tagStore; // the tag named this shop: a card does not change it
    const r = settled(takeCard(formValues(b), netOf(b), is.read, c, is.was, onTag ? ['store'] : []), b, f.p, f.s!, at, off, onTag);
    return answer('ok', name ? '' : 'Фото товару не завантажилося, решту вписано.', { ...pick, ...r.t.v, net: JSON.stringify(r.t.net), lidl: at, lidl_gone: r.gone, lidl_off: r.off }, r);
  });
  /** A small picture of a found card, through our server: the shop's or search service's address never reaches the browser. */
  app.get('/prices/photo/small/:of/:key', { exposeHeadRoute: false }, async (req, reply) => {
    const { of, key } = req.params as { of: string; key: string };
    const card = SHOT.test(of) || /^p\d{1,9}$/.test(of) ? cardAt(searchDeps(), of, key) : null; if (!card?.image) return reply.code(404).send('');
    return cachedPicture(reply, card.image.thumbnail, async () => {
      const { bytes } = await safeGet(card.image!.thumbnail, 'image/webp,image/png,image/jpeg;q=0.9', MAX_WEB_IMAGE_BYTES, ctx.web); const ext = sniffImage(bytes);
      if (!ext) throw new DomainError('photo', 'not a picture'); return { bytes, ext };
    });
  });
  /** «Зберегти» while the price of a Lidl card stands beside another pack or shop: nothing is saved, the form comes back without that price,
   *  and with the one that stood there before the card. */
  const strayFound = (reply: Rep, b: Record<string, string>) => {
    const f = formOf(b); const v = formValues(b); const { price, ...net } = netOf(b);
    if (b.store_other === '1') v.store = storeFor(db, v.store); // the page knows a typed shop only as typed: «Lidl Setúbal» is looked at again as Lidl
    const r = f?.s ? settlePrice(v, { ...net, ...(price ? { price } : {}) }, b.lidl_gone ?? '', sourcesOf(f.p, f.s, b.lidl, v.store, offOf(b))) : null;
    if (f && r && FORM_FIELDS.some((k) => r.v[k] !== v[k])) {
      const line = `${r.line} ${r.v.price ? 'Перевірте й натисніть «Зберегти».' : 'Впишіть ціну цього магазину або збережіть без ціни.'}`;
      return productForm(reply, f.p, [], 409, { ...b, ...r.v, net: JSON.stringify(r.net), lidl_gone: r.gone }, undefined, { head: r.line.includes(' лише за ') ? 'Ще не збережено: ціна була за іншу упаковку' : v.price && v.price !== price ? 'Ще не збережено: ціна була з іншого магазину' : 'Ще не збережено: ціна була з Lidl', lines: [line] });
    }
    return null;
  };
  const GONE: ShotSay = { head: 'Цього знімка вже немає', lines: ['Він чекає добу. Сфотографуйте товар ще раз.'] };
  app.post('/prices/shot', async (req, reply) => {
    const json = wantsJson(req);
    const refuse = (status: number, message: string, v: Record<string, string> = {}) => json ? reply.code(status).send({ error: message }) : productForm(reply, null, [{ field: 'photo', message }], status, withStore(v));
    const up = await readUpload(req, MAX_OWN_BYTES);
    if ('error' in up) return refuse(up.error, photoError(up.error), up.fields);
    let photo: PreparedPhoto;
    try { photo = await preparePhoto(up.buf); } catch (e) { const f = fieldErrors(e, 'photo'); return refuse(f.status, f.errors[0].message, up.fields); }
    // what she typed on «Новий продукт», before this shot or any earlier one, comes along and wins over the reading
    const typed = typedIn(ctx.paths.mediaDir, withStore(up.fields));
    const file = keepShot(ctx.paths.mediaDir, photo, { reading: await readPhoto(photo, 'pack'), typed }); const url = `/prices/new?shot=${file}`;
    // without JavaScript nobody asks for the Lidl cards later
    if (!json) await hold(findLidlCards({ db, mediaDir: ctx.paths.mediaDir, plus: plusSearcher(db, ctx.lidlPlus(), ctx.secretKey, ctx.now), limitMs: ctx.photoSearch?.lidlMs }, file), 5000);
    return json ? reply.send({ url }) : see(reply, url);
  });
  const shotForm = (reply: Rep, file: string, asNew: boolean) => {
    const done = SHOT.test(file) ? shotProduct(db, file) : undefined;
    if (done) return see(reply, `/prices/${done.id}`);
    const s = loadShot(ctx.paths.mediaDir, file);
    if (!s) return productForm(reply, null, [], 200, {}, undefined, GONE);
    const match = !asNew && s.reading.matchId ? getProduct(db, s.reading.matchId) : undefined;
    if (match) return matchPage(reply, file, s.reading, match);
    const f = fillForm(formValues(s.typed), s.reading);
    const v = { ...f.v, web_pick: file, web_pt: s.reading.namePt };
    return productForm(reply, null, [], 200, v, undefined, newSay(s.reading, f));
  };
  /** The product is in the CRM already: her choice, nothing is changed or merged here. */
  const matchPage = (reply: Rep, file: string, r: Reading, p: Product) => sendHtml(reply, shell(db, { title: 'Схоже, це вже є', active: 'more', body: html`${topbar('Новий продукт', { back: '/prices' })}
<div class="card pad stack narrow"><div class="lidl-chosen web-chosen"><span class="pic"><img src="/prices/web-pick/${file}" alt="Ваш знімок" data-zoom="Ваш знімок"></span><span class="grow"><strong>${r.name || r.namePt}</strong><span class="small muted">${[r.pack && r.unit ? fmtNeed(r.pack, r.unit) : '', r.store, r.priceCents !== null ? eur(r.priceCents) : 'ціни не видно'].filter(Boolean).join(' · ')}</span></span></div>
<h2 class="shot-match">Схоже, це вже є: ${p.name}</h2><div class="prodphoto">${productThumb(p.photo_url, p.name, 'md')}<span class="grow"><strong>${p.name}</strong><br><span class="small muted">${fmtNeed(p.pack_qty, p.base_unit)} · ${p.store} · ${p.price_cents === null ? 'без ціни' : eur(p.price_cents)}</span></span></div>
${button(r.priceCents !== null ? 'Так, оновити ціну' : 'Так, відкрити його', { href: `/prices/${p.id}?shot=${file}`, kind: 'primary', block: true })}${button('Ні, додати як новий', { href: `/prices/new?shot=${file}&new=1`, block: true })}</div>` }));
  const shotOnProduct = (reply: Rep, p: Product, file: string) => {
    if (SHOT.test(file) && shotProduct(db, file)) return see(reply, `/prices/${p.id}`);
    const s = loadShot(ctx.paths.mediaDir, file);
    if (!s) return productForm(reply, p, [], 200, {}, undefined, GONE);
    const was = storedValues(p);
    const f = fillForm(onListed(was, s), s.reading, was); const first = editSay(s.reading, f, was);
    const v = { ...f.v, web_pick: file, shot_photo: p.photo_off ? '' : '1' };
    return productForm(reply, p, [], 200, v, undefined, { ...first, lines: [...first.lines, ...nameNote(was, s.typed)] });
  };
  /** The second shot, of the price tag: fills what is still empty. The picture itself is not kept. */
  app.post('/prices/tag', async (req, reply) => {
    const json = wantsJson(req);
    const up = await readUpload(req, MAX_OWN_BYTES);
    const b = withStore(up.fields);
    const p = /^\d{1,9}$/.test(b.product ?? '') ? getProduct(db, Number(b.product)) ?? null : null;
    const refuse = (status: number, message: string) => json ? reply.code(status).send({ error: message }) : productForm(reply, p, [{ field: 'tag', message }], status, b);
    if ('error' in up) return refuse(up.error, photoError(up.error));
    let photo: PreparedPhoto;
    try { photo = await preparePhoto(up.buf); } catch (e) { const f = fieldErrors(e, 'tag'); return refuse(f.status, f.errors[0].message); }
    let r = await readPhoto(photo, 'tag', [b.name, b.web_pt, b.pack && b.unit ? `${b.pack} ${b.unit}` : ''].filter(Boolean).join(', ')); const shown = r;
    const s0 = loadShot(ctx.paths.mediaDir, b.web_pick); const posted = formValues(b); const net = netOf(b); const c = lidlAt(s0, b.lidl); const off0 = s0 ? emptied(b, p, s0) : '';
    const is = s0 ? known(p, s0, off0) : { was: p ? storedValues(p) : undefined, read: {} as Partial<FormValues> }; const was = is.was;
    const dark = r.status === 'failed' || (r.priceCents === null && !r.store && (r.pack === null || !!p));
    // what a Lidl card filled gives way to the tag; what the tag does not say comes back from the same card below
    const from = dark ? { ...posted } : withoutNet(posted, net, is.read, was); const before = { ...from };
    // the photo or an earlier tag said it, not she
    if (!dark && s0) { if (r.store && from.store === is.read.store) from.store = ''; if (r.priceCents !== null && from.price === is.read.price) from.price = ''; }
    // her shop is another one than the tag's: that price, pack and shop are not for this form
    const shopOf = (x: string) => storeFor(db, x).toLowerCase(); const away = !dark && !!r.store && !!from.store.trim() && from.store !== was?.store && shopOf(from.store) !== shopOf(r.store);
    const seen = r.priceCents; if (away || dark) r = { ...r, priceCents: null, pack: null, unit: null, store: '' };
    if (r.pack === null && net.pack) r = { ...r, unit: null };
    const f = fillForm(from, r, was);
    const hers = (dark ? withoutNet(posted, net, is.read, was) : from).price.trim(); const own = !!hers && hers !== (was?.price ?? ''); // the card's price is not hers
    const priced = !own && !f.otherPack && r.priceCents !== null;
    if (!priced && !f.v.price.trim()) f.v.price = before.price; if (!f.v.store.trim()) f.v.store = before.store;
    // only the shop is readable, and the product is listed: the shop is the tag's, its price is settled below
    if (p && r.store && seen === null && !away && from.store !== r.store && (!from.store.trim() || from.store === was?.store)) { f.v.store = r.store; if (!f.filled.includes('store')) f.filled.push('store'); }
    const onTag = !!r.store && f.v.store === r.store;
    noteRead(ctx.paths.mediaDir, b.web_pick, f, priced ? { price: f.v.price } : {}, // also a price equal to the stored one: the tag said it
      priced ? { price: f.v.price, unit: f.v.unit, pack: r.pack === null ? '' : f.v.pack, store: onTag ? r.store : '' } : undefined, onTag ? r.store : undefined);
    const lines = priceLines(r, f, packSaid(from));
    if (away && seen !== null) lines.push(`На ціннику магазин ${shown.store}, а в формі ${posted.store}, тому ціну ${eur(seen)} не вписано.`);
    const head = own ? 'Ціну ви вже вписали, її не змінено.' : priced ? `Ціна ${eur(r.priceCents!)}. Перевірте й натисніть «Зберегти».`
      : r.status === 'failed' ? 'Не вдалося прочитати цінник. Сфотографуйте ще раз або впишіть ціну самі.'
      : lines.length ? '' : 'Ціну на знімку не видно. Сфотографуйте цінник ближче або впишіть ціну самі.';
    if (priced && p && f.filled.includes('pack')) lines.push(`Упаковка: було ${packSaid(storedValues(p))}, стане ${packSaid(f.v)}.`);
    if (priced && p && f.filled.includes('store')) lines.push(`Магазин: був ${was!.store}, стане ${f.v.store}.`);
    const pt = !p && !b.web_pt?.trim() ? r.namePt : '';
    const s = loadShot(ctx.paths.mediaDir, b.web_pick); const k = s ? tagPut(s) : null; const v = k?.t.v ?? f.v;
    if (json) return reply.send({ priced, say: [head, ...lines].filter(Boolean).join(' '), fill: { ...Object.fromEntries(f.filled.map((k) => [k, f.v[k]])), ...(pt ? { web_pt: pt } : {}) },
      ...(k ? { card: { v, net: JSON.stringify(k.t.net), lidl: b.lidl ?? '', gone: k.gone, off: k.off, back: sourcesOf(p, s, b.lidl, v.store, k.off), src: k.src, say: c ? String(sayText(cardSay(p, v))) : '', same: dark } } : {}) });
    return productForm(reply, p, [], 200, { ...b, ...v, net: JSON.stringify(k?.t.net ?? {}), lidl_gone: k?.gone ?? '', lidl_off: k?.off ?? '', ...(pt ? { web_pt: pt } : {}) }, undefined, { head: head || lines.shift() || '', lines, priced }, { card: k?.src });
    /** The tag's answer through the one rule (settlePrice): the tag is one more source, an unreadable one leaves everything as it was. */
    function tagPut(s: Shot): Put {
      const off = priced ? off0.split(' ').filter((x) => x !== 'tag').join(' ') : dark ? offOf(b) : off0; let t: Taken = { v: f.v, net: {}, left: null };
      if (dark) t = { v: f.v, net, left: null };
      else if (c) {
        const held: (keyof FormValues)[] = [...f.filled, ...(priced ? ['price' as const, ...(r.pack === null ? [] : ['pack' as const])] : []), ...(onTag ? ['store' as const] : [])];
        t = keepCard(posted, net, f.v, takeCard(f.v, {}, is.read, c, was, held)); if (priced) { const { price: _card, ...rest } = t.net; t = { ...t, v: { ...t.v, price: f.v.price }, net: rest }; }
      }
      // the shop changed under a stored or photographed price: the tag did that, not she
      const moved = !dark && !!t.v.price.trim() && t.v.price === posted.price && !t.net.price && t.v.store !== posted.store && (t.v.price === was?.price || t.v.price === is.read.price);
      const gone = priced ? 'tag' : dark ? b.lidl_gone ?? '' : moved && !b.lidl_gone ? giver(p, s, t.v.price) : putBack(posted, net, t.v.price, giver(p, s, t.v.price), b.lidl_gone ?? '');
      if (!t.v.store.trim()) return { t, gone: t.net.price ? '' : gone, off, src: priced ? 'Ціна з цінника.' : c && !dark ? cardSrc(t, c, onTag) : '' };
      const q = settlePrice(t.v, t.net, gone, sourcesOf(p, s, b.lidl, t.v.store, off)); const next: Taken = { ...t, v: q.v, net: q.net };
      const other = q.v.price !== posted.price || FORM_FIELDS.some((x) => q.v[x] !== t.v[x]); const card = c && !dark ? cardSrc(t, c, onTag) : '';
      const line = priced || q.from === 'card' || dark ? q.line : other && q.from !== 'hers' ? q.line : card === CARD_PRICE ? q.line : card;
      return { t: next, gone: q.gone, off, src: onTag ? line.replace('Обрано магазин', 'На ціннику магазин') : line };
    }
  });
  /** «Зберегти» on a form opened from a snapshot: one product per snapshot, however many times the form is sent. */
  const saveFromShot = async (reply: Rep, b: Record<string, string>, x: ReturnType<typeof productInput>) => {
    const file = b.web_pick;
    const done = shotProduct(db, file);
    if (done) {
      const same = done.name === x.name && done.base_unit === x.unit && done.pack_qty === x.pack && done.price_cents === x.price && done.store === x.store;
      if (same) return see(reply, `/prices/${done.id}?t=added`);
      return productForm(reply, done, [], 409, { ...formValues(b) }, undefined, { head: `Цей знімок уже збережено: ${done.name}`, lines: ['Ваші зміни вписано нижче. Натисніть «Зберегти», щоб змінити цей продукт.'] });
    }
    const photo = photoFor(file, b); const card = cardOf(b, x);
    const pt = oneLine(b.web_pt).slice(0, 120);
    const id = db.transaction(() => {
      const pid = createProduct(db, { name: x.name, base_unit: x.unit!, pack_qty: x.pack, store: x.store, price_cents: x.price, price_date: x.price !== null ? today() : null }, ctx.now());
      if (pt) db.prepare('INSERT INTO product_names(product_id, store, pt_name, last_seen) VALUES (?, ?, ?, NULL) ON CONFLICT DO NOTHING').run(pid, x.store, pt);
      markShotSaved(db, file, pid, ctx.now());
      return pid;
    })();
    const kept = takeShot(id, file, photo); if (card) await adoptPlusCandidate(photoDeps(), id, card, true);
    return see(reply, `/prices/${id}?t=added${!kept ? '_no_photo' : photo?.instead ? '_my_photo' : ''}`);
  };
  /** The Lidl card she took, when the saved product still is that one: it gets the Lidl link, as from the Lidl search of the form. */
  const cardOf = (b: Record<string, string>, x: { store: string; unit?: string; pack: number }, unit = x.unit) => {
    const c = lidlAt(SHOT.test(b.web_pick ?? '') && !shotProduct(db, b.web_pick) ? loadShot(ctx.paths.mediaDir, b.web_pick) : null, b.lidl);
    return c && sameAsCard({ store: x.store, unit, pack: x.pack }, c) ? c : null;
  };
  type Photo = Pick<PreparedPhoto, 'bytes' | 'ext'>; type PhotoSaid = 'saved' | 'saved_my_photo' | 'saved_no_photo';
  const extOf = (f: string) => path.extname(f).slice(1) as PreparedPhoto['ext'];
  const takenPhoto = (file: string, b: Record<string, string>): Photo | null => {
    const took = takenPicture(ctx.paths.mediaDir, file, b.photo_pick);
    try { return took && { bytes: fs.readFileSync(took.path), ext: extOf(took.name) }; } catch { return null; }
  };
  /** The photo the form shows as the product's: the picture she took, else her snapshot (`instead` = the taken picture is gone). */
  const photoFor = (file: string, b: Record<string, string>): (Photo & { instead?: boolean }) | null => {
    const took = takenPhoto(file, b); if (took) return took;
    const bytes = shotBytes(ctx.paths.mediaDir, file); return bytes && { bytes, ext: extOf(file), instead: !!b.photo_pick };
  };
  const takeShot = (id: number, file: string, photo: Photo | null): boolean => {
    if (!photo) return false;
    try { storeOwnPhoto(photoDeps(), id, photo); dropShot(ctx.paths.mediaDir, file); return true; }
    catch (e) { log('shot_photo_failed', { err: errCode(e) }); return false; }
  };
  /** An existing product opened from a snapshot and saved: the shop's photo she took, or the snapshot if she left it ticked and
   *  there is no own photo, becomes its photo. An own photo added meanwhile elsewhere stays. Returns the word for the list: what was saved. */
  const shotPhotoFor = (id: number, b: Record<string, string>): PhotoSaid => {
    const file = b.web_pick;
    if (shotProduct(db, file)) return 'saved'; // the same form sent again
    const now = getProduct(db, id); const own = now?.photo_source === 'own';
    const wanted = b.photo_pick ? !own || now?.photo_url === b.photo_was : b.shot_photo === '1' && !own;
    let photo = wanted ? photoFor(file, b) : null;
    // the taken picture is gone: her snapshot never replaces a photo she already had, unless she ticked it
    if (photo?.instead && now?.photo_url && (own || b.shot_photo !== '1')) photo = null;
    markShotSaved(db, file, id, ctx.now());
    if (!wanted) { dropShot(ctx.paths.mediaDir, file); return 'saved'; }
    return !takeShot(id, file, photo) ? 'saved_no_photo' : photo?.instead ? 'saved_my_photo' : 'saved';
  };
  /** A listed product saved with a found picture, without a snapshot. An own photo added meanwhile elsewhere stays. */
  const foundPhotoFor = (id: number, b: Record<string, string>): boolean => {
    if (!b.photo_pick) return true;
    const of = productHolder(id); const now = getProduct(db, id); const took = takenPicture(ctx.paths.mediaDir, of, b.photo_pick);
    if (now?.photo_source === 'own' && now.photo_url !== b.photo_was) { dropKept(ctx.paths.mediaDir, of); return true; }
    if (!took) return false;
    try { storeOwnPhoto(photoDeps(), id, { bytes: fs.readFileSync(took.path), ext: extOf(took.name) }); dropKept(ctx.paths.mediaDir, of); return true; }
    catch (e) { log('found_photo_failed', { err: errCode(e) }); return false; }
  };
  app.get('/prices/lidl-img', { exposeHeadRoute: false }, async (req, reply) => {
    let u: URL; try { u = new URL(String(q(req).u ?? '')); } catch { return reply.code(400).send(''); }
    if (u.protocol !== 'https:' || !isLidlPlusHost(u.hostname)) return reply.code(400).send('');
    return cachedPicture(reply, u.toString(), () => ctx.lidl.image(u.toString(), { lidlPlus: true }));
  });
  const cachedPicture = async (reply: Rep, address: string, download: () => Promise<{ bytes: Buffer; ext: string }>) => {
    // a disk cache (media/lidl-cache, newest 400 files): a repeated search shows its pictures at once
    const dir = path.join(ctx.paths.mediaDir, 'lidl-cache');
    const key = createHash('sha256').update(address).digest('hex').slice(0, 32);
    const send = (bytes: Buffer, ext: string) => reply.header('Content-Type', ext === 'jpg' ? 'image/jpeg' : `image/${ext}`).header('Cache-Control', 'private, max-age=604800').header('X-Content-Type-Options', 'nosniff').send(bytes);
    for (const ext of ['png', 'jpg', 'webp']) {
      try { return send(fs.readFileSync(path.join(dir, `${key}.${ext}`)), ext); } catch { /* not cached */ }
    }
    try {
      const img = await download();
      try {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        fs.writeFileSync(path.join(dir, `${key}.${img.ext}`), img.bytes, { mode: 0o600 });
        const files = fs.readdirSync(dir).filter((f) => !/^(web|shot|find)-/.test(f)); // a picture waiting for its form is not a cached one
        if (files.length > 400) {
          files.map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => a.t - b.t).slice(0, files.length - 400)
            .forEach((x) => fs.rmSync(path.join(dir, x.f), { force: true }));
        }
      } catch (e) { log('lidl_img_cache_failed', { err: errCode(e) }); }
      return send(img.bytes, img.ext);
    } catch { return reply.code(502).send(''); }
  };
  app.get('/prices/:id', async (req, reply) => { const p = getProduct(db, idParam(req)); if (!p) throw new DomainError('not_found', 'Продукт не знайдено', 404); if (q(req).shot) return shotOnProduct(reply, p, q(req).shot); return productForm(reply, p, [], 200, {}, q(req).t); });
  const one = <T extends { store: string }>(x: T): T => ({ ...x, store: storeFor(db, x.store) });
  app.post('/prices', async (req, reply) => {
    const b = posted(req);
    { const pk = plusPick(b); if (pk && !String(b.name ?? '').trim()) b.name = ukNameFor(db, pk.title, b.plus_q); }
    try {
      const x = one(productInput(b, { create: true, defaultStore: 'Інше' }));
      if (SHOT.test(b.web_pick ?? '')) return strayFound(reply, b) ?? await saveFromShot(reply, b, x);
      const id = createProduct(db, { name: x.name, base_unit: x.unit!, pack_qty: x.pack, store: x.store, price_cents: x.price, price_date: x.price !== null ? today() : null }, ctx.now());
      const pick = plusPick(b);
      if (pick) await adoptPlusCandidate(photoDeps(), id, pick);
      // «Знайти в інтернеті»: the shop's photo becomes the product's own photo, the shop's title its name there
      const wp = !pick && b.web_pick ? webPickPath(b.web_pick) : null;
      if (wp) {
        try { await saveOwnPhoto(photoDeps(), id, fs.readFileSync(wp)); fs.rmSync(wp, { force: true }); }
        catch (e) { log('web_pick_photo_failed', { err: errCode(e) }); }
      }
      const wpt = String(b.web_pt ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
      if (!pick && wpt) db.prepare('INSERT INTO product_names(product_id, store, pt_name, last_seen) VALUES (?, ?, ?, NULL) ON CONFLICT DO NOTHING').run(id, x.store, wpt);
      return see(reply, `/prices/${id}?t=added`);
    } catch (e) { const f = fieldErrors(e, 'name'); return productForm(reply, null, f.errors, f.status, b); }
  });
  app.post('/prices/:id', async (req, reply) => {
    const p = getProduct(db, idParam(req)); if (!p) throw new DomainError('not_found', 'Продукт не знайдено', 404);
    const b: Record<string, string> = { ...posted(req), product: String(p.id) };
    try {
      const x = one(productInput(b, { defaultStore: 'Інше', current: p }));
      if (SHOT.test(b.web_pick ?? '')) { const back = strayFound(reply, b); if (back) return back; }
      // switched from шт to г/мл with the pack left at «1»: a 1 g pack is never meant, 1 kg / 1 l is
      const pack = x.unit !== p.base_unit && x.unit !== 'pcs' && x.pack === 1 && p.pack_qty === 1 ? 1000 : x.pack;
      updateProduct(db, p.id, { name: x.name, base_unit: x.unit, pack_qty: pack, store: x.store, price_cents: x.price }, today(), ctx.now());
      const card = cardOf(b, { store: x.store, pack }, x.unit ?? p.base_unit); const said: PhotoSaid = SHOT.test(b.web_pick ?? '') ? shotPhotoFor(p.id, b) : foundPhotoFor(p.id, b) ? 'saved' : 'saved_no_photo';
      if (card) await adoptPlusCandidate(photoDeps(), p.id, card, true);
      // picked in the form's Lidl search: the Lidl link and photo, as for a new product; an own photo stays
      const pick = SHOT.test(b.web_pick ?? '') || x.store !== 'Lidl' ? null : plusPick(b);
      if (pick) await adoptPlusCandidate(photoDeps(), p.id, pick);
      return seeBack(reply, b.back, '/prices', said);
    }
    catch (e) { const f = fieldErrors(e, 'name'); return productForm(reply, p, f.errors, f.status, b); }
  });
  // bulk delete (owner 2026-12-13): products used in recipes are kept and named on the list
  app.post('/prices/delete', async (req, reply) => {
    const ids = [...new Set(bodyAll(req, 'id').map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 1000);
    if (!ids.length) return see(reply, '/prices?t=nothing_selected');
    const kept: number[] = []; let n = 0;
    for (const id of ids) {
      if (!getProduct(db, id)) continue;
      try { deleteProductWithPhoto({ db, mediaDir: ctx.paths.mediaDir }, id); n++; }
      catch (e) { if (e instanceof DomainError && e.code === 'product_in_use') kept.push(id); else throw e; }
    }
    log('products_bulk_deleted', { count: n, kept: kept.length });
    return see(reply, `/prices?t=${n ? 'deleted' : 'nothing_deleted'}${kept.length ? `&kept=${kept.slice(0, 50).join(',')}` : ''}`);
  });
  const keptBanner = (kept: string | undefined) => {
    const names = (kept ?? '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 50).map((id) => getProduct(db, id)?.name).filter(Boolean) as string[];
    return names.length ? banner('warn', `Не видалено — є в рецептах або в активних замовленнях: ${names.join(', ')}. Спершу приберіть їх звідти.`) : '';
  };
  app.post('/prices/:id/delete', async (req, reply) => { deleteProductWithPhoto({ db, mediaDir: ctx.paths.mediaDir }, idParam(req)); return seeBack(reply, body(req).back, '/prices', 'deleted'); });

  // ---------- Product photos (lidl.pt search on demand, candidate choice, «Без фото», own photo)
  const photoDeps = () => ({ db, lidl: ctx.lidl, mediaDir: ctx.paths.mediaDir, now: ctx.now, plus: plusSearcher(db, ctx.lidlPlus(), ctx.secretKey, ctx.now), plusPrice: plusPricer(db, ctx.lidlPlus(), ctx.secretKey, ctx.now) });
  const product404 = (id: number) => { const p = getProduct(db, id); if (!p) throw new DomainError('not_found', 'Продукт не знайдено', 404); return p; };
  app.post('/prices/:id/photo/find', async (req, reply) => {
    const p = product404(idParam(req));
    const r = await findPhoto(photoDeps(), p.id, { manual: true });
    const kept = r === 'found' && getProduct(db, p.id)?.photo_source === 'own';
    return see(reply, `/prices/${p.id}?t=${kept ? 'photo_kept' : `photo_${r === 'found' ? 'found' : r}`}#photo`);
  });
  app.post('/prices/:id/photo/choose', async (req, reply) => {
    const p = product404(idParam(req));
    try { await chooseCandidate(photoDeps(), p.id, String(body(req).url ?? '')); return see(reply, `/prices/${p.id}?t=photo_chosen#photo`); }
    catch (e) { const f = fieldErrors(e, 'url'); return productForm(reply, getProduct(db, p.id)!, f.errors, f.status); }
  });
  app.post('/prices/:id/photo/none', async (req, reply) => {
    const p = product404(idParam(req));
    setNoPhoto(photoDeps(), p.id);
    return see(reply, `/prices/${p.id}?t=photo_off#photo`);
  });
  app.post('/prices/:id/photo/upload', async (req, reply) => {
    const p = product404(idParam(req));
    const up = await readUpload(req, MAX_OWN_BYTES);
    if ('error' in up) return wantsJson(req) ? reply.code(up.error).send({ error: photoError(up.error) }) : productForm(reply, p, [{ field: 'photo', message: photoError(up.error) }], up.error);
    try {
      await saveOwnPhoto(photoDeps(), p.id, up.buf);
      return wantsJson(req) ? reply.send({ url: `/prices/${p.id}?t=photo_own#photo`, photo: getProduct(db, p.id)?.photo_url ?? '' }) : see(reply, `/prices/${p.id}?t=photo_own#photo`);
    }
    catch (e) { const f = fieldErrors(e, 'photo'); return wantsJson(req) ? reply.code(f.status).send({ error: f.errors[0].message }) : productForm(reply, p, f.errors, f.status); }
  });

  // ---------- Receipts
  app.get('/receipts', async (req, reply) => {
    const rows = db.prepare('SELECT * FROM receipts ORDER BY id DESC LIMIT 100').all() as { id: number; store: string; purchased_at: string | null; status: string; total_cents: number | null; online: number; fees_cents: number; source: string }[];
    const body2 = html`${topbar('Чеки', { back: '/more', right: button('Завантажити чек', { href: '/receipts/new', kind: 'primary', sm: true }) })}
${rows.length ? html`<div class="list">${rows.map((r) => html`<a class="row" href="/receipts/${r.id}"><span class="ico ${r.status === 'draft' ? 'warn' : 'ok'}">${icon('receipt', 18)}</span><span class="grow"><strong>${r.store || 'Магазин?'}</strong>${r.online ? html` ${chip('онлайн')}` : ''}<span class="sub">${r.purchased_at ? ukDayShort(r.purchased_at) : 'без дати'} · ${r.source === 'lidl' ? 'Lidl Plus' : 'завантажено'}${r.fees_cents ? ` · доставка й збори ${eur(r.fees_cents)}` : ''}</span></span>
${r.status === 'draft' ? chip('перевірити', 'warn') : r.status === 'applied' ? chip('застосовано', 'ok') : chip('скасовано')}<span class="num">${r.total_cents === null ? '' : eur(r.total_cents)}</span></a>`)}</div>` : empty('Чеків ще немає', 'Сфотографуйте чек з будь-якого магазину або завантажте PDF чи скриншот онлайн-замовлення.', button('Завантажити чек', { href: '/receipts/new', kind: 'primary' }))}`;
    return sendHtml(reply, shell(db, { title: 'Чеки', active: 'more', body: body2, toast: q(req).t }));
  });
  const uploadPage = (reply: Rep, errors: FieldErr[], status = 200) => sendHtml(reply, shell(db, {
    title: (errors.length ? 'Помилка: ' : '') + 'Завантажити чек', active: 'more', error: errors.length > 0, body: html`${topbar('Завантажити чек', { back: '/receipts' })}
<form method="post" action="/receipts" enctype="multipart/form-data" class="card pad stack narrow">${errorSummary(errors)}
<p class="small muted">Будь-який магазин або онлайн-замовлення: фото, скан, PDF, скриншот чи лист-підтвердження. Доставка й сервісний збір записуються окремою витратою.</p>
${fileDrop({ id: 'rf', name: 'file', accept: 'image/*,application/pdf,.eml,.txt', title: 'Чек з будь-якого магазину або онлайн-замовлення', text: 'Фото паперового чека, скан, PDF, скриншот чи лист-підтвердження. Можна перетягнути файл сюди.', camera: 'Сфотографувати чек', choose: 'Обрати файл (фото, PDF, скриншот)', errors })}
${button('Розпізнати', { kind: 'dark', block: true, attrs: 'data-busy="Розпізнаю чек…"' })}</form>` }), status);
  app.get('/receipts/new', async (_req, reply) => uploadPage(reply, []));
  app.post('/receipts', async (req, reply) => {
    const up = await readUpload(req, RECEIPT_MAX_BYTES);
    if ('error' in up) return uploadPage(reply, [{ field: 'file', message: up.error === 413 ? 'Файл завеликий — до 31 МБ' : 'Не вдалося прочитати файл — оберіть його ще раз' }], up.error);
    let buf = up.buf;
    if (!buf.length) return uploadPage(reply, [{ field: 'file', message: 'Оберіть файл чека' }], 400);
    let kind = sniff(buf);
    const isText = !kind && /\.(eml|txt)$/i.test(up.filename) && !buf.subarray(0, 2048).includes(0);
    if (!isText && (!kind || !IMAGE_OR_PDF.includes(kind))) return uploadPage(reply, [{ field: 'file', message: 'Підходять фото (JPG, PNG, WebP, HEIC), PDF або лист (.eml, .txt)' }], 415);
    if (kind === 'heic') {
      // iPhone photos: stored and sent to OpenAI as JPEG (spec §4); OpenAI does not read HEIC
      try { buf = await heicToJpeg(buf); kind = 'jpeg'; }
      catch (e) { log('heic_convert_failed', { err: errCode(e) }); return uploadPage(reply, [{ field: 'file', message: 'Не вдалося відкрити фото HEIC — збережіть його як JPG або зробіть скриншот і спробуйте ще раз' }], 400); }
    }
    const ext = isText ? 'txt' : kind === 'jpeg' ? 'jpg' : kind!;
    const rel = path.join('receipts', `${randomUUID()}.${ext}`);
    fs.mkdirSync(path.join(ctx.paths.mediaDir, 'receipts'), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(ctx.paths.mediaDir, rel), buf, { mode: 0o600 });
    try {
      const id = await draftFromUpload(db, ctx.ai, buf, isText ? 'text/plain' : MIME[kind!], rel, ctx.now());
      return see(reply, `/receipts/${id}?t=draft`);
    } catch (e) {
      log('receipt_parse_failed', { err: errCode(e) });
      return uploadPage(reply, [{ field: 'file', message: 'Не вдалося прочитати чек — спробуйте чіткіше фото або PDF.' }], 503);
    }
  });
  const receiptPage = (req: Req, reply: Rep, id: number, errors: FieldErr[] = [], status = 200) => {
    const { r, lines } = getReceipt(db, id);
    const products = listProducts(db);
    const draft = r.status === 'draft';
    const fees = lines.filter((l) => l.is_fee);
    const used = lines.filter((l) => !l.is_fee && !l.skipped);
    const skipped = lines.filter((l) => !l.is_fee && l.skipped);
    const lineRow = (l: typeof lines[number]) => html`<div class="row"><span class="grow"><strong lang="pt">${l.raw}</strong><span class="sub">${l.name}${l.pack_qty ? ` · ${fmtNeed(l.pack_qty, l.base_unit ?? 'pcs')}` : ''}</span>
${draft ? html`<label class="sr-only" for="lp-${l.id}">Продукт для ${l.raw}</label><select id="lp-${l.id}" name="p_${l.id}"><option value="">${l.skipped ? '—' : 'Новий продукт'}</option>${products.map((p) => html`<option value="${p.id}" ${l.product_id === p.id ? raw('selected') : ''}>${p.name}</option>`)}</select>
${!l.skipped && !l.product_id ? html`<label class="small"><input type="checkbox" name="new_${l.id}" value="1" ${l.add_new ? raw('checked') : ''}> додати як новий продукт</label>` : ''}` : l.product_id ? html`<span class="small">→ ${getProduct(db, l.product_id)?.name ?? ''}</span>` : ''}</span>
<span class="num">${eur(l.price_cents)}</span>${draft ? (l.skipped ? button('Це інгредієнт', { sm: true, name: 'unskip', value: String(l.id), kind: 'ghost' }) : button('Пропустити', { sm: true, name: 'skip', value: String(l.id), kind: 'ghost' })) : ''}</div>`;
    const body2 = html`${topbar(r.store || 'Чек', { back: '/receipts', sub: r.status === 'draft' ? 'Перевірте й застосуйте' : r.status === 'applied' ? 'Застосовано' : 'Скасовано' })}
<form method="post" action="/receipts/${id}" class="stack">${errorSummary(errors)}
<div class="card pad grid3">${storePicker(db, { value: r.store, errors, disabled: !draft })}
${field({ name: 'date', label: 'Дата', type: 'date', value: r.purchased_at ?? '', errors, attrs: draft ? '' : 'disabled' })}
<div class="stat"><span class="label">Сума</span><strong>${r.total_cents === null ? '—' : eur(r.total_cents)}</strong>${r.online ? chip('онлайн-замовлення') : ''}</div></div>
${section(`Продукти (${used.length})`, html`<div class="list">${used.map(lineRow)}</div>`)}
${fees.length ? section('Доставка і збори — окрема витрата', html`<div class="list">${fees.map((l) => html`<div class="row"><span class="grow" lang="pt">${l.raw}</span><span class="num">${eur(l.price_cents)}</span></div>`)}</div><p class="small muted">Не входить у ціни продуктів. Видно в аналітиці як «Доставка і збори».</p>`) : ''}
${skipped.length ? html`<details><summary>Пропущено (${skipped.length})</summary><div class="list">${skipped.map(lineRow)}</div></details>` : ''}
${draft ? html`<div class="hstack">${button('Зберегти зміни', { name: 'op', value: 'save' })}${button('Оновити ціни', { kind: 'primary', name: 'op', value: 'apply' })}</div>` : ''}</form>`;
    return sendHtml(reply, shell(db, { title: (errors.length ? 'Помилка: ' : '') + 'Чек', active: 'more', body: body2, toast: q(req).t, error: errors.length > 0 }), status);
  };
  app.get('/receipts/:id', async (req, reply) => receiptPage(req, reply, idParam(req)));
  app.post('/receipts/:id', async (req, reply) => {
    const id = idParam(req); const b = posted(req);
    try {
      if (b.store_other === '1' && !b.store) throw new DomainError('store', 'Впишіть назву магазину', 400, 'store');
      const { lines } = getReceipt(db, id);
      const edits = lines.filter((l) => !l.is_fee).map((l) => {
        const e: { id: number; productId?: number | null; skipped?: boolean; addNew?: boolean } = { id: l.id };
        if (`p_${l.id}` in b) e.productId = b[`p_${l.id}`] ? Number(b[`p_${l.id}`]) : null;
        if (b.skip === String(l.id)) e.skipped = true;
        // «Це інгредієнт» on an unknown line: it becomes a new product like the other unknown ingredients
        if (b.unskip === String(l.id)) { e.skipped = false; if (!l.product_id && l.price_cents > 0) e.addNew = true; }
        if (!l.skipped && b.skip !== String(l.id)) e.addNew = b[`new_${l.id}`] === '1';
        return e;
      });
      editDraft(db, id, { store: b.store, date: b.date || undefined, lines: edits });
      if (b.op === 'apply') { const r = applyReceipt(db, id, ctx.now()); return see(reply, `/receipts/${id}?t=applied&u=${r.updated}`); }
      return see(reply, `/receipts/${id}?t=saved`);
    } catch (e) { const f = fieldErrors(e, 'date'); return receiptPage(req, reply, id, f.errors, f.status); }
  });

  // ---------- Shopping
  const UNIT_WORD: Record<string, string> = { g: 'г', ml: 'мл', pcs: 'шт' };
  /** «Є вдома» on a shopping row: a disclosure with the amount at home (works without JS) */
  function homeForm(i: ShopList['groups'][number]['items'][number], kind: string, r: { from: string; to: string }) {
    const shown = i.homeQty <= 0 ? '' : String(Math.round(i.homeQty * 100) / 100).replace('.', ',');
    const label = i.homeQty <= 0 ? 'Є вдома' : i.atHome ? 'Вдома: усе' : `Вдома: ${fmtNeed(i.homeQty, i.baseUnit)}`;
    return html`<details class="home" name="home"><summary class="btn sm ghost">${label}</summary><form method="post" action="/shopping/home" class="stack">
<input type="hidden" name="product" value="${i.productId}"><input type="hidden" name="need" value="${i.need}"><input type="hidden" name="back" value="${kind}">${kind === 'custom' ? html`<input type="hidden" name="from" value="${r.from}"><input type="hidden" name="to" value="${r.to}">` : ''}
<div class="field"><label for="home-${i.productId}">Скільки є вдома, ${UNIT_WORD[i.baseUnit] ?? ''}</label><input id="home-${i.productId}" name="qty" type="text" inputmode="decimal" autocomplete="off" value="${shown}"></div>
<div class="row">${button('Зберегти', { sm: true, kind: 'primary' })}<button class="btn sm" type="submit" name="all" value="1">Усе є</button>${i.homeQty > 0 ? html`<button class="btn sm ghost" type="submit" name="none" value="1">Нічого</button>` : ''}</div></form></details>`;
  }
  // «Інше»: free items, in every period, at the top (spec 2026-12-18 decision 16)
  function freeBlock(kind: string, r: { from: string; to: string }, errors: FieldErr[], vals: Record<string, string>): Raw {
    const items = listFree(db, ctx.now());
    const back = html`<input type="hidden" name="back" value="${kind}">${kind === 'custom' ? html`<input type="hidden" name="from" value="${r.from}"><input type="hidden" name="to" value="${r.to}">` : ''}`;
    return section('Інше', html`<div class="card pad stack free" id="free">${errorSummary(errors)}
${items.length ? html`<ul class="list free-list">${items.map((i) => html`<li class="row ${i.bought_day ? 'done' : ''}">
<form method="post" action="/shopping/free/${i.id}/bought" class="inline">${back}<input type="hidden" name="value" value="${i.bought_day ? 0 : 1}"><button class="check" type="submit" aria-pressed="${!!i.bought_day}" aria-label="${i.bought_day ? 'Не куплено' : 'Куплено'}: ${i.text}">${i.bought_day ? '✓' : ''}</button></form>
<span class="grow"><strong>${i.text}</strong>${i.amount ? html`<span class="sub">${i.amount}</span>` : ''}</span>
<details class="home free-edit"><summary class="btn sm ghost">Змінити</summary><form method="post" action="/shopping/free/${i.id}" class="stack">${back}
<div class="field"><label for="fe-${i.id}">Що купити</label><input id="fe-${i.id}" name="freeText" maxlength="${FREE_TEXT_MAX}" value="${i.text}" autocomplete="off"></div>
<div class="field"><label for="fa-${i.id}">Скільки <span class="muted small">(необовʼязково)</span></label><input id="fa-${i.id}" name="freeAmount" maxlength="${FREE_AMOUNT_MAX}" value="${i.amount}" autocomplete="off"></div>
${button('Зберегти', { sm: true, kind: 'primary' })}</form></details>
<form method="post" action="/shopping/free/${i.id}/delete" class="inline">${back}<button class="btn sm ghost icon-only" type="submit" aria-label="Прибрати: ${i.text}">${icon('x', 18)}</button></form></li>`)}</ul>` : ''}
<form method="post" action="/shopping/free" class="free-add" novalidate><input type="hidden" name="form_token" value="${randomUUID()}">${back}
${field({ name: 'freeText', label: 'Що ще купити', value: vals.freeText ?? '', errors, autocomplete: 'off', attrs: `maxlength="${FREE_TEXT_MAX}" placeholder="напр. харчова плівка"` })}
${field({ name: 'freeAmount', label: 'Скільки', value: vals.freeAmount ?? '', errors, optional: true, autocomplete: 'off', attrs: `maxlength="${FREE_AMOUNT_MAX}"` })}
${button('Додати', { sm: true })}</form></div>`);
  }
  app.get('/shopping', async (req, reply) => shoppingPage(reply, q(req)));
  function shoppingPage(reply: Rep, qs: Record<string, string>, free: { errors: FieldErr[]; vals: Record<string, string>; status: number } = { errors: [], vals: {}, status: 200 }) {
    const kind = (PERIODS as readonly string[]).includes(qs.period) ? qs.period : 'all';
    const r = periodRange(kind, today(), qs.from, qs.to);
    const l = shoppingList(db, r.from, r.to);
    const body2 = html`${topbar('Закупи', { right: button('Завантажити чек', { href: '/receipts/new', sm: true }) })}
<div class="seg" role="group" aria-label="Період">${[['all', 'Усі замовлення'], ['sunday', 'До неділі'], ['week', '7 днів']].map(([k, t]) => html`<a href="/shopping?period=${k}" class="${kind === k ? 'on' : ''}">${t}</a>`)}</div>
<form method="get" action="/shopping" class="rangeform"><input type="hidden" name="period" value="custom">${field({ name: 'from', label: 'З', type: 'date', value: r.from })}${field({ name: 'to', label: 'По', type: 'date', value: r.to === ALL_TO ? '' : r.to })}${button('Показати', { sm: true })}</form>
<p class="muted small">${r.to === ALL_TO ? `Усі замовлення з ${ukDayShort(r.from)}` : `${ukDayShort(r.from)} – ${ukDayShort(r.to)}`} · ${l.count} позицій · ≈ ${eur(l.totalCents)}${l.missingPrice ? ` · без ціни: ${l.missingPrice}` : ''}</p>
${freeBlock(kind, r, free.errors, free.vals)}
${lidlItemsFor(l).length || hasLidlItems(db) ? html`<div class="lidl-send">${postButton('/shopping/lidl', 'Відправити в Lidl Plus', { fields: kind === 'custom' ? { period: kind, from: r.from, to: r.to } : { period: kind } })}<span class="small muted">Товари Lidl, які ще треба купити, — у ваш список у застосунку Lidl Plus.</span></div>` : ''}
${l.groups.length ? l.groups.map((g) => section(`${g.store || 'Магазин не вказано'} · ${eur(g.totalCents)}`, html`<ul class="shop">${g.items.map((i) => html`<li class="row ${i.bought ? 'done' : ''}">
${i.productId ? html`<form method="post" action="/shopping/mark" class="inline"><input type="hidden" name="product" value="${i.productId}"><input type="hidden" name="period" value="${l.period}"><input type="hidden" name="field" value="bought"><input type="hidden" name="value" value="${i.bought ? 0 : 1}"><input type="hidden" name="need" value="${i.toBuy}"><input type="hidden" name="back" value="${kind}">
<button class="check" type="submit" aria-pressed="${i.bought}" aria-label="${i.bought ? 'Не куплено' : 'Куплено'}: ${i.name}">${i.bought ? '✓' : ''}</button></form>` : ''}
${productThumb(i.photo, i.name, 'md')}
<span class="grow"><strong>${i.name}</strong>${i.ptName ? html` <span class="small muted pt" lang="pt">${i.ptName}</span>` : ''}<span class="sub"><b class="need">Потрібно ${fmtNeed(i.need, i.baseUnit)}</b>${i.homeQty > 0 ? ` · вдома ${i.atHome ? 'усе' : fmtNeed(i.homeQty, i.baseUnit)}` : ''}${i.packs ? ` · купити ${i.homeQty > 0 ? `${fmtNeed(i.toBuy, i.baseUnit)}: ` : ''}${i.packs} уп.${i.packQty ? ` по ${fmtNeed(i.packQty, i.baseUnit)}` : ''}` : ''}</span>
<ul class="for">${i.perOrder.map((x) => html`<li><a href="/orders/${x.orderIds[0]}"><span class="oid">${x.orderIds.map((id) => `#${id}`).join(' + ')}</span><span class="ot">${x.label} · ${ukDayShort(x.dueDate)}</span></a><span class="oq">${fmtNeed(x.need, i.baseUnit)}</span></li>`)}</ul></span>
<span class="shop-r">${i.totalCents !== null ? html`<span class="num">${eur(i.totalCents)}</span>` : i.productId ? html`<a class="noprice" href="/prices/${i.productId}">ціна?</a>` : html`<span class="num">—</span>`}
${i.productId ? homeForm(i, kind, r) : ''}</span></li>`)}</ul>`)) : empty('Нічого купувати', 'На цей період замовлень із рецептами немає.')}`;
    // the Lidl Plus result comes from the stored state, never from the URL (A31)
    const last = qs.lidl === '1' ? lastSend(db) : null;
    const m = last ? sendMessage(last) : null;
    return sendHtml(reply, shell(db, { title: 'Закупи', active: 'shop', body: body2, toast: qs.t, error: free.errors.length > 0, banners: m ? [banner(m.kind, m.text, m.link)] : [] }), free.status);
  }
  app.post('/shopping/lidl', async (req, reply) => {
    const b = body(req);
    const kind = (PERIODS as readonly string[]).includes(b.period) ? b.period : 'all';
    const r = periodRange(kind, today(), b.from, b.to);
    await sendToLidl(db, ctx.secretKey, ctx.lidlPlus(), { from: r.from, to: r.to, now: ctx.now() });
    return see(reply, kind === 'custom' ? `/shopping?period=custom&from=${r.from}&to=${r.to}&lidl=1` : `/shopping?period=${kind}&lidl=1`);
  });
  const shopBack = (b: Record<string, string>) => b.back === 'custom' && isValidDate(b.from ?? '') && isValidDate(b.to ?? '') ? `/shopping?period=custom&from=${b.from}&to=${b.to}`
    : `/shopping?period=${b.back === 'week' || b.back === 'sunday' ? b.back : 'all'}`;
  app.post('/shopping/mark', async (req, reply) => {
    const b = body(req);
    const field2 = b.field === 'at_home' ? 'at_home' : 'bought';
    if (!getProduct(db, Number(b.product))) throw new DomainError('product', 'Продукт не знайдено', 404);
    const need = Number(b.need); const boughtNeed = Number.isFinite(need) && need >= 0 && need <= ALL_HOME ? need : null;
    try { setMark(db, Number(b.product), b.period ?? '', field2, b.value === '1', boughtNeed); } catch { throw new DomainError('period', 'Невірний період', 400); }
    const [from, to] = (b.period ?? '').split('_');
    return see(reply, shopBack({ ...b, from: b.from ?? from, to: b.to ?? to }));
  });
  const freeBack = (b: Record<string, string>) => `${shopBack(b)}#free`;
  const backQs = (b: Record<string, string>) => ({ period: b.back === 'custom' || b.back === 'week' || b.back === 'sunday' ? b.back : 'all', from: b.from ?? '', to: b.to ?? '' });
  app.post('/shopping/free', async (req, reply) => {
    const b = body(req);
    try { addFree(db, { text: b.freeText, amount: b.freeAmount, formToken: /^[0-9a-f-]{36}$/i.test(b.form_token ?? '') ? b.form_token : null }, ctx.now()); return see(reply, freeBack(b)); }
    catch (e) { const f = fieldErrors(e, 'freeText'); return shoppingPage(reply, backQs(b), { errors: f.errors, vals: b, status: f.status }); }
  });
  app.post('/shopping/free/:id', async (req, reply) => {
    const b = body(req);
    try { editFree(db, idParam(req), { text: b.freeText, amount: b.freeAmount }); return see(reply, freeBack(b)); }
    catch (e) { const f = fieldErrors(e, 'freeText'); return shoppingPage(reply, backQs(b), { errors: f.errors, vals: {}, status: f.status }); }
  });
  app.post('/shopping/free/:id/bought', async (req, reply) => {
    const b = body(req); setFreeBought(db, idParam(req), b.value === '1', ctx.now()); return see(reply, freeBack(b));
  });
  app.post('/shopping/free/:id/delete', async (req, reply) => {
    const b = body(req); deleteFree(db, idParam(req)); return see(reply, freeBack(b));
  });
  // «Є вдома»: how much of the product is at home, in its unit (owner 2026-12-13: «А что если есть только часть?»)
  app.post('/shopping/home', async (req, reply) => {
    const b = body(req);
    const p = getProduct(db, Number(b.product));
    if (!p) throw new DomainError('product', 'Продукт не знайдено', 404);
    let qty: number | null;
    // «Усе є»: what the orders need now; a later order shows the rest to buy (review F2)
    if (b.all === '1') { const need = Number(b.need); qty = Number.isFinite(need) && need > 0 && need <= 1_000_000 ? need : ALL_HOME; }
    else if (b.none === '1' || !(b.qty ?? '').trim()) qty = null;
    else {
      qty = Number((b.qty ?? '').trim().replace(/\s/g, '').replace(',', '.'));
      if (!Number.isFinite(qty) || qty < 0 || qty > 1_000_000) throw new DomainError('qty', `Скільки є вдома: число від 0 до 1 000 000 ${UNIT_WORD[p.base_unit]}`, 400);
    }
    setHome(db, p.id, qty);
    return see(reply, shopBack(b));
  });
  void cakePhoto;
}
