// Today, orders (list, calendar, new, card, edit, status, prepay, close, cancel, delete) and AI proposals.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { type Ctx, body, bodyAll, q, idParam, sendHtml, see, seeBack, wantsJson, type Req, type Rep } from '../app.ts';
import { html, raw, type Raw } from '../../lib/html.ts';
import { shell, fieldErrors } from '../views/common.ts';
import { topbar, section, button, postButton, field, formDialog, errorSummary, banner, chip, icon, channelTag, empty, moneyLine, cakeThumb, statusChip, installHint, type FieldErr } from '../ui.ts';
import { appInstalled } from '../auth.ts';
import { orderFields, quotePanel, valsFromBody, valsFromInput, valsFromOrder, withDecorNote, inputFromBody, orderRow, orderAmount, ingredientsBlock, extrasNote, type FormVals, type OrderFieldOpts } from '../views/orders.ts';
import {
  createOrder, getOrder, mustOrder, updateOrder, stepStatus, markPrepaid, cancelOrder, cancelHint, deleteOrder, closeOrder, orderQuote, previewQuote, previewEditQuote, orderEvents,
  PAY_METHODS, type Order, type Ctx as DCtx,
  bakeMode, MAX_ORDER_WEIGHT_G, MIN_ORDER_WEIGHT_G, validateOrderInput, orderToInput, orderExtras, setOrderClient, CLIENT_REQUIRED, requireClient, noClientLabel,
} from '../../domain/orders.ts';
import { tx } from '../../db/index.ts';
import { FLOW, STATUS_LABEL, isOpen, type Status } from '../../domain/orderStates.ts';
import { openProposals, getProposal, proposalInput, proposalFacts, confirmProposal, snoozeProposal, rejectProposal, applyChange, acceptPaid, proposalMergeHint, type Proposal } from '../../domain/proposals.ts';
import { chatById } from '../../domain/sync.ts';
import { getCake, DomainError } from '../../domain/catalog.ts';
import { getSettings } from '../../domain/settings.ts';
import { weekLoad } from '../../domain/load.ts';
import { periodRange, shoppingList } from '../../domain/shopping.ts';
import { mergeSuggestions, mergeHint, mergeMarks, getBake, bakeSummary, MERGEABLE_SQL } from '../../domain/bakes.ts';
import { waitingWeight, waitingBakes } from '../../jobs/reminders.ts';
import { registerBakes } from './bakes.ts';
import { orderIngredients } from '../../domain/cooking.ts';
import { orderMessages } from '../../domain/messageLinks.ts';
import type { AgreementT } from '../../ai/client.ts';
import { eur, kg, num, parseEur, parseKgToGrams } from '../../lib/money.ts';
import { localDate, localTime, addDays, ukDayLong, ukDayShort, weekdayShort, monthEnd, addMonths, weekday, UK_MONTH, isValidDate } from '../../lib/time.ts';

const statusLabelFor = (s: Status) => STATUS_LABEL[s];

export function registerOrders(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const dctx = (): DCtx => ({ now: ctx.now(), today: localDate(ctx.now()) });
  /** A posted order form: the rows of «Продукти не за рецептом» become one value; a form without that block has none. */
  const posted = (req: Req): Record<string, string> => {
    const b = body(req); delete b.extras;
    if (b.x_form === '1') { const qtys = bodyAll(req, 'x_qty'); b.extras = JSON.stringify(bodyAll(req, 'x_product').map((p, i) => ({ product: p.trim(), qty: qtys[i] ?? '' }))); }
    return b;
  };
  const ownCake = (o: Order) => !o.bake_id || bakeMode(db, o.bake_id) === 'single';
  const clientName = (id: number | null) => (id ? (db.prepare('SELECT name FROM clients WHERE id = ?').get(id) as { name: string } | undefined)?.name ?? '' : '');

  // ---------- Today
  app.get('/', async (req, reply) => {
    const now = ctx.now(); const today = localDate(now); const s = getSettings(db);
    const props = openProposals(db).slice(0, 12);
    const weight = waitingWeight(db, now) as unknown as Order[];
    const bakesW = waitingBakes(db, now);
    const prepay = db.prepare("SELECT * FROM orders WHERE status = 'new' AND prepaid_cents = 0 AND created_at <= ? ORDER BY due_date LIMIT 5").all(now - 24 * 3600_000) as Order[];
    const range = periodRange('all', today);
    const shop = shoppingList(db, range.from, range.to);
    const merges = mergeSuggestions(db, today);
    const week = db.prepare("SELECT * FROM orders WHERE status NOT IN ('closed','cancelled') AND due_date BETWEEN ? AND ? ORDER BY due_date, due_time, id").all(today, addDays(today, 6)) as Order[];
    const overdue = db.prepare("SELECT * FROM orders WHERE status IN ('new','prepaid','in_work','ready') AND due_date < ? ORDER BY due_date").all(today) as Order[];
    const marks = mergeMarks(db, today, s);
    const load = weekLoad(db, today, s);
    const revenue = week.reduce((t, o) => t + orderQuote(db, o, s).priceCents, 0);
    const hour = Number(localTime(now).slice(0, 2));
    const hello = hour < 12 ? 'Доброго ранку' : hour < 18 ? 'Добрий день' : 'Добрий вечір';
    const days = Array.from({ length: 7 }, (_, i) => addDays(today, i));
    const propCard = (p: Proposal) => {
      const chat = chatById(db, p.chat_id); const a = proposalFacts(db, p);
      const title = p.kind === 'change' ? 'хоче змінити замовлення' : p.kind === 'paid' ? 'пише, що оплатив(ла)' : p.kind === 'maybe_existing' ? 'можливо, вже замовлення' : 'ШІ знайшов домовленість';
      const href = p.kind === 'paid' ? `/chats/${p.chat_id}` : `/proposals/${p.id}`;
      const hint = proposalMergeHint(db, p, s);
      return html`<article class="card pad ai stack"><span class="label">${icon('spark', 16)} ${title}</span>
<strong>${a.what}</strong>
<span class="small">${chat?.title ?? ''} ${chat ? channelTag(chat.channel) : ''}${a.dueDate ? ` · ${ukDayShort(a.dueDate)}` : ''}</span>
${a.wishes ? html`<span class="small">Побажання: ${a.wishes}</span>` : ''}
${p.quote_text ? html`<blockquote class="small">«${p.quote_text}»</blockquote>` : ''}
<div class="hstack wrap">${button(p.kind === 'change' ? 'Переглянути зміну' : p.kind === 'paid' ? 'Відкрити чат' : 'Створити замовлення', { href, kind: 'primary', sm: true })}${hint ? button(`Обʼєднати з #${hint.id}`, { href: `/proposals/${p.id}?merge=${hint.id}`, sm: true }) : ''}${button('Чат', { href: `/chats/${p.chat_id}`, sm: true })}</div></article>`;
    };
    const tasks: Raw[] = [
      ...weight.map((o) => html`<a class="row" href="/orders/${o.id}/close"><span class="ico warn">${icon('scale', 18)}</span><span class="grow"><strong>Вказати реальну вагу: ${o.cake_name}</strong><span class="sub">${ukDayShort(o.due_date)} · ${clientName(o.client_id) || noClientLabel(o)}</span></span>${icon('chev', 18)}</a>`),
      ...bakesW.map((b) => html`<a class="row" href="/bakes/${b.id}/close"><span class="ico warn">${icon('scale', 18)}</span><span class="grow"><strong>Зважити ${b.cake_name} (спільний)</strong><span class="sub">${ukDayShort(b.due_date)}</span></span>${icon('chev', 18)}</a>`),
      ...prepay.map((o) => html`<a class="row" href="/orders/${o.id}"><span class="ico alert">${icon('card', 18)}</span><span class="grow"><strong>Передоплата не надійшла</strong><span class="sub">${clientName(o.client_id) || o.cake_name} · ${eur(orderQuote(db, o, s).prepayCents)}</span></span>${icon('chev', 18)}</a>`),
      ...(shop.count ? [html`<a class="row" href="/shopping"><span class="ico ok">${icon('shop', 18)}</span><span class="grow"><strong>Закупи</strong><span class="sub">${shop.count} позицій · ≈ ${eur(shop.totalCents)}</span></span>${icon('chev', 18)}</a>`] : []),
      ...merges.map((m) => html`<a class="row" href="/bakes/merge?${raw(m.orderIds.map((i) => `ids=${i}`).join('&amp;'))}"><span class="ico ok">${icon('orders', 18)}</span><span class="grow"><strong>${m.orderIds.length} замовлення «${m.cakeName}» на близькі дати</strong><span class="sub">Можна спекти один торт · ${ukDayShort(m.from)}–${ukDayShort(m.to)}</span></span>${icon('chev', 18)}</a>`),
    ];
    const dayBlock = (d: string) => {
      const list = week.filter((o) => o.due_date === d);
      if (!list.length) return '';
      const label = d === today ? 'Сьогодні' : d === addDays(today, 1) ? `Завтра · ${ukDayLong(d).toLowerCase()}` : ukDayLong(d);
      // today's cakes stand out (owner 2026-12-14: «то что отдается сегодня должно выделяться цветом»)
      return html`<section class="stack day${d === today ? ' today' : ''}" id="d-${d}"><h3 class="label">${label}</h3>${list.map((o) => orderRow(db, o, { mergeWith: marks.get(o.id) }))}</section>`;
    };
    const body = html`${topbar(ukDayLong(today), { logo: true, sub: hello, right: button(html`${icon('bell', 18)}<span class="sr-only">Сповіщення</span>`, { href: '/notifications', kind: 'ghost', sm: true }) })}
<h1 class="sr-only">Сьогодні — найближчі замовлення</h1>
${load.over ? banner('warn', `Тиждень перевантажено: ${kg(load.grams)} при нормі ${s.weeklyNormKg} кг.`) : ''}
${appInstalled(db, ctx.now()) ? '' : installHint()}
<div class="cols">
<div class="stack">
${props.length ? section('Пропозиції ШІ', html`<div class="stack">${props.map(propCard)}</div>`) : ''}
${tasks.length ? section('Справи', html`<div class="list">${tasks}</div>`) : ''}
${overdue.length ? section('Прострочені', html`<div class="stack">${overdue.map((o) => orderRow(db, o, { showDate: true }))}</div>`) : ''}
</div>
<div class="stack">
<nav class="week" aria-label="Тиждень">${days.map((d) => { const n = week.filter((o) => o.due_date === d).length; return html`<a href="#d-${d}" class="${d === today ? 'on' : ''}"><span>${weekdayShort(d)}</span><strong>${Number(d.slice(8))}</strong>${n ? html`<span class="dots" aria-label="${n} замовлень">${'•'.repeat(Math.min(n, 3))}</span>` : ''}</a>`; })}</nav>
${week.length ? days.map(dayBlock) : empty('Тиждень вільний', 'Нових замовлень на 7 днів немає.', button('Нове замовлення', { href: '/orders/new', kind: 'primary' }))}
<div class="grid3">
<div class="stat"><span class="label">Тиждень</span><strong>${week.length} зам.</strong></div>
<div class="stat"><span class="label">Вага</span><strong>${kg(load.grams)}</strong></div>
<div class="stat"><span class="label">Виручка</span><strong>≈ ${eur(revenue, { noCents: true })}</strong></div>
</div></div></div>`;
    return sendHtml(reply, shell(db, { title: 'Сьогодні', active: 'today', body, toast: q(req).t, fab: true }));
  });

  // ---------- Orders list and calendar
  app.get('/orders', async (req, reply) => {
    const qs = q(req); const today = localDate(ctx.now());
    const view = qs.view === 'calendar' ? 'calendar' : 'list';
    const filter = ['open', 'closed', 'cancelled', 'all'].includes(qs.status) ? qs.status : 'open';
    const where = filter === 'open' ? "status NOT IN ('closed','cancelled')" : filter === 'all' ? '1=1' : 'status = ?';
    const tabs = html`<div class="tabs" role="tablist">${[['list', 'Список'], ['calendar', 'Календар']].map(([k, l]) => html`<a role="tab" aria-selected="${view === k}" href="/orders?view=${k}">${l}</a>`)}</div>`;
    let content: Raw;
    if (view === 'calendar') {
      const ym = /^\d{4}-\d{2}$/.test(qs.month ?? '') ? qs.month : today.slice(0, 7);
      const first = `${ym}-01`; const last = monthEnd(ym);
      const rows = db.prepare("SELECT * FROM orders WHERE due_date BETWEEN ? AND ? AND status != 'cancelled' ORDER BY due_time").all(first, last) as Order[];
      const lead = weekday(first) - 1;
      const cells: Raw[] = [];
      for (let i = 0; i < lead; i++) cells.push(html`<span class="cal-empty" aria-hidden="true"></span>`);
      for (let d = first; d <= last; d = addDays(d, 1)) {
        const list = rows.filter((o) => o.due_date === d);
        cells.push(html`<div class="cal-day ${d === today ? 'today' : ''}"><span class="small">${Number(d.slice(8))}</span>${list.slice(0, 3).map((o) => html`<a href="/orders/${o.id}" class="cal-ev" ${o.channel ? html`data-channel="${o.channel}"` : ''}>${o.due_time} ${o.cake_name}</a>`)}${list.length > 3 ? html`<span class="small muted">+${list.length - 3}</span>` : ''}</div>`);
      }
      const [y, m] = ym.split('-').map(Number);
      content = html`<div class="between"><a class="btn sm" href="/orders?view=calendar&amp;month=${addMonths(ym, -1)}">${icon('back', 16)}<span class="sr-only">Попередній місяць</span></a><h2 class="serif">${UK_MONTH[m]} ${y}</h2><a class="btn sm" href="/orders?view=calendar&amp;month=${addMonths(ym, 1)}">${icon('chev', 16)}<span class="sr-only">Наступний місяць</span></a></div>
<div class="cal" role="grid">${['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Нд'].map((w) => html`<span class="label">${w}</span>`)}${cells}</div>`;
    } else {
      const rows = db.prepare(`SELECT * FROM orders WHERE ${where} ORDER BY ${filter === 'open' ? 'due_date, due_time' : 'due_date DESC, due_time DESC'}, id LIMIT 300`).all(...(filter === 'closed' || filter === 'cancelled' ? [filter] : [])) as Order[];
      const marks = mergeMarks(db, today);
      const groups = new Map<string, Order[]>();
      for (const o of rows) groups.set(o.due_date, [...(groups.get(o.due_date) ?? []), o]);
      content = html`<div class="seg" role="group" aria-label="Фільтр">${[['open', 'Активні'], ['closed', 'Закриті'], ['cancelled', 'Скасовані'], ['all', 'Усі']].map(([k, l]) => html`<a href="/orders?status=${k}" class="${filter === k ? 'on' : ''}" ${filter === k ? raw('aria-current="true"') : ''}>${l}</a>`)}</div>
${rows.length ? [...groups.entries()].map(([d, list]) => html`<section class="stack"><h3 class="label">${d === today ? 'Сьогодні' : ukDayLong(d)}</h3>${list.map((o) => orderRow(db, o, { mergeWith: marks.get(o.id) }))}</section>`) : empty('Замовлень немає', filter === 'open' ? 'Створіть замовлення вручну або підтвердьте пропозицію ШІ в чаті.' : 'Тут поки порожньо.', button('Нове замовлення', { href: '/orders/new', kind: 'primary' }))}`;
    }
    const body = html`${topbar('Замовлення', { right: html`<div class="hstack">${button('Обʼєднати', { href: '/bakes/merge', sm: true })}${button(html`${icon('plus', 16)} Нове`, { href: '/orders/new', kind: 'primary', sm: true })}</div>` })}
${tabs}${content}`;
    return sendHtml(reply, shell(db, { title: 'Замовлення', active: 'orders', body, toast: qs.t, fab: true }));
  });

  // ---------- New order (manual)
  // A create needs the form's one-time token (A-double-submit); a post without it is refused and the form gets a fresh token.
  const validToken = (t: string | undefined): t is string => typeof t === 'string' && /^[0-9a-f-]{36}$/i.test(t);
  const MISSING_TOKEN: FieldErr = { field: 'form', message: 'Форма застаріла — перевірте дані й надішліть ще раз' };
  const newPage = (reply: Rep, v: FormVals, errors: FieldErr[], o: { status?: number; token?: string; quote?: Raw; action?: string; title?: string; hidden?: Raw; intro?: Raw; submit?: string; quoteUrl?: string; extra?: Raw; submitKind?: 'primary' | ''; fields?: OrderFieldOpts } = {}) => {
    const token = o.token ?? randomUUID();
    const body = html`${topbar(o.title ?? 'Нове замовлення', { back: '/orders' })}
<div class="cols"><form method="post" action="${o.action ?? '/orders'}" class="card pad stack" novalidate data-quote-url="${o.quoteUrl ?? '/orders/quote'}">
${o.intro ?? ''}<input type="hidden" name="form_token" value="${token}">${o.hidden ?? ''}
${orderFields(db, v, errors, o.fields)}
<div class="hstack sticky-actions"><noscript>${button('Порахувати', { name: 'op', value: 'preview' })}</noscript>${button(o.submit ?? 'Створити замовлення', { kind: o.submitKind ?? 'primary', name: 'op', value: 'save' })}${o.extra ?? ''}</div>
</form><div class="sumcol" data-quote-out aria-live="polite">${quoteBlock(o.quote)}</div></div>`;
    return sendHtml(reply, shell(db, { title: (errors.length ? 'Помилка: ' : '') + (o.title ?? 'Нове замовлення'), active: 'orders', body, error: errors.length > 0 }), o.status ?? (errors.length ? 400 : 200));
  };
  // The price block: server-rendered for the current values (no JS) and re-fetched live by app.js (POST …/quote).
  const quoteBlock = (qt?: Raw): Raw => qt ?? empty('Ціна зʼявиться тут', 'Оберіть торт і вагу — тут одразу буде ціна для клієнта, собівартість і що купити.', undefined, 'scale');
  // An edit keeps the stored packaging (label, cost) when its price is not changed.
  const editPatch = (b: Record<string, string>, o: Order) => {
    const i = inputFromBody(b);
    if (i.packagingCents === o.packaging_cents) { delete i.packagingLabel; delete i.packagingCents; delete i.packagingCostCents; }
    return i;
  };
  const tryQuote = (b: Record<string, string>, o?: Order): Raw | undefined => {
    try {
      const i = o ? editPatch(b, o) : inputFromBody(b); if (!i.cakeId) return undefined;
      const cake = getCake(db, i.cakeId); const w = cake?.unit === 'kg' && Number.isSafeInteger(i.weightG) ? i.weightG : null;
      if ((i.weightG ?? 0) > MAX_ORDER_WEIGHT_G) return undefined;
      if (i.unitPriceCents != null && !(i.unitPriceCents > 0)) return undefined;
      // a refused weight gets no price: the field error is the answer
      if (cake?.unit === 'kg' && i.weightG != null && !(Number.isSafeInteger(i.weightG) && i.weightG >= MIN_ORDER_WEIGHT_G)) return undefined;
      const qt = o ? previewEditQuote(db, o, i) : previewQuote(db, i);
      if (!Number.isFinite(qt.priceCents)) return undefined;
      return quotePanel(db, qt, { unitLabel: cake ? `${cake.name}${w ? ` · ${kg(w)}` : ''}` : 'Торт' });
    } catch { return undefined; }
  };
  // No-JS «Порахувати»: the weight is checked by the same validator as a save; only its error is shown here.
  const previewErrors = (b: Record<string, string>, o?: Order): { errors: FieldErr[]; status: number } => {
    try {
      const i = o ? { ...orderToInput(o), ...Object.fromEntries(Object.entries(editPatch(b, o)).filter(([, x]) => x !== undefined)) } : inputFromBody(b);
      if (!i.cakeId) return { errors: [], status: 200 };
      validateOrderInput(db, i, o ? { ...dctx(), creating: false, currentCakeId: o.cake_id, currentDueDate: o.due_date, currentWeightG: o.weight_g, partOfBake: o.sale_kind !== 'whole' } : { ...dctx(), creating: true });
    } catch (e) {
      const f = fieldErrors(e);
      const w = f.errors.filter((x) => x.field === 'weight');
      if (w.length) return { errors: w, status: 400 };
    }
    return { errors: [], status: 200 };
  };
  app.get('/orders/new', async (req, reply) => {
    const qs = q(req); const v = valsFromInput({ dueTime: '12:00' });
    if (qs.cake) v.cakeId = qs.cake; if (qs.date && isValidDate(qs.date)) v.dueDate = qs.date; if (qs.chat) v.chatId = qs.chat;
    if (qs.chat) { const ch = chatById(db, Number(qs.chat)); if (ch) { v.clientName = clientName(ch.client_id) || ch.title; if (ch.client_id) v.clientId = String(ch.client_id); } }
    return newPage(reply, v, [], { quote: tryQuote(v as unknown as Record<string, string>) });
  });
  app.post('/orders/quote', async (req, reply) => sendHtml(reply, quoteBlock(tryQuote(posted(req))).toString()));
  app.post('/orders/:id/quote', async (req, reply) => sendHtml(reply, quoteBlock(tryQuote(posted(req), mustOrder(db, idParam(req)))).toString()));
  app.post('/orders', async (req, reply) => {
    const b = posted(req); const v = valsFromBody(b);
    if (b.op === 'preview') { const pe = previewErrors(b); return newPage(reply, v, pe.errors, { status: pe.status, token: validToken(b.form_token) ? b.form_token : undefined, quote: tryQuote(b) }); }
    try {
      if (!validToken(b.form_token)) return newPage(reply, v, [MISSING_TOKEN], { status: 400, quote: tryQuote(b) });
      const input = inputFromBody(b);
      // the cake, weight and date errors come first, as before; then the client
      validateOrderInput(db, input, { ...dctx(), creating: true });
      requireClient(input);
      const r = createOrder(db, input, { ...dctx(), formToken: b.form_token });
      return see(reply, `/orders/${r.id}?t=${r.existed ? 'updated' : 'created'}${r.loadWarning ? '&w=load' : ''}`);
    } catch (e) { const f = fieldErrors(e, 'form'); return newPage(reply, v, f.errors, { status: f.status, token: validToken(b.form_token) ? b.form_token : undefined, quote: tryQuote(b) }); }
  });
  app.post('/orders/preview', async (req, reply) => {
    try { const q2 = previewQuote(db, inputFromBody(posted(req))); return reply.send(q2); } catch (e) { const f = fieldErrors(e); return reply.code(f.status).send({ errors: f.errors }); }
  });

  // ---------- Order card
  app.get('/orders/:id', async (req, reply) => orderPage(reply, mustOrder(db, idParam(req)), q(req)));

  // The close form: one dialog on the order page (closed until a «Закрити» link opens it), rendered open by
  // GET/POST /orders/:id/close — the no-JS page, the push link and the error answer.
  const closeDialog = (o: Order, open: boolean, errors: FieldErr[], vals: Record<string, string>) => {
    const bake = o.bake_id ? getBake(db, o.bake_id) : undefined;
    const shared = !!bake && bake.mode !== 'single';
    const ordered = kg(o.weight_g ?? 0).replace(/\s?кг$/, '');
    const body = html`<p><strong>${o.cake_name}</strong> · ${orderAmount(o)} · ${clientName(o.client_id) || noClientLabel(o)}</p>
${o.unit === 'kg' && !shared ? field({ name: 'realWeight', label: 'Реальна вага, кг', value: vals.realWeight ?? ordered, inputmode: 'decimal', errors, hint: `Замовлено ${kg(o.weight_g ?? 0)}. Ціну й собівартість буде перераховано.` }) : ''}
${shared ? html`<p class="small muted" id="close-shared">Це частина спільного торта: реальну вагу й непередбачені витрати вводять, коли зважують увесь торт. Ціна цієї позиції не змінюється. <a href="/bakes/${bake!.id}/close">Зважити спільний торт</a></p>`
    : field({ name: 'extraCost', label: 'Непередбачені витрати, €', value: vals.extraCost ?? '', inputmode: 'decimal', optional: true, errors, hint: 'напр. коржі не вдалися й довелося переробити' })}
<fieldset class="field" id="f-method"><legend>Як отримали залишок</legend><div class="seg wrap">${Object.entries(PAY_METHODS).map(([k, l]) => html`<label><input type="radio" name="method" value="${k}" ${(vals.method ?? 'mbway') === k ? raw('checked') : ''}><span>${l}</span></label>`)}</div></fieldset>
${field({ name: 'balance', label: 'Залишок отримано, €', value: vals.balance ?? '', inputmode: 'decimal', optional: true, errors, hint: 'Порожньо — повний залишок за перерахованою ціною' })}
<input type="hidden" name="version" value="${o.version}">`;
    return formDialog({ id: 'close-dlg', title: 'Закрити замовлення', action: `/orders/${o.id}/close`, back: `/orders/${o.id}`, body, submit: 'Закрити', open, errors });
  };

  function orderPage(reply: Rep, o: Order, qs: Record<string, string>, close?: { errors: FieldErr[]; vals: Record<string, string>; status: number }) {
    const s = getSettings(db);
    const qt = orderQuote(db, o, s);
    const chat = o.chat_id ? chatById(db, o.chat_id) : undefined;
    const bake = o.bake_id ? getBake(db, o.bake_id) : undefined;
    const ev = orderEvents(db, o.id);
    const convo = orderMessages(db, o.id);
    // two cakes from one conversation: its messages belong to the first order, the second shows the sentence it came from
    const said = !convo.length && chat && o.proposal_id ? getProposal(db, o.proposal_id)?.quote_text ?? '' : '';
    const next = FLOW[FLOW.indexOf(o.status) + 1];
    const paid = o.prepaid_cents + (o.balance_paid_cents ?? 0);
    const open = isOpen(o.status);
    const stepNext = open && next && next !== 'closed' && next !== 'prepaid' ? next : null;
    const closeIsPrimary = open && !stepNext && o.status !== 'new';
    const canMerge = o.unit === 'kg' && o.cake_id && o.bake_id && ownCake(o) && !orderExtras(db, o.id).length;
    const partner = canMerge && isOpen(o.status) ? mergeHint(db, { cakeId: o.cake_id, weightG: o.weight_g, dueDate: o.due_date, excludeId: o.id }, s) : undefined;
    const canDelete = o.prepaid_cents === 0 && !o.balance_paid_cents && o.status !== 'closed';
    const primary = stepNext ? postButton(`/orders/${o.id}/status`, html`Позначити: ${statusLabelFor(stepNext)}`, { fields: { to: stepNext, version: o.version }, kind: 'primary', block: true })
      : closeIsPrimary ? button(html`${icon('check', 18)} Закрити замовлення`, { href: `/orders/${o.id}/close`, kind: 'primary', block: true, attrs: 'data-dialog="close-dlg"' }) : '';
    const secondary = open ? html`<div class="actbar" role="group" aria-label="Інші дії">${button(html`${icon('edit', 20)}Змінити`, { href: `/orders/${o.id}/edit` })}${!closeIsPrimary ? button(html`${icon('check', 20)}Закрити`, { href: `/orders/${o.id}/close`, attrs: 'data-dialog="close-dlg"' }) : ''}${button(html`${icon('x', 20)}Скасувати`, { href: `/orders/${o.id}/cancel` })}${canMerge ? button(html`${icon('merge', 20)}Обʼєднати`, { href: `/bakes/merge?cake=${o.cake_id}&ids=${o.id}${partner ? `&ids=${partner.id}` : ''}` }) : ''}</div>` : '';
    const steps = FLOW.filter((s) => s !== 'closed');
    const at = FLOW.indexOf(o.status);
    const pay = o.status === 'new'
      ? html`<div class="paycard" id="pay"><div class="between"><span class="k">Передоплата ${qt.prepayPct ?? s.prepayPct}% очікується</span><span class="money num">${eur(qt.prepayCents)}</span></div>
<form method="post" action="/orders/${o.id}/prepaid" class="inlineform">${field({ name: 'amount', label: 'Отримано, €', value: (qt.prepayCents / 100).toFixed(2).replace('.', ','), inputmode: 'decimal' })}<input type="hidden" name="version" value="${o.version}">${button('Записати передоплату', { kind: 'primary' })}</form></div>`
      // once the cake is ready the prepayment is old news (owner 2026-12-14): «Готово» shows what to take at hand-over, «Видано»/«Закрито» nothing
      : o.status === 'ready' ? (qt.priceCents - paid > 0 ? html`<div class="paycard"><div class="between"><span class="k">До оплати при видачі</span><span class="money num">${eur(qt.priceCents - paid)}</span></div></div>` : '')
      : o.prepaid_cents && (o.status === 'prepaid' || o.status === 'in_work') ? html`<div class="paycard ok"><div class="between"><span class="k">Передоплату отримано</span><span class="money num">${eur(o.prepaid_cents)}</span></div></div>` : '';
    const shareExtra = o.status === 'closed' && bake && bake.mode !== 'single' ? bakeSummary(db, bake, s).extraShares.get(o.id) ?? 0 : 0;
    const ownExtra = o.status === 'closed' && !(bake && bake.mode !== 'single') ? o.extra_cost_cents ?? 0 : 0;
    const body = html`${topbar(o.cake_name, { back: '/orders', sub: html`${statusChip(o.status)} ${o.channel ? channelTag(o.channel) : ''}` })}
${open ? closeDialog(o, !!close, close?.errors ?? [], close?.vals ?? {}) : ''}
${qs.w === 'load' ? banner('warn', 'Тиждень перевантажено — перевірте, чи встигаєте.') : ''}
${o.message_flag ? banner('warn', html`Нове в чаті: «${o.message_flag}»`, chat ? { href: `/chats/${chat.id}`, label: 'Відкрити чат' } : undefined) : ''}
${bake && bake.mode !== 'single' ? banner('ok', html`Частина спільного торта · ${kg(bake.weight_g ?? 0)}`, { href: `/bakes/${bake.id}`, label: 'Випічка' }) : ''}
${partner ? banner('ok', html`Можна обʼєднати з #${partner.id}: той самий торт і дата`, { href: `/bakes/merge?cake=${o.cake_id}&ids=${o.id}&ids=${partner.id}`, label: 'Обʼєднати' }) : ''}
<div class="cols"><div class="stack">
<section class="ohero" aria-label="Замовлення">${cakeThumb(o.cake_photo, o.cake_name, 'photo')}
<div class="stack" style="gap:4px"><span class="kicker">Замовлення № ${o.id}${chat ? html` · з чату ${channelTag(chat.channel)}` : ''}</span>
<span class="what">${[orderAmount(o), o.packaging_label, o.decor_label].filter(Boolean).join(' · ')}${extrasNote(db, o)}</span></div>
${o.status === 'cancelled' ? '' : html`<ol class="steps" aria-label="Етап">${steps.map((st, i) => html`<li class="${i < at ? 'done' : i === at ? 'now' : ''}" ${i === at ? raw('aria-current="step"') : ''}><span>${statusLabelFor(st)}</span></li>`)}</ol>`}
<div class="tiles"><div class="tile"><span class="k">Видача</span><span class="v">${ukDayShort(o.due_date)} · ${o.due_time}</span></div>
<div class="tile"><span class="k">${chat ? html`${channelTag(chat.channel, 'клієнт')}` : 'Клієнт'}</span><span class="v">${!o.client_id ? (o.anonymized ? html`<span class="muted">Клієнта видалено</span>` : html`<a href="/orders/${o.id}/client">Клієнт не вказано — додати</a>`) : chat ? html`<a href="/chats/${chat.id}">${clientName(o.client_id) || chat.title}</a>` : clientName(o.client_id)}</span>${o.client_id && !isOpen(o.status) ? html`<a class="small" href="/orders/${o.id}/client">Змінити клієнта</a>` : ''}${o.recipient ? html`<span class="small muted">забере: ${o.recipient}</span>` : ''}</div></div>
${o.notes ? html`<p class="small card pad">${o.notes}</p>` : ''}</section>
${pay}
${primary}
${secondary}
${o.status !== 'cancelled' ? ingredientsBlock(orderIngredients(db, o), { fromOrder: true }) : ''}
<div class="card pad lines">${moneyLine('Оплачено', paid)}${o.status !== 'closed' ? moneyLine('Залишок', qt.priceCents - paid) : moneyLine('Остаточна ціна', o.final_price_cents)}${ownExtra > 0 ? moneyLine('Непередбачені витрати', ownExtra, { sub: 'у собівартості, не в ціні' }) : ''}${shareExtra > 0 ? moneyLine('Непередбачені витрати', shareExtra, { sub: 'частка спільного торта за вагою' }) : ''}</div>
${convo.length ? section('Переписка щодо замовлення', html`<ol class="ordermsgs" aria-label="Переписка щодо замовлення">${convo.map((m) => html`<li class="om ${m.direction}"><span class="who small muted">${m.direction === 'in' ? 'Клієнт' : 'Ми'} · ${ukDayShort(localDate(m.sent_at))} ${localTime(m.sent_at)}</span><p>${m.deleted_at ? html`<s>${m.text}</s>` : m.text || (m.media_kind === 'voice' ? `голосове${m.transcript ? `: «${m.transcript}»` : ''}` : m.media_kind === 'photo' ? 'фото' : '')}</p>${m.translation_uk ? html`<p class="tr small muted" lang="uk">Переклад: ${m.translation_uk}</p>` : ''}</li>`)}</ol>${chat ? html`<a class="small" href="/chats/${chat.id}">Відкрити чат</a>` : ''}`) : ''}
${said && chat ? section('Переписка щодо замовлення', html`<ol class="ordermsgs" aria-label="Переписка щодо замовлення"><li class="om in"><span class="who small muted">Клієнт</span><p>«${said}»</p></li></ol><p class="small muted">Уся переписка — у чаті, разом з іншим замовленням цього клієнта. <a href="/chats/${chat.id}">Відкрити чат</a></p>`) : ''}
${section('Історія', html`<ul class="list small">${ev.map((e) => html`<li class="row"><span class="grow">${e.text}</span><span class="muted">${ukDayShort(localDate(e.at))} ${localTime(e.at)}</span></li>`)}</ul>`)}
${canDelete ? html`<div class="dangerzone">${postButton(`/orders/${o.id}/delete`, html`${icon('trash', 18)} Видалити`, { fields: { version: o.version }, kind: 'danger', confirm: 'Видалити замовлення назавжди?', sm: true })}</div>` : ''}
</div><div class="sumcol">${quotePanel(db, qt, { unitLabel: `${o.cake_name} · ${orderAmount(o)}`, extraCostCents: ownExtra })}</div></div>`;
    const bad = (close?.errors.length ?? 0) > 0;
    return sendHtml(reply, shell(db, { title: (bad ? 'Помилка: ' : '') + (close ? 'Закрити замовлення' : o.cake_name), active: 'orders', body, toast: qs.t, error: bad }), close?.status ?? 200);
  }

  // ---------- Edit
  const editPage = (reply: Rep, o: Order, v: FormVals, errors: FieldErr[], status?: number, quote?: Raw) =>
    newPage(reply, v, errors, { status, action: `/orders/${o.id}`, quoteUrl: `/orders/${o.id}/quote`, title: 'Змінити замовлення', hidden: html`<input type="hidden" name="version" value="${o.version}">`, submit: 'Зберегти зміни', fields: { noExtras: !ownCake(o) }, quote: quote ?? quotePanel(db, orderQuote(db, o)) });
  app.get('/orders/:id/edit', async (req, reply) => {
    const o = mustOrder(db, idParam(req));
    if (!isOpen(o.status)) return see(reply, `/orders/${o.id}`);
    return editPage(reply, o, valsFromOrder(db, o), []);
  });
  app.post('/orders/:id', async (req, reply) => {
    const o = mustOrder(db, idParam(req)); const b = posted(req); const v = valsFromBody(b);
    if (b.op === 'preview') { const pe = previewErrors(b, o); return editPage(reply, o, v, pe.errors, pe.status, tryQuote(b, o)); }
    try {
      const i = editPatch(b, o);
      // the client is required here too, and a changed name really changes it (owner 2026-12-18)
      const typed = (b.clientName ?? '').trim();
      // an erased client's order (anonymised) is still edited without one (review F2)
      if (!typed && !o.anonymized) throw new DomainError('client', CLIENT_REQUIRED, 400, 'clientName');
      tx(db, () => {
        const u = updateOrder(db, o.id, i, Number(b.version), dctx());
        if (typed && typed !== clientName(o.client_id)) setOrderClient(db, o.id, { name: typed }, u.version, dctx());
      });
      return see(reply, `/orders/${o.id}?t=updated`);
    } catch (e) { const f = fieldErrors(e); return editPage(reply, o, v, f.errors, f.status, tryQuote(b, o)); }
  });

  // ---------- The client only (owner 2026-12-18): the one change a closed order still takes; open orders use it too
  const clientPage = (reply: Rep, o: Order, value: string, errors: FieldErr[], status = 200) => {
    const clients = db.prepare('SELECT name FROM clients WHERE erased_at IS NULL ORDER BY name COLLATE NOCASE LIMIT 500').all() as { name: string }[];
    const body = html`${topbar('Клієнт замовлення', { back: `/orders/${o.id}` })}
<form method="post" action="/orders/${o.id}/client" class="card pad stack" novalidate>${errorSummary(errors)}
<p class="small muted">Замовлення № ${o.id}: ${o.cake_name} · ${orderAmount(o)}. Змінюється лише клієнт${isOpen(o.status) ? '' : ' — ціна, вага й оплати закритого замовлення не змінюються'}.</p>
${field({ name: 'clientName', label: 'Клієнт', value, errors, attrs: 'list="order-client-list"', autocomplete: 'off' })}
<datalist id="order-client-list">${clients.map((c) => html`<option value="${c.name}"></option>`)}</datalist>
<input type="hidden" name="version" value="${o.version}">
<div class="hstack">${button('Зберегти клієнта', { kind: 'primary' })}${button('Назад', { href: `/orders/${o.id}`, kind: 'ghost' })}</div></form>`;
    return sendHtml(reply, shell(db, { title: (errors.length ? 'Помилка: ' : '') + 'Клієнт замовлення', active: 'orders', body, error: errors.length > 0 }), status);
  };
  app.get('/orders/:id/client', async (req, reply) => { const o = mustOrder(db, idParam(req)); return clientPage(reply, o, clientName(o.client_id), []); });
  app.post('/orders/:id/client', async (req, reply) => {
    const o = mustOrder(db, idParam(req)); const b = posted(req);
    try {
      setOrderClient(db, o.id, { name: b.clientName ?? '' }, Number(b.version), dctx());
      return see(reply, `/orders/${o.id}?t=updated`);
    } catch (e) { const f = fieldErrors(e, 'clientName'); return clientPage(reply, mustOrder(db, o.id), b.clientName ?? '', f.errors, f.status); }
  });

  // ---------- Status, prepay, delete
  app.post('/orders/:id/status', async (req, reply) => {
    const b = body(req); const id = idParam(req);
    stepStatus(db, id, b.to as Status, Number(b.version), dctx());
    return see(reply, `/orders/${id}?t=status`);
  });
  app.post('/orders/:id/prepaid', async (req, reply) => {
    const b = body(req); const id = idParam(req);
    const amt = parseEur(b.amount);
    if (amt === null) throw new DomainError('amount', 'Вкажіть суму передоплати', 400, 'amount');
    markPrepaid(db, id, amt, Number(b.version), dctx());
    return see(reply, `/orders/${id}?t=prepaid`);
  });
  app.post('/orders/:id/delete', async (req, reply) => {
    const id = idParam(req);
    deleteOrder(db, id, Number(body(req).version));
    return seeBack(reply, body(req).back, '/orders', 'deleted');
  });

  // ---------- Cancel
  const cancelPage = (reply: Rep, o: Order, errors: FieldErr[], status = 200) => {
    const hint = cancelHint(localDate(ctx.now()), o.due_date);
    const body = html`${topbar('Скасувати замовлення', { back: `/orders/${o.id}` })}
<form method="post" action="/orders/${o.id}/cancel" class="card pad stack narrow">${errorSummary(errors)}<input type="hidden" name="version" value="${o.version}">
<p>${o.cake_name} · ${ukDayLong(o.due_date)}. Передоплата: <strong>${eur(o.prepaid_cents)}</strong>.</p>
<p class="small muted">${hint === 'refund' ? 'До видачі більше 3 днів — зазвичай передоплату повертають.' : 'До видачі 3 дні або менше — передоплату зазвичай залишають (продукти вже куплено).'}</p>
<fieldset class="field"><legend>Передоплата</legend><div class="seg wrap">
${[['keep', 'Залишити'], ['refund_all', 'Повернути всю'], ['refund_part', 'Повернути частину']].map(([k, l]) => html`<label><input type="radio" name="kind" value="${k}" ${(hint === 'refund' ? 'refund_all' : 'keep') === k ? raw('checked') : ''}><span>${l}</span></label>`)}</div></fieldset>
${field({ name: 'refund', label: 'Повернути, €', inputmode: 'decimal', optional: true, errors })}
${field({ name: 'spent', label: 'Уже витрачено на продукти, €', inputmode: 'decimal', optional: true, errors })}
${button('Скасувати замовлення', { kind: 'danger' })}</form>`;
    return sendHtml(reply, shell(db, { title: 'Скасувати замовлення', active: 'orders', body, error: errors.length > 0 }), status);
  };
  app.get('/orders/:id/cancel', async (req, reply) => cancelPage(reply, mustOrder(db, idParam(req)), []));
  app.post('/orders/:id/cancel', async (req, reply) => {
    const o = mustOrder(db, idParam(req)); const b = body(req);
    try {
      const refund = b.refund?.trim() ? parseEur(b.refund) ?? NaN : undefined;
      const spent = b.spent?.trim() ? parseEur(b.spent) ?? NaN : undefined;
      cancelOrder(db, o.id, { kind: (b.kind as 'keep') ?? 'keep', refundCents: refund, spentCents: spent }, Number(b.version), dctx());
      return see(reply, `/orders/${o.id}?t=cancelled`);
    } catch (e) { const f = fieldErrors(e); return cancelPage(reply, o, f.errors, f.status); }
  });

  // ---------- Close (evening weigh-in)
  app.get('/orders/:id/close', async (req, reply) => {
    const o = mustOrder(db, idParam(req));
    if (!isOpen(o.status)) return see(reply, `/orders/${o.id}`);
    return orderPage(reply, o, {}, { errors: [], vals: {}, status: 200 });
  });
  app.post('/orders/:id/close', async (req, reply) => {
    const o = mustOrder(db, idParam(req)); const b = body(req);
    try {
      const real = b.realWeight?.trim() ? parseKgToGrams(b.realWeight) ?? NaN : null;
      const bal = b.balance?.trim() ? parseEur(b.balance) ?? NaN : null;
      // empty means 0; anything not a number of euros is refused by the one checker
      const extra = b.extraCost?.trim() ? parseEur(b.extraCost) ?? NaN : null;
      closeOrder(db, o.id, { realWeightG: real, method: b.method ?? '', balancePaidCents: bal, extraCostCents: extra }, Number(b.version), dctx());
      return see(reply, `/orders/${o.id}?t=closed`);
    } catch (e) {
      const f = fieldErrors(e, 'realWeight');
      const cur = getOrder(db, o.id);
      if (!cur || !isOpen(cur.status)) throw e;
      return orderPage(reply, cur, {}, { errors: f.errors, vals: b, status: f.status });
    }
  });

  // ---------- AI proposals
  const proposalPage = (reply: Rep, p: Proposal, v: FormVals, errors: FieldErr[], status?: number, token?: string, quote?: Raw, mergeFirst?: number) => {
    const chat = chatById(db, p.chat_id);
    const hint = mergeHint(db, { cakeId: Number(v.cakeId) || null, weightG: parseKgToGrams(v.weight ?? ''), dueDate: v.dueDate });
    const first = !!hint && hint.id === mergeFirst;
    const extra = hint ? button(`Обʼєднати з #${hint.id}`, { kind: first ? 'primary' : '', name: 'mergeWith', value: String(hint.id), attrs: 'aria-describedby="merge-note"' }) : undefined;
    const note = hint ? html`<p class="m" id="merge-note">Вже є замовлення #${hint.id} на цей торт і дату. «Обʼєднати з #${hint.id}» створить замовлення і відкриє обʼєднання — обʼєднається лише після вашого підтвердження.</p>` : '';
    const intro = html`<div class="ai card pad stack"><span class="label">${icon('spark', 16)} ШІ знайшов домовленість</span>${chat ? html`<span class="small aiwho">${channelTag(chat.channel)} ${chat.title}</span>` : ''}${p.quote_text ? html`<blockquote class="small">«${p.quote_text}»</blockquote>` : ''}<span class="m">Перевірте поля — замовлення створиться лише після підтвердження.</span>${note}</div>`;
    // the form starts with the price named in the chat, says it is not the catalogue's, and 12:00 is not passed off as agreed
    const i = proposalInput(db, p); const cake = i.cakeId ? getCake(db, i.cakeId) : undefined; const per = cake?.unit === 'piece' ? 'шт' : 'кг';
    const named = i.unitPriceCents ?? i.doubtPriceCents;
    const inList = cake ? ` У каталозі ${eur(cake.price_cents)}.` : '';
    const fields: OrderFieldOpts = {
      agreedPrice: !named ? undefined : { unit: cake?.unit ?? 'kg', doubt: !i.unitPriceCents, hint: i.unitPriceCents
        ? cake ? `У чаті ви назвали ${eur(named)} за ${per}, а в каталозі ${eur(cake.price_cents)}. Порахуємо за цим полем.` : `У чаті ви назвали ${eur(named)} за ${per}. Порахуємо за цим полем, а не за каталогом.`
        : `У чаті є ціна ${eur(named)} за ${per}, але незрозуміло, чи ви на неї погодились.${inList} Впишіть ту, про яку домовились.` },
      timeHint: i.timeAgreed ? undefined : 'У чаті про час не домовлялись. 12:00 стоїть для прикладу — перевірте.',
    };
    return newPage(reply, v, errors, { fields, status, token, action: `/proposals/${p.id}/confirm`, title: 'Підтвердити замовлення', intro, submit: 'Створити замовлення', submitKind: first ? '' : 'primary', extra, quote: quote ?? tryQuote(Object.fromEntries(Object.entries(v)) as Record<string, string>) });
  };
  app.get('/proposals/:id', async (req, reply) => {
    const p = getProposal(db, idParam(req));
    if (!p) throw new DomainError('proposal_gone', 'Пропозицію не знайдено', 404);
    if (p.kind === 'paid') return see(reply, `/chats/${p.chat_id}`);
    if (p.status === 'accepted' && p.order_id) return see(reply, `/orders/${p.order_id}`);
    if (p.status === 'dismissed') return see(reply, `/chats/${p.chat_id}`); // a newer reading replaced it: the right card is there
    if (p.kind === 'change' && p.order_id) {
      const o = mustOrder(db, p.order_id); const a = JSON.parse(p.payload) as AgreementT;
      const v = valsFromOrder(db, o);
      if (a.weightKg) v.weight = String(a.weightKg).replace('.', ','); if (a.dueDate) v.dueDate = a.dueDate; if (a.dueTime) v.dueTime = a.dueTime;
      if (a.decorEur !== null) { v.decor = String(a.decorEur).replace('.', ','); v.notes = withDecorNote(v.notes, a.decorLabel); }
      if (a.wishes && !v.notes.toLowerCase().includes(a.wishes.toLowerCase())) v.notes = [v.notes.trimEnd(), `Побажання: ${a.wishes}`].filter(Boolean).join('\n');
      return changePage(reply, p, o, v, []);
    }
    const i = proposalInput(db, p); const chat = chatById(db, p.chat_id);
    const v = valsFromInput(i, chat ? clientName(chat.client_id) || chat.title : '');
    // a price that only may have been agreed: the field starts with the catalogue's and the hint names the other
    if (i.doubtPriceCents) { const c = i.cakeId ? getCake(db, i.cakeId) : undefined; v.unitPrice = c ? num(c.price_cents / 100) : ''; v.unitPriceFor = c ? String(c.id) : ''; }
    return proposalPage(reply, p, v, i.cakeId ? [] : [{ field: 'cakeId', message: `ШІ не знайшов «${i.cakeName}» у каталозі — оберіть торт` }], undefined, undefined, undefined, Number(q(req).merge) || undefined);
  });
  app.post('/proposals/:id/confirm', async (req, reply) => {
    const p = getProposal(db, idParam(req)); const b = posted(req); const v = valsFromBody(b);
    if (!p) throw new DomainError('proposal_gone', 'Пропозицію не знайдено', 410);
    if (b.op === 'preview') { const pe = previewErrors(b); return proposalPage(reply, p, v, pe.errors, pe.status, validToken(b.form_token) ? b.form_token : undefined, tryQuote(b)); }
    try {
      if (!validToken(b.form_token)) return proposalPage(reply, p, v, [MISSING_TOKEN], 400, undefined, tryQuote(b));
      const r = confirmProposal(db, p.id, inputFromBody(b), { ...dctx(), formToken: b.form_token, expectedPriceCents: null });
      // «Обʼєднати з #N»: the order is created; the merge itself waits for the owner's «Обʼєднати» on the merge screen
      const withId = /^\d{1,12}$/.test(b.mergeWith ?? '') ? Number(b.mergeWith) : 0;
      const made = getOrder(db, r.orderId);
      const partner = withId && made && !orderExtras(db, made.id).length ? db.prepare(`SELECT o.id FROM orders o JOIN bakes b ON b.id = o.bake_id WHERE ${MERGEABLE_SQL} AND o.id = ? AND o.cake_id = ? AND o.id != ?`).get(withId, made.cake_id, made.id) as { id: number } | undefined : undefined;
      if (partner && made) return see(reply, `/bakes/merge?cake=${made.cake_id}&ids=${made.id}&ids=${partner.id}`);
      return see(reply, `/orders/${r.orderId}?t=created${r.loadWarning ? '&w=load' : ''}`);
    } catch (e) { const f = fieldErrors(e); return proposalPage(reply, p, v, f.errors, f.status, validToken(b.form_token) ? b.form_token : undefined, tryQuote(b)); }
  });
  const changePage = (reply: Rep, p: Proposal, o: Order, v: FormVals, errors: FieldErr[], status?: number) => {
    const chat = chatById(db, p.chat_id);
    const body = html`${topbar('Зміна замовлення', { back: `/orders/${o.id}` })}
<div class="ai card pad stack"><span class="label">${icon('spark', 16)} Клієнт хоче змінити</span>${chat ? html`<span class="small aiwho">${channelTag(chat.channel)} ${chat.title}</span>` : ''}<blockquote class="small">«${p.quote_text}»</blockquote>
<span class="m">Зараз: ${orderAmount(o)}, ${ukDayShort(o.due_date)} ${o.due_time}${o.decor_cents ? `, декор ${eur(o.decor_cents)}` : ''}. Клієнту нічого не надсилається.</span></div>
<form method="post" action="/proposals/${p.id}/apply" class="card pad stack">${orderFields(db, v, errors, { lockCake: true, noExtras: !ownCake(o) })}<input type="hidden" name="version" value="${o.version}">
<div class="hstack">${button('Застосувати зміну', { kind: 'primary' })}</div></form>
<div class="hstack">${postButton(`/proposals/${p.id}/snooze`, 'Не зараз', { sm: true })}${postButton(`/proposals/${p.id}/reject`, 'Це не зміна', { sm: true, kind: 'ghost' })}</div>`;
    return sendHtml(reply, shell(db, { title: (errors.length ? 'Помилка: ' : '') + 'Зміна замовлення', active: 'orders', body, error: errors.length > 0 }), status ?? (errors.length ? 400 : 200));
  };
  app.post('/proposals/:id/apply', async (req, reply) => {
    const p = getProposal(db, idParam(req)); const b = posted(req);
    if (!p || !p.order_id) throw new DomainError('proposal_gone', 'Пропозицію не знайдено', 410);
    const o = mustOrder(db, p.order_id);
    try {
      const i = editPatch(b, o); i.clientId = o.client_id; i.chatId = o.chat_id;
      applyChange(db, p.id, i, Number(b.version), dctx());
      return see(reply, `/orders/${o.id}?t=updated`);
    } catch (e) { const f = fieldErrors(e); return changePage(reply, p, o, valsFromBody(b), f.errors, f.status); }
  });
  // «Підтвердити оплату»: the paid proposal is accepted and its conversation joins the order; the payment itself is recorded on the order
  app.post('/proposals/:id/paid', async (req, reply) => {
    const orderId = acceptPaid(db, idParam(req), ctx.now());
    return see(reply, `/orders/${orderId}?t=paid_ack#pay`);
  });
  app.post('/proposals/:id/snooze', async (req, reply) => {
    const p = getProposal(db, idParam(req)); snoozeProposal(db, idParam(req), ctx.now());
    return seeBack(reply, body(req).back, p ? `/chats/${p.chat_id}` : '/', 'snoozed');
  });
  app.post('/proposals/:id/reject', async (req, reply) => {
    const p = getProposal(db, idParam(req)); rejectProposal(db, idParam(req), ctx.now());
    return seeBack(reply, body(req).back, p ? `/chats/${p.chat_id}` : '/', 'rejected');
  });

  registerBakes(app, ctx);
  void wantsJson; void getOrder;
}
