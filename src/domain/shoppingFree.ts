// Free shopping items (spec 2026-12-18 decision 16): free text with an optional amount («пищевая плёнка», «коробки 30×30, 5 шт»),
// not tied to a product, recipe or order, not priced, never sent to Lidl Plus. Undated: shown in every period in «Інше».
// A ticked item stays crossed out until the end of that Lisbon day and is gone the next day (purged by the daily job).
import type { DB } from '../db/index.ts';
import { DomainError } from './catalog.ts';
import { cleanText } from './orders.ts';
import { localDate } from '../lib/time.ts';

export interface FreeItem { id: number; text: string; amount: string; created_at: number; bought_day: string | null }
export const FREE_TEXT_MAX = 120;
export const FREE_AMOUNT_MAX = 40;
export const FREE_MAX_ITEMS = 200;

function clean(text: string | undefined, amount: string | undefined): { text: string; amount: string } {
  const t = cleanText(text, FREE_TEXT_MAX, 'freeText');
  if (!t) throw new DomainError('free_text', 'Напишіть, що купити', 400, 'freeText');
  return { text: t, amount: cleanText(amount, FREE_AMOUNT_MAX, 'freeAmount') };
}

/** Visible today: not ticked, or ticked today (Lisbon). */
export function listFree(db: DB, now: number): FreeItem[] {
  return db.prepare('SELECT * FROM shopping_free WHERE bought_day IS NULL OR bought_day >= ? ORDER BY bought_day IS NOT NULL, id').all(localDate(now)) as FreeItem[];
}

/** A repeated form token returns the item it already made (double tap, back and resubmit). */
export function addFree(db: DB, i: { text?: string; amount?: string; formToken?: string | null }, now: number): { id: number; existed: boolean } {
  return db.transaction(() => {
    if (i.formToken) {
      const ex = db.prepare('SELECT id FROM shopping_free WHERE form_token = ?').get(i.formToken) as { id: number } | undefined;
      if (ex) return { id: ex.id, existed: true };
    }
    const c = clean(i.text, i.amount);
    const n = (db.prepare('SELECT COUNT(*) AS n FROM shopping_free').get() as { n: number }).n;
    if (n >= FREE_MAX_ITEMS) throw new DomainError('free_many', `У «Інше» вже ${FREE_MAX_ITEMS} позицій — приберіть куплене`, 409, 'freeText');
    const id = Number(db.prepare('INSERT INTO shopping_free(text, amount, created_at, form_token) VALUES (?,?,?,?)').run(c.text, c.amount, now, i.formToken ?? null).lastInsertRowid);
    return { id, existed: false };
  })();
}

export function getFree(db: DB, id: number): FreeItem | undefined { return db.prepare('SELECT * FROM shopping_free WHERE id = ?').get(id) as FreeItem | undefined; }
function must(db: DB, id: number): FreeItem {
  const x = getFree(db, id);
  if (!x) throw new DomainError('free_gone', 'Цієї позиції вже немає', 404);
  return x;
}

export function editFree(db: DB, id: number, i: { text?: string; amount?: string }): void {
  must(db, id);
  const c = clean(i.text, i.amount);
  db.prepare('UPDATE shopping_free SET text = ?, amount = ? WHERE id = ?').run(c.text, c.amount, id);
}

export function setFreeBought(db: DB, id: number, bought: boolean, now: number): void {
  must(db, id);
  db.prepare('UPDATE shopping_free SET bought_day = ? WHERE id = ?').run(bought ? localDate(now) : null, id);
}

export function deleteFree(db: DB, id: number): void {
  must(db, id);
  db.prepare('DELETE FROM shopping_free WHERE id = ?').run(id);
}

/** Daily: items ticked on an earlier Lisbon day are deleted. */
export function purgeFree(db: DB, now: number): number {
  return db.prepare('DELETE FROM shopping_free WHERE bought_day IS NOT NULL AND bought_day < ?').run(localDate(now)).changes;
}
