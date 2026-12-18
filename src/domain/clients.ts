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
  db.prepare('UPDATE chats SET client_id = ? WHERE id = ?').run(id, chatId);
  syncLangs(db, chatId);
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
    syncClientLang(db, keepId);
  })();
}

// ---- the client's language (spec 2026-12-18, «Мова: —»): the language of their latest incoming message that has a real
// two-letter code (null and '-' ignored), across all their chats; chats.lang and clients.lang are kept in step with it.
const REAL = "m.direction = 'in' AND m.deleted_at IS NULL AND m.lang GLOB '[a-z][a-z]'";
/** latest real language code of one chat's incoming messages */
export function chatLangFromMessages(db: DB, chatId: number): string | null {
  const r = db.prepare(`SELECT m.lang FROM messages m WHERE m.chat_id = ? AND ${REAL} ORDER BY m.sent_at DESC, m.id DESC LIMIT 1`).get(chatId) as { lang: string } | undefined;
  return r?.lang ?? null;
}
/** latest real language code across all the client's (not erased) chats; null = never wrote (or an erased client) */
export function clientLangFromMessages(db: DB, clientId: number): string | null {
  const c = db.prepare('SELECT erased_at FROM clients WHERE id = ?').get(clientId) as { erased_at: number | null } | undefined;
  if (!c || c.erased_at) return null;
  const r = db.prepare(`SELECT m.lang FROM messages m JOIN chats ch ON ch.id = m.chat_id WHERE ch.client_id = ? AND ch.erased = 0 AND ${REAL} ORDER BY m.sent_at DESC, m.id DESC LIMIT 1`).get(clientId) as { lang: string } | undefined;
  return r?.lang ?? null;
}
function syncClientLang(db: DB, clientId: number): void {
  const l = clientLangFromMessages(db, clientId);
  // no message with a real code left → no language (review 1, F2)
  db.prepare('UPDATE clients SET lang = ? WHERE id = ? AND erased_at IS NULL AND (lang IS NOT ?)').run(l, clientId, l);
}
/** After a message's language is known (or a chat joins a client): the chat's and its client's language follow. */
export function syncLangs(db: DB, chatId: number): void {
  const chat = db.prepare('SELECT client_id, erased FROM chats WHERE id = ?').get(chatId) as { client_id: number | null; erased: number } | undefined;
  if (!chat || chat.erased) return;
  const l = chatLangFromMessages(db, chatId);
  db.prepare('UPDATE chats SET lang = ? WHERE id = ? AND (lang IS NOT ?)').run(l, chatId, l);
  if (chat.client_id) syncClientLang(db, chat.client_id);
}
/** Start-up backfill of existing rows from their messages (idempotent): the number of chats looked at. */
export function backfillLangs(db: DB): number {
  const ids = (db.prepare('SELECT id FROM chats WHERE erased = 0').all() as { id: number }[]).map((x) => x.id);
  db.transaction(() => { for (const id of ids) syncLangs(db, id); })();
  return ids.length;
}
/** A readable Ukrainian name of a language code; an unknown code upper-case; none → «—». */
const LANG_NAMES: Record<string, string> = {
  pt: 'португальська', ru: 'російська', uk: 'українська', en: 'англійська', es: 'іспанська', fr: 'французька', de: 'німецька',
  it: 'італійська', pl: 'польська', ro: 'румунська', be: 'білоруська', nl: 'нідерландська', ka: 'грузинська', tr: 'турецька',
};
export function langName(code: string | null | undefined): string {
  if (!code || !/^[a-z]{2}$/.test(code)) return '—';
  return LANG_NAMES[code] ?? code.toUpperCase();
}
