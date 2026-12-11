// Bakes (spec §3.31): merge screen, slice sale, bake page with lines, weigh-in, AI-found requests and the announcement draft.
import type { FastifyInstance } from 'fastify';
import { type Ctx, body, bodyAll, q, idParam, sendHtml, see, type Req, type Rep } from '../app.ts';
import { html, raw, type Raw } from '../../lib/html.ts';
import { shell, fieldErrors } from '../views/common.ts';
import { topbar, section, button, postButton, field, errorSummary, banner, chip, icon, channelTag, empty, moneyLine, cakeThumb, statusChip, type FieldErr } from '../ui.ts';
import {
  createSliceBake, addSliceLine, setLineSlices, updateBake, mergeOrders, mergePreview, unmergeBake, closeBake, mustBake, bakeSummary, bakeEvents,
  defaultSlicePrice, SLICE_SIZES, RESERVES, mergeSuggestions, type MergeOpts,
} from '../../domain/bakes.ts';
import { getOrder, type Order, type Ctx as DCtx } from '../../domain/orders.ts';
import { sliceRequests, acceptSliceRequest, acceptAllSliceRequests } from '../../domain/proposals.ts';
import { draftAnnouncement } from '../../domain/reply.ts';
import { queueSend } from '../../domain/outbox.ts';
import { listCakes, getCake, DomainError } from '../../domain/catalog.ts';
import { getSettings } from '../../domain/settings.ts';
import { eur, kg, parseEur, parseKgToGrams } from '../../lib/money.ts';
import { localDate, localTime, ukDayLong, ukDayShort } from '../../lib/time.ts';
import { orderAmount } from '../views/orders.ts';

export function registerBakes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const dctx = (): DCtx => ({ now: ctx.now(), today: localDate(ctx.now()) });
  const clientName = (id: number | null) => (id ? (db.prepare('SELECT name FROM clients WHERE id = ?').get(id) as { name: string } | undefined)?.name ?? '' : '');

  // ---------- Merge (manual first: cake → all its active orders → tick by hand; the AI hint only pre-ticks)
  const mergePage = (req: Req, reply: Rep, ids: number[], opts: MergeOpts, errors: FieldErr[], status = 200, cakeQ?: number) => {
    const today = localDate(ctx.now());
    const cands = db.prepare(`SELECT o.* FROM orders o JOIN bakes b ON b.id = o.bake_id WHERE b.mode = 'single' AND o.unit = 'kg' AND o.status IN ('new','prepaid','in_work') AND o.due_date >= ? ORDER BY o.cake_name, o.due_date, o.id`).all(today) as Order[];
    const byCake = new Map<number, Order[]>();
    for (const o of cands) byCake.set(o.cake_id ?? 0, [...(byCake.get(o.cake_id ?? 0) ?? []), o]);
    const fromIds = cands.find((o) => ids.includes(o.id))?.cake_id ?? undefined;
    const cakeId = (cakeQ && byCake.has(cakeQ) ? cakeQ : undefined) ?? fromIds ?? [...byCake.entries()].find(([, l]) => l.length >= 2)?.[0] ?? [...byCake.keys()][0];
    const list = cakeId !== undefined ? byCake.get(cakeId) ?? [] : [];
    const picked = ids.filter((i) => list.some((o) => o.id === i));
    const hint = cakeId !== undefined ? mergeSuggestions(db, today).find((m) => m.cakeId === cakeId) : undefined;
    const hintApplied = !!hint && hint.orderIds.every((i) => picked.includes(i));
    let preview: Raw = html``;
    if (picked.length >= 2 && !errors.length) {
      try {
        const p = mergePreview(db, picked, opts);
        preview = html`<div class="card pad stack" aria-live="polite"><h2 class="serif">Один торт: ${p.cakeName}</h2>
${p.warnings.map((w) => banner('warn', w))}
<div class="lines">${moneyLine('Загальна вага', null, { sub: kg(p.weightG) })}${opts.mode === 'slices' ? moneyLine('Шматочків', null, { sub: `${p.slices} по ${p.sliceG} г` }) : ''}${moneyLine('Видача', null, { sub: `${ukDayLong(p.dueDate)}, ${p.dueTime}` })}${moneyLine('Собівартість одного торта', p.costCents, { total: true })}</div>
${button('Обʼєднати', { kind: 'primary', name: 'op', value: 'confirm', block: true })}</div>`;
      } catch (e) { errors = fieldErrors(e, 'orders').errors; status = 409; }
    }
    const cakeName = list[0]?.cake_name ?? '';
    const body = html`${topbar('Обʼєднати замовлення', { back: '/orders', sub: 'оберіть торт і замовлення вручну' })}
${cands.length ? html`<form method="post" action="/bakes/merge" class="cols"><div class="stack" id="f-orders">${errorSummary(errors)}
<input type="hidden" name="cake" value="${cakeId ?? ''}">
${section('1 · Торт', html`<div class="hstack wrap" role="group" aria-label="Торт">${[...byCake.entries()].map(([id, l]) => html`<a class="chip ${id === cakeId ? 'on' : ''}" href="/bakes/merge?cake=${id}" ${id === cakeId ? raw('aria-current="true"') : ''}>${l[0].cake_name} · ${l.length}</a>`)}</div>`)}
${section(`2 · Замовлення на ${cakeName}`, list.length < 2 ? html`<p class="small muted">На цей торт лише одне активне замовлення — обʼєднувати нічого.</p>` : html`<div class="list">${list.map((o) => html`<label class="row pick"><input type="checkbox" name="ids" value="${o.id}" ${picked.includes(o.id) ? raw('checked') : ''}>
${cakeThumb(o.cake_photo, o.cake_name)}<span class="grow"><strong>${clientName(o.client_id) || 'без клієнта'}</strong><span class="sub">${kg(o.weight_g ?? 0)} · ${ukDayShort(o.due_date)} ${o.due_time}</span></span>${o.channel ? channelTag(o.channel) : ''}</label>`)}</div>`)}
${hint && !hintApplied && list.length >= 2 ? html`<div class="card pad stack ai"><span class="label">Підказка ШІ · необовʼязково</span><p class="small">${hint.orderIds.length} замовлення на ${hint.cakeName} на близькі дати (${ukDayShort(hint.from)}–${ukDayShort(hint.to)}).</p>
${button(`Обрати ці ${hint.orderIds.length}`, { href: `/bakes/merge?cake=${cakeId}&${hint.orderIds.map((i) => `ids=${i}`).join('&')}`, sm: true })}</div>` : ''}
${list.length >= 2 ? html`${section('3 · Як обʼєднати', html`<fieldset class="field"><legend>Як ділимо</legend><div class="seg">
<label><input type="radio" name="mode" value="slices" ${opts.mode === 'slices' ? raw('checked') : ''}><span>Шматочками</span></label>
<label><input type="radio" name="mode" value="shared" ${opts.mode === 'shared' ? raw('checked') : ''}><span>Один торт</span></label></div></fieldset>
<fieldset class="field" id="f-reserve"><legend>Запас шматочків</legend><div class="seg">${RESERVES.map((r) => html`<label><input type="radio" name="reserve" value="${r}" ${(opts.reserve ?? 0) === r ? raw('checked') : ''}><span>${r}</span></label>`)}</div></fieldset>`)}
${button('Порахувати', { name: 'op', value: 'preview' })}` : ''}</div>
<div>${preview}</div></form>` : empty('Немає що обʼєднати', 'Обʼєднуються відкриті замовлення тортів на вагу.')}`;
    return sendHtml(reply, shell(db, { title: (errors.length ? 'Помилка: ' : '') + 'Обʼєднати замовлення', active: 'orders', body, error: errors.length > 0, toast: q(req).t }), errors.length ? status || 400 : 200);
  };
  const idsOf = (v: string[]) => v.map(Number).filter((n) => Number.isInteger(n) && n > 0);
  app.get('/bakes/merge', async (req, reply) => {
    const qs = req.query as Record<string, string | string[]>;
    const raw2 = qs.ids;
    const ids = idsOf(Array.isArray(raw2) ? raw2 : raw2 ? [raw2] : []);
    return mergePage(req, reply, ids, { mode: 'slices', reserve: 0 }, [], 200, Number(qs.cake) || undefined);
  });
  app.post('/bakes/merge', async (req, reply) => {
    const b = body(req); const ids = idsOf(bodyAll(req, 'ids'));
    const cake = Number(b.cake) || undefined;
    const opts: MergeOpts = { mode: b.mode === 'shared' ? 'shared' : 'slices', reserve: Number(b.reserve ?? 0) };
    if (b.op !== 'confirm') {
      if (ids.length < 2) return mergePage(req, reply, ids, opts, [{ field: 'orders', message: 'Оберіть щонайменше 2 замовлення' }], 400, cake);
      return mergePage(req, reply, ids, opts, [], 200, cake);
    }
    try { const r = mergeOrders(db, ids, opts, dctx()); return see(reply, `/bakes/${r.bakeId}?t=merged_bake`); }
    catch (e) { const f = fieldErrors(e, 'orders'); return mergePage(req, reply, ids, opts, f.errors, f.status, cake); }
  });

  // ---------- New slice sale
  const salePage = (reply: Rep, v: Record<string, string>, errors: FieldErr[], status = 200) => {
    const s = getSettings(db);
    const cakes = listCakes(db).filter((c) => c.unit === 'kg');
    const cake = cakes.find((c) => String(c.id) === v.cakeId);
    const sliceG = Number(v.sliceG || s.sliceGDefault);
    const body = html`${topbar('Продаж шматочками', { back: '/orders' })}
<form method="post" action="/bakes" class="card pad stack narrow">${errorSummary(errors)}
<div class="field" id="f-cakeId"><label for="cake">Торт</label><select id="cake" name="cakeId"><option value="">Оберіть торт</option>${cakes.map((c) => html`<option value="${c.id}" ${String(c.id) === v.cakeId ? raw('selected') : ''}>${c.name} · ${eur(c.price_cents)}/кг</option>`)}</select>${errors.find((e) => e.field === 'cakeId') ? html`<span class="err">${errors.find((e) => e.field === 'cakeId')!.message}</span>` : ''}</div>
${field({ name: 'weight', label: 'Вага торта, кг', value: v.weight ?? '2,4', inputmode: 'decimal', errors })}
<fieldset class="field" id="f-sliceG"><legend>Шматочок</legend><div class="seg">${SLICE_SIZES.map((g) => html`<label><input type="radio" name="sliceG" value="${g}" ${sliceG === g ? raw('checked') : ''}><span>${g} г</span></label>`)}</div></fieldset>
${field({ name: 'slicePrice', label: 'Ціна шматочка, €', value: v.slicePrice ?? '', inputmode: 'decimal', errors, optional: true, hint: cake ? `Порожньо — ${eur(defaultSlicePrice(cake.price_cents, sliceG))} (ціна за кг × вага шматочка, до 0,50 €)` : 'Порожньо — ціна за кг × вага шматочка, до 0,50 €' })}
<div class="grid3">${field({ name: 'dueDate', label: 'Дата', type: 'date', value: v.dueDate ?? '', errors })}${field({ name: 'dueTime', label: 'Видача з', type: 'time', value: v.dueTime ?? '12:00', errors })}${field({ name: 'dueTimeEnd', label: 'до', type: 'time', value: v.dueTimeEnd ?? '18:00', errors, optional: true })}</div>
${button('Створити продаж', { kind: 'primary', block: true })}</form>`;
    return sendHtml(reply, shell(db, { title: (errors.length ? 'Помилка: ' : '') + 'Продаж шматочками', active: 'orders', body, error: errors.length > 0 }), status);
  };
  app.get('/bakes/new', async (req, reply) => salePage(reply, { cakeId: q(req).cake ?? '' }, []));
  app.post('/bakes', async (req, reply) => {
    const b = body(req);
    try {
      const id = createSliceBake(db, {
        cakeId: Number(b.cakeId) || 0, weightG: parseKgToGrams(b.weight) ?? NaN, sliceG: Number(b.sliceG) || undefined,
        slicePriceCents: b.slicePrice?.trim() ? parseEur(b.slicePrice) ?? NaN : null, dueDate: b.dueDate ?? '', dueTime: b.dueTime ?? '', dueTimeEnd: b.dueTimeEnd || null,
      }, dctx());
      return see(reply, `/bakes/${id}?t=added`);
    } catch (e) { const f = fieldErrors(e); return salePage(reply, b, f.errors, f.status); }
  });

  // ---------- Bake page
  const bakePage = async (req: Req, reply: Rep, id: number, errors: FieldErr[] = [], status = 200, extra: { warning?: string | null; draft?: { uk: string; pt: string; en: string } } = {}) => {
    const b = mustBake(db, id); const s = getSettings(db);
    if (b.mode === 'single') { const o = db.prepare('SELECT id FROM orders WHERE bake_id = ? LIMIT 1').get(id) as { id: number } | undefined; return see(reply, o ? `/orders/${o.id}` : '/orders'); }
    const sum = bakeSummary(db, b, s);
    const reqs = sliceRequests(db, id);
    const live = sum.lines.filter((o) => o.status !== 'cancelled');
    const cake = getCake(db, b.cake_id ?? 0);
    const chats = db.prepare('SELECT id, title, channel FROM chats WHERE hidden = 0 AND erased = 0 ORDER BY last_message_at DESC LIMIT 50').all() as { id: number; title: string; channel: string }[];
    const qs = q(req);
    const warning = extra.warning ?? (qs.w ? sum.oversell?.text : null) ?? sum.oversell?.text ?? null;
    const lineRow = (o: Order) => html`<div class="row"><span class="grow"><strong>${clientName(o.client_id) || 'без клієнта'}</strong>
<span class="sub">${orderAmount(o)}${o.sale_kind === 'slices' ? ` · ${eur((o.slices ?? 0) * o.unit_price_cents)}` : ''} · ${o.prepaid_cents ? 'оплачено' : 'не оплачено'}</span>
<span class="hstack">${statusChip(o.status)}${o.channel ? channelTag(o.channel) : ''}</span></span>
${o.sale_kind === 'slices' && b.status === 'open' && o.status !== 'cancelled' && o.status !== 'closed' ? html`<form method="post" action="/bakes/${id}/lines/${o.id}/slices" class="stepper"><label class="sr-only" for="sl-${o.id}">Шматочків</label><input id="sl-${o.id}" name="slices" type="number" min="1" max="100" value="${o.slices ?? 1}" inputmode="numeric">${button('OK', { sm: true })}</form>` : ''}
${button('Відкрити', { href: `/orders/${o.id}`, sm: true, kind: 'ghost' })}</div>`;
    const body = html`${topbar(b.cake_name, { back: '/orders', sub: html`${chip(b.mode === 'slices' ? 'Шматочками' : 'Один торт')} ${chip(b.status === 'open' ? 'Відкрито' : b.status === 'closed' ? 'Зважено' : 'Розʼєднано', b.status === 'open' ? '' : 'ok')}` })}
${errorSummary(errors)}
${warning ? banner('warn', warning, b.status === 'open' ? { href: '#edit', label: 'Збільшити вагу' } : undefined) : ''}
${reqs.length ? html`<div class="card pad ai stack"><span class="label">${icon('spark', 16)} ШІ знайшов у чатах ще ${reqs.length} ${reqs.length === 1 ? 'запит' : reqs.length < 5 ? 'запити' : 'запитів'}</span>
<div class="list">${reqs.map((r) => html`<div class="row"><span class="grow"><strong>${r.chatTitle}</strong> ${channelTag(r.channel)}<span class="sub">${r.slices} шм. · «${r.quote_text}»</span></span>${postButton(`/bakes/${id}/requests/${r.id}/accept`, 'Додати', { sm: true })}</div>`)}</div>
${postButton(`/bakes/${id}/requests/accept-all`, `Додати всі (${reqs.reduce((t, r) => t + r.slices, 0)} шм.)`, { kind: 'primary', block: true })}</div>` : ''}
<div class="cols"><div class="stack">
<div class="card pad stack"><div class="hstack">${cakeThumb(cake?.photo_url, b.cake_name, 'lg')}<div class="stack"><strong>${kg(b.real_weight_g ?? b.weight_g ?? 0)}${b.real_weight_g ? ' (зважено)' : ''}</strong>
<span>${ukDayLong(b.due_date)}, ${b.due_time}${b.due_time_end ? `–${b.due_time_end}` : ''}</span>
${b.mode === 'slices' ? html`<span class="muted">Шматочок ${b.slice_g} г · ${eur(b.slice_price_cents)} · запас ${b.reserve_slices}</span>` : ''}</div></div>
${b.mode === 'slices' ? html`<div class="grid3"><div class="stat"><span class="label">Продано</span><strong>${sum.soldSlices} з ${sum.totalSlices}</strong></div><div class="stat"><span class="label">Вільні</span><strong>${sum.freeSlices}</strong></div><div class="stat"><span class="label">Непродані</span><strong>${eur(sum.unsoldCents)}</strong></div></div>` : ''}
<div class="lines">${moneyLine('Виручка (сума позицій)', sum.revenueCents)}${moneyLine('Собівартість торта', sum.costCents, { sub: sum.containersCents ? `у т.ч. контейнери ${eur(sum.containersCents)}` : '' })}${moneyLine('Прибуток', sum.profitCents, { total: true })}${moneyLine('Отримано', sum.paidCents)}</div></div>
${section(`Клієнти (${live.length})`, html`<div class="list">${sum.lines.map(lineRow)}</div>${!sum.lines.length ? html`<p class="small muted">Поки нікого. Додайте покупця або надішліть оголошення.</p>` : ''}`)}
${b.status === 'open' && b.mode === 'slices' ? html`<form method="post" action="/bakes/${id}/lines" class="card pad stack" id="add"><h2 class="serif">Додати покупця</h2>
<div class="grid2">${field({ name: 'clientName', label: 'Клієнт', errors, attrs: 'list="clients-list"' })}${field({ name: 'slices', label: 'Шматочків', type: 'number', value: 1, inputmode: 'numeric', errors, attrs: 'min="1" max="100"' })}</div>
<datalist id="clients-list">${(db.prepare('SELECT name FROM clients ORDER BY name COLLATE NOCASE LIMIT 500').all() as { name: string }[]).map((c) => html`<option value="${c.name}"></option>`)}</datalist>
${button('Додати', { kind: 'primary' })}</form>` : ''}
${section('Історія', html`<ol class="list small">${bakeEvents(db, id).map((e) => html`<li class="row"><span class="grow">${e.text}</span><span class="muted">${ukDayShort(localDate(e.at))} ${localTime(e.at)}</span></li>`)}</ol>`)}
</div><div class="stack">
${b.status === 'open' ? html`<form method="post" action="/bakes/${id}/close" class="card pad stack" id="close"><h2 class="serif">Зважити торт</h2>
${field({ name: 'realWeight', label: 'Реальна вага, кг', inputmode: 'decimal', errors, hint: 'Ціни шматочків не зміняться — перерахуються собівартість і кількість шматочків.' })}
<input type="hidden" name="version" value="${b.version}">${button('Зберегти вагу', { kind: 'primary' })}</form>` : ''}
${b.status === 'open' && b.mode === 'slices' ? html`<div class="card pad stack" id="announce"><h2 class="serif">Оголошення в чат</h2>
${extra.draft ? html`<form method="post" action="/bakes/${id}/announce/send" class="stack">
<fieldset class="field"><legend>Мова</legend><div class="seg">${(['uk', 'pt', 'en'] as const).map((l, i) => html`<label><input type="radio" name="lang" value="${l}" ${i === 1 ? raw('checked') : ''}><span>${l.toUpperCase()}</span></label>`)}</div></fieldset>
${(['uk', 'pt', 'en'] as const).map((l) => html`<div class="field"><label for="a-${l}">${l === 'uk' ? 'Українською' : l === 'pt' ? 'Português' : 'English'}</label><textarea id="a-${l}" name="text_${l}" rows="3">${extra.draft![l]}</textarea></div>`)}
<div class="field"><label for="a-chat">Куди надіслати</label><select id="a-chat" name="chatId">${chats.map((c) => html`<option value="${c.id}">${c.title} · ${c.channel}</option>`)}</select></div>
${button('Надіслати', { kind: 'primary' })}</form>` : postButton(`/bakes/${id}/announce`, html`${icon('spark', 16)} Згенерувати оголошення`, { block: true })}
<p class="small muted">ШІ лише пише текст. Надсилається тільки кнопкою «Надіслати».</p></div>` : ''}
${b.status === 'open' ? html`<form method="post" action="/bakes/${id}" class="card pad stack" id="edit"><h2 class="serif">Параметри</h2><input type="hidden" name="version" value="${b.version}">
${field({ name: 'weight', label: 'Вага, кг', value: kg(b.weight_g ?? 0).replace(/\s?кг$/, ''), inputmode: 'decimal', errors })}
${b.mode === 'slices' ? html`<fieldset class="field"><legend>Шматочок</legend><div class="seg">${SLICE_SIZES.map((g) => html`<label><input type="radio" name="sliceG" value="${g}" ${b.slice_g === g ? raw('checked') : ''}><span>${g} г</span></label>`)}</div></fieldset>
${field({ name: 'slicePrice', label: 'Ціна шматочка, €', value: (b.slice_price_cents / 100).toFixed(2).replace('.', ','), inputmode: 'decimal', errors })}
<fieldset class="field"><legend>Запас</legend><div class="seg">${RESERVES.map((r) => html`<label><input type="radio" name="reserve" value="${r}" ${b.reserve_slices === r ? raw('checked') : ''}><span>${r}</span></label>`)}</div></fieldset>` : ''}
${button('Зберегти', {})}</form>
${!live.some((o) => o.sale_kind === 'slices') ? postButton(`/bakes/${id}/unmerge`, 'Розʼєднати', { kind: 'ghost', confirm: 'Повернути кожне замовлення окремим тортом?' }) : ''}` : ''}
</div></div>`;
    return sendHtml(reply, shell(db, { title: (errors.length ? 'Помилка: ' : '') + b.cake_name, active: 'orders', body, toast: qs.t, error: errors.length > 0 }), status);
  };
  app.get('/bakes/:id', async (req, reply) => bakePage(req, reply, idParam(req)));
  const act = (fn: (req: Req, id: number) => string | void) => async (req: Req, reply: Rep) => {
    const id = idParam(req);
    try { const to = fn(req, id); return see(reply, to ?? `/bakes/${id}?t=saved`); }
    catch (e) { const f = fieldErrors(e); return bakePage(req, reply, id, f.errors, f.status); }
  };
  app.post('/bakes/:id', act((req, id) => {
    const b = body(req);
    updateBake(db, id, {
      weightG: b.weight?.trim() ? parseKgToGrams(b.weight) ?? NaN : undefined, sliceG: b.sliceG ? Number(b.sliceG) : undefined,
      slicePriceCents: b.slicePrice?.trim() ? parseEur(b.slicePrice) ?? NaN : undefined, reserve: b.reserve !== undefined ? Number(b.reserve) : undefined,
    }, Number(b.version), dctx());
  }));
  app.post('/bakes/:id/lines', act((req, id) => {
    const b = body(req);
    const r = addSliceLine(db, id, { slices: Number(b.slices), clientName: b.clientName }, dctx());
    return `/bakes/${id}?t=added${r.warning ? '&w=1' : ''}`;
  }));
  app.post('/bakes/:id/lines/:oid/slices', act((req, id) => {
    const oid = idParam(req, 'oid'); const o = getOrder(db, oid);
    if (!o || o.bake_id !== id) throw new DomainError('not_found', 'Позицію не знайдено', 404);
    const r = setLineSlices(db, oid, Number(body(req).slices), dctx());
    return `/bakes/${id}?t=saved${r.warning ? '&w=1' : ''}`;
  }));
  app.post('/bakes/:id/close', act((req, id) => {
    const b = body(req);
    closeBake(db, id, parseKgToGrams(b.realWeight) ?? NaN, Number(b.version), dctx());
  }));
  app.post('/bakes/:id/unmerge', act((_req, id) => { unmergeBake(db, id, dctx()); return '/orders?t=saved'; }));
  app.post('/bakes/:id/requests/accept-all', act((_req, id) => { const r = acceptAllSliceRequests(db, id, dctx()); return `/bakes/${id}?t=added${r.warning ? '&w=1' : ''}`; }));
  app.post('/bakes/:id/requests/:pid/accept', act((req, id) => {
    const pid = idParam(req, 'pid');
    const p = db.prepare('SELECT bake_id FROM proposals WHERE id = ?').get(pid) as { bake_id: number | null } | undefined;
    if (!p || p.bake_id !== id) throw new DomainError('not_found', 'Запит не знайдено', 404);
    const r = acceptSliceRequest(db, pid, dctx());
    return `/bakes/${id}?t=added${r.warning ? '&w=1' : ''}`;
  }));
  app.post('/bakes/:id/announce', async (req, reply) => {
    const id = idParam(req);
    try { const d = await draftAnnouncement(db, ctx.ai, id, localDate(ctx.now())); return bakePage(req, reply, id, [], 200, { draft: d }); }
    catch (e) { if (e instanceof DomainError) { const f = fieldErrors(e); return bakePage(req, reply, id, f.errors, f.status); } return bakePage(req, reply, id, [{ field: 'announce', message: 'ШІ зараз недоступний — спробуйте пізніше або напишіть оголошення самі.' }], 503); }
  });
  app.post('/bakes/:id/announce/send', act((req, id) => {
    const b = body(req); const lang = ['uk', 'pt', 'en'].includes(b.lang) ? b.lang : 'pt';
    const chatId = Number(b.chatId);
    if (!chatId) throw new DomainError('chat', 'Оберіть чат', 400, 'chatId');
    queueSend(db, chatId, b[`text_${lang}`] ?? '', ctx.now(), getSettings(db));
    ctx.onQueued?.();
    return `/bakes/${id}?t=queued`;
  }));
}
