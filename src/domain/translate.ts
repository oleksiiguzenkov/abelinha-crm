// Ukrainian translations of chat messages (spec 2026-12-12 §3), the owner's own replies too (owner 2026-12-14:
// «второе сообщение тоже должно быть с переводом»): once per message, stored, shown as
// «Переклад: …». Only chats that may go to AI (not hidden, not erased, flagged or tied to a client); Ukrainian and
// Russian are never sent (a local script check first, then the model's own answer).
import type { DB } from '../db/index.ts';
import type { AiClient } from '../ai/client.ts';
import { detectLang, isUkOrRuText } from '../lib/lang.ts';
import { log, errCode } from '../lib/log.ts';
import { syncLangs } from './clients.ts';

/** At most this many model calls per background pass. */
export const TRANSLATE_PER_PASS = 20;

export async function translateIncoming(db: DB, ai: AiClient, o: { limit?: number } = {}): Promise<number> {
  const rows = db.prepare(`SELECT m.id, m.chat_id, m.text FROM messages m JOIN chats c ON c.id = m.chat_id
    WHERE m.lang IS NULL AND m.deleted_at IS NULL AND TRIM(m.text) != ''
      AND c.hidden = 0 AND c.erased = 0 AND (c.prefilter_hit = 1 OR c.client_id IS NOT NULL)
    ORDER BY m.sent_at DESC, m.id DESC LIMIT ?`).all((o.limit ?? TRANSLATE_PER_PASS) * 3) as { id: number; chat_id: number; text: string }[];
  const set = db.prepare('UPDATE messages SET lang = ?, translation_uk = ? WHERE id = ?');
  let calls = 0;
  for (const r of rows) {
    if (isUkOrRuText(r.text) || !/\p{L}/u.test(r.text)) { set.run(isUkOrRuText(r.text) ? detectLang(r.text) : '-', null, r.id); syncLangs(db, r.chat_id); continue; }
    if (calls >= (o.limit ?? TRANSLATE_PER_PASS)) break;
    calls++;
    try {
      const t = await ai.translateIn(r.text);
      const lang = /^[a-z]{2}$/.test(t.lang) ? t.lang : '-';
      // the message may have been edited or erased meanwhile: write only if it is still the same text
      db.prepare('UPDATE messages SET lang = ?, translation_uk = ? WHERE id = ? AND text = ?').run(lang, t.ukOrRu || lang === 'uk' || lang === 'ru' ? null : t.uk.slice(0, 4000), r.id, r.text);
      // the chat's and the client's language follow the latest message (spec 2026-12-18, «Мова: —»)
      syncLangs(db, r.chat_id);
    } catch (e) { log('translate_in_failed', { id: r.id, err: errCode(e) }); break; }
  }
  return calls;
}
