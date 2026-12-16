// A fake Lidl Plus shopping-list server (tests and fakes mode only): the token endpoint, GET /v4/lists,
// PATCH /v5/lists/{id} and the favourite store, with the request and answer shapes of the PR (lidlShopping.ts header).
// Like the real server (coordinator.py:351-356) a write answer echoes what was sent, so `dropWrites` can simulate a lost write.
import { LIDL_TOKEN_URL } from './lidlPlus.ts';
import { SHOPPING_BASE, STORES_BASE, CATALOG_BASE, type LidlItem } from './lidlShopping.ts';

export interface FakeLidlList { id: string; title: string; items: LidlItem[] }
export interface FakeLidlRequest { method: string; url: string; headers: Record<string, string>; body: unknown }
export interface FakeLidlState {
  lists: FakeLidlList[];
  favoriteStore: string | null;
  /** 'refuse' answers the token endpoint with 400 */
  token: 'ok' | 'refuse' | 'error';
  /** how the API answers: normally, 401 always, 5xx, never (until aborted), or a network failure */
  api: 'ok' | '401' | '500' | 'hang' | 'neterr';
  /** writes are echoed but not kept */
  dropWrites: boolean;
  /** access tokens the server takes */
  validAccess: Set<string>;
  issued: number;
  requests: FakeLidlRequest[];
  /** the store's assortment answered by the catalog search (raw result objects) */
  catalog: Record<string, unknown>[];
  /** what the real search answered on 2026-12-16, by the first word of the question; such a word is not looked up in `catalog` */
  measured: Record<string, Record<string, unknown>[]>;
  /** the public shop directory (raw objects); null answers 503 */
  stores: Record<string, unknown>[] | null;
}

export function freshFakeState(): FakeLidlState {
  return {
    lists: [
      { id: 'list-main', title: 'A minha lista', items: [{ id: 'own-1', type: 'FreeText', title: 'Pão', quantity: 1, isChecked: false, lastUpdate: '2026-12-10T09:00:00.000' }] },
      { id: 'list-casa', title: 'Casa', items: [] },
    ],
    favoriteStore: 'PT1234', token: 'ok', api: 'ok', dropWrites: false, validAccess: new Set(), issued: 0, requests: [],
    measured: structuredClone(MEASURED),
    stores: [
      { storeKey: 'PT1234', name: 'Setúbal - São Julião', address: 'Avenida de Moçambique 4B', postalCode: '2900-082', locality: 'Setúbal', isTest: false },
      { storeKey: 'PT4321', name: 'Aveiro - Esgueira', address: 'Avenida da Europa 458', postalCode: '3800-034', locality: 'Aveiro', isTest: false },
      { storeKey: 'PT0777', name: 'Setúbal - Monte Belo', address: 'Rua Nova 7', postalCode: '2910-001', locality: 'Setúbal', isTest: false },
      { storeKey: 'PT7924', name: 'TEST STORE SCRM', address: 'Bergara 13', postalCode: '08002', locality: '', isTest: true },
    ],
    catalog: [
      { id: '8835544065899_PT', title: 'Canela em Pau', brand: 'Kania', subtitles: ['100g = 2.60', '30g'], imageUrl: 'https://mam.cdn.schwarz/m/6597020_m.png?t=1902958&im=Resize%3d(144)', productLine: 'Food', price: 0.78 },
      { id: '8835544000001_PT', title: 'Fermento de Padeiro', brand: 'Belbake', subtitles: ['100g = 4.20', '3x11g'], imageUrl: 'https://mam.cdn.schwarz/m/6597020_m.png?t=1902958&im=Resize%3d(144)', productLine: 'Food', price: 1.39 },
      { id: '8835544000002_PT', title: 'Gelatina em Folhas', brand: 'Dr. Oetker', subtitles: ['1 un = 2.29'], imageUrl: 'https://mam.cdn.schwarz/m/6597020_m.png?t=1902958&im=Resize%3d(144)', productLine: 'Food', price: 2.29 },
      // a picture the CDN never delivers (the real «Ovos M» PNG is 15 MB) and the app's German pack text «12Stk.»
      { id: '9000000000002_PT', title: 'Ovos L de Galinhas Criadas no Solo', brand: '', subtitles: ['1 un = 0.27', '12Stk.'], imageUrl: 'https://static-product-catalog.lidlplus.com/images/missing.png', productLine: 'Food', price: 3.19 },
      { id: '9000000000001_PT', title: 'Ambientador Canela', brand: 'Air W5', subtitles: ['1 un'], imageUrl: 'https://mam.cdn.schwarz/m/1_m.png', productLine: 'NonFood', price: 1.99 },
    ],
  };
}

const good = (n: number, brand: string, title: string, size: string, price: number) => ({ id: `77000000000${String(n).padStart(2, '0')}_PT`, title, brand, subtitles: ['1 kg = 1.00', size], imageUrl: `https://mam.cdn.schwarz/m/77000${n}_m.png`, productLine: 'Food', price });
const MEASURED: FakeLidlState['measured'] = {
  oliveira: [good(1, 'OLIVEIRA DA SERRA', 'Azeite Virgem Extra', '750ml', 3.79), good(2, 'MOURA', 'Azeite Virgem Extra DOP', '750ml', 5.99), good(3, 'Chaparro', 'Azeite Virgem Extra', '750ml', 4.49)],
  sondey: [good(11, 'Sondey', 'Bolachas com Canela', '470g', 1.59), good(12, 'Milbona', 'Molho Béchamel', '200ml', 0.65), good(13, 'Milbona', 'Queijo Gouda Ralado', '200g', 1.69), good(14, 'MIMOSA', 'Nata Cremosa', '200ml', 1.09)],
  milbona: [good(21, 'Milbona', 'Iogurte Grego de Morango', '4x125g', 1.65), good(22, 'Milbona', 'Iogurte Grego Natural', '1kg', 2.49), good(23, 'Milbona', 'Iogurte Líquido Morango', '4x180g', 1.35), good(24, 'NESTLÉ', 'Kéfir Morango', '500g', 1.99), good(25, 'Milbona', 'Manteiga com Sal', '250g', 1.99), good(26, 'Milbona', 'Manteiga sem Sal', '250g', 1.99)],
  royal: [good(31, 'Belbake', 'Fermento em Pó', '6x16g', 0.49), good(32, 'Milbona', 'Queijo Fundido para Barrar', '200g', 0.99)],
};
const json = (status: number, body: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export function fakeLidlShopping(state: FakeLidlState = freshFakeState()): { fetch: typeof fetch; state: FakeLidlState } {
  const f = (async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input);
    const method = (init.method ?? 'GET').toUpperCase();
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries((init.headers ?? {}) as Record<string, string>)) headers[k.toLowerCase()] = v;
    let body: unknown = null;
    if (typeof init.body === 'string') { try { body = JSON.parse(init.body); } catch { body = init.body; } }
    state.requests.push({ method, url, headers, body });
    const signal = init.signal;
    if (state.api === 'neterr') throw new TypeError('fetch failed');
    if (state.api === 'hang') {
      return new Promise<Response>((_res, rej) => {
        // a real hung socket keeps the event loop alive; so does this timer, until the client's timeout aborts
        const keep = setInterval(() => {}, 1000);
        const stop = () => { clearInterval(keep); rej(signal?.reason); };
        if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop);
      });
    }
    if (url === LIDL_TOKEN_URL) {
      if (state.token === 'refuse') return json(400, { error: 'invalid_grant' });
      if (state.token === 'error') return json(503, {});
      state.issued++;
      const access = `acc-${state.issued}`;
      state.validAccess.add(access);
      return json(200, { access_token: access, refresh_token: `ref-${state.issued}`, expires_in: 3600, token_type: 'Bearer' });
    }
    if (state.api === '500') return json(503, { error: 'unavailable' });
    // public, no login
    if (method === 'GET' && /^\/v1\/PT\/\d+$/.test(url.slice(STORES_BASE.length)) && url.startsWith(STORES_BASE)) return Number(url.split('/').pop()) > 500 ? json(400, [{ detail: "'Size' must be less than or equal to '500'." }]) : state.stores ? json(200, state.stores) : json(503, {});
    const auth = headers.authorization ?? '';
    if (state.api === '401' || !auth.startsWith('Bearer ') || !state.validAccess.has(auth.slice(7))) return json(401, {});
    if (method === 'GET' && url === `${SHOPPING_BASE}/v4/lists`) {
      return json(200, { lists: state.lists.map((l, i) => ({ id: l.id, title: l.title, eTag: `e${i}`, itemsCount: l.items.length })) });
    }
    if (method === 'GET' && url.startsWith(`${STORES_BASE}/v1/users/me/favorite/`)) {
      return state.favoriteStore ? json(200, { storeKey: state.favoriteStore }) : json(404, {});
    }
    if (method === 'GET' && url.startsWith(`${CATALOG_BASE}/`)) {
      if (!/^[a-z]{2}$/i.test(headers['accept-language'] ?? '')) return json(400, { errors: { 'Accept-Language': ['two letters'] } });
      // one product by id (probed 2026-12-14: /PT/store/{store}/products/{id}?date=)
      const pm = /\/products\/([^/?]+)/.exec(url);
      if (pm) {
        const c = state.catalog.find((x) => x.id === decodeURIComponent(pm[1]));
        if (!c) return json(404, {});
        const subs = (c.subtitles as string[] | undefined) ?? [];
        return json(200, { id: c.id, brand: c.brand, title: c.title, imageUrls: [String(c.imageUrl).replace(/Resize%3d\(\d+\)/i, 'Resize%3d(384)')],
          price: { price: c.price, priceWithoutDeposit: c.price, deposit: null, symbol: '€', annotations: subs, annotationsWithoutDeposit: subs }, productLine: c.productLine });
      }
      const q = (new URL(url).searchParams.get('q') ?? '').toLowerCase();
      const known = state.measured[q.split(' ')[0]]; if (known) return json(200, { results: known });
      return json(200, { results: state.catalog.filter((c) => String(c.title).toLowerCase().includes(q.split(' ')[0])) });
    }
    const m = /\/v5\/lists\/([^/?]+)$/.exec(url);
    if (method === 'PATCH' && url.startsWith(SHOPPING_BASE) && m) {
      const list = state.lists.find((l) => l.id === decodeURIComponent(m[1]));
      if (!list) return json(404, { error: 'not found' });
      if (!headers['store-id']) return json(400, { error: 'Store-Id required' });
      const b = (body ?? {}) as { items?: LidlItem[]; list?: { itemIds?: string[]; deletedItems?: { itemId: string }[] } };
      const sent = Array.isArray(b.items) ? b.items : [];
      if (!state.dropWrites) {
        for (const it of sent) {
          const i = list.items.findIndex((x) => x.id === it.id);
          if (i >= 0) list.items[i] = { ...it }; else list.items.push({ ...it });
        }
        for (const d of b.list?.deletedItems ?? []) list.items = list.items.filter((x) => x.id !== d.itemId);
        const order = b.list?.itemIds ?? [];
        if (order.length) {
          const pos = new Map(order.map((id, i) => [id, i]));
          list.items.sort((x, y) => (pos.get(x.id) ?? order.length) - (pos.get(y.id) ?? order.length));
        }
      }
      const answer = state.dropWrites ? [...list.items, ...sent.filter((s) => !list.items.some((x) => x.id === s.id))] : list.items;
      return json(200, { items: answer, list: { id: list.id, title: list.title, itemIds: answer.map((x) => x.id) } });
    }
    return json(404, {});
  }) as typeof fetch;
  return { fetch: f, state };
}
