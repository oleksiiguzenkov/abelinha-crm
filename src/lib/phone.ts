/** Canonical E.164; Portuguese numbers without a prefix get +351. */
export function canonicalPhone(input: string | null | undefined): string | null {
  if (!input) return null;
  let s = input.replace(/[^\d+]/g, '');
  if (s.startsWith('00')) s = '+' + s.slice(2);
  if (!s.startsWith('+')) {
    if (/^9\d{8}$|^2\d{8}$/.test(s)) s = '+351' + s;
    else s = '+' + s;
  }
  return /^\+\d{8,15}$/.test(s) ? s : null;
}
