// The one number behind the «Чати» badge and the badge on the app's icon: chats with unread messages.
import type { DB } from '../db/index.ts';

export function unreadChats(db: DB): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM chats WHERE unread > 0 AND hidden = 0 AND erased = 0').get() as { n: number }).n;
}
