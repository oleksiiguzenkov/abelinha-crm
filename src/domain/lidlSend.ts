// «Відправити в Lidl Plus» (spec 2026-12-11-lidl-plus-shopping-list): the still-needed Lidl items of the shopping list
// go into the owner's Lidl Plus list. Items come from shoppingList() only; nothing is deleted; checked and foreign items are never touched.
import { randomUUID } from 'node:crypto';
import type { DB } from '../db/index.ts';
import { shoppingList, type ShopList } from './shopping.ts';
import { kvGet, kvSet, secretGet } from './kv.ts';
import { notify } from './notify.ts';
import { LidlShoppingError, lidlStamp, type LidlItem, type LidlList, type LidlShoppingApi } from '../integrations/lidlShopping.ts';
import { log, errCode } from '../lib/log.ts';

export const TITLE_MAX = 100;
export const SEND_LOCK_MS = 60_000;
export const STORE_ID_MAX = 16;

export interface LidlConfig { listId: string | null; listTitle: string | null; storeId: string | null }
export interface LidlListsCache { lists: LidlList[]; favoriteStore: string | null; at: number }
export type SendError = 'no_token' | 'expired' | 'network' | 'api' | 'not_found' | 'not_saved' | 'no_lists' | 'no_store' | 'busy' | 'nothing';
export interface SendResult { at: number; added: number; updated: number; unchanged: number; checked: number; listTitle: string | null; error?: SendError }
export interface WantItem { productId: number; title: string; quantity: number }

export function lidlConfig(db: DB): LidlConfig { return kvGet<LidlConfig>(db, 'lidl_shopping', { listId: null, listTitle: null, storeId: null }); }
export function saveLidlConfig(db: DB, c: LidlConfig, now: number): void { kvSet(db, 'lidl_shopping', c, now); }
export function lidlListsCache(db: DB): LidlListsCache | null { return kvGet<LidlListsCache | null>(db, 'lidl_lists', null); }
export function lastSend(db: DB): SendResult | null { return kvGet<SendResult | null>(db, 'lidl_shopping_last', null); }

/** A Lidl store key: digits only get the country prefix (api.py:426-427); otherwise two letters and 1–14 letters or digits. */
export function normalizeStoreId(s: string | null | undefined): string | null {
  const v = String(s ?? '').replace(/\s+/g, '').toUpperCase();
  if (/^\d{1,14}$/.test(v)) return `PT${v}`;
  return /^[A-Z]{2}[A-Z0-9]{1,14}$/.test(v) ? v : null;
}

/** Control characters out, spaces collapsed, at most TITLE_MAX characters with the pack suffix kept. */
export function cleanTitle(name: string, suffix = ''): string {
  const base = [...name.replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim()];
  return base.slice(0, Math.max(0, TITLE_MAX - [...suffix].length)).join('').trim() + suffix;
}

/** What goes to Lidl Plus: Lidl items with a product, not ticked, not «Є вдома» (spec §1). */
export function lidlItemsFor(list: ShopList): WantItem[] {
  const out: WantItem[] = [];
  for (const g of list.groups) {
    if (g.store.trim().toLowerCase() !== 'lidl') continue;
    for (const i of g.items) {
      if (!i.productId || i.bought || i.atHome) continue;
      const suffix = i.packs > 0 ? ` ×${i.packs}` : '';
      out.push({ productId: i.productId, title: cleanTitle(i.ptName || i.name, suffix), quantity: i.packs > 0 ? i.packs : 1 });
    }
  }
  return out;
}

function takeLock(db: DB, now: number): boolean {
  return db.transaction(() => {
    const at = kvGet<number | null>(db, 'lidl_send_lock', null);
    if (at !== null && now - at < SEND_LOCK_MS && now >= at) return false;
    kvSet(db, 'lidl_send_lock', now, now);
    return true;
  }).immediate();
}
function releaseLock(db: DB, now: number): void {
  db.prepare("DELETE FROM kv WHERE key = 'lidl_send_lock' AND value = ?").run(JSON.stringify(now));
}

export async function sendToLidl(db: DB, secretKey: Buffer, api: LidlShoppingApi, o: { from: string; to: string; now: number }): Promise<SendResult> {
  const { now } = o;
  const counts = { added: 0, updated: 0, unchanged: 0, checked: 0 };
  let listTitle: string | null = null;
  const finish = (error?: SendError): SendResult => {
    const r: SendResult = { at: now, ...counts, listTitle, ...(error ? { error } : {}) };
    kvSet(db, 'lidl_shopping_last', r, now);
    return r;
  };
  if (!secretGet(db, secretKey, 'lidl_refresh_token')) return finish('no_token');
  if (!takeLock(db, now)) return finish('busy');
  try {
    const want = lidlItemsFor(shoppingList(db, o.from, o.to));
    if (!want.length) return finish('nothing');
    const cfg = lidlConfig(db);
    let listId = cfg.listId; listTitle = cfg.listTitle;
    if (!listId) {
      const lists = await api.lists();
      if (!lists.length) return finish('no_lists');
      listId = lists[0].id; listTitle = lists[0].title;
    }
    let storeId = cfg.storeId;
    if (!storeId) {
      storeId = normalizeStoreId(await api.favoriteStore());
      if (!storeId) return finish('no_store');
    }
    const current = await api.sync(listId, storeId, [], []);
    const onServer = new Map(current.items.map((i) => [i.id, i]));
    const mapped = new Map((db.prepare('SELECT product_id, item_id FROM lidl_list_items WHERE list_id = ?').all(listId) as { product_id: number; item_id: string }[]).map((r) => [r.product_id, r.item_id]));
    const stamp = lidlStamp(now);
    const changes: LidlItem[] = []; const newIds: string[] = []; const record: { productId: number; itemId: string; quantity: number; title: string }[] = [];
    for (const w of want) {
      const known = mapped.get(w.productId);
      const srv = known ? onServer.get(known) : undefined;
      if (srv) {
        if (srv.isChecked) { counts.checked++; continue; }
        if (srv.title === w.title && srv.quantity === w.quantity) { counts.unchanged++; continue; }
        changes.push({ ...srv, title: w.title, quantity: w.quantity, lastUpdate: stamp });
        record.push({ productId: w.productId, itemId: srv.id, quantity: w.quantity, title: w.title });
        counts.updated++;
      } else { // never sent, or deleted in the app and still needed: a new item
        const id = randomUUID();
        changes.push({ id, type: 'FreeText', title: w.title, quantity: w.quantity, isChecked: false, lastUpdate: stamp });
        newIds.push(id);
        record.push({ productId: w.productId, itemId: id, quantity: w.quantity, title: w.title });
        counts.added++;
      }
    }
    if (!changes.length) return finish();
    const order = [...current.itemIds, ...newIds];
    await api.sync(listId, storeId, changes, order);
    // the write's answer echoes what was sent even when dropped: read the list back (coordinator.py:351-379)
    const back = new Map((await api.sync(listId, storeId, [], order)).items.map((i) => [i.id, i]));
    const kept = (r: { itemId: string; quantity: number; title: string }) => { const g = back.get(r.itemId); return !!g && g.title === r.title && g.quantity === r.quantity; };
    const up = db.prepare('INSERT INTO lidl_list_items(list_id, product_id, item_id, quantity, title, sent_at) VALUES (?,?,?,?,?,?) ON CONFLICT(list_id, product_id) DO UPDATE SET item_id = excluded.item_id, quantity = excluded.quantity, title = excluded.title, sent_at = excluded.sent_at');
    const ok = record.filter(kept);
    db.transaction(() => { for (const r of ok) if (db.prepare('SELECT 1 FROM products WHERE id = ?').get(r.productId)) up.run(listId, r.productId, r.itemId, r.quantity, r.title, now); })();
    if (ok.length < record.length) return finish('not_saved');
    kvSet(db, 'lidl', { ...kvGet<Record<string, unknown>>(db, 'lidl', {}), status: 'ok' }, now);
    return finish();
  } catch (e) {
    if (e instanceof LidlShoppingError) {
      if (e.kind === 'auth') {
        kvSet(db, 'lidl', { ...kvGet<Record<string, unknown>>(db, 'lidl', {}), status: 'expired' }, now);
        notify(db, { dedupe: `lidl_expired:${new Date(now).toISOString().slice(0, 10)}`, kind: 'lidl', title: 'Lidl Plus: увійдіть знову', body: 'Список покупок у CRM працює далі.', link: '/more/connections#lidl' }, now);
        return finish('expired');
      }
      log('lidl_send_failed', { err: e.message });
      return finish(e.kind === 'not_found' ? 'not_found' : e.kind === 'network' ? 'network' : 'api');
    }
    log('lidl_send_failed', { err: errCode(e) });
    return finish('api');
  } finally { releaseLock(db, now); }
}

export interface SendMessage { kind: 'ok' | 'warn' | 'alert'; text: string; link?: { href: string; label: string } }
const CONN = { href: '/more/connections#lidl', label: 'Підключення' };
/** The page's words for a stored result (A31: they come from the stored state, never from the URL). */
export function sendMessage(r: SendResult): SendMessage {
  switch (r.error) {
    case 'no_token': case 'expired': return { kind: 'alert', text: 'Lidl Plus: увійдіть знову', link: CONN };
    case 'network': case 'api': return { kind: 'warn', text: 'Lidl Plus не відповідає — спробуйте пізніше' };
    case 'not_found': return { kind: 'alert', text: 'Список Lidl Plus не знайдено — оберіть інший у Підключення', link: CONN };
    case 'not_saved': return { kind: 'warn', text: 'Lidl Plus не зберіг список — спробуйте ще раз' };
    case 'no_lists': return { kind: 'warn', text: 'У Lidl Plus немає жодного списку — створіть його в застосунку' };
    case 'no_store': return { kind: 'warn', text: 'Вкажіть магазин Lidl у Підключення', link: CONN };
    case 'busy': return { kind: 'warn', text: 'Уже надсилається — зачекайте кілька секунд' };
    case 'nothing': return { kind: 'ok', text: 'Нічого надсилати: усе з Lidl куплено або є вдома' };
    default: {
      const parts = [`нових ${r.added}`, `оновлено ${r.updated}`];
      if (r.unchanged) parts.push(`без змін ${r.unchanged}`);
      if (r.checked) parts.push(`уже відмічено в Lidl Plus ${r.checked}`);
      return { kind: 'ok', text: `Надіслано в Lidl Plus${r.listTitle ? ` («${r.listTitle}»)` : ''}: ${parts.join(', ')}` };
    }
  }
}
