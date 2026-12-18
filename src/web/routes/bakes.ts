// Bakes (spec §3.31): the merge screen (one mode: one cake for several real orders), the merged cake's page and its weigh-in.
import type { FastifyInstance } from 'fastify';
import { type Ctx, body, bodyAll, q, idParam, sendHtml, see, type Req, type Rep } from '../app.ts';
import { html, raw, type Raw } from '../../lib/html.ts';
import { shell, fieldErrors } from '../views/common.ts';
import { icon, topbar, section, button, postButton, field, formDialog, errorSummary, banner, chip, channelTag, empty, moneyLine, cakeThumb, statusChip, type FieldErr } from '../ui.ts';
import {
  updateBake, mergeOrders, mergePreview, unmergeBake, closeBake, mustBake, bakeSummary, bakeEvents, mergeSuggestions, MERGEABLE_SQL,
} from '../../domain/bakes.ts';
import { noClientLabel, type Order, type Ctx as DCtx } from '../../domain/orders.ts';
import { getCake } from '../../domain/catalog.ts';
import { getSettings } from '../../domain/settings.ts';
import { eur, kg, parseEur, parseKgToGrams } from '../../lib/money.ts';
import { localDate, localTime, ukDayLong, ukDayShort } from '../../lib/time.ts';
import { orderAmount, ingredientsBlock } from '../views/orders.ts';
import { bakeIngredients } from '../../domain/cooking.ts';

export function registerBakes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const dctx = (): DCtx => ({ now: ctx.now(), today: localDate(ctx.now()) });
  const clientName = (id: number | null) => (id ? (db.prepare('SELECT name FROM clients WHERE id = ?').get(id) as { name: string } | undefined)?.name ?? '' : '');

  // ---------- Merge (manual first: cake → all its active orders → tick by hand; the AI hint only pre-ticks)
  const mergePage = (req: Req, reply: Rep, ids: number[], errors: FieldErr[], status = 200, cakeQ?: number) => {
    const today = localDate(ctx.now());
    const cands = db.prepare(`SELECT o.* FROM orders o JOIN bakes b ON b.id = o.bake_id WHERE ${MERGEABLE_SQL} AND o.due_date >= ? ORDER BY o.cake_name, o.due_date, o.id`).all(today) as Order[];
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
        const p = mergePreview(db, picked);
        preview = html`<div class="card pad stack" aria-live="polite"><h2 class="serif">Один торт: ${p.cakeName}</h2>
${p.warnings.map((w) => banner('warn', w))}
<div class="lines">${moneyLine('Загальна вага', null, { sub: kg(p.weightG) })}${moneyLine('Видача', null, { sub: `${ukDayLong(p.dueDate)}, ${p.dueTime}` })}${moneyLine('Собівартість одного торта', p.costCents, { total: true })}</div>
${button('Обʼєднати', { kind: 'primary', name: 'op', value: 'confirm', block: true })}</div>`;
      } catch (e) { errors = fieldErrors(e, 'orders').errors; status = 409; }
    }
    const cakeName = list[0]?.cake_name ?? '';
    const body = html`${topbar('Обʼєднати замовлення', { back: '/orders', sub: 'оберіть торт і замовлення вручну' })}
${cands.length ? html`<form method="post" action="/bakes/merge" class="cols"><div class="stack" id="f-orders">${errorSummary(errors)}
<input type="hidden" name="cake" value="${cakeId ?? ''}">
${section('1 · Торт', html`<div class="hstack wrap" role="group" aria-label="Торт">${[...byCake.entries()].map(([id, l]) => html`<a class="chip ${id === cakeId ? 'on' : ''}" href="/bakes/merge?cake=${id}" ${id === cakeId ? raw('aria-current="true"') : ''}>${l[0].cake_name} · ${l.length}</a>`)}</div>`)}
${section(`2 · Замовлення на ${cakeName}`, list.length < 2 ? html`<p class="small muted">На цей торт лише одне активне замовлення — обʼєднувати нічого.</p>` : html`<div class="list">${list.map((o) => html`<label class="row pick"><input type="checkbox" name="ids" value="${o.id}" ${picked.includes(o.id) ? raw('checked') : ''}>
${cakeThumb(o.cake_photo, o.cake_name)}<span class="grow"><strong>${clientName(o.client_id) || noClientLabel(o)}</strong><span class="sub">${kg(o.weight_g ?? 0)} · ${ukDayShort(o.due_date)} ${o.due_time}</span></span>${o.channel ? channelTag(o.channel) : ''}</label>`)}</div>`)}
${hint && !hintApplied && list.length >= 2 ? html`<div class="card pad stack ai"><span class="label">Підказка ШІ · необовʼязково</span><p class="small">${hint.orderIds.length} замовлення на ${hint.cakeName} на близькі дати (${ukDayShort(hint.from)}–${ukDayShort(hint.to)}).</p>
${button(`Обрати ці ${hint.orderIds.length}`, { href: `/bakes/merge?cake=${cakeId}&${hint.orderIds.map((i) => `ids=${i}`).join('&')}`, sm: true })}</div>` : ''}
${list.length >= 2 ? html`<p class="small muted">Один торт на суму ваг. Кожне замовлення зберігає свою ціну, оплату й упаковку.</p>
${button('Порахувати', { name: 'op', value: 'preview' })}` : ''}</div>
<div>${preview}</div></form>` : empty('Немає що обʼєднати', 'Обʼєднуються відкриті замовлення тортів на вагу.')}`;
    return sendHtml(reply, shell(db, { title: (errors.length ? 'Помилка: ' : '') + 'Обʼєднати замовлення', active: 'orders', body, error: errors.length > 0, toast: q(req).t }), errors.length ? status || 400 : 200);
  };
  const idsOf = (v: string[]) => v.map(Number).filter((n) => Number.isInteger(n) && n > 0);
  app.get('/bakes/merge', async (req, reply) => {
    const qs = req.query as Record<string, string | string[]>;
    const raw2 = qs.ids;
    const ids = idsOf(Array.isArray(raw2) ? raw2 : raw2 ? [raw2] : []);
    return mergePage(req, reply, ids, [], 200, Number(qs.cake) || undefined);
  });
  app.post('/bakes/merge', async (req, reply) => {
    const b = body(req); const ids = idsOf(bodyAll(req, 'ids'));
    const cake = Number(b.cake) || undefined;
    if (b.op !== 'confirm') {
      if (ids.length < 2) return mergePage(req, reply, ids, [{ field: 'orders', message: 'Оберіть щонайменше 2 замовлення' }], 400, cake);
      return mergePage(req, reply, ids, [], 200, cake);
    }
    try { const r = mergeOrders(db, ids, dctx()); return see(reply, `/bakes/${r.bakeId}?t=merged_bake`); }
    catch (e) { const f = fieldErrors(e, 'orders'); return mergePage(req, reply, ids, f.errors, f.status, cake); }
  });

  // ---------- Bake page
  const bakePage = async (req: Req, reply: Rep, id: number, errors: FieldErr[] = [], status = 200, close?: { vals: Record<string, string> }) => {
    const b = mustBake(db, id); const s = getSettings(db);
    // the weigh-in dialog is open on GET /bakes/:id/close (no-JS page, Today link) and on its own errors
    const closeErrors = close ? errors : [];
    if (close) errors = [];
    if (b.mode === 'single') { const o = db.prepare('SELECT id FROM orders WHERE bake_id = ? LIMIT 1').get(id) as { id: number } | undefined; return see(reply, o ? `/orders/${o.id}` : '/orders'); }
    const sum = bakeSummary(db, b, s);
    const live = sum.lines.filter((o) => o.status !== 'cancelled');
    const cake = getCake(db, b.cake_id ?? 0);
    const qs = q(req);
    const lineRow = (o: Order) => html`<div class="row"><span class="grow"><strong>${clientName(o.client_id) || noClientLabel(o)}</strong>
<span class="sub">${orderAmount(o)} · ${o.prepaid_cents ? 'оплачено' : 'не оплачено'}${sum.shares.has(o.id) ? ` · собівартість ${eur(sum.shares.get(o.id)!)}` : ''}</span>
<span class="hstack">${statusChip(o.status)}${o.channel ? channelTag(o.channel) : ''}</span></span>
${button('Відкрити', { href: `/orders/${o.id}`, sm: true, kind: 'ghost' })}</div>`;
    const body = html`${topbar(b.cake_name, { back: '/orders', sub: html`${chip('Один торт')} ${chip(b.status === 'open' ? 'Відкрито' : b.status === 'closed' ? 'Зважено' : 'Розʼєднано', b.status === 'open' ? '' : 'ok')}` })}
${b.status === 'open' ? formDialog({ id: 'close-dlg', title: 'Зважити й закрити торт', action: `/bakes/${id}/close`, back: `/bakes/${id}`, submit: 'Закрити', open: !!close, errors: closeErrors,
    body: html`<p><strong>${b.cake_name}</strong> · замовлено ${kg(b.weight_g ?? 0)} · ${live.length} замовлення</p>
${field({ name: 'realWeight', label: 'Реальна вага, кг', value: close?.vals.realWeight ?? kg(b.weight_g ?? 0).replace(/\s?кг$/, ''), inputmode: 'decimal', errors: closeErrors, hint: 'Ціни замовлень не зміняться — перерахується собівартість кожного за його вагою.' })}
${field({ name: 'extraCost', label: 'Непередбачені витрати, €', value: close?.vals.extraCost ?? '', inputmode: 'decimal', optional: true, errors: closeErrors, hint: 'напр. коржі не вдалися й довелося переробити. Ділиться між замовленнями за вагою.' })}
<input type="hidden" name="version" value="${b.version}">` }) : ''}
${errorSummary(errors)}
<div class="cols"><div class="stack">
<div class="card pad stack"><div class="hstack">${cakeThumb(cake?.photo_url, b.cake_name, 'lg')}<div class="stack"><strong>${kg(b.real_weight_g ?? b.weight_g ?? 0)}${b.real_weight_g ? ' (зважено)' : ''}</strong>
<span>${ukDayLong(b.due_date)}, ${b.due_time}${b.due_time_end ? `–${b.due_time_end}` : ''}</span></div></div>
<div class="lines">${moneyLine('Виручка (сума замовлень)', sum.revenueCents)}${sum.extraCents > 0 ? moneyLine('Непередбачені витрати', sum.extraCents, { sub: 'у собівартості' }) : ''}${moneyLine('Собівартість торта', sum.costCents, { sub: 'ділиться між замовленнями за вагою' })}${moneyLine('Прибуток', sum.profitCents, { total: true })}${moneyLine('Отримано', sum.paidCents)}</div></div>
${b.status !== 'cancelled' ? ingredientsBlock(bakeIngredients(db, id)) : ''}
${section(`Клієнти (${live.length})`, html`<div class="list">${sum.lines.map(lineRow)}</div>`)}
${section('Історія', html`<ol class="list small">${bakeEvents(db, id).map((e) => html`<li class="row"><span class="grow">${e.text}</span><span class="muted">${ukDayShort(localDate(e.at))} ${localTime(e.at)}</span></li>`)}</ol>`)}
</div><div class="stack">
${b.status === 'open' ? html`<div class="card pad stack" id="close"><h2 class="serif">Зважити торт</h2><p class="small muted">Реальна вага й непередбачені витрати закривають торт. Ціни замовлень не зміняться.</p>
${button(html`${icon('check', 18)} Зважити й закрити`, { href: `/bakes/${id}/close`, kind: 'primary', attrs: 'data-dialog="close-dlg"' })}</div>
<form method="post" action="/bakes/${id}" class="card pad stack" id="edit"><h2 class="serif">Параметри</h2><input type="hidden" name="version" value="${b.version}">
${field({ name: 'weight', label: 'Вага, кг', value: kg(b.weight_g ?? 0).replace(/\s?кг$/, ''), inputmode: 'decimal', errors })}
${button('Зберегти', {})}</form>
${postButton(`/bakes/${id}/unmerge`, 'Розʼєднати', { kind: 'ghost', confirm: 'Повернути кожне замовлення окремим тортом?' })}` : ''}
</div></div>`;
    const bad = errors.length + closeErrors.length > 0;
    return sendHtml(reply, shell(db, { title: (bad ? 'Помилка: ' : '') + b.cake_name, active: 'orders', body, toast: qs.t, error: bad }), status);
  };
  app.get('/bakes/:id', async (req, reply) => bakePage(req, reply, idParam(req)));
  const act = (fn: (req: Req, id: number) => string | void) => async (req: Req, reply: Rep) => {
    const id = idParam(req);
    try { const to = fn(req, id); return see(reply, to ?? `/bakes/${id}?t=saved`); }
    catch (e) { const f = fieldErrors(e); return bakePage(req, reply, id, f.errors, f.status); }
  };
  app.post('/bakes/:id', act((req, id) => {
    const b = body(req);
    updateBake(db, id, { weightG: b.weight?.trim() ? parseKgToGrams(b.weight) ?? NaN : undefined }, Number(b.version), dctx());
  }));
  app.get('/bakes/:id/close', async (req, reply) => {
    const id = idParam(req); const b = mustBake(db, id);
    if (b.status !== 'open') return see(reply, `/bakes/${id}`);
    return bakePage(req, reply, id, [], 200, { vals: {} });
  });
  app.post('/bakes/:id/close', async (req, reply) => {
    const id = idParam(req); const b = body(req);
    try {
      // empty means 0; anything not a number of euros is refused by the one checker
      const extra = b.extraCost?.trim() ? parseEur(b.extraCost) ?? NaN : null;
      closeBake(db, id, parseKgToGrams(b.realWeight) ?? NaN, Number(b.version), dctx(), extra);
      return see(reply, `/bakes/${id}?t=saved`);
    } catch (e) {
      const f = fieldErrors(e, 'realWeight');
      if (mustBake(db, id).status !== 'open') throw e;
      return bakePage(req, reply, id, f.errors, f.status, { vals: b });
    }
  });
  app.post('/bakes/:id/unmerge', act((_req, id) => { unmergeBake(db, id, dctx()); return '/orders?t=saved'; }));
}
