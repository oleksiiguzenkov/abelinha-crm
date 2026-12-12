// Background work shared by the worker (production) and the fakes-mode web process (tests, demo).
import type { DB } from './db/index.ts';
import type { AiClient } from './ai/client.ts';
import { processOutbox } from './domain/outbox.ts';
import { runChat } from './domain/proposals.ts';
import { translateIncoming } from './domain/translate.ts';
import type { JevClient } from './ai/jev.ts';
import { tick } from './jobs/reminders.ts';
import { sendPending, type PushSender } from './jobs/push.ts';
import { log, errCode } from './lib/log.ts';

/** Chats with messages the AI has not looked at yet. */
export function chatsToCheck(db: DB): number[] {
  return (db.prepare('SELECT DISTINCT c.id FROM chats c JOIN messages m ON m.chat_id = c.id WHERE m.id > c.ai_checked_upto AND c.erased = 0 LIMIT 50').all() as { id: number }[]).map((r) => r.id);
}

let busy = false;
/** One pass: send queued messages, look for agreements, reminders, push. Never overlaps itself. */
export async function pass(db: DB, ai: AiClient, now: () => number, o: { mediaDir: string; push?: PushSender | null; jev?: JevClient | null }): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    await processOutbox(db, now);
    // the AI budget is soft (spec): over 100 % only warns, work continues
    for (const id of chatsToCheck(db)) {
      try { await runChat(db, ai, id, { now: now(), mediaDir: o.mediaDir, jev: o.jev ?? null }); } catch (e) { log('ai_chat_failed', { chat: id, err: errCode(e) }); }
    }
    try { await translateIncoming(db, ai); } catch (e) { log('translate_pass_failed', { err: errCode(e) }); }
    tick(db, now());
    if (o.push) await sendPending(db, o.push);
  } catch (e) {
    log('pass_failed', { err: errCode(e) });
  } finally { busy = false; }
}
