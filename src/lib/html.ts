export class Raw { constructor(public readonly s: string) {} toString() { return this.s; } }
export const raw = (s: string) => new Raw(s);
const MAP: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };
export function esc(v: unknown): string {
  return String(v ?? '').replace(/[&<>"'`]/g, (c) => MAP[c]);
}
function render(v: unknown): string {
  if (v === null || v === undefined || v === false) return '';
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(render).join('');
  return esc(v);
}
/** Escaping template tag: every interpolation is HTML-escaped unless it is a Raw (html`` or raw()). */
export function html(strings: TemplateStringsArray, ...vals: unknown[]): Raw {
  let out = strings[0];
  for (let i = 0; i < vals.length; i++) out += render(vals[i]) + strings[i + 1];
  return new Raw(out);
}
/** JSON safe to embed in a <script type="application/json"> block. */
export function jsonForScript(v: unknown): Raw {
  return raw(JSON.stringify(v).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026'));
}
