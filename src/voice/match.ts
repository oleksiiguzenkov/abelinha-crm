// Names said aloud → records. Ukrainian names change their ending («Міри», «Мірі», «Мірою») and may be stored in Latin letters
// («Maria Santos»), so both sides are reduced to a Latin skeleton and compared by stem. Several matches are never guessed: the
// caller asks which one, by id (plan D4).
import type { DB } from '../db/index.ts';
import { isOpen } from '../domain/orderStates.ts';
import type { Order } from '../domain/orders.ts';
import type { Product, Cake } from '../domain/catalog.ts';

const TR: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', ґ: 'g', д: 'd', е: 'e', є: 'e', ж: 'zh', з: 'z', и: 'i', і: 'i', ї: 'i', й: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o',
  п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sh', ь: '', ю: 'u', я: 'a', ы: 'i', э: 'e', ё: 'e', ъ: '',
};
export function skeleton(s: string): string {
  let t = s.normalize('NFC').toLowerCase().replace(/[ʼ'’`]/g, '');
  t = [...t].map((c) => TR[c] ?? c).join('');
  t = t.normalize('NFD').replace(/\p{M}/gu, '').replace(/y/g, 'i').replace(/w/g, 'v').replace(/kh/g, 'h').replace(/ts/g, 'c').replace(/ph/g, 'f');
  return t.replace(/(.)\1+/g, '$1');
}
export function tokens(s: string): string[] { return skeleton(s).split(/[^\p{L}\p{N}]+/u).filter((x) => x.length > 0); }

function common(a: string, b: string): number { let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return i; }
/** 1 = same word, 2 = same word with another ending, 3 = same start; 0 = no match */
function tier(q: string, w: string): number {
  if (q === w) return 1;
  if (/^\d+$/.test(q) || /^\d+$/.test(w)) return 0;
  const c = common(q, w); const min = Math.min(q.length, w.length);
  if (min < 3) return 0;
  if (c >= min - 1 && Math.abs(q.length - w.length) <= 2) return 2;
  if (c >= 3 && c >= min - 2) return 3;
  return 0;
}
/** How well a said name matches a stored name (lower is better), or 0 when some said word matches nothing. */
export function score(said: string, names: string[]): number {
  const q = tokens(said); if (!q.length) return 0;
  let best = 0;
  for (const name of names) {
    const w = tokens(name); let worst = 1;
    for (const x of q) {
      const t = Math.min(...w.map((y) => tier(x, y) || 9));
      if (t === 9) { worst = 0; break; }
      worst = Math.max(worst, t);
    }
    if (worst && (!best || worst < best)) best = worst;
  }
  return best;
}
/** The best-matching rows only (ties kept: the caller asks which). */
export function bestOf<T>(said: string, rows: T[], names: (r: T) => string[]): T[] {
  const scored = rows.map((r) => ({ r, s: score(said, names(r)) })).filter((x) => x.s > 0);
  if (!scored.length) return [];
  const top = Math.min(...scored.map((x) => x.s));
  return scored.filter((x) => x.s === top).map((x) => x.r);
}

export interface ClientRow { id: number; name: string }
export function findClients(db: DB, said: string): ClientRow[] {
  const rows = db.prepare('SELECT id, name FROM clients WHERE erased_at IS NULL').all() as ClientRow[];
  return bestOf(said, rows, (r) => [r.name]);
}
export function findCakes(db: DB, said: string, o: { archived?: boolean } = {}): Cake[] {
  const rows = db.prepare(`SELECT * FROM cakes ${o.archived ? '' : 'WHERE archived = 0'}`).all() as Cake[];
  return bestOf(said, rows, (r) => [r.name, r.name_pt ?? ''].filter(Boolean));
}
export function findProducts(db: DB, said: string): Product[] {
  const rows = db.prepare('SELECT * FROM products').all() as Product[];
  return bestOf(said, rows, (r) => [r.name, ...((JSON.parse(r.aliases || '[]') as string[]).slice(0, 20))]);
}
export function clientOrders(db: DB, clientId: number, o: { open?: boolean } = {}): Order[] {
  const rows = db.prepare('SELECT * FROM orders WHERE client_id = ? ORDER BY due_date, id').all(clientId) as Order[];
  return o.open ? rows.filter((x) => isOpen(x.status)) : rows;
}
export interface ChatRow { id: number; channel: string; title: string; hidden: number }
/** The client's chats that Абелінья may touch: never a hidden or erased one (owner 2026-12-17). */
export function clientChats(db: DB, clientId: number): { usable: ChatRow[]; hidden: number } {
  const rows = db.prepare('SELECT id, channel, title, hidden, erased FROM chats WHERE client_id = ? ORDER BY last_message_at DESC, id DESC').all(clientId) as (ChatRow & { erased: number })[];
  return { usable: rows.filter((r) => !r.hidden && !r.erased), hidden: rows.filter((r) => r.hidden && !r.erased).length };
}
export function clientName(db: DB, id: number | null): string {
  if (!id) return '';
  return (db.prepare('SELECT name FROM clients WHERE id = ?').get(id) as { name: string } | undefined)?.name ?? '';
}
