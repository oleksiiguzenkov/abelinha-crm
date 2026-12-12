// «Приготування»: the cakes to bake and each recipe scaled to its cake (spec 2026-12-12-cooking-page).
// The what-if («Інша вага») is a GET that writes nothing; ticks are POSTs behind the global session and CSRF hooks.
import type { FastifyInstance } from 'fastify';
import { type Ctx, body, q, idParam, sendHtml, see, wantsJson, type Req, type Rep } from '../app.ts';
import { html, raw, type Raw } from '../../lib/html.ts';
import { shell } from '../views/common.ts';
import { topbar, section, button, postButton, banner, chip, empty, cakeThumb, productThumb, statusChip, type FieldErr } from '../ui.ts';
import { cookingList, cookingView, resolveTarget, setTick, resetTicks, type CookView, type CookRow, type Target } from '../../domain/cooking.ts';
import { MAX_ORDER_WEIGHT_G, MAX_QTY } from '../../domain/orders.ts';
import { DomainError } from '../../domain/catalog.ts';
import type { Status } from '../../domain/orderStates.ts';
import { kg, num, parseKgToGrams } from '../../lib/money.ts';
import { localDate, ukDayLong, ukDayShort } from '../../lib/time.ts';

const amountOf = (unit: 'kg' | 'piece', g: number | null, qty: number | null) => (unit === 'kg' ? kg(g ?? 0) : `${qty ?? 0} шт`);

/** «Інша вага» / «Інша кількість»: a kg cake takes 0,001…1000 kg, a piece cake 1…1000 pieces (the order caps). */
export function parseWhatIf(unit: 'kg' | 'piece', raw0: string | undefined): { weightG?: number; qty?: number; error?: string } {
  const t = (raw0 ?? '').trim();
  if (!t) return {};
  if (unit === 'kg') {
    const g = parseKgToGrams(t);
    if (g === null || !Number.isSafeInteger(g) || g < 1 || g > MAX_ORDER_WEIGHT_G) return { error: 'Вага від 0,001 до 1000 кг — напр. 2,5' };
    return { weightG: g };
  }
  if (!/^\d+$/.test(t) || Number(t) < 1 || Number(t) > MAX_QTY) return { error: 'Кількість від 1 до 1000' };
  return { qty: Number(t) };
}

export function registerCooking(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;

  // ---------- the list
  const rowView = (r: CookRow) => html`<a class="ocard row cookrow" href="${r.href}">${cakeThumb(r.cakePhoto, r.cakeName)}
<span class="grow"><strong>${r.cakeName}</strong>${r.target.kind === 'bake' ? html` ${chip(`Один торт · ${r.orders.length} замовл.`)}` : ''}
<span class="sub"><span class="num">${amountOf(r.unit, r.weightG, r.qty)}</span> · ${ukDayShort(r.dueDate)}, ${r.dueTime}</span>
<span class="sub">${r.orders.map((o) => o.client || 'без клієнта').join(', ')}</span></span>${raw('<svg class="chev" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m9 6 6 6-6 6"/></svg>')}</a>`;

  app.get('/cooking', async (req, reply) => {
    const groups = cookingList(db, localDate(ctx.now()));
    const body2 = html`${topbar('Приготування', { back: '/more', sub: 'Що спекти й скільки чого брати' })}
${groups.length ? groups.map((g) => section(g.label, html`<div class="list">${g.rows.map(rowView)}</div>`)) : empty('Нічого готувати', 'Відкриті замовлення й обʼєднані торти зʼявляться тут.', button('Замовлення', { href: '/orders' }), 'orders')}`;
    return sendHtml(reply, shell(db, { title: 'Приготування', active: 'more', body: body2, toast: q(req).t }));
  });

  // ---------- one cake
  const base = (t: Target) => `/cooking/${t.kind}/${t.id}`;
  const linesView = (v: CookView, w: string) => {
    const canTick = v.state !== 'cancelled' && v.statusText !== 'closed';
    return html`<ul class="shop cook">${v.lines.map((l) => html`<li class="row ${l.ticked ? 'done' : ''}">
${canTick ? html`<form method="post" action="${base(v.target)}/tick" class="inline" data-tick><input type="hidden" name="item" value="${l.key}"><input type="hidden" name="value" value="${l.ticked ? 0 : 1}">${w ? html`<input type="hidden" name="w" value="${w}">` : ''}
<button class="check" type="submit" aria-pressed="${String(l.ticked)}" aria-label="${l.ticked ? 'Зняти позначку' : 'Взято'}: ${l.name}" data-name="${l.name}">${l.ticked ? '✓' : ''}</button></form>` : ''}
${productThumb(l.photo, l.name)}
<span class="grow"><strong>${l.name}</strong>${l.amount.exact ? html`<span class="sub">точно ${l.amount.exact}</span>` : ''}</span>
<span class="amt num">${l.amount.text}</span></li>`)}</ul>`;
  };

  const cookPage = async (req: Req, reply: Rep, t: Target) => {
    const moved = resolveTarget(db, t);
    if (moved) return see(reply, moved.redirect + (q(req).w ? `?w=${encodeURIComponent(q(req).w)}` : ''));
    const plain = cookingView(db, t);
    const w = q(req).w ?? '';
    const wi = parseWhatIf(plain.unit, w);
    const errors: FieldErr[] = wi.error ? [{ field: 'w', message: wi.error }] : [];
    const v = wi.weightG !== undefined || wi.qty !== undefined ? cookingView(db, t, { weightG: wi.weightG, qty: wi.qty }) : plain;
    const keepW = wi.error ? '' : w;
    const who = t.kind === 'order'
      ? html`<a href="/orders/${v.orders[0].id}">${v.orders[0].client || 'без клієнта'} · № ${v.orders[0].id}</a>`
      : html`<a href="/bakes/${t.id}">Один торт</a>: ${v.orders.map((o, i) => html`${i ? ', ' : ''}<a href="/orders/${o.id}">${o.client || 'без клієнта'} · ${amountOf(v.unit, o.weightG, o.qty)}</a>`)}`;
    const err = errors[0];
    const whatIf = html`<form method="get" action="${base(t)}" class="card pad stack whatif" data-cook-whatif role="search" aria-label="Інша вага">
<div class="field" id="f-w"><label for="f-w-in">${v.unit === 'kg' ? 'Інша вага, кг' : 'Інша кількість, шт'} <span class="opt">· нічого не зберігається</span></label>
<div class="hstack"><input id="f-w-in" name="w" type="text" inputmode="${v.unit === 'kg' ? 'decimal' : 'numeric'}" autocomplete="off" value="${w}" placeholder="${v.unit === 'kg' ? num((v.baseWeightG ?? 0) / 1000, 3) : String(v.baseQty ?? '')}" ${err ? raw('aria-invalid="true" aria-describedby="e-w"') : ''}>
${button('Перерахувати', {})}</div>
${err ? html`<span class="err" id="e-w">${err.message}</span>` : ''}</div></form>`;
    const out = html`<div data-cook-out aria-live="polite">${v.whatIf ? banner('warn', html`Розрахунок на <strong>${amountOf(v.unit, v.weightG, v.qty)}</strong> замість ${amountOf(v.unit, v.baseWeightG, v.baseQty)} — нічого не збережено.`, { href: base(t), label: 'Як у замовленні' }) : ''}
${v.hasRecipe ? linesView(v, keepW) : empty('Рецепта ще немає', `Додайте склад на 1 ${v.unit === 'kg' ? 'кг' : 'шт'} — і тут буде, скільки чого брати.`, v.cakeId ? button('Додати рецепт', { href: `/recipes/${v.cakeId}/edit`, kind: 'primary' }) : undefined, 'book')}</div>`;
    const notes = v.summary || v.steps.length ? section('Як готувати', html`<div class="card pad stack cooknotes">${v.summary ? html`<p>${v.summary}</p>` : ''}${v.steps.length ? html`<ol>${v.steps.map((s) => html`<li>${s}</li>`)}</ol>` : ''}</div>`) : '';
    const stateBanner = v.state === 'cancelled'
      ? banner('alert', t.kind === 'bake' ? 'Торт розʼєднано — кожне замовлення готується окремо.' : 'Замовлення скасовано — готувати не треба.', { href: '/cooking', label: 'До списку' })
      : v.state === 'done' ? banner('ok', v.statusText === 'closed' ? 'Цей торт уже закрито.' : 'Цей торт уже готовий.') : '';
    const body2 = html`${topbar(v.cakeName, { back: '/cooking', sub: html`<span class="num">${amountOf(v.unit, v.baseWeightG, v.baseQty)}</span> · ${ukDayLong(v.dueDate)}, ${v.dueTime}` })}
<span data-wakelock hidden></span>
${stateBanner}
<div class="cols cookcols"><div class="stack">
<section class="card pad cookhead" aria-label="Торт">${cakeThumb(v.cakePhoto, v.cakeName)}<div class="stack" style="gap:2px"><strong class="big num">${amountOf(v.unit, v.baseWeightG, v.baseQty)}</strong>
<span>${ukDayLong(v.dueDate)}, ${v.dueTime}</span><span class="small">${who}</span>
${t.kind === 'order' && v.orders[0] ? html`<span>${statusChip(v.orders[0].status as Status)}</span>` : ''}</div></section>
${v.ordersSumG !== null ? html`<p class="small muted">Вага торта ${kg(v.baseWeightG ?? 0)}, сума замовлень ${kg(v.ordersSumG)}. Кількості — на вагу торта, як у закупах.</p>` : ''}
${v.hasRecipe || v.whatIf ? whatIf : ''}
${out}
${v.hasRecipe && v.state !== 'cancelled' && v.statusText !== 'closed' ? html`<div class="between cookfoot"><span class="small muted">Позначки видно на всіх пристроях.</span>${postButton(`${base(t)}/reset`, 'Скинути', { kind: 'ghost', sm: true, confirm: 'Зняти всі позначки цього торта?', fields: keepW ? { w: keepW } : {} })}</div>` : ''}
</div><div class="stack">${notes}</div></div>`;
    return sendHtml(reply, shell(db, { title: (errors.length ? 'Помилка: ' : '') + `Приготування · ${v.cakeName}`, active: 'more', body: body2, toast: q(req).t, error: errors.length > 0 }), errors.length ? 400 : 200);
  };
  const back = (t: Target, b: Record<string, string>) => `${base(t)}${b.w && !parseWhatIf('kg', b.w).error ? `?w=${encodeURIComponent(b.w)}` : ''}`;

  for (const kind of ['order', 'bake'] as const) {
    app.get(`/cooking/${kind}/:id`, async (req, reply) => cookPage(req, reply, { kind, id: idParam(req) }));
    app.post(`/cooking/${kind}/:id/tick`, async (req, reply) => {
      const t: Target = { kind, id: idParam(req) }; const b = body(req);
      if (b.value !== '0' && b.value !== '1') throw new DomainError('value', 'Невірне значення позначки', 400);
      setTick(db, t, b.item ?? '', b.value === '1', ctx.now());
      if (wantsJson(req)) return reply.send({ ok: true, item: b.item, ticked: b.value === '1' });
      return see(reply, back(t, b));
    });
    app.post(`/cooking/${kind}/:id/reset`, async (req, reply) => {
      const t: Target = { kind, id: idParam(req) };
      resetTicks(db, t);
      return see(reply, back(t, body(req)));
    });
  }
}
