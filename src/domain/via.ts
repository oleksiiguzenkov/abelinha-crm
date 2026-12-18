// Which way a change came in, for the history line (spec 2026-12-18 [call]): an action applied by Абелинья
// writes the usual text plus « — через Абелинью». better-sqlite3 runs synchronously, so a flag set around one
// synchronous domain call cannot leak into another request.
let via: 'voice' | null = null;

export function withVia<T>(v: 'voice', fn: () => T): T {
  const before = via;
  via = v;
  try { return fn(); } finally { via = before; }
}

/** «передоплату отримано: 20,00 €.» → «передоплату отримано: 20,00 € — через Абелинью.» while inside withVia. */
export function viaText(text: string): string {
  if (via !== 'voice') return text;
  return `${text.replace(/\.\s*$/, '')} — через Абелинью.`;
}
