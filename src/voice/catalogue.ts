// The shop's own items for Абелінья's model (spec 2026-12-18 17:10, «червоний бархат» → «Червоний оксамит»; owner: «tools с
// ограниченным списком значений»): cakes that are not archived (at most 80, with PT names) and products (at most 150), as
// id → name. The model picks cakeId / productId from a per-call enum of these ids (src/voice/types.ts intentSchemaFor, like
// agreementSchema for chats); her words stay in cake / product for messages and the old string matcher, which runs only when
// no id came back. The id is checked again here against the database, and only kept when she really named something.
import type { DB } from '../db/index.ts';
import type { Intent, VoiceCatalogue } from './types.ts';

export const MAX_CAKES = 80;
export const MAX_PRODUCTS = 150;

export function voiceCatalogue(db: DB): VoiceCatalogue {
  const cakes = db.prepare('SELECT id, name, name_pt FROM cakes WHERE archived = 0 ORDER BY name COLLATE NOCASE, id LIMIT ?').all(MAX_CAKES) as { id: number; name: string; name_pt: string }[];
  const products = db.prepare('SELECT id, name FROM products ORDER BY name COLLATE NOCASE, id LIMIT ?').all(MAX_PRODUCTS) as { id: number; name: string }[];
  return { cakes: cakes.map((c) => ({ id: c.id, name: c.name, pt: c.name_pt ?? '' })), products: products.map((p) => ({ id: p.id, name: p.name })) };
}

const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е').replace(/[’'ʼ`]/g, '');
const wordsOf = (s: string) => norm(s).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3);
/** every word (3+ letters) of `phrase` has a word in `utterance` starting with the same first 4 letters (case endings differ) */
export function saidIn(phrase: string, utterance: string): boolean {
  const ws = wordsOf(phrase);
  if (!ws.length) return false;
  const us = wordsOf(utterance);
  return ws.every((w) => { const stem = w.slice(0, Math.min(4, w.length)); return us.some((u) => u.startsWith(stem)); });
}

/** Keeps cakeId / productId only when the id is a live catalogue item now and her own words for it are in the utterance. */
export function guardCatalogue(db: DB, i: Intent, utterance: string): Intent {
  const out = { ...i };
  const words = [out.said, out.cake, out.product].filter((x): x is string => !!x);
  const named = (x: string | null) => !!x && (saidIn(x, utterance) || (!!out.said && saidIn(out.said, utterance)));
  if (out.cakeId !== null) {
    const live = db.prepare('SELECT 1 FROM cakes WHERE id = ? AND archived = 0').get(out.cakeId);
    if (!live || !named(out.cake ?? out.said)) out.cakeId = null;
  }
  if (out.productId !== null) {
    const live = db.prepare('SELECT 1 FROM products WHERE id = ?').get(out.productId);
    if (!live || !named(out.product ?? out.said)) out.productId = null;
  }
  void words;
  return out;
}
