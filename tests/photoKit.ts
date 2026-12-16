// Sends a photo the way the browser does (multipart, typed fields before the file).
import { ORIGIN, type Web } from './webkit.ts';

export async function send(w: Web, url: string, bytes: Buffer, o: { field?: string; fields?: Record<string, string>; json?: boolean; cookie?: string; origin?: string } = {}) {
  const b = '----shot' + Math.random().toString(16).slice(2);
  const parts = Object.entries(o.fields ?? {}).map(([k, v]) => Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  const payload = Buffer.concat([...parts, Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${o.field ?? 'photo'}"; filename="IMG_PRIVATE.jpg"\r\nContent-Type: application/octet-stream\r\n\r\n`), bytes, Buffer.from(`\r\n--${b}--\r\n`)]);
  const r = await w.app.inject({ method: 'POST', url, headers: { cookie: o.cookie ?? w.cookie, origin: o.origin ?? ORIGIN, 'content-type': `multipart/form-data; boundary=${b}`, ...(o.json ? { accept: 'application/json' } : {}) }, payload });
  return { status: r.statusCode, body: r.body, location: String(r.headers.location ?? '') };
}
/** A snapshot from the shop → its form's address. */
export async function shoot(w: Web, bytes: Buffer, fields?: Record<string, string>) {
  const r = await send(w, '/prices/shot', bytes, { json: true, fields });
  if (r.status !== 200) throw new Error(`shot ${r.status} ${r.body}`);
  const url = (JSON.parse(r.body) as { url: string }).url;
  return { url, file: new URL(url, ORIGIN).searchParams.get('shot')! };
}
export const tag = (w: Web, bytes: Buffer, fields: Record<string, string>, json = true) => send(w, '/prices/tag', bytes, { field: 'tag', fields, json });
/** The value of a form field on a page. */
export function value(html: string, name: string): string {
  const un = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const main = html.slice(html.indexOf('class="card pad stack"'));
  if (name === 'unit') return /<select id="f-unit"[\s\S]*?<option value="(\w*)" selected/.exec(main)?.[1] ?? '';
  if (name === 'store') return un(/<select id="f-store"[\s\S]*?<\/select>/.exec(main)?.[0].match(/<option value="([^"]*)" selected/)?.[1] ?? '');
  const area = new RegExp(`<textarea[^>]*name="${name}"[^>]*>([^<]*)<`).exec(main);
  if (area) return un(area[1]).trim();
  const tagText = new RegExp(`<input[^>]*name="${name}"[^>]*>`).exec(main)?.[0];
  if (!tagText) throw new Error(`no field ${name}`);
  return un(/value="([^"]*)"/.exec(tagText)?.[1] ?? '');
}
export const values = (html: string) => ['name', 'unit', 'pack', 'price', 'store'].map((n) => value(html, n));
