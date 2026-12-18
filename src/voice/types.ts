// What the voice model may return: slots only, from a fixed list (spec 2026-12-18, plan C2). Every word Абелінья says is built by the server.
import { z } from 'zod';

export const ACTIONS = [
  // Group A: orders, proposals, merged cakes
  'order_create', 'order_prepay', 'order_step', 'order_close', 'order_cancel', 'order_delete', 'order_edit', 'order_extra',
  'proposal_confirm', 'proposal_reject', 'proposal_snooze', 'proposal_paid', 'bake_merge', 'bake_unmerge', 'bake_close',
  // Group B: shopping, products, recipes, clients, chats
  'shop_bought', 'shop_home', 'free_add', 'free_remove', 'lidl_send', 'product_add', 'product_price', 'product_delete',
  'cake_price', 'recipe_amount', 'recipe_archive', 'client_edit', 'client_merge', 'chat_reply', 'chat_hide', 'chat_link',
  // questions (read only)
  'q_due', 'q_owes', 'q_buy', 'q_month', 'q_order', 'q_paid',
] as const;
export type ActionName = typeof ACTIONS[number];

export const MANUAL_PAGES = ['login', 'password', 'devices', 'connections', 'settings', 'photos', 'erase', 'other'] as const;

const n = <T extends z.ZodType>(t: T) => t.nullable();
export const IntentSchema = z.object({
  kind: z.enum(['action', 'question', 'free', 'cant', 'answer', 'choose', 'cancel', 'confirm', 'manual_only', 'outside', 'unclear']),
  action: n(z.enum(ACTIONS)),
  client: n(z.string().max(120)),
  client2: n(z.string().max(120)),
  cake: n(z.string().max(120)),
  product: n(z.string().max(120)),
  /** the words she used for the cake or product, as heard */
  said: n(z.string().max(120)),
  /** the catalogue cake / product she means, picked by the model from the ids it was given (per-call enum, like agreementSchema) */
  cakeId: n(z.number().int()),
  productId: n(z.number().int()),
  orderNo: n(z.number().int()),
  amountEur: n(z.number()),
  weightKg: n(z.number()),
  qty: n(z.number()),
  unit: n(z.enum(['g', 'kg', 'ml', 'l', 'pcs'])),
  weekday: n(z.number().int().min(1).max(7)),
  date: n(z.string().max(10)),
  relDays: n(z.number().int()),
  hour: n(z.number().int()),
  minute: n(z.number().int()),
  partOfDay: n(z.enum(['morning', 'day', 'evening', 'night'])),
  text: n(z.string().max(2000)),
  amountText: n(z.string().max(60)),
  method: n(z.enum(['mbway', 'cash', 'card', 'transfer'])),
  refund: n(z.enum(['none', 'all', 'part'])),
  field: n(z.enum(['date', 'time', 'weight', 'qty', 'filling', 'client', 'price', 'notes', 'name'])),
  choice: n(z.number().int()),
  store: n(z.string().max(40)),
  month: n(z.string().max(7)),
  page: n(z.enum(MANUAL_PAGES)),
  period: n(z.enum(['day', 'week', 'month', 'all'])),
});
export type Intent = z.infer<typeof IntentSchema>;
export type Slots = Omit<Intent, 'kind' | 'action'>;

export const EMPTY: Intent = {
  kind: 'unclear', action: null, client: null, client2: null, cake: null, product: null, said: null, cakeId: null, productId: null, orderNo: null, amountEur: null, weightKg: null, qty: null, unit: null,
  weekday: null, date: null, relDays: null, hour: null, minute: null, partOfDay: null, text: null, amountText: null, method: null, refund: null, field: null,
  choice: null, store: null, month: null, page: null, period: null,
};
export function intent(p: Partial<Intent>): Intent { return { ...EMPTY, ...p }; }

/** What the brain knows: today and what Абелінья just asked. Never a client message (plan A28). */
export interface BrainContext { today: string; weekday: string; action: ActionName | null; asked: string | null; catalogue?: VoiceCatalogue }
/** the shop's own names (spec 2026-12-18 17:10): cakes not archived (≤ 80, with PT names) and products (≤ 150) */
export interface VoiceCatalogue { cakes: { id: number; name: string; pt: string }[]; products: { id: number; name: string }[] }
/** The intent schema for one call: cakeId and productId can only be ids of the catalogue sent with it (or null). */
export function intentSchemaFor(c: VoiceCatalogue) {
  const cakeIds = c.cakes.map((x) => x.id); const productIds = c.products.map((x) => x.id);
  return IntentSchema.extend({
    cakeId: cakeIds.length ? z.literal(cakeIds).nullable() : z.null(),
    productId: productIds.length ? z.literal(productIds).nullable() : z.null(),
  });
}

export interface Choice { id: number; label: string; sub: string }
export interface Card { title: string; lines: string[]; confirm: string; danger: boolean }
export interface Done { say: string; link?: { href: string; label: string } }
/** A read-only card under her answer: details that are shown, not spoken (plan C3). */
export interface Info { title: string; lines: string[] }
