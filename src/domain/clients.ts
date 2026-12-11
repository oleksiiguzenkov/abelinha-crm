import type { DB } from '../db/index.ts';
import { DomainError } from './catalog.ts';

export interface Client { id: number; name: string; notes: string; lang: string | null; erased_at: number | null; created_at: number }

export function createClient(db: DB, name: string, notes = '', now = Date.now()): number {
  return Number(db.prepare('INSERT INTO clients(name, notes, created_at) VALUES (?,?,?)').run(name, notes, now).lastInsertRowid);
}
export function getClient(db: DB, id: number): Client | undefined {
  return db.prepare('SELECT * FROM clients WHERE id = ?').get(id) as Client | undefined;
}
export function updateClient(db: DB, id: number, p: { name?: string; notes?: string }): void {
  const c = getClient(db, id);
  if (!c || c.erased_at) throw new DomainError('not_found', 'Клієнта не знайдено', 404);
  db.prepare('UPDATE clients SET name = ?, notes = ? WHERE id = ?').run(p.name ?? c.name, p.notes ?? c.notes, id);
}
/** Ensures a chat has a client (created from the chat title). */
export function clientForChat(db: DB, chatId: number, now = Date.now()): number {
  const chat = db.prepare('SELECT client_id, title, lang FROM chats WHERE id = ?').get(chatId) as { client_id: number | null; title: string; lang: string | null } | undefined;
  if (!chat) throw new DomainError('not_found', 'Чат не знайдено', 404);
  if (chat.client_id) return chat.client_id;
  const id = createClient(db, chat.title || 'Клієнт', '', now);
  db.prepare('UPDATE clients SET lang = ? WHERE id = ?').run(chat.lang, id);
  db.prepare('UPDATE chats SET client_id = ? WHERE id = ?').run(id, chatId);
  return id;
}
/** Merge one person seen on several channels (A41): chats and orders move to `keepId`. */
export function mergeClients(db: DB, keepId: number, mergeId: number): void {
  if (keepId === mergeId) throw new DomainError('same_client', 'Це той самий клієнт', 400);
  db.transaction(() => {
    const a = getClient(db, keepId); const b = getClient(db, mergeId);
    if (!a || !b) throw new DomainError('not_found', 'Клієнта не знайдено', 404);
    db.prepare('UPDATE chats SET client_id = ? WHERE client_id = ?').run(keepId, mergeId);
    db.prepare('UPDATE orders SET client_id = ? WHERE client_id = ?').run(keepId, mergeId);
    const notes = [a.notes, b.notes].filter(Boolean).join('\n');
    db.prepare('UPDATE clients SET notes = ? WHERE id = ?').run(notes, keepId);
    db.prepare('DELETE FROM clients WHERE id = ?').run(mergeId);
  })();
}
