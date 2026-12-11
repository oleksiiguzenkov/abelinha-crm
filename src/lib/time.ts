// Time rules: instants are UTC; business wall time is Europe/Lisbon.
export const TZ = 'Europe/Lisbon';

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    fmtCache.set(tz, f);
  }
  return f;
}

export interface Wall { y: number; m: number; d: number; hh: number; mm: number; ss: number }

export function wallOf(ms: number, tz = TZ): Wall {
  const parts: Record<string, string> = {};
  for (const p of fmt(tz).formatToParts(new Date(ms))) parts[p.type] = p.value;
  return { y: +parts.year, m: +parts.month, d: +parts.day, hh: +parts.hour, mm: +parts.minute, ss: +parts.second };
}

/** Offset of tz from UTC at instant ms, in ms. */
export function tzOffset(ms: number, tz = TZ): number {
  const w = wallOf(ms, tz);
  const asUtc = Date.UTC(w.y, w.m - 1, w.d, w.hh, w.mm, w.ss);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/**
 * Local wall time -> UTC instant. A time inside the spring-forward gap moves forward;
 * an ambiguous autumn time takes the earlier instant.
 */
export function zonedToUtc(date: string, time = '00:00', tz = TZ): number {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm, 0);
  const offsets = new Set([tzOffset(guess - 86400000, tz), tzOffset(guess, tz), tzOffset(guess + 86400000, tz)]);
  const hits: number[] = [];
  for (const off of offsets) {
    const t = guess - off;
    const w = wallOf(t, tz);
    if (w.y === y && w.m === m && w.d === d && w.hh === hh && w.mm === mm) hits.push(t);
  }
  if (hits.length) return Math.min(...hits);
  // gap: the offset in force before the transition moves the wall time forward
  return guess - tzOffset(guess - 86400000, tz);
}

export function pad(n: number, w = 2): string { return String(n).padStart(w, '0'); }

export function localDate(ms: number, tz = TZ): string {
  const w = wallOf(ms, tz);
  return `${w.y}-${pad(w.m)}-${pad(w.d)}`;
}
export function localTime(ms: number, tz = TZ): string {
  const w = wallOf(ms, tz);
  return `${pad(w.hh)}:${pad(w.mm)}`;
}

export function dateToUtcDay(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}
export function addDays(date: string, n: number): string {
  const dt = new Date(dateToUtcDay(date) + n * 86400000);
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}
/** Calendar days from a to b (b - a), both local dates. */
export function daysBetween(a: string, b: string): number {
  return Math.round((dateToUtcDay(b) - dateToUtcDay(a)) / 86400000);
}
/** ISO weekday 1 = Monday .. 7 = Sunday */
export function weekday(date: string): number {
  const wd = new Date(dateToUtcDay(date)).getUTCDay();
  return wd === 0 ? 7 : wd;
}
export function weekStart(date: string): string { return addDays(date, 1 - weekday(date)); }
/** The coming Sunday, inclusive (today if today is Sunday). */
export function untilSunday(date: string): string { return addDays(date, 7 - weekday(date)); }
export function monthOf(date: string): string { return date.slice(0, 7); }
export function addMonths(ym: string, n: number): string {
  const [y, m] = ym.split('-').map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${pad((t % 12) + 1)}`;
}
export function monthEnd(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  return `${ym}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
}
/** Same day one calendar month earlier, clamped to the month end. */
export function minusOneMonth(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const ym = addMonths(`${y}-${pad(m)}`, -1);
  const last = Number(monthEnd(ym).slice(8));
  return `${ym}-${pad(Math.min(d, last))}`;
}
export function isValidDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
export function isValidTime(s: string): boolean { return /^([01]\d|2[0-3]):[0-5]\d$/.test(s); }

const UK_WD = ['', 'понеділок', 'вівторок', 'середа', 'четвер', 'пʼятниця', 'субота', 'неділя'];
const UK_WD_SHORT = ['', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'нд'];
const UK_MONTH_GEN = ['', 'січня', 'лютого', 'березня', 'квітня', 'травня', 'червня', 'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня'];
export const UK_MONTH_SHORT = ['', 'Січ', 'Лют', 'Бер', 'Кві', 'Тра', 'Чер', 'Лип', 'Сер', 'Вер', 'Жов', 'Лис', 'Гру'];
export const UK_MONTH = ['', 'Січень', 'Лютий', 'Березень', 'Квітень', 'Травень', 'Червень', 'Липень', 'Серпень', 'Вересень', 'Жовтень', 'Листопад', 'Грудень'];
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
export function ukDayLong(date: string): string {
  const [, m, d] = date.split('-').map(Number);
  return `${cap(UK_WD[weekday(date)])}, ${d} ${UK_MONTH_GEN[m]}`;
}
export function ukDayShort(date: string): string {
  const [, m, d] = date.split('-').map(Number);
  return `${UK_WD_SHORT[weekday(date)]}, ${pad(d)}.${pad(m)}`;
}
export function ukDayMonth(date: string): string {
  const [, m, d] = date.split('-').map(Number);
  return `${d} ${UK_MONTH_GEN[m]}`;
}
export function weekdayShort(date: string): string { return cap(UK_WD_SHORT[weekday(date)]); }
