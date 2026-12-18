// Dates, times, money and weights as Абелінья says them (Ukrainian), and the rules for «в суботу» and «на шосту» (plan C4).
import { addDays, weekday, isValidDate, daysBetween, monthEnd } from '../lib/time.ts';
import { eur } from '../lib/money.ts';
import type { Slots } from './types.ts';

const WD = ['', 'понеділок', 'вівторок', 'середа', 'четвер', 'пʼятниця', 'субота', 'неділя'];
const WD_ON = ['', 'понеділок', 'вівторок', 'середу', 'четвер', 'пʼятницю', 'суботу', 'неділю'];
export const MONTH_OF = ['', 'січня', 'лютого', 'березня', 'квітня', 'травня', 'червня', 'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня'];

/** «субота, 19 грудня» */
export function sayDate(d: string): string { return `${WD[weekday(d)]}, ${Number(d.slice(8, 10))} ${MONTH_OF[Number(d.slice(5, 7))]}`; }
/** «на суботу, 19 грудня» */
export function sayOnDate(d: string): string { return `на ${WD_ON[weekday(d)]}, ${Number(d.slice(8, 10))} ${MONTH_OF[Number(d.slice(5, 7))]}`; }
export function weekdayName(d: string): string { return WD[weekday(d)]; }

/** The date said: an explicit date, «завтра» (relDays), or a weekday = the nearest coming one; today that weekday → next week. */
export function resolveDate(s: Pick<Slots, 'date' | 'relDays' | 'weekday'>, today: string): string | null {
  if (s.date && isValidDate(s.date)) return s.date;
  if (s.relDays !== null && s.relDays >= 0 && s.relDays <= 366) return addDays(today, s.relDays);
  if (s.weekday) { const diff = (s.weekday - weekday(today) + 7) % 7; return addDays(today, diff === 0 ? 7 : diff); }
  return null;
}

/** «на шосту» = 18:00: an hour 1–7 said without «ранку» is in the afternoon; «вечора» adds 12 to 1–11. */
export function resolveTime(s: Pick<Slots, 'hour' | 'minute' | 'partOfDay'>): string | null {
  if (s.hour === null || !Number.isInteger(s.hour) || s.hour < 0 || s.hour > 23) return null;
  const m = s.minute ?? 0;
  if (!Number.isInteger(m) || m < 0 || m > 59) return null;
  let h = s.hour;
  if (s.partOfDay === 'morning' || s.partOfDay === 'night') { /* as said */ }
  else if ((s.partOfDay === 'evening' || s.partOfDay === 'day') && h >= 1 && h <= 11) h += 12;
  else if (s.partOfDay === null && h >= 1 && h <= 7) h += 12;
  if (h > 23) return null;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Ukrainian plural: 1 замовлення / 2 замовлення / 5 замовлень */
export function plural(n: number, one: string, few: string, many: string): string {
  const a = Math.abs(n) % 100; const b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b === 1) return one;
  if (b >= 2 && b <= 4) return few;
  return many;
}
export function money(cents: number): string { return eur(cents); }
/** «20 євро», «20 євро 50 центів» */
export function sayMoney(cents: number): string {
  const e = Math.trunc(cents / 100); const c = Math.abs(cents % 100);
  const ep = `${e} ${plural(e, 'євро', 'євро', 'євро')}`;
  return c ? `${ep} ${c} ${plural(c, 'цент', 'центи', 'центів')}` : ep;
}
/** «1,5 кг» */
export function kgText(g: number): string { return `${String(Math.round(g) / 1000).replace('.', ',')} кг`; }
export function sayKg(g: number): string {
  const k = Math.round(g) / 1000;
  return `${String(k).replace('.', ',')} ${Number.isInteger(k) ? plural(k, 'кілограм', 'кілограми', 'кілограмів') : 'кілограма'}`;
}
export function daysFrom(today: string, d: string): number { return daysBetween(today, d); }
/** Russian-only letters: never in her words (A21). */
export const NOT_UKRAINIAN = /[ыэёъЫЭЁЪ]/;

/** A said first name in the genitive («Міра» → «Міри») or accusative («Міра» → «Міру»); other words stay as they are. */
export function nameCase(name: string, c: 'gen' | 'acc'): string {
  const parts = name.trim().split(/\s+/);
  const w = parts[0] ?? '';
  if (!/^[\p{Script=Cyrillic}ʼ'-]+$/u.test(w) || w.length < 2) return name.trim();
  const low = w.slice(-1); const before = w.slice(-2, -1);
  let out = w;
  if (low === 'а') out = w.slice(0, -1) + (c === 'gen' ? 'и' : 'у');
  else if (low === 'я') out = w.slice(0, -1) + (c === 'gen' ? (/[іиаеоуюяєї]/.test(before) ? 'ї' : 'і') : 'ю');
  else if (/[бвгґджзклмнпрстфхцчшщ]/.test(low)) out = w + 'а';
  return [out, ...parts.slice(1)].join(' ');
}
/** feminine when the first name ends in -а/-я */
export function isFeminine(name: string): boolean { return /[ая]$/i.test(name.trim().split(/\s+/)[0] ?? ''); }

const MONTH_NOM = ['', 'січень', 'лютий', 'березень', 'квітень', 'травень', 'червень', 'липень', 'серпень', 'вересень', 'жовтень', 'листопад', 'грудень'];
/** «16 грудня» */
export function dayMonth(d: string): string { return `${Number(d.slice(8, 10))} ${MONTH_OF[Number(d.slice(5, 7))]}`; }
/** A past day as said: an explicit date, «вчора» (relDays −1), or a weekday = the latest such day (today included). */
export function resolvePastDate(s: Pick<Slots, 'date' | 'relDays' | 'weekday'>, today: string): string | null {
  if (s.date && isValidDate(s.date)) return s.date;
  if (s.relDays !== null && Number.isInteger(s.relDays) && s.relDays >= -366 && s.relDays <= 366) return addDays(today, s.relDays);
  if (s.weekday) return addDays(today, -((weekday(today) - s.weekday + 7) % 7));
  return null;
}
/** The period her answer counted, said at the start of a sentence: «Сьогодні», «Вчора», «16 грудня», «За грудень», «З 12 по 18 грудня», «За весь час». */
export function sayPeriod(from: string | null, to: string | null, today: string): string {
  if (!from && !to) return 'За весь час';
  if (from && !to) return `Від ${dayMonth(from)}`;
  if (!from && to) return `До ${dayMonth(to)}`;
  const f = from!; const t = to!;
  if (f === t) return f === today ? 'Сьогодні' : f === addDays(today, -1) ? 'Вчора' : dayMonth(f);
  const year = (d: string) => (d.slice(0, 4) !== today.slice(0, 4) ? ` ${d.slice(0, 4)} року` : '');
  if (f.slice(8) === '01' && t === monthEnd(f.slice(0, 7))) return `За ${MONTH_NOM[Number(f.slice(5, 7))]}${year(f)}`;
  return f.slice(0, 7) === t.slice(0, 7) ? `З ${Number(f.slice(8, 10))} по ${dayMonth(t)}${year(t)}` : `З ${dayMonth(f)}${year(f)} по ${dayMonth(t)}${year(t)}`;
}
