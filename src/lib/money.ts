const NB = ' ';
/** 123450 -> "1 234,50 €" (spec §3.1; non-breaking spaces). */
export function eur(cents: number, opts: { sign?: boolean; noCents?: boolean } = {}): string {
  const neg = cents < 0;
  const abs = Math.abs(Math.round(cents));
  const int = Math.floor(abs / 100);
  const frac = abs % 100;
  const intStr = String(int).replace(/\B(?=(\d{3})+(?!\d))/g, NB);
  const body = opts.noCents ? intStr : `${intStr},${String(frac).padStart(2, '0')}`;
  const sign = neg ? '−' : opts.sign ? '+' : '';
  return `${sign}${body}${NB}€`;
}
/** "12,50" / "12.5" / "1 234,50 €" -> cents, or null. */
/** «1 000,5» / «0,001» → number; anything else → null. */
export function parseQty(s: string): number | null {
  const t = s.replace(/[\s\u00a0\u202f]/g, '').replace(',', '.');
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : null;
}
export function parseEur(s: unknown): number | null {
  if (typeof s !== 'string' && typeof s !== 'number') return null;
  const t = String(s).replace(/[\s €]/g, '').replace(',', '.');
  if (!/^-?\d+(\.\d{1,2})?$/.test(t)) return null;
  return Math.round(parseFloat(t) * 100);
}
export function kg(grams: number): string {
  const v = grams / 1000;
  return `${num(v, 3)}${NB}кг`;
}
export function parseKgToGrams(s: unknown): number | null {
  if (typeof s !== 'string' && typeof s !== 'number') return null;
  const t = String(s).replace(/[\s ]|кг|kg/gi, '').replace(',', '.');
  if (!/^\d+(\.\d{1,3})?$/.test(t)) return null;
  return Math.round(parseFloat(t) * 1000);
}
export function pct(n: number, digits = 0): string { return `${n.toFixed(digits).replace('.', ',')}%`; }
export function num(n: number, digits = 2): string {
  const f = Number(n.toFixed(digits));
  const [i, d] = String(Math.abs(f)).split('.');
  const intStr = i.replace(/\B(?=(\d{3})+(?!\d))/g, NB);
  return `${f < 0 ? '−' : ''}${intStr}${d ? ',' + d : ''}`;
}
