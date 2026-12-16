// Analytics (A66–A70). Revenue and cost belong to the month of the due date; cancellations to the cancel month.
// Everything is grouped by stable ids (client id, cake id, channel id), never by display names.
import { STATUS_LABEL } from './orderStates.ts';
import type { DB } from '../db/index.ts';
import { getSettings, type Settings } from './settings.ts';
import { orderQuote, bakeMode, type Order } from './orders.ts';
import { feesInMonth } from './receipts.ts';
import { bakeSummary, bakeOnlyQuote, getBake, type Bake } from './bakes.ts';
import { channels } from '../channels/registry.ts';
import { addMonths, monthEnd, weekday, addDays, weekStart, localDate, daysBetween } from '../lib/time.ts';

/** `extra`: «Непередбачені витрати» entered on close (orders and merged cakes); already inside `cost`. */
export interface Money { revenue: number; cost: number; profit: number; orders: number; grams: number; avg: number; estimated: number; incomplete: number; fees: number; net: number; extra: number }
interface Row { o: Order; month: string; revenue: number; cost: number; grams: number; profit: number; estimated: boolean; incomplete: boolean; cancelled: boolean; isBake?: boolean; extra?: number }

/** `all`: open orders too, at their quoted price (load and next month's forecast only). Money, cakes, clients and channels
 *  count only what is done: closed orders and merged cakes, and cancellations (owner 2026-12-14: «должна учитывать только закрытые позиции»). */
function rows(db: DB, from: string, to: string, s: Settings, all = false): Row[] {
  const fromM = from.slice(0, 7); const toM = to.slice(0, 7);
  const live = all ? "status != 'cancelled'" : "status = 'closed'";
  const list = db.prepare(`SELECT * FROM orders WHERE (${live} AND due_date BETWEEN ? AND ?) OR (status = 'cancelled' AND cancel_month BETWEEN ? AND ?)`).all(from, to, fromM, toM) as Order[];
  return list.map((o) => {
    if (o.status === 'cancelled') {
      const kept = o.prepaid_cents - (o.refund_cents ?? 0);
      return { o, month: o.cancel_month!, revenue: kept, cost: o.spent_cents, grams: 0, profit: kept - o.spent_cents, estimated: false, incomplete: false, cancelled: true };
    }
    const q = orderQuote(db, o, s);
    const shared = !!o.bake_id && bakeMode(db, o.bake_id) !== 'single';
    const grams = o.unit === 'kg' && !shared ? (o.real_weight_g ?? o.weight_g ?? 0) : 0;
    // a merged line's extra lives on its cake (bake row); a cake of its own carries it here
    const extra = shared ? 0 : o.extra_cost_cents ?? 0;
    const cost = q.costCents + extra;
    return { o, month: o.due_date.slice(0, 7), revenue: q.priceCents, cost, grams, profit: q.priceCents - cost,
      estimated: o.status !== 'closed', incomplete: q.costIncomplete, cancelled: false, extra };
  }).concat(bakeRows(db, from, to, s, all));
}

/** Merged cakes carry their own cost once (A111); revenue stays on the lines. */
function bakeRows(db: DB, from: string, to: string, s: Settings, all = false): Row[] {
  const bakes = db.prepare(`SELECT * FROM bakes WHERE mode != 'single' AND ${all ? "status != 'cancelled'" : "status = 'closed'"} AND due_date BETWEEN ? AND ?`).all(from, to) as Bake[];
  return bakes.map((b) => {
    const sum = bakeSummary(db, b, s);
    const lineOwn = sum.lines.filter((o) => o.status !== 'cancelled').reduce((t, o) => t + orderQuote(db, o, s).costCents, 0);
    const cost = sum.costCents - lineOwn;
    const o = { id: -b.id, cake_id: b.cake_id, cake_name: b.cake_name, unit: b.unit, status: b.status === 'closed' ? 'closed' : 'in_work', due_date: b.due_date, weight_g: b.weight_g, real_weight_g: b.real_weight_g,
      decor_cents: 0, packaging_cents: 0, unit_price_cents: 0, client_id: null, channel: null, prepaid_cents: 0, sale_kind: 'weight', bake_id: b.id } as unknown as Order;
    return { o, month: b.due_date.slice(0, 7), revenue: 0, cost, grams: b.real_weight_g ?? b.weight_g ?? 0, profit: -cost,
      estimated: b.status !== 'closed', incomplete: sum.quote.costIncomplete, cancelled: false, isBake: true, extra: sum.extraCents };
  });
}

function sum(rs: Row[], fees = 0): Money {
  const live = rs.filter((r) => !r.cancelled && !r.isBake);
  const revenue = rs.reduce((t, r) => t + r.revenue, 0); const cost = rs.reduce((t, r) => t + r.cost, 0);
  return {
    revenue, cost, profit: revenue - cost, orders: live.length,
    avg: live.length ? Math.round(live.reduce((t, r) => t + r.revenue, 0) / live.length) : 0,
    estimated: live.filter((r) => r.estimated).length, incomplete: rs.filter((r) => r.incomplete && !r.cancelled).length,
    grams: rs.filter((r) => !r.cancelled).reduce((t, r) => t + r.grams, 0),
    fees, net: revenue - cost - fees, extra: rs.reduce((t, r) => t + (r.extra ?? 0), 0),
  };
}

export function monthTotals(db: DB, ym: string): Money {
  return sum(rows(db, `${ym}-01`, monthEnd(ym), getSettings(db)), feesInMonth(db, ym));
}

export type Period = 'month' | 'prev' | 'year';
export function periodBounds(p: Period, today: string): { from: string; to: string; label: string; months: string[] } {
  const ym = today.slice(0, 7);
  if (p === 'prev') { const m = addMonths(ym, -1); return { from: `${m}-01`, to: monthEnd(m), label: m, months: [m] }; }
  if (p === 'year') { const months = Array.from({ length: 12 }, (_, i) => addMonths(ym, i - 11)); return { from: `${months[0]}-01`, to: monthEnd(ym), label: `${months[0]} … ${ym}`, months }; }
  return { from: `${ym}-01`, to: monthEnd(ym), label: ym, months: [ym] };
}

export function priceRiseHint(marginOldCents: number, costIncreaseCents: number, thresholdPct: number): boolean {
  if (marginOldCents <= 0 || costIncreaseCents <= 0) return false;
  return (costIncreaseCents * 100) / marginOldCents >= thresholdPct;
}

const HOLIDAYS: { md: string; name: string }[] = [
  { md: '02-14', name: 'День закоханих' }, { md: '03-19', name: 'Dia do Pai' }, { md: '06-13', name: 'Santo António' },
  { md: '12-24', name: 'Святвечір' }, { md: '12-25', name: 'Різдво' }, { md: '12-31', name: 'Новий рік' },
];
function mothersDay(y: number): string { for (let d = 1; d <= 7; d++) { const s = `${y}-05-0${d}`; if (weekday(s) === 7) return s; } return `${y}-05-01`; }

export function analytics(db: DB, period: Period, today: string) {
  const s = getSettings(db);
  const b = periodBounds(period, today);
  const cur = rows(db, b.from, b.to, s);
  const ym = today.slice(0, 7);
  const six = Array.from({ length: 6 }, (_, i) => addMonths(ym, i - 5));
  const hist = rows(db, `${six[0]}-01`, monthEnd(ym), s);
  const byMonth = six.map((m) => ({ month: m, ...sum(hist.filter((r) => r.month === m), feesInMonth(db, m)) }));
  const prevB = periodBounds('prev', today);
  const feesFor = (months: string[]) => months.reduce((t, m) => t + feesInMonth(db, m), 0);
  const prev = sum(rows(db, prevB.from, prevB.to, s), feesFor(prevB.months));

  // per cake (by cake id)
  const cakeAgg = new Map<string, { cakeId: number; name: string; orders: number; grams: number; profit: number; revenue: number; decor: number; packaging: number }>();
  for (const r of hist.filter((x) => !x.cancelled && x.o.cake_id !== null)) {
    const k = String(r.o.cake_id);
    const a = cakeAgg.get(k) ?? { cakeId: r.o.cake_id!, name: r.o.cake_name, orders: 0, grams: 0, profit: 0, revenue: 0, decor: 0, packaging: 0 };
    if (!r.isBake) a.orders++;
    a.grams += r.grams; a.profit += r.profit; a.revenue += r.revenue; a.decor += r.o.decor_cents; a.packaging += r.o.packaging_cents;
    cakeAgg.set(k, a);
  }
  const cakes = [...cakeAgg.values()].map((c) => ({ ...c, profitPerKg: c.grams ? Math.round((c.profit * 1000) / c.grams) : 0 }));

  // clients (by client id) and channels (by registry)
  const live = cur.filter((r) => !r.cancelled && !r.isBake);
  const liveAll = rows(db, b.from, b.to, s, true).filter((r) => !r.cancelled && !r.isBake); // the funnel follows every order
  const chans = [...channels().map((c) => c.id), 'manual'].map((id) => {
    const rs = live.filter((r) => (r.o.channel ?? 'manual') === id);
    const open = liveAll.filter((r) => r.estimated && (r.o.channel ?? 'manual') === id).length;
    return { channel: id, orders: rs.length, revenue: rs.reduce((t, r) => t + r.revenue, 0), open };
  });
  const clientAgg = new Map<number, { clientId: number; name: string; orders: number; revenue: number }>();
  const names = new Map((db.prepare('SELECT id, name FROM clients').all() as { id: number; name: string }[]).map((c) => [c.id, c.name]));
  for (const r of live) {
    if (r.o.client_id === null) continue;
    const a = clientAgg.get(r.o.client_id) ?? { clientId: r.o.client_id, name: names.get(r.o.client_id) ?? '—', orders: 0, revenue: 0 };
    a.orders++; a.revenue += r.revenue; clientAgg.set(r.o.client_id, a);
  }
  const firstOrder = new Map((db.prepare("SELECT client_id, MIN(due_date) AS first, MAX(due_date) AS last, COUNT(*) AS n FROM orders WHERE client_id IS NOT NULL AND status != 'cancelled' GROUP BY client_id").all() as { client_id: number; first: string; last: string; n: number }[]).map((r) => [r.client_id, r]));
  const periodClients = [...clientAgg.keys()];
  const newClients = periodClients.filter((id) => (firstOrder.get(id)?.first ?? '') >= b.from).length;
  const dormant = [...firstOrder.values()].filter((r) => daysBetween(r.last, today) > 120).slice(0, 10).map((r) => ({ clientId: r.client_id, name: names.get(r.client_id) ?? '—', last: r.last, orders: r.n }));
  const chatsAbout = (db.prepare('SELECT COUNT(DISTINCT c.id) AS n FROM chats c JOIN messages m ON m.chat_id = c.id WHERE c.prefilter_hit = 1 AND c.is_group = 0 AND m.sent_at >= ?').get(Date.parse(b.from)) as { n: number }).n;
  const priced = (db.prepare("SELECT COUNT(DISTINCT m.chat_id) AS n FROM messages m WHERE m.direction = 'out' AND (m.text LIKE '%€%' OR m.text LIKE '%eur%') AND m.sent_at >= ?").get(Date.parse(b.from)) as { n: number }).n;

  // load: heatmap weekday x month (12 months), next peaks, forecast, kg per week
  const year = rows(db, `${addMonths(ym, -11)}-01`, monthEnd(addMonths(ym, 1)), s, true).filter((r) => !r.cancelled && !r.isBake);
  const heat = Array.from({ length: 7 }, (_, w) => Array.from({ length: 12 }, (_, i) => year.filter((r) => weekday(r.o.due_date) === w + 1 && r.o.due_date.slice(0, 7) === addMonths(ym, i - 11)).length));
  const y = Number(today.slice(0, 4));
  const peaks = [...HOLIDAYS.flatMap((h) => [`${y}-${h.md}`, `${y + 1}-${h.md}`].map((d) => ({ date: d, name: h.name }))), { date: mothersDay(y), name: 'Dia da Mãe' }, { date: mothersDay(y + 1), name: 'Dia da Mãe' }]
    .filter((p) => daysBetween(today, p.date) >= 0 && daysBetween(today, p.date) <= 90).sort((a, z) => a.date.localeCompare(z.date)).slice(0, 5)
    .map((p) => ({ ...p, lastYear: (db.prepare("SELECT COUNT(*) AS n FROM orders WHERE status != 'cancelled' AND due_date BETWEEN ? AND ?").get(addDays(p.date.replace(/^\d{4}/, String(Number(p.date.slice(0, 4)) - 1)), -3), p.date.replace(/^\d{4}/, String(Number(p.date.slice(0, 4)) - 1))) as { n: number }).n }));
  const next = addMonths(ym, 1);
  const confirmed = sum(rows(db, `${next}-01`, monthEnd(next), s, true));
  const pace = Math.round(byMonth.slice(-4, -1).reduce((t, m) => t + m.revenue, 0) / 3);
  const weeks = Array.from({ length: 8 }, (_, i) => {
    const from = addDays(weekStart(today), (i - 3) * 7); const to = addDays(from, 6);
    const g = (db.prepare("SELECT COALESCE(SUM(COALESCE(real_weight_g, weight_g)),0) AS g FROM orders WHERE unit = 'kg' AND status != 'cancelled' AND due_date BETWEEN ? AND ?").get(from, to) as { g: number }).g;
    return { from, grams: g, over: g > s.weeklyNormKg * 1000 };
  });

  // money: cost structure by product group (this vs previous month), price changes, weight accuracy
  const groupCost = (rs: Row[]) => {
    const m = new Map<string, number>();
    for (const r of rs.filter((x) => !x.cancelled)) for (const ing of (r.isBake ? bakeOnlyQuote(db, getBake(db, r.o.bake_id!)!, s) : orderQuote(db, r.o, s)).ingredients) m.set(ing.group, (m.get(ing.group) ?? 0) + (ing.costCents ?? 0));
    return m;
  };
  const gNow = groupCost(cur); const gPrev = groupCost(rows(db, prevB.from, prevB.to, s));
  const structure = [...new Set([...gNow.keys(), ...gPrev.keys()])].map((g) => ({ group: g, now: gNow.get(g) ?? 0, prev: gPrev.get(g) ?? 0 }));
  const since = `${six[0]}-01`;
  const changes = (db.prepare(`SELECT p.id, p.name, p.price_cents AS now_price,
      (SELECT h.price_cents FROM price_history h WHERE h.product_id = p.id AND h.purchased_at <= ? ORDER BY h.purchased_at DESC, h.id DESC LIMIT 1) AS before_in,
      (SELECT h.price_cents FROM price_history h WHERE h.product_id = p.id ORDER BY h.purchased_at ASC, h.id ASC LIMIT 1) AS first_price
    FROM products p WHERE p.price_cents IS NOT NULL`).all(since) as { id: number; name: string; now_price: number; before_in: number | null; first_price: number | null }[])
    .map((r) => ({ productId: r.id, name: r.name, from: r.before_in ?? r.first_price ?? r.now_price, to: r.now_price }))
    .filter((r) => r.from !== r.to).map((r) => ({ ...r, pct: ((r.to - r.from) / r.from) * 100 })).sort((a, z) => Math.abs(z.pct) - Math.abs(a.pct)).slice(0, 8);
  const hints = cakeHints(db, s, since);
  const closedKg = hist.filter((r) => !r.isBake && r.o.status === 'closed' && r.o.unit === 'kg' && r.o.real_weight_g && r.o.weight_g);
  const weightDiffs = closedKg.map((r) => ((r.o.real_weight_g! - r.o.weight_g!) / r.o.weight_g!) * 100);
  const avgDiff = weightDiffs.length ? weightDiffs.reduce((t, x) => t + x, 0) / weightDiffs.length : 0;
  const extraPerOrder = closedKg.length ? Math.round(closedKg.reduce((t, r) => t + (r.o.real_weight_g! - r.o.weight_g!) * r.o.unit_price_cents / 1000, 0) / closedKg.length) : 0;

  // cakes: weight distribution, decor and packaging share
  const buckets = [500, 1000, 1500, 2000, 2500, 3000, 4000, 50000].map((max, i, arr) => ({ label: i === arr.length - 1 ? '4+ кг' : `≤${max / 1000} кг`.replace('.', ','), n: hist.filter((r) => !r.cancelled && r.o.unit === 'kg' && (r.o.weight_g ?? 0) <= max && (r.o.weight_g ?? 0) > (i ? arr[i - 1] : 0)).length }));
  const histLive = hist.filter((r) => !r.cancelled && !r.isBake);
  const rev6 = histLive.reduce((t, r) => t + r.revenue, 0);
  const decor6 = histLive.reduce((t, r) => t + r.o.decor_cents, 0); const pack6 = histLive.reduce((t, r) => t + r.o.packaging_cents, 0);

  return {
    open: { orders: liveAll.length - live.length, revenue: liveAll.filter((r) => r.o.status !== 'closed').reduce((t, r) => t + r.revenue, 0) },
    period, bounds: b, totals: sum(cur, feesFor(b.months)), prev, byMonth, cakes, chans, clients: [...clientAgg.values()].sort((a, z) => z.revenue - a.revenue).slice(0, 10),
    newClients, repeatClients: periodClients.length - newClients, dormant, funnel: { chats: chatsAbout, priced, prepaid: liveAll.filter((r) => r.o.prepaid_cents > 0).length, issued: liveAll.filter((r) => ['issued', 'closed'].includes(r.o.status)).length },
    heat, heatMonths: Array.from({ length: 12 }, (_, i) => addMonths(ym, i - 11)), peaks, forecast: { month: next, confirmed: confirmed.revenue, confirmedOrders: confirmed.orders, pace },
    weeks, normKg: s.weeklyNormKg, structure, changes, hints, weight: { avgDiffPct: avgDiff, extraPerOrder, n: closedKg.length }, buckets,
    shares: { decorPct: rev6 ? (decor6 / rev6) * 100 : 0, packagingPct: rev6 ? (pack6 / rev6) * 100 : 0, decor: decor6, packaging: pack6 },
  };
}

/** Raise-price hint per cake: cost per kg at the window start vs now, against the margin then (A69). */
function cakeHints(db: DB, s: Settings, since: string) {
  const out: { cakeId: number; name: string; priceCents: number; costIncrease: number; marginOld: number; eatenPct: number; suggestCents: number }[] = [];
  const cakes = db.prepare("SELECT c.id, c.name, c.price_cents FROM cakes c JOIN recipes r ON r.cake_id = c.id WHERE c.archived = 0 AND c.unit = 'kg'").all() as { id: number; name: string; price_cents: number }[];
  for (const c of cakes) {
    const items = db.prepare('SELECT ri.qty, p.id AS pid, p.pack_qty, p.price_cents FROM recipe_items ri JOIN products p ON p.id = ri.product_id WHERE ri.cake_id = ?').all(c.id) as { qty: number; pid: number; pack_qty: number; price_cents: number | null }[];
    let nowC = 0; let oldC = 0; let ok = items.length > 0;
    for (const it of items) {
      if (it.price_cents === null) { ok = false; break; }
      const old = (db.prepare('SELECT price_cents FROM price_history WHERE product_id = ? AND purchased_at <= ? ORDER BY purchased_at DESC, id DESC LIMIT 1').get(it.pid, since) as { price_cents: number } | undefined)?.price_cents
        ?? (db.prepare('SELECT price_cents FROM price_history WHERE product_id = ? ORDER BY purchased_at, id LIMIT 1').get(it.pid) as { price_cents: number } | undefined)?.price_cents ?? it.price_cents;
      nowC += (it.qty / it.pack_qty) * it.price_cents; oldC += (it.qty / it.pack_qty) * old;
    }
    if (!ok) continue;
    const marginOld = c.price_cents - oldC; const inc = nowC - oldC;
    if (priceRiseHint(Math.round(marginOld), Math.round(inc), s.priceRiseThresholdPct)) {
      out.push({ cakeId: c.id, name: c.name, priceCents: c.price_cents, costIncrease: Math.round(inc), marginOld: Math.round(marginOld), eatenPct: (inc * 100) / marginOld, suggestCents: Math.ceil((c.price_cents + inc) / 100) * 100 });
    }
  }
  return out;
}

/** CSV with formula-injection guard (A68). */
export function csvCell(v: unknown): string {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",;\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export function analyticsCsv(db: DB, period: Period, today: string): string {
  const s = getSettings(db); const b = periodBounds(period, today);
  const names = new Map((db.prepare('SELECT id, name FROM clients').all() as { id: number; name: string }[]).map((c) => [c.id, c.name]));
  const head = ['Замовлення', 'Дата видачі', 'Клієнт', 'Звідки', 'Торт', 'Вага, кг', 'Статус', 'Виручка, €', 'Собівартість, €', 'Прибуток, €'];
  const from = (c: string | null) => (c ? channels().find((x) => x.id === c)?.label ?? c : 'вручну');
  const num = (v: number, d: number) => v.toFixed(d).replace('.', ','); // our own numbers: a minus stays a number, no guard against formulas
  const lines = rows(db, b.from, b.to, s).map((r) => [
    ...[r.isBake ? 'спільний торт' : `№ ${r.o.id}`, r.o.due_date.split('-').reverse().join('.'), r.o.client_id ? names.get(r.o.client_id) ?? '' : '', r.isBake ? '' : from(r.o.channel), r.o.cake_name].map(csvCell),
    num(r.grams / 1000, 3), csvCell(STATUS_LABEL[r.o.status]), num(r.revenue / 100, 2), num(r.cost / 100, 2), num(r.profit / 100, 2)]);
  return '﻿' + [head.map(csvCell), ...lines].map((l) => l.join(';')).join('\r\n') + '\r\n';
}

export { localDate };
