// Scheduler rules (A2, A62, A63): every reminder is a notification row with a dedupe key, so it is sent once.
import type { DB } from '../db/index.ts';
import { getSettings } from '../domain/settings.ts';
import { notify } from '../domain/notify.ts';
import { localDate, zonedToUtc, addDays, ukDayMonth } from '../lib/time.ts';
import { kg, eur } from '../lib/money.ts';

interface Row { id: number; cake_name: string; unit: string; weight_g: number | null; qty: number | null; due_date: string; due_time: string; status: string; prepaid_cents: number; created_at: number; client_name: string | null; channel: string | null }

const OPEN = "('new','prepaid','in_work','ready','issued')";
const SINGLE = "(o.bake_id IS NULL OR EXISTS (SELECT 1 FROM bakes b WHERE b.id = o.bake_id AND b.mode = 'single'))";
interface BakeRow { id: number; cake_name: string; due_date: string; mode: string }

export function tick(db: DB, now: number): number {
  const s = getSettings(db);
  const today = localDate(now);
  const yesterday = addDays(today, -1);
  let n = 0;
  const q = (where: string, ...args: unknown[]) => db.prepare(`SELECT o.*, c.name AS client_name FROM orders o LEFT JOIN clients c ON c.id = o.client_id WHERE ${where}`).all(...args) as Row[];
  const who = (r: Row) => r.client_name ?? 'клієнта';

  // weight question at 20:00 on the due day, one repeat next morning (kg cakes only)
  if (now >= zonedToUtc(today, s.weightPushTime)) {
    for (const r of q(`o.unit = 'kg' AND o.status IN ${OPEN} AND o.due_date = ? AND ${SINGLE}`, today)) {
      if (notify(db, { dedupe: `weight:${r.id}:1`, kind: 'weight', title: `${r.cake_name} для ${who(r)} видано?`, body: 'Скільки важив торт насправді?', link: `/orders/${r.id}/close`, channel: r.channel }, now)) {
        db.prepare('UPDATE orders SET weight_asks = weight_asks + 1 WHERE id = ?').run(r.id); n++;
      }
    }
  }
  // shared and slice bakes: one weigh-in per physical cake (A112)
  const bakes = (d: string) => db.prepare("SELECT id, cake_name, due_date, mode FROM bakes WHERE mode != 'single' AND status = 'open' AND unit = 'kg' AND due_date = ?").all(d) as BakeRow[];
  if (now >= zonedToUtc(today, s.weightPushTime)) {
    for (const b of bakes(today)) {
      if (notify(db, { dedupe: `bakeweight:${b.id}:1`, kind: 'weight', title: `${b.cake_name}${b.mode === 'slices' ? ' шматочками' : ''}: скільки важив торт?`, body: 'Зважте, щоб порахувати собівартість і шматочки.', link: `/bakes/${b.id}` }, now)) {
        db.prepare('UPDATE bakes SET weight_asks = weight_asks + 1 WHERE id = ?').run(b.id); n++;
      }
    }
  }
  if (now >= zonedToUtc(today, s.morningTime)) {
    for (const b of bakes(yesterday)) {
      if (notify(db, { dedupe: `bakeweight:${b.id}:2`, kind: 'weight', title: `Нагадування: вага ${b.cake_name}`, body: 'Вчора видача. Вкажіть реальну вагу торта.', link: `/bakes/${b.id}` }, now)) {
        db.prepare('UPDATE bakes SET weight_asks = weight_asks + 1 WHERE id = ?').run(b.id); n++;
      }
    }
  }
  if (now >= zonedToUtc(today, s.morningTime)) {
    for (const r of q(`o.unit = 'kg' AND o.status IN ${OPEN} AND o.due_date = ? AND ${SINGLE}`, yesterday)) {
      if (notify(db, { dedupe: `weight:${r.id}:2`, kind: 'weight', title: `Нагадування: вага ${r.cake_name}`, body: `Вчора видача для ${who(r)}. Вкажіть реальну вагу, щоб закрити замовлення.`, link: `/orders/${r.id}/close`, channel: r.channel }, now)) {
        db.prepare('UPDATE orders SET weight_asks = weight_asks + 1 WHERE id = ?').run(r.id); n++;
      }
    }
    if (s.remindToday) {
      const rows = q(`o.status IN ${OPEN} AND o.due_date = ? ORDER BY o.due_time`, today);
      if (rows.length && notify(db, { dedupe: `today:${today}`, kind: 'today', title: `Сьогодні видача: ${rows.length}`, body: rows.map((r) => `${r.due_time} ${r.cake_name}${r.unit === 'kg' ? ' ' + kg(r.weight_g ?? 0) : ''}`).join(', '), link: '/' }, now)) n++;
    }
    if (s.remindAnniversary) {
      // a year ago + 7 days ahead: closed orders whose anniversary is exactly 7 days from today
      const yearAgo = addDays(today, 7).replace(/^(\d{4})/, (y) => String(Number(y) - 1));
      for (const r of q(`o.status = 'closed' AND o.due_date = ? AND o.client_id IS NOT NULL`, yearAgo)) {
        if (notify(db, { dedupe: `anniv:${r.id}`, kind: 'anniversary', title: `Рік тому: ${who(r)}`, body: `замовляла ${r.cake_name} на ${ukDayMonth(addDays(today, 7))}. Нагадати їй?`, link: `/clients#anniv`, channel: r.channel }, now)) n++;
      }
    }
  }
  if (s.remindPrepay) {
    for (const r of q(`o.status = 'new' AND o.prepaid_cents = 0 AND o.created_at <= ?`, now - 24 * 3600_000)) {
      if (notify(db, { dedupe: `prepay:${r.id}`, kind: 'prepay', title: 'Передоплата не надійшла', body: `${who(r)} · ${r.cake_name} · ${ukDayMonth(r.due_date)}`, link: `/orders/${r.id}`, channel: r.channel }, now)) n++;
    }
  }
  return n;
}

/** Orders waiting for the real weight: due day passed (or tonight's question sent) and not closed. */
export function waitingWeight(db: DB, now: number) {
  const s = getSettings(db);
  const today = localDate(now);
  const after = now >= zonedToUtc(today, s.weightPushTime);
  return db.prepare(`SELECT o.*, c.name AS client_name FROM orders o LEFT JOIN clients c ON c.id = o.client_id
    WHERE o.unit = 'kg' AND o.status IN ${OPEN} AND ${SINGLE} AND (o.due_date < ? OR (o.due_date = ? AND ?)) ORDER BY o.due_date`).all(today, today, after ? 1 : 0) as (Row & { id: number })[];
}

export { eur };

/** Shared/slice bakes waiting for the weigh-in. */
export function waitingBakes(db: DB, now: number) {
  const s = getSettings(db);
  const today = localDate(now);
  const after = now >= zonedToUtc(today, s.weightPushTime);
  return db.prepare("SELECT * FROM bakes WHERE mode != 'single' AND status = 'open' AND unit = 'kg' AND (due_date < ? OR (due_date = ? AND ?)) ORDER BY due_date").all(today, today, after ? 1 : 0) as BakeRow[];
}
