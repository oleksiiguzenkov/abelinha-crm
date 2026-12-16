// «Відправити в Lidl Plus» (spec 2026-12-11-lidl-plus-shopping-list): the still-needed Lidl items of the shopping list
// go into the owner's Lidl Plus list. Items come from shoppingList() only. Items the CRM created and no longer needs are removed
// (owner decision O4); items she added herself and items she ticked in the app are never touched.
import { randomUUID } from 'node:crypto';
import type { DB } from '../db/index.ts';
import { shoppingList, type ShopList } from './shopping.ts';
import { kvGet, kvSet, secretGet } from './kv.ts';
import { notify } from './notify.ts';
import { LidlShoppingError, lidlStamp, catalogListItem, type LidlItem, type LidlList, type LidlStore, type LidlShoppingApi } from '../integrations/lidlShopping.ts';
import { log, errCode } from '../lib/log.ts';
import { localDate } from '../lib/time.ts';

export const TITLE_MAX = 100;
export const SEND_LOCK_MS = 60_000;
export const STORE_ID_MAX = 16;

export interface LidlConfig { listId: string | null; listTitle: string | null; storeId: string | null }
export interface LidlListsCache { lists: LidlList[]; favoriteStore: string | null; at: number }
export type SendError = 'no_token' | 'expired' | 'network' | 'api' | 'not_found' | 'not_saved' | 'no_lists' | 'no_store' | 'busy' | 'nothing';
export interface SendResult { at: number; added: number; updated: number; unchanged: number; checked: number; removed?: number; listTitle: string | null; error?: SendError }
export interface WantItem { productId: number; title: string; quantity: number; plusId?: string | null }

export function lidlConfig(db: DB): LidlConfig { return kvGet<LidlConfig>(db, 'lidl_shopping', { listId: null, listTitle: null, storeId: null }); }
export function saveLidlConfig(db: DB, c: LidlConfig, now: number): void { kvSet(db, 'lidl_shopping', c, now); }
export function lidlListsCache(db: DB): LidlListsCache | null { return kvGet<LidlListsCache | null>(db, 'lidl_lists', null); }
/** Lidl's shop directory (names and addresses), kept so a page never has to show a shop's code. */
export function lidlStores(db: DB): LidlStore[] { return kvGet<{ stores: LidlStore[] } | null>(db, 'lidl_stores', null)?.stores ?? []; }
const STORES_RETRY_MS = 10 * 60_000;
/** Loads the directory; a failure keeps the one we have. `onlyIfMissing`: a page view, so not again for 10 minutes after a failure. */
export async function loadLidlStores(db: DB, api: LidlShoppingApi, now: number, o: { onlyIfMissing?: boolean } = {}): Promise<void> {
  if (o.onlyIfMissing && (lidlStores(db).length || now - kvGet<number>(db, 'lidl_stores_failed', 0) < STORES_RETRY_MS)) return;
  try { kvSet(db, 'lidl_stores', { stores: await api.stores(), at: now }, now); }
  catch (e) { kvSet(db, 'lidl_stores_failed', now, now); log('lidl_stores_failed', { err: errCode(e) }); }
}
/** Whether the CRM has items in a Lidl Plus list (a send may then remove the ones no longer needed). */
export function hasLidlItems(db: DB): boolean { return !!db.prepare('SELECT 1 FROM lidl_list_items LIMIT 1').get(); }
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
  const counts = { added: 0, updated: 0, unchanged: 0, checked: 0, removed: 0 };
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
    // nothing to add and nothing the CRM put in Lidl Plus that could now be stale
    if (!want.length && !db.prepare('SELECT 1 FROM lidl_list_items LIMIT 1').get()) return finish('nothing');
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
    // a product with its Lidl Plus id goes as the app's own product card with photo, pack and price
    // (owner 2026-12-14: «Почему в Лидл плюс не долетает изображение?»); without one, as text
    const plusOf = db.prepare('SELECT lidl_plus_id FROM products WHERE id = ?');
    for (const w of want) w.plusId = (plusOf.get(w.productId) as { lidl_plus_id: string | null } | undefined)?.lidl_plus_id ?? null;
    const date = localDate(now);
    const details = new Map<string, Record<string, unknown> | null>();
    const card = async (w: WantItem, id: string, stamp: string): Promise<LidlItem | null> => {
      if (!w.plusId) return null;
      try {
        if (!details.has(w.plusId)) details.set(w.plusId, await api.catalogProduct(storeId!, w.plusId, date));
        return catalogListItem(details.get(w.plusId)!, id, w.quantity, stamp);
      } catch (e) { if (e instanceof LidlShoppingError && e.kind === 'auth') throw e; log('lidl_card_failed', { err: errCode(e) }); details.set(w.plusId, null); return null; }
    };
    let current = await api.sync(listId, storeId, [], []);
    let onServer = new Map(current.items.map((i) => [i.id, i]));
    type Row = { product_id: number; item_id: string; title: string; quantity: number; pending: number };
    const mapped = new Map((db.prepare('SELECT product_id, item_id, title, quantity, pending FROM lidl_list_items WHERE list_id = ?').all(listId) as Row[]).map((r) => [r.product_id, r]));
    const up = db.prepare('INSERT INTO lidl_list_items(list_id, product_id, item_id, quantity, title, sent_at, pending) VALUES (?,?,?,?,?,?,?) ON CONFLICT(list_id, product_id) DO UPDATE SET item_id = excluded.item_id, quantity = excluded.quantity, title = excluded.title, sent_at = excluded.sent_at, pending = excluded.pending');
    const confirm = db.prepare('UPDATE lidl_list_items SET pending = 0 WHERE list_id = ? AND product_id = ?');
    const stamp = lidlStamp(now);
    // a text item the CRM sent earlier for a product that now has its Lidl Plus id becomes the product card. The text item
    // is deleted first and only a confirmed deletion frees the product for its card, so a lost write never orphans it
    // (review 110318 F1); one the owner ticked or edited herself (title or quantity) stays as she left it (F2)
    const swap: { productId: number; itemId: string }[] = [];
    for (const w of want) {
      const row = mapped.get(w.productId); const srv = row ? onServer.get(row.item_id) : undefined;
      if (!row || !srv || row.pending || !w.plusId || srv.type === 'ProductCatalog' || srv.isChecked) continue;
      if (srv.title !== row.title || srv.quantity !== row.quantity) continue;
      if (await card(w, 'probe', stamp)) swap.push({ productId: w.productId, itemId: srv.id });
    }
    if (swap.length) {
      const drop = new Set(swap.map((x) => x.itemId));
      const order0 = current.itemIds.filter((id) => !drop.has(id));
      await api.sync(listId, storeId, [], order0, swap.map((x) => ({ itemId: x.itemId, lastUpdate: stamp })));
      current = await api.sync(listId, storeId, [], order0);
      onServer = new Map(current.items.map((i) => [i.id, i]));
      const forget0 = db.prepare('DELETE FROM lidl_list_items WHERE list_id = ? AND product_id = ?');
      db.transaction(() => { for (const x of swap) if (!onServer.has(x.itemId)) { forget0.run(listId, x.productId); mapped.delete(x.productId); } })();
    }
    type Rec = { productId: number; itemId: string; quantity: number; title: string; isNew: boolean; plusId?: string };
    const changes: LidlItem[] = []; const newIds: string[] = []; const record: Rec[] = [];
    for (const w of want) {
      const row = mapped.get(w.productId);
      const srv = row ? onServer.get(row.item_id) : undefined;
      if (row && srv) {
        if (row.pending) confirm.run(listId, w.productId); // an earlier write landed though its answer was lost (F1)
        if (srv.isChecked) { counts.checked++; continue; }
        // compared with what the CRM last sent, not with the app: the owner's own edits stay until the need changes (F2)
        if (row.title === w.title && row.quantity === w.quantity) { counts.unchanged++; continue; }
        const isCard = srv.type === 'ProductCatalog' && typeof srv.productId === 'string';
        changes.push(isCard ? { ...srv, quantity: w.quantity, lastUpdate: stamp } : { ...srv, title: w.title, quantity: w.quantity, lastUpdate: stamp });
        record.push({ productId: w.productId, itemId: srv.id, quantity: w.quantity, title: w.title, isNew: false, ...(isCard ? { plusId: String(srv.productId) } : {}) });
        counts.updated++;
      } else {
        // never sent, or deleted in the app and still needed: a new item; a pending write that never landed reuses its id
        const id = row?.pending ? row.item_id : randomUUID();
        const c = await card(w, id, stamp);
        changes.push(c ?? { id, type: 'FreeText', title: w.title, quantity: w.quantity, isChecked: false, lastUpdate: stamp });
        newIds.push(id);
        record.push({ productId: w.productId, itemId: id, quantity: w.quantity, title: w.title, isNew: true, ...(c ? { plusId: w.plusId! } : {}) });
        counts.added++;
      }
    }
    // owner decision O4: an item the CRM created that is no longer needed (bought, «Є вдома», out of the period) is removed;
    // only mapped (CRM-created) items, never the owner's own, and never one she ticked in the app
    const wanted = new Set(want.map((w) => w.productId));
    const stale: { productId: number; itemId: string }[] = []; const gone: number[] = [];
    for (const [pid, row] of mapped) {
      if (wanted.has(pid)) continue;
      const srv = onServer.get(row.item_id);
      if (!srv) gone.push(pid); // already deleted in the app, or a pending write that never landed
      else if (!srv.isChecked) stale.push({ productId: pid, itemId: row.item_id });
    }
    const forget = db.prepare('DELETE FROM lidl_list_items WHERE list_id = ? AND product_id = ?');
    if (gone.length) db.transaction(() => { for (const pid of gone) forget.run(listId, pid); })();
    if (!changes.length && !stale.length) return finish(want.length ? undefined : 'nothing');
    // new ids are stored (pending) before the write, so a write whose answer is lost is recognised next time (F1)
    db.transaction(() => { for (const r of record) if (r.isNew) up.run(listId, r.productId, r.itemId, r.quantity, r.title, now, 1); })();
    const staleIds = new Set(stale.map((s) => s.itemId));
    const order = [...current.itemIds.filter((id) => !staleIds.has(id)), ...newIds];
    await api.sync(listId, storeId, changes, order, stale.map((s) => ({ itemId: s.itemId, lastUpdate: stamp })));
    // the write's answer echoes what was sent even when dropped: read the list back (coordinator.py:351-379)
    const back = new Map((await api.sync(listId, storeId, [], order)).items.map((i) => [i.id, i]));
    // a product card keeps Lidl's own title: it is recognised by its product id
    const kept = (r: Rec) => { const g = back.get(r.itemId); return !!g && g.quantity === r.quantity && (r.plusId ? g.productId === r.plusId : g.title === r.title); };
    const ok = record.filter(kept);
    const removed = stale.filter((s) => !back.has(s.itemId));
    counts.removed = removed.length;
    db.transaction(() => {
      for (const r of ok) if (db.prepare('SELECT 1 FROM products WHERE id = ?').get(r.productId)) up.run(listId, r.productId, r.itemId, r.quantity, r.title, now, 0);
      for (const s of removed) forget.run(listId, s.productId);
    })();
    if (ok.length < record.length || removed.length < stale.length) return finish('not_saved');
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
      if (r.removed) parts.push(`прибрано непотрібних ${r.removed}`);
      if (r.checked) parts.push(`уже відмічено в Lidl Plus ${r.checked}`);
      return { kind: 'ok', text: `Надіслано в Lidl Plus${r.listTitle ? ` («${r.listTitle}»)` : ''}: ${parts.join(', ')}` };
    }
  }
}
