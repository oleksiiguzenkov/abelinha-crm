// Logs carry ids, counts and states only (DR7): text, names and phones never reach the log.
type Sink = (line: string) => void;
let sink: Sink = (l) => process.stdout.write(l + '\n');
export function setLogSink(s: Sink) { sink = s; }
const ALLOWED = /^(id|.*Id|count|status|ms|channel|kind|code|method|route|statusCode|attempt|stage|err)$/;
const PHONE = /\+?\d[\d\s-]{7,}\d/g;
export function log(event: string, fields: Record<string, unknown> = {}): void {
  const out: Record<string, unknown> = { t: new Date().toISOString(), event };
  for (const [k, v] of Object.entries(fields)) {
    if (!ALLOWED.test(k)) continue;
    if (typeof v === 'string') out[k] = v.replace(PHONE, '[n]').slice(0, 80);
    else if (typeof v === 'number' || typeof v === 'boolean' || v === null) out[k] = v;
  }
  sink(JSON.stringify(out));
}
export function errCode(e: unknown): string {
  if (e && typeof e === 'object' && 'name' in e) return String((e as Error).name).slice(0, 40);
  return 'Error';
}
