// Lidl Plus e-receipts (unofficial API; open owner fact O2). Imports go through receipts.createDraft -> applyReceipt (A56).
import type { DB } from '../db/index.ts';
import { createDraft, type DraftLine } from '../domain/receipts.ts';
import { kvSet, secretGet, secretSet } from '../domain/kv.ts';
import { notify } from '../domain/notify.ts';
import { log, errCode } from '../lib/log.ts';

export class LidlAuthError extends Error { name = 'LidlAuthError'; }

export interface LidlTicket { id: string; date: string; lines: { name: string; priceCents: number; packQty: number | null; baseUnit: 'g' | 'ml' | 'pcs' | null; photoUrl: string | null }[]; totalCents: number | null }
export interface LidlSource { tickets(): Promise<LidlTicket[]> }

const UA_HEADERS = { 'App-Version': '16.0.0', 'Operating-System': 'iOs', App: 'com.lidl.eci.lidl.plus', 'Accept-Language': 'PT' };

/** HTTP client modelled on the community lidl-plus client; endpoints unverified (O2). */
export class LidlPlusHttp implements LidlSource {
  constructor(private db: DB, private key: Buffer, private fetchFn: typeof fetch = fetch) {}
  private async token(): Promise<string> {
    const refresh = secretGet(this.db, this.key, 'lidl_refresh_token');
    if (!refresh) throw new LidlAuthError('no_token');
    const r = await this.fetchFn('https://accounts.lidl.com/connect/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Basic ' + Buffer.from('LidlPlusNativeClient:secret').toString('base64') },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh }).toString(),
    });
    if (r.status === 400 || r.status === 401) throw new LidlAuthError('expired');
    if (!r.ok) throw new Error(`lidl_${r.status}`);
    const j = (await r.json()) as { access_token: string; refresh_token?: string };
    if (j.refresh_token) secretSet(this.db, this.key, 'lidl_refresh_token', j.refresh_token);
    return j.access_token;
  }
  async tickets(): Promise<LidlTicket[]> {
    const t = await this.token();
    const h = { ...UA_HEADERS, Authorization: `Bearer ${t}` };
    const list = await this.fetchFn('https://tickets.lidlplus.com/api/v2/PT/tickets?pageNumber=1&onlyFavorite=false', { headers: h });
    if (list.status === 401) throw new LidlAuthError('expired');
    const lj = (await list.json()) as { items?: { id: string; date: string }[] };
    const out: LidlTicket[] = [];
    for (const it of (lj.items ?? []).slice(0, 20)) {
      const d = await this.fetchFn(`https://tickets.lidlplus.com/api/v2/PT/tickets/${encodeURIComponent(it.id)}`, { headers: h });
      if (!d.ok) continue;
      const dj = (await d.json()) as { date?: string; totalAmount?: string; itemsLine?: { name: string; originalAmount?: string; currentUnitPrice?: string; quantity?: string; imageUrl?: string }[] };
      out.push({
        id: it.id, date: (dj.date ?? it.date).slice(0, 10), totalCents: dj.totalAmount ? Math.round(parseFloat(dj.totalAmount.replace(',', '.')) * 100) : null,
        lines: (dj.itemsLine ?? []).map((l) => ({ name: l.name, priceCents: Math.round(parseFloat(String(l.originalAmount ?? l.currentUnitPrice ?? '0').replace(',', '.')) * 100), packQty: null, baseUnit: null, photoUrl: l.imageUrl ?? null })),
      });
    }
    return out;
  }
}

/** Pull new tickets as drafts. An expired token shows "увійти знову"; manual prices keep working. */
export async function syncLidl(db: DB, src: LidlSource, now: number): Promise<{ drafts: number; error?: string }> {
  try {
    const tickets = await src.tickets();
    let drafts = 0;
    for (const t of tickets) {
      const lines: DraftLine[] = t.lines.map((l) => ({ raw: l.name, name: l.name, priceCents: l.priceCents, packQty: l.packQty, baseUnit: l.baseUnit, isIngredient: true, productId: null, photoUrl: l.photoUrl }));
      if (createDraft(db, { source: 'lidlplus', externalId: `lidl:${t.id}`, store: 'Lidl', date: t.date, totalCents: t.totalCents, lines }, now)) drafts++;
    }
    kvSet(db, 'lidl', { status: 'ok', lastSync: now, lastTicket: tickets[0]?.date ?? null }, now);
    return { drafts };
  } catch (e) {
    const expired = e instanceof LidlAuthError;
    kvSet(db, 'lidl', { status: expired ? 'expired' : 'error', lastSync: now }, now);
    if (expired) notify(db, { dedupe: `lidl_expired:${new Date(now).toISOString().slice(0, 10)}`, kind: 'lidl', title: 'Lidl Plus: увійдіть знову', body: 'Ручні ціни й завантаження чеків працюють далі.', link: '/prices' }, now);
    log('lidl_sync_failed', { err: errCode(e) });
    return { drafts: 0, error: expired ? 'expired' : 'error' };
  }
}
