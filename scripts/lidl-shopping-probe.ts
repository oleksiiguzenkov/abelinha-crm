// Deploy-time live check of the Lidl Plus shopping list (plan row L1, spec §7). Run once on the server, never in tests:
//   docker compose exec web npx tsx scripts/lidl-shopping-probe.ts
// Lists the lists, adds ONE item «ABELINHA TESTE <time>» to the chosen (or first) list, reads it back,
// then deletes only that item by its own id. Prints no token. Exit 0 = all four steps worked.
import { randomUUID } from 'node:crypto';
import { loadConfig } from '../src/config.ts';
import { openDb } from '../src/db/index.ts';
import { pathsFor } from '../src/paths.ts';
import { deriveKey } from '../src/lib/crypto.ts';
import { LidlShoppingApi, lidlStamp } from '../src/integrations/lidlShopping.ts';
import { lidlConfig, normalizeStoreId } from '../src/domain/lidlSend.ts';
import { localTime } from '../src/lib/time.ts';

async function main() {
  const cfg = loadConfig();
  const db = openDb(pathsFor(cfg.dataDir).dbFile);
  const api = new LidlShoppingApi(db, deriveKey(cfg.appSecret, 'secrets'));
  const lists = await api.lists();
  console.log(`1. lists: ${lists.map((l) => `«${l.title}» (${l.itemsCount})`).join(', ') || 'none'}`);
  const c = lidlConfig(db);
  const list = lists.find((l) => l.id === c.listId) ?? lists[0];
  if (!list) throw new Error('no list in Lidl Plus — create one in the app first');
  const store = c.storeId ?? normalizeStoreId(await api.favoriteStore());
  if (!store) throw new Error('no store: set it in Підключення → Lidl Plus');
  const now = Date.now();
  const id = randomUUID();
  const title = `ABELINHA TESTE ${localTime(now)}`;
  const before = await api.sync(list.id, store, [], []);
  await api.sync(list.id, store, [{ id, type: 'FreeText', title, quantity: 1, isChecked: false, lastUpdate: lidlStamp(now) }], [...before.itemIds, id]);
  console.log(`2. sent «${title}» to «${list.title}» with Store-Id ${store}`);
  const back = await api.sync(list.id, store, [], [...before.itemIds, id]);
  const found = back.items.find((i) => i.id === id);
  console.log(`3. read back: ${found ? `found «${found.title}» ×${found.quantity}` : 'NOT FOUND'}`);
  const after = await api.removeOwnTestItem(list.id, store, id, lidlStamp(Date.now()));
  const gone = !after.items.some((i) => i.id === id);
  const othersKept = before.itemIds.every((x) => after.itemIds.includes(x));
  console.log(`4. test item deleted: ${gone ? 'yes' : 'NO'}; other items kept: ${othersKept ? 'yes' : 'NO'}`);
  db.close();
  process.exit(found && gone && othersKept ? 0 : 1);
}
main().catch((e) => { console.error(`failed: ${(e as Error).name} ${(e as Error).message}`); process.exit(2); });
