// AI client contract and schemas; the real client is OpenAI (src/ai/openai.ts), the deterministic fake below is for tests.
import { z } from 'zod';
import type { DB } from '../db/index.ts';
import { recordUsage, type Task } from './budget.ts';

export const Agreement = z.object({
  kind: z.enum(['none', 'new_order', 'change', 'paid', 'slices']),
  slices: z.number().int().nullable(),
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
});
export type AgreementT = z.infer<typeof Agreement>;
export const AnnounceOut = z.object({ uk: z.string(), pt: z.string(), en: z.string() });
export type AnnounceT = z.infer<typeof AnnounceOut>;
/** Slices are priced by weight only (request 3): the announcement gets €/kg and the slice weight, never a slice price. */
export interface AnnounceInput { cakeName: string; sliceG: number; pricePerKgEur: number; dueDate: string; window: string; freeSlices: number }
/** "200 г — 7,00 €": the price of one slice weight at €/kg, computed by weight. */
export function sliceWeightPrice(sliceG: number, pricePerKgEur: number): string {
  return (Math.round(sliceG * pricePerKgEur * 100 / 1000) / 100).toFixed(2).replace('.', ',');
}

export const ReplyOut = z.object({ text: z.string(), translationUk: z.string(), lang: z.string() });
export type ReplyT = z.infer<typeof ReplyOut>;
export const TranslateOut = z.object({ text: z.string(), backUk: z.string() });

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
export interface AgreementInput { lines: ChatLine[]; catalog: { id: number; name: string; name_pt: string }[]; linkedOrder: string | null; negatives: string[]; today: string; history: boolean; sliceSales?: string[] }
export interface ReplyInput { lines: ChatLine[]; lang: string; tone: 'normal' | 'warmer' | 'shorter'; variant: number; clientName: string; orderSummary: string | null; intent?: string }

export interface AiClient {
  agreement(i: AgreementInput, task?: Task): Promise<AgreementT>;
  reply(i: ReplyInput): Promise<ReplyT>;
  translate(textUk: string, lang: string): Promise<{ text: string; backUk: string }>;
  receipt(file: Buffer, mime: string, products: { id: number; name: string }[]): Promise<ReceiptT>;
  recipes(title: string, text: string, catalog: { id: number; name: string; name_pt: string }[]): Promise<RecipesT>;
  transcribe(audio: Buffer, mime: string, lang?: string): Promise<{ text: string; seconds: number }>;
  announce(i: AnnounceInput): Promise<AnnounceT>;
}


// ---------- deterministic fake (tests, local demo). Never used in production (config forbids fakes there).
const NONE: AgreementT = { kind: 'none', slices: null, cakeName: '', cakeId: null, weightKg: null, qty: null, packagingLabel: '', packagingEur: null, decorLabel: '', decorEur: null, dueDate: null, dueTime: null, recipient: '', quote: '', quoteUk: '', separateFromLinked: false, ownerAgreed: false, clientLang: 'pt' };

export class FakeAi implements AiClient {
  calls: { task: string; input: unknown }[] = [];
  constructor(private db: DB | null = null, private now: () => number = Date.now) {}
  private use(task: Task, input: unknown, oneOff = false) {
    this.calls.push({ task, input });
    if (this.db) recordUsage(this.db, { task, model: 'gpt-6-luna', inputTokens: 1000, outputTokens: 200, oneOff }, this.now());
  }
  async agreement(i: AgreementInput, task: Task = 'proposal'): Promise<AgreementT> {
    this.use(task, i, task === 'history');
    const all = i.lines.map((l) => l.text).join('\n');
    const lastOut = [...i.lines].reverse().find((l) => l.dir === 'out')?.text ?? '';
    const agreed = /\b(ok|combinado|sure|perfeito|домовились|так|claro)\b/i.test(lastOut);
    if (/paguei|paid|оплатила/i.test(all) && !/kg|кг/i.test(i.lines[i.lines.length - 1]?.text ?? '')) return { ...NONE, kind: 'paid', quote: i.lines.at(-1)?.text ?? '' };
    const cake = i.catalog.find((c) => all.toLowerCase().includes(c.name.toLowerCase()) || (c.name_pt && all.toLowerCase().includes(c.name_pt.toLowerCase().split(' ')[0])));
    const w = /(\d+(?:[.,]\d+)?)\s?kg/i.exec([...i.lines].reverse().map((l) => l.text).join('\n'));
    const d = /(\d{4}-\d{2}-\d{2})/.exec([...i.lines].reverse().map((l) => l.text).join('\n'));
    const t = /\b(\d{1,2}:\d{2})\b/.exec(all);
    const decor = /decor(?:ação)?\s+(\d+)/i.exec(all);
    const box = /caixa|box|коробк/i.test(all);
    const clientLast = [...i.lines].reverse().find((l) => l.dir === 'in')?.text ?? '';
    if (i.negatives.some((n) => n && all.includes(n))) return NONE;
    const sl = /(\d+)\s*(шматоч\w*|fatias?|slices?|pedaços?)/iu.exec(clientLast);
    if (sl && i.sliceSales?.length) return { ...NONE, kind: 'slices', slices: Number(sl[1]), cakeName: cake?.name ?? '', cakeId: cake?.id ?? null, quote: clientLast, quoteUk: `[uk] ${clientLast}`, ownerAgreed: false };
    if (!agreed || !cake) return NONE;
    const isChange = i.linkedOrder !== null && /mudar|change|instead|змін|em vez/i.test(clientLast);
    return {
      kind: isChange ? 'change' : 'new_order', slices: null, cakeName: cake.name, cakeId: cake.id, weightKg: w ? Number(w[1].replace(',', '.')) : null, qty: null,
      packagingLabel: box ? 'Коробка' : '', packagingEur: box ? 4 : null, decorLabel: decor ? 'декор' : '', decorEur: decor ? Number(decor[1]) : null,
      dueDate: d ? d[1] : null, dueTime: t ? t[1].padStart(5, '0') : null, recipient: '', quote: clientLast, quoteUk: `[uk] ${clientLast}`,
      separateFromLinked: /outro|another|ще один|mais um/i.test(clientLast), ownerAgreed: true, clientLang: /[ãçõé]|obrigad|bolo/i.test(all) ? 'pt' : 'en',
    };
  }
  async reply(i: ReplyInput): Promise<ReplyT> {
    this.use('reply', i);
    const base = i.lang === 'pt' ? 'Olá! Obrigada pela mensagem' : i.lang === 'uk' ? 'Вітаю! Дякую за повідомлення' : 'Hello! Thank you for your message';
    const text = `${base}${i.tone === 'warmer' ? ', com carinho' : ''}${i.tone === 'shorter' ? '.' : ', vou confirmar tudo hoje.'} (v${i.variant})`;
    return { text, translationUk: `Вітаю! Дякую за повідомлення${i.tone === 'shorter' ? '.' : ', підтверджу все сьогодні.'} (v${i.variant})`, lang: i.lang };
  }
  async translate(textUk: string, lang: string) { this.use('translate', textUk); return { text: `[${lang}] ${textUk}`, backUk: textUk }; }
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
  async announce(i: AnnounceInput) {
    this.use('reply', i);
    const p = sliceWeightPrice(i.sliceG, i.pricePerKgEur);
    const kgp = i.pricePerKgEur.toFixed(2).replace('.', ',');
    return { uk: `${i.cakeName} шматочками! ${kgp} €/кг: ${i.sliceG} г — ${p} €. Видача ${i.dueDate} ${i.window}. Пишіть, скільки шматочків відкласти.`,
      pt: `${i.cakeName} à fatia! ${kgp} €/kg: ${i.sliceG} g — ${p} €. Levantamento ${i.dueDate} ${i.window}. Diga quantas fatias quer reservar.`,
      en: `${i.cakeName} by the slice! ${kgp} €/kg: ${i.sliceG} g — ${p} €. Pick-up ${i.dueDate} ${i.window}. Tell us how many slices to save.` };
  }
  async transcribe(_a: Buffer, _m: string, lang?: string) { this.use('stt', lang); return { text: lang === 'uk' ? 'Дякую, торт буде готовий у суботу' : 'Queria um bolo de 2 kg', seconds: 5 }; }
}
