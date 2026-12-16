// AI client contract and schemas; the real client is OpenAI (src/ai/openai.ts), the deterministic fake below is for tests.
import { z } from 'zod';
import type { DB } from '../db/index.ts';
import { recordUsage, type Task } from './budget.ts';
import { detectLang, isUkOrRuText } from '../lib/lang.ts';

export const Agreement = z.object({
  kind: z.enum(['none', 'new_order', 'change', 'paid']),
  cakeName: z.string(),
  cakeId: z.number().int().nullable(),
  weightKg: z.number().nullable(),
  qty: z.number().int().nullable(),
  packagingLabel: z.string(),
  packagingEur: z.number().nullable(),
  decorLabel: z.string(),
  decorEur: z.number().nullable(),
  dueDate: z.string().nullable(),
  dueTime: z.string().nullable(),
  recipient: z.string(),
  quote: z.string(),
  quoteUk: z.string(),
  separateFromLinked: z.boolean(),
  ownerAgreed: z.boolean(),
  clientLang: z.string(),
  /** which of the listed open orders a change or payment refers to (null when unsure) */
  orderId: z.number().int().nullable().optional(),
  // optional: cards stored before 2026-12-16 do not have them
  /** what makes this cake different from the listed one, in Ukrainian («з вишнею») */
  wishes: z.string().optional(),
  /** the price the owner named in the chat for this cake, per kg (per piece for a cake sold by the piece) */
  agreedPriceEur: z.number().nullable().optional(),
  /** 1, or 2, 3… for a second, third identical cake */
  copy: z.number().int().nullable().optional(),
});
/** One order = one cake (spec 2026-12-16-several-cakes). */
export type AgreementT = z.infer<typeof Agreement>;
/** The model's answer: every order of the chat, one cake in each. */
export const Agreements = z.object({ orders: z.array(Agreement) });
export const ReplyOut = z.object({ text: z.string(), translationUk: z.string(), lang: z.string() });
export type ReplyT = z.infer<typeof ReplyOut>;
export const TranslateOut = z.object({ text: z.string(), backUk: z.string(), lang: z.string().optional() });
/** An incoming client message: its language and, unless it is Ukrainian or Russian, an exact Ukrainian translation. */
export const TranslateInOut = z.object({ lang: z.string(), ukOrRu: z.boolean(), uk: z.string() });
export type TranslateInT = z.infer<typeof TranslateInOut>;
/** A grocery name typed in Ukrainian or Russian → the Portuguese shelf term for a supermarket search. */
export const GroceryPtOut = z.object({ pt: z.string() });
/** A product found on the web (owner 2026-12-14: «надиктовал параметры — получил заполненную форму»): found = false when nothing sure. */
export const WebProductOut = z.object({
  found: z.boolean(), nameUk: z.string(), namePt: z.string(), unit: z.enum(['g', 'ml', 'pcs']), packQty: z.number().nullable(),
  priceEur: z.number().nullable(), store: z.string(), productUrl: z.string(), imageUrl: z.string(), photoPages: z.array(z.string()), note: z.string(),
});
export type WebProductT = z.infer<typeof WebProductOut>;
/** What a shop snapshot shows (owner 2026-12-16). Prices come apart by what they mean, so the server, not the model, decides
 *  which one may go into the form (src/domain/photoProduct.ts). null / "" = not readable. */
export const ProductPhotoOut = z.object({
  kind: z.enum(['product', 'price_tag', 'receipt', 'other']), several: z.boolean(),
  nameUk: z.string(), namePt: z.string(), unit: z.enum(['g', 'ml', 'pcs']).nullable(), packQty: z.number().nullable(), soldLoose: z.boolean(),
  packPriceEur: z.number().nullable(), unitPriceEur: z.number().nullable(),
  conditionalPriceEur: z.number().nullable(), condition: z.enum(['none', 'card', 'quantity']),
  store: z.string(), productId: z.number().int().nullable(),
});
export type ProductPhotoT = z.infer<typeof ProductPhotoOut>;
/** The photographed product in Portuguese online shops (owner 2026-12-16: «найти товар в интернете и взять оттуда все его реквизиты»):
 *  one offer per pack size and shop. likely = the index of the size printed on the photographed pack, else null. */
export const WebOffersOut = z.object({
  found: z.boolean(), nameUk: z.string(), namePt: z.string(),
  offers: z.array(z.object({ title: z.string(), unit: z.enum(['g', 'ml', 'pcs']), packQty: z.number().nullable(), priceEur: z.number().nullable(), store: z.string(), productUrl: z.string() })),
  likely: z.number().int().nullable(), photoPages: z.array(z.string()),
});
export type WebOffersT = z.infer<typeof WebOffersOut>;
export interface WebOffersInput {
  /** one line: what the first look read on the photo */
  read: string;
  turn?: 0 | 90 | 180 | 270;
  signal?: AbortSignal;
}
export interface ProductPhotoInput {
  /** the pack (first shot) or its price tag (second shot) */
  look: 'pack' | 'tag';
  products: { id: number; name: string; pt: string }[];
  /** second shot: the product whose tag is wanted */
  want?: string;
  /** how far the stored picture must be turned clockwise to be upright */
  turn?: 0 | 90 | 180 | 270;
  signal?: AbortSignal;
}

export const ReceiptOut = z.object({
  store: z.string(),
  online: z.boolean(),
  date: z.string().nullable(),
  totalEur: z.number().nullable(),
  lines: z.array(z.object({
    raw: z.string(), name: z.string(), priceEur: z.number(), packQty: z.number().nullable(), baseUnit: z.enum(['g', 'ml', 'pcs']).nullable(),
    isIngredient: z.boolean(), isFee: z.boolean(), productId: z.number().int().nullable(),
  })),
});
export type ReceiptT = z.infer<typeof ReceiptOut>;

export const RecipesOut = z.object({
  recipes: z.array(z.object({
    cakeName: z.string(), cakeId: z.number().int().nullable(), summary: z.string(),
    bakeMinPerKg: z.number().nullable(), assemblyMinPerKg: z.number().nullable(), steps: z.array(z.string()),
    ingredients: z.array(z.object({ name: z.string(), qtyPerKg: z.number(), unit: z.enum(['g', 'ml', 'pcs']) })),
  })),
});
export type RecipesT = z.infer<typeof RecipesOut>;

export interface ChatLine { dir: 'in' | 'out'; text: string; at: string }
export interface AgreementInput { lines: ChatLine[]; catalog: { id: number; name: string; name_pt: string; unit: 'kg' | 'piece'; priceEur: number }[]; linkedOrder: string | null; /** found earlier, not confirmed yet, their messages are no longer in `lines` */ waiting?: string[]; negatives: string[]; today: string; history: boolean }
/** lang: an ISO 639-1 code, or 'auto' = the language of the client's messages after our last outgoing one. */
export interface ReplyInput {
  lines: ChatLine[]; lang: string; tone: 'normal' | 'warmer' | 'shorter'; variant: number; clientName: string; orderSummary: string | null; intent?: string;
  /** what the bakery knows, so the draft answers instead of «I'll check» (owner 2026-12-14: «в чем ценность такого ответа?») */
  shop?: { today: string; menu: string[]; booked: string[]; prepayPct: number; packaging: string[] };
}

export interface AiClient {
  agreement(i: AgreementInput, task?: Task): Promise<AgreementT[]>;
  reply(i: ReplyInput): Promise<ReplyT>;
  /** The owner's text (typed or dictated, any language) into `lang`, or 'auto' = the language of `clientLines`. */
  translate(text: string, lang: string, clientLines?: ChatLine[]): Promise<{ text: string; backUk: string; lang: string }>;
  translateIn(text: string): Promise<TranslateInT>;
  /** «дріжджі» → «fermento»: the 1–3 word Portuguese (Portugal) supermarket term, lowercase, no brand or size. */
  groceryPt(text: string): Promise<{ pt: string }>;
  receipt(file: Buffer, mime: string, products: { id: number; name: string }[]): Promise<ReceiptT>;
  recipes(title: string, text: string, catalog: { id: number; name: string; name_pt: string }[]): Promise<RecipesT>;
  transcribe(audio: Buffer, mime: string, lang?: string): Promise<{ text: string; seconds: number }>;
  /** The owner's description (typed or dictated) → one product from a Portuguese online shop, with the web search tool. */
  webProduct(query: string): Promise<WebProductT>;
  /** One shop snapshot (a pack, a shelf, a price tag) → what is readable on it. */
  productPhoto(image: Buffer, mime: string, i: ProductPhotoInput): Promise<ProductPhotoT>;
  /** The same snapshot → that product's sizes and prices in Portuguese online shops, with the web search tool. */
  webOffers(image: Buffer, mime: string, i: WebOffersInput): Promise<WebOffersT>;
}


/** The client's messages after our last outgoing one (or all of hers when we never wrote). */
export function latestClientLines(lines: ChatLine[]): ChatLine[] {
  const lastOut = lines.map((l) => l.dir).lastIndexOf('out');
  const after = lines.slice(lastOut + 1).filter((l) => l.dir === 'in' && l.text.trim());
  return after.length ? after : lines.filter((l) => l.dir === 'in' && l.text.trim()).slice(-3);
}
function fakeClientLang(lines: ChatLine[]): string {
  const t = latestClientLines(lines).map((l) => l.text).join(' ');
  return t ? detectLang(t) : 'pt';
}

// ---------- deterministic fake (tests, local demo). Never used in production (config forbids fakes there).
const NONE: AgreementT = { kind: 'none', cakeName: '', cakeId: null, weightKg: null, qty: null, packagingLabel: '', packagingEur: null, decorLabel: '', decorEur: null, dueDate: null, dueTime: null, recipient: '', quote: '', quoteUk: '', separateFromLinked: false, ownerAgreed: false, clientLang: 'pt' };

export class FakeAi implements AiClient {
  calls: { task: string; input: unknown }[] = [];
  constructor(private db: DB | null = null, private now: () => number = Date.now) {}
  private use(task: Task, input: unknown, oneOff = false) {
    this.calls.push({ task, input });
    if (this.db) recordUsage(this.db, { task, model: 'gpt-6-luna', inputTokens: 1000, outputTokens: 200, oneOff }, this.now());
  }
  /** the next answers, oldest first, each a list of orders; none left = one order read from the chat's words */
  agreements: Partial<AgreementT>[][] = [];
  async agreement(i: AgreementInput, task: Task = 'proposal'): Promise<AgreementT[]> {
    this.use(task, i, task === 'history');
    const next = this.agreements.shift();
    if (next) return next.map((a) => ({ ...NONE, kind: 'new_order', ownerAgreed: true, ...a }));
    return [this.oneAgreement(i)];
  }
  private oneAgreement(i: AgreementInput): AgreementT {
    const all = i.lines.map((l) => l.text).join('\n');
    const withCtx = `${all}\n${i.linkedOrder ?? ''}`;
    const lastOut = [...i.lines].reverse().find((l) => l.dir === 'out')?.text ?? '';
    const agreed = /\b(ok|combinado|sure|perfeito|домовились|так|claro)\b/i.test(lastOut);
    if (/paguei|paid|оплатила/i.test(all) && !/kg|кг/i.test(i.lines[i.lines.length - 1]?.text ?? '')) return { ...NONE, kind: 'paid', quote: i.lines.at(-1)?.text ?? '' };
    const cake = i.catalog.find((c) => withCtx.toLowerCase().includes(c.name.toLowerCase()) || (c.name_pt && withCtx.toLowerCase().includes(c.name_pt.toLowerCase().split(' ')[0])));
    const w = /(\d+(?:[.,]\d+)?)\s?kg/i.exec([...i.lines].reverse().map((l) => l.text).join('\n'));
    const d = /(\d{4}-\d{2}-\d{2})/.exec([...i.lines].reverse().map((l) => l.text).join('\n'));
    const t = /\b(\d{1,2}:\d{2})\b/.exec(all);
    const decor = /decor(?:ação)?\s+(\d+)/i.exec(all);
    const box = /caixa|box|коробк/i.test(all);
    const clientLast = [...i.lines].reverse().find((l) => l.dir === 'in')?.text ?? '';
    if (i.negatives.some((n) => n && all.includes(n))) return NONE;
    if (!agreed || !cake) return NONE;
    const isChange = i.linkedOrder !== null && /mudar|change|instead|змін|em vez/i.test(clientLast);
    return {
      kind: isChange ? 'change' : 'new_order', cakeName: cake.name, cakeId: cake.id, weightKg: w ? Number(w[1].replace(',', '.')) : null, qty: null,
      packagingLabel: box ? 'Коробка' : '', packagingEur: box ? 4 : null, decorLabel: decor ? 'декор' : '', decorEur: decor ? Number(decor[1]) : null,
      dueDate: d ? d[1] : null, dueTime: t ? t[1].padStart(5, '0') : null, recipient: '', quote: clientLast, quoteUk: `[uk] ${clientLast}`,
      separateFromLinked: /outro|another|ще один|mais um/i.test(clientLast), ownerAgreed: true, clientLang: /[ãçõé]|obrigad|bolo/i.test(all) ? 'pt' : 'en',
    };
  }
  async reply(i: ReplyInput): Promise<ReplyT> {
    this.use('reply', i);
    const lang = i.lang === 'auto' ? fakeClientLang(i.lines) : i.lang;
    const base = lang === 'pt' ? 'Olá! Obrigada pela mensagem' : lang === 'uk' ? 'Вітаю! Дякую за повідомлення' : lang === 'es' ? '¡Hola! Gracias por el mensaje' : 'Hello! Thank you for your message';
    const text = `${base}${i.tone === 'warmer' ? ', com carinho' : ''}${i.tone === 'shorter' ? '.' : ', vou confirmar tudo hoje.'} (v${i.variant})`;
    return { text, translationUk: `Вітаю! Дякую за повідомлення${i.tone === 'shorter' ? '.' : ', підтверджу все сьогодні.'} (v${i.variant})`, lang };
  }
  async translate(text: string, lang: string, clientLines: ChatLine[] = []) {
    this.use('translate', text);
    const to = lang === 'auto' ? fakeClientLang(clientLines) : lang;
    return { text: to === 'uk' ? text : `[${to}] ${text}`, backUk: text, lang: to };
  }
  async groceryPt(text: string): Promise<{ pt: string }> {
    this.use('translate', text);
    const t = text.trim().toLowerCase();
    const dict: Record<string, string> = { 'кориця': 'canela', 'корица': 'canela', 'дріжджі': 'fermento', 'дрожжи': 'fermento', 'масло': 'manteiga', 'цукор': 'açúcar', 'сахар': 'açúcar', 'борошно': 'farinha', 'мука': 'farinha', 'яйця': 'ovos', 'яйца': 'ovos', 'желатин': 'gelatina' };
    return { pt: dict[t] ?? t };
  }
  async webProduct(query: string): Promise<WebProductT> {
    this.use('websearch', query);
    if (!/callebaut|шоколад/i.test(query)) return { found: false, nameUk: '', namePt: '', unit: 'g', packQty: null, priceEur: null, store: '', productUrl: '', imageUrl: '', photoPages: [], note: 'Не знайдено' };
    return { found: true, nameUk: 'Білий шоколад Callebaut W2', namePt: 'Chocolate Branco Callebaut W2 2,5kg', unit: 'g', packQty: 2500, priceEur: 51.95, store: 'Partyval',
      productUrl: 'https://shop.example.pt/w2', imageUrl: 'https://shop.example.pt/w2.png', photoPages: ['https://brand.example.com/w2'], note: 'Партія 2,5 кг, у наявності' };
  }
  /** the next answers, oldest first ('fail' = an error, 'hang' = no answer until the time limit); none left = a pack of butter with its price */
  photos: (Partial<ProductPhotoT> | 'fail' | 'hang')[] = [];
  photoInputs: { image: Buffer; mime: string; i: ProductPhotoInput }[] = [];
  async productPhoto(image: Buffer, mime: string, i: ProductPhotoInput): Promise<ProductPhotoT> {
    this.use('photo', i.look); this.photoInputs.push({ image, mime, i });
    const next = this.photos.shift() ?? {};
    if (next === 'fail') throw new Error('fake_ai_failed');
    if (next === 'hang') return new Promise((_ok, no) => { i.signal?.addEventListener('abort', () => no(new Error('fake_ai_timeout'))); });
    return { kind: 'product', several: false, nameUk: 'Масло вершкове Mimosa', namePt: 'Mimosa Manteiga com Sal 250g', unit: 'g', packQty: 250, soldLoose: false,
      packPriceEur: 2.59, unitPriceEur: 10.36, conditionalPriceEur: null, condition: 'none', store: 'Continente', productId: null, ...next };
  }
  /** the next search answers, oldest first ('fail', 'hang' as above; delayMs = answers later); none left = nothing found */
  offers: ((Partial<WebOffersT> & { delayMs?: number }) | 'fail' | 'hang')[] = [];
  offerInputs: { image: Buffer; mime: string; i: WebOffersInput }[] = [];
  async webOffers(image: Buffer, mime: string, i: WebOffersInput): Promise<WebOffersT> {
    this.use('websearch', i.read); this.offerInputs.push({ image, mime, i });
    const next = this.offers.shift() ?? { found: false };
    if (next === 'fail') throw new Error('fake_ai_failed');
    if (next === 'hang') return new Promise((_ok, no) => { i.signal?.addEventListener('abort', () => no(new Error('fake_ai_timeout'))); });
    const { delayMs, ...a } = next;
    if (delayMs) await new Promise((ok) => setTimeout(ok, delayMs));
    return { found: true, nameUk: '', namePt: '', offers: [], likely: null, photoPages: [], ...a };
  }
  async translateIn(text: string): Promise<TranslateInT> {
    this.use('translate', text);
    if (isUkOrRuText(text)) return { lang: detectLang(text), ukOrRu: true, uk: '' };
    return { lang: detectLang(text), ukOrRu: false, uk: `[uk] ${text}` };
  }
  async receipt(_f: Buffer, _m: string, products: { id: number; name: string }[]): Promise<ReceiptT> {
    this.use('receipt', null);
    const eggs = products.find((p) => /Яйця/.test(p.name));
    const L = (raw: string, name: string, priceEur: number, packQty: number | null, baseUnit: 'g' | 'ml' | 'pcs' | null, isIngredient: boolean, productId: number | null = null, isFee = false) =>
      ({ raw, name, priceEur, packQty, baseUnit, isIngredient, isFee, productId });
    if (/online/i.test(_f.toString('latin1'))) {
      return { store: 'Auchan Online', online: true, date: '2026-12-09', totalEur: 8.38, lines: [
        L('NATAS P/ BATER AUCHAN 200ML', 'Вершки 35%', 1.19, 200, 'ml', true),
        L('MANTEIGA S/ SAL 250G', 'Масло 82%', 2.2, 250, 'g', true),
        L('TAXA DE ENTREGA', 'Доставка', 3.99, null, null, false, null, true),
        L('TAXA DE SERVICO', 'Сервісний збір', 1.0, null, null, false, null, true),
      ] };
    }
    return {
      store: 'Continente', online: false, date: '2026-12-08', totalEur: 9.4,
      lines: [
        L('NATAS 35% UHT 200ML', 'Вершки 35%', 1.25, 200, 'ml', true),
        L('OVOS M CL.A 12UN', 'Яйця', 3.19, 12, 'pcs', true, eggs?.id ?? null),
        L('MASCARPONE 250G', 'Маскарпоне', 1.99, 250, 'g', true),
        L('DETERG. LOICA 1L', 'Засіб для посуду', 2.15, 1000, 'ml', false),
        L('PAO DE FORMA', 'Хліб', 1.29, null, null, false),
      ],
    };
  }
  async recipes(title: string, text: string, catalog: { id: number; name: string; name_pt: string }[]): Promise<RecipesT> {
    this.use('import', title, true);
    const cake = catalog.find((c) => title.toLowerCase().includes(c.name.toLowerCase()));
    const ings: RecipesT['recipes'][0]['ingredients'] = [];
    for (const m of text.matchAll(/([\p{L} %0-9]+?)\s+(\d+)\s?(г|g|мл|ml|шт)(?!\p{L})/gu)) {
      ings.push({ name: m[1].trim(), qtyPerKg: Number(m[2]), unit: /мл|ml/.test(m[3]) ? 'ml' : /шт/.test(m[3]) ? 'pcs' : 'g' });
    }
    if (!ings.length) return { recipes: [] };
    return { recipes: [{ cakeName: cake?.name ?? title, cakeId: cake?.id ?? null, summary: title, bakeMinPerKg: 45, assemblyMinPerKg: 30, steps: ['Крок 1'], ingredients: ings }] };
  }
  /** a client voice note (ogg) is Portuguese; the owner's dictation (webm/mp4, no language: auto-detect) is Ukrainian */
  async transcribe(_a: Buffer, m: string, lang?: string) { this.use('stt', lang); return { text: lang !== 'uk' && /ogg/.test(m) ? 'Queria um bolo de 2 kg' : 'Дякую, торт буде готовий у суботу', seconds: 5 }; }
}
