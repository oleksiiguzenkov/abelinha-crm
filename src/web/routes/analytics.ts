// Analytics: Гроші / Торти / Клієнти / Навантаження tabs with server-rendered SVG charts, CSV export.
import type { FastifyInstance } from 'fastify';
import { type Ctx, q, sendHtml } from '../app.ts';
import { html, type Raw } from '../../lib/html.ts';
import { shell } from '../views/common.ts';
import { topbar, section, button, chip, channelTag, empty, moneyLine } from '../ui.ts';
import { analytics, analyticsCsv, type Period } from '../../domain/analytics.ts';
import { channelInfo } from '../../channels/registry.ts';
import { eur, kg, pct } from '../../lib/money.ts';
import { localDate, UK_MONTH_SHORT, UK_MONTH, ukDayShort } from '../../lib/time.ts';

const TABS = [['overview', 'Огляд'], ['money', 'Гроші'], ['cakes', 'Торти'], ['clients', 'Клієнти'], ['load', 'Навантаження']] as const;

/** Grouped bars (revenue vs cost per month), with a text table for screen readers. */
function barChart(rows: { label: string; a: number; b: number }[], la: string, lb: string): Raw {
  const max = Math.max(1, ...rows.flatMap((r) => [r.a, r.b]));
  const W = 320; const H = 140; const bw = W / rows.length;
  return html`<figure class="chart"><svg viewBox="0 0 ${W} ${H + 18}" role="img" aria-label="${la} і ${lb} по місяцях">
${rows.map((r, i) => { const ha = (r.a / max) * H; const hb = (r.b / max) * H; const x = i * bw + bw * 0.15; const w = bw * 0.33;
    return html`<rect x="${x}" y="${H - ha}" width="${w}" height="${ha}" rx="3" class="s1"><title>${r.label}: ${la} ${eur(r.a)}</title></rect><rect x="${x + w + 2}" y="${H - hb}" width="${w}" height="${hb}" rx="3" class="s2"><title>${r.label}: ${lb} ${eur(r.b)}</title></rect><text x="${x + w}" y="${H + 14}" text-anchor="middle">${r.label}</text>`; })}
</svg><figcaption class="legend"><span class="s1">${la}</span><span class="s2">${lb}</span></figcaption>
<table class="sr-only"><caption>${la} і ${lb}</caption><tr><th>Місяць</th><th>${la}</th><th>${lb}</th></tr>${rows.map((r) => html`<tr><td>${r.label}</td><td>${eur(r.a)}</td><td>${eur(r.b)}</td></tr>`)}</table></figure>`;
}
function hbars(rows: { label: string | Raw; v: number; text: string }[]): Raw {
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.v)));
  return html`<ul class="hbars">${rows.map((r) => html`<li><span class="grow">${r.label}</span><span class="bar" style="--w:${Math.max(2, Math.round((Math.abs(r.v) / max) * 100))}%" aria-hidden="true"></span><span class="num">${r.text}</span></li>`)}</ul>`;
}
const mLabel = (ym: string) => UK_MONTH_SHORT[Number(ym.slice(5))];
/** "2026-12" → "Грудень 2026"; a range "2026-01 … 2026-12" → "Січень 2026 – Грудень 2026". */
export function periodLabel(label: string): string {
  return label.replace(/(\d{4})-(\d{2})/g, (_m, y: string, m: string) => `${UK_MONTH[Number(m)] ?? m} ${y}`).replace(' … ', ' – ');
}
const delta = (a: number, b: number) => (b ? chip(`${a >= b ? '+' : ''}${pct(((a - b) / Math.abs(b)) * 100)}`, a >= b ? 'ok' : 'warn') : html``);

export function registerAnalytics(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  app.get('/analytics', async (req, reply) => {
    const qs = q(req);
    const period: Period = qs.period === 'prev' || qs.period === 'year' ? qs.period : 'month';
    const tab = TABS.some(([k]) => k === qs.tab) ? qs.tab : 'overview';
    const a = analytics(db, period, localDate(ctx.now()));
    const t = a.totals;
    let content: Raw;
    if (tab === 'overview') {
      content = html`<div class="grid3">
<div class="stat"><span class="label">Виручка</span><strong>${eur(t.revenue)}</strong>${delta(t.revenue, a.prev.revenue)}</div>
<div class="stat"><span class="label">Собівартість</span><strong>${eur(t.cost)}</strong></div>
<div class="stat"><span class="label">Прибуток</span><strong>${eur(t.profit)}</strong>${delta(t.profit, a.prev.profit)}</div>
<div class="stat"><span class="label">Замовлень</span><strong>${t.orders}</strong></div>
<div class="stat"><span class="label">Середній чек</span><strong>${eur(t.avg)}</strong></div>
<div class="stat"><span class="label">Продано, вага</span><strong>${kg(t.grams)}</strong></div></div>
<div class="card pad lines">${moneyLine('Прибуток із замовлень', t.profit)}${moneyLine('Доставка і збори (онлайн-закупи)', -t.fees)}${moneyLine('Чистий прибуток', t.net, { total: true })}${t.unsold ? moneyLine('Непродані шматочки (втрачена виручка)', t.unsold) : ''}${moneyLine('Електрика духовки', t.oven)}</div>
${t.estimated || t.incomplete ? html`<p class="small muted">${t.estimated ? `${t.estimated} замовлень ще не закрито — суми орієнтовні. ` : ''}${t.incomplete ? `${t.incomplete} без повних цін продуктів.` : ''}</p>` : ''}
${section('Виручка і собівартість, 6 місяців', barChart(a.byMonth.map((m) => ({ label: mLabel(m.month), a: m.revenue, b: m.cost })), 'Виручка', 'Собівартість'))}
${section('Прибуток на 1 кг', hbars([...a.cakes].filter((c) => c.grams).sort((x, z) => z.profitPerKg - x.profitPerKg).map((c) => ({ label: `${c.name}${c.format === 'slices' ? ' (шматочки)' : ''}`, v: c.profitPerKg, text: eur(c.profitPerKg) }))))}
<p class="small muted">Податки не враховано.</p>`;
    } else if (tab === 'money') {
      content = html`<div class="card pad scroll-x"><table class="table"><caption class="sr-only">Гроші за період</caption><tbody><tr><th scope="row">Виручка</th><td class="num">${eur(t.revenue)}</td></tr><tr><th scope="row">Собівартість</th><td class="num">${eur(t.cost)}</td></tr><tr><th scope="row">Доставка і збори</th><td class="num">${eur(t.fees)}</td></tr><tr><th scope="row">Чистий прибуток</th><td class="num">${eur(t.net)}</td></tr></tbody></table></div>
${section('Прибуток за годину роботи', hbars([...a.cakes].filter((c) => c.profitPerHour).sort((x, z) => z.profitPerHour - x.profitPerHour).map((c) => ({ label: c.name, v: c.profitPerHour, text: eur(c.profitPerHour) }))))}
${section('Структура витрат', a.structure.length ? hbars(a.structure.map((s) => ({ label: s.group, v: s.now, text: `${eur(s.now)} (було ${eur(s.prev)})` }))) : html`<p class="small muted">Немає даних.</p>`)}
${a.changes.length ? section('Зміни цін продуктів', html`<ul class="list small">${a.changes.map((c) => html`<li class="row"><span class="grow">${c.name}</span><span class="num">${eur(c.from)} → ${eur(c.to)}</span>${chip(`${c.pct > 0 ? '+' : ''}${pct(c.pct)}`, c.pct > 0 ? 'warn' : 'ok')}</li>`)}</ul>`) : ''}
${a.hints.length ? section('Варто підняти ціну', html`<ul class="list small">${a.hints.map((h) => html`<li class="row"><a class="grow" href="/recipes/${h.cakeId}/edit">${h.name}</a><span>подорожчання зʼїло ${pct(h.eatenPct)} маржі · ${eur(h.priceCents)} → ${eur(h.suggestCents)}</span></li>`)}</ul>`) : ''}
${section('Прогноз', html`<p>${mLabel(a.forecast.month)}: підтверджено ${eur(a.forecast.confirmed)} (${a.forecast.confirmedOrders} зам.), звичайний темп ≈ ${eur(a.forecast.pace)}.</p>`)}`;
    } else if (tab === 'cakes') {
      const cakes = [...a.cakes].sort((x, z) => z.profit - x.profit);
      content = html`${cakes.length ? html`<div class="card pad scroll-x"><table class="table"><caption class="sr-only">Торти за прибутком</caption><thead><tr><th scope="col">Торт</th><th scope="col">Формат</th><th scope="col">Зам.</th><th scope="col">Вага</th><th scope="col">Прибуток</th><th scope="col">€/кг</th><th scope="col">€/год</th><th scope="col">Непродано</th></tr></thead>
<tbody>${cakes.map((c) => html`<tr><th scope="row">${c.name}</th><td>${c.format === 'slices' ? chip('шматочки') : 'цілий'}</td><td class="num">${c.orders}</td><td class="num">${kg(c.grams)}</td><td class="num">${eur(c.profit)}</td><td class="num">${eur(c.profitPerKg)}</td><td class="num">${eur(c.profitPerHour)}</td><td class="num">${c.unsold ? eur(c.unsold) : '—'}</td></tr>`)}</tbody></table></div>` : empty('Немає даних', 'Тут зʼявиться прибутковість тортів.')}
${section('Прибуток на кг', hbars(cakes.filter((c) => c.grams).map((c) => ({ label: `${c.name}${c.format === 'slices' ? ' (шматочки)' : ''}`, v: c.profitPerKg, text: eur(c.profitPerKg) }))))}
${section('Вага замовлень', hbars(a.buckets.map((b) => ({ label: b.label, v: b.n, text: String(b.n) }))))}
<div class="card pad lines">${moneyLine('Декор, 6 міс.', a.shares.decor, { sub: pct(a.shares.decorPct) })}${moneyLine('Упаковка, 6 міс.', a.shares.packaging, { sub: pct(a.shares.packagingPct) })}</div>
${a.weight.n ? html`<p class="small">Реальна вага в середньому ${a.weight.avgDiffPct >= 0 ? 'більша' : 'менша'} на ${pct(Math.abs(a.weight.avgDiffPct), 1)} · ${eur(a.weight.extraPerOrder, { sign: true })} на замовлення (${a.weight.n} зважених).</p>` : ''}`;
    } else if (tab === 'clients') {
      content = html`<div class="grid3"><div class="stat"><span class="label">Нові</span><strong>${a.newClients}</strong></div><div class="stat"><span class="label">Повторні</span><strong>${a.repeatClients}</strong></div><div class="stat"><span class="label">Чатів про торти</span><strong>${a.funnel.chats}</strong></div></div>
${section('Воронка', hbars([{ label: 'Чати про торти', v: a.funnel.chats, text: String(a.funnel.chats) }, { label: 'Названо ціну', v: a.funnel.priced, text: String(a.funnel.priced) }, { label: 'Передоплата', v: a.funnel.prepaid, text: String(a.funnel.prepaid) }, { label: 'Видано', v: a.funnel.issued, text: String(a.funnel.issued) }]))}
${section('Канали', hbars(a.chans.map((c) => ({ label: c.channel === 'manual' ? 'Вручну' : channelTag(c.channel), v: c.revenue, text: `${eur(c.revenue)} · ${c.orders} зам.` }))))}
${section('Найкращі клієнти', a.clients.length ? html`<ul class="list small">${a.clients.map((c) => html`<li class="row"><a class="grow" href="/clients/${c.clientId}">${c.name}</a><span class="num">${eur(c.revenue)} · ${c.orders}</span></li>`)}</ul>` : html`<p class="small muted">Немає даних.</p>`)}
${a.dormant.length ? section('Давно не замовляли', html`<ul class="list small">${a.dormant.map((c) => html`<li class="row"><a class="grow" href="/clients/${c.clientId}">${c.name}</a><span class="muted">${ukDayShort(c.last)} · ${c.orders} зам.</span></li>`)}</ul>`) : ''}`;
      void channelInfo;
    } else {
      content = html`${section(`Кг на тиждень (норма ${a.normKg} кг)`, hbars(a.weeks.map((w) => ({ label: ukDayShort(w.from), v: w.grams, text: `${kg(w.grams)}${w.over ? ' ⚠' : ''}` }))))}
${section('Свята попереду', a.peaks.length ? html`<ul class="list small">${a.peaks.map((p) => html`<li class="row"><span class="grow">${p.name}</span><span>${ukDayShort(p.date)} · торік ${p.lastYear} зам.</span></li>`)}</ul>` : html`<p class="small muted">Найближчі 90 днів без свят.</p>`)}
${section('Дні тижня × місяці', html`<div class="card pad scroll-x"><table class="table heat"><caption class="sr-only">Кількість замовлень за днями тижня і місяцями</caption><thead><tr><th></th>${a.heatMonths.map((m) => html`<th scope="col">${mLabel(m)}</th>`)}</tr></thead><tbody>${['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Нд'].map((d, i) => html`<tr><th scope="row">${d}</th>${a.heat[i].map((n) => html`<td style="--h:${Math.min(1, n / 5)}">${n || ''}</td>`)}</tr>`)}</tbody></table></div>`)}
${section('Електрика духовки', hbars(a.oven.map((o) => ({ label: mLabel(o.month), v: o.cents, text: eur(o.cents) }))))}`;
    }
    const body = html`${topbar('Аналітика', { back: '/more', right: button('CSV', { href: `/analytics.csv?period=${period}`, sm: true }) })}
<div class="seg" role="group" aria-label="Період">${[['month', 'Цей місяць'], ['prev', 'Минулий'], ['year', '12 місяців']].map(([k, l]) => html`<a href="/analytics?period=${k}&amp;tab=${tab}" class="${period === k ? 'on' : ''}">${l}</a>`)}</div>
<div class="tabs" role="tablist">${TABS.map(([k, l]) => html`<a role="tab" aria-selected="${tab === k}" href="/analytics?period=${period}&amp;tab=${k}">${l}</a>`)}</div>
<p class="period"><strong>${periodLabel(a.bounds.label)}</strong> · без податків</p>
${content}`;
    return sendHtml(reply, shell(db, { title: 'Аналітика', active: 'more', body }));
  });
  app.get('/analytics.csv', async (req, reply) => {
    const qs = q(req);
    const period: Period = qs.period === 'prev' || qs.period === 'year' ? qs.period : 'month';
    return reply.header('content-disposition', `attachment; filename="abelinha-${period}.csv"`).type('text/csv; charset=utf-8').send(analyticsCsv(db, period, localDate(ctx.now())));
  });
}
