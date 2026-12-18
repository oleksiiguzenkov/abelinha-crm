// Group B by voice: products, cake prices, recipes. Product writes go through the product form's own check (productInput).
import { createProduct, updateProduct, saveCake, saveRecipe, getRecipeRow, setCakeArchived, DomainError, getProduct, deleteProduct, getCake } from '../../domain/catalog.ts';
import { deleteProductWithPhoto } from '../../domain/productPhotos.ts';
import { storeFor } from '../../domain/stores.ts';
import { productInput } from '../../web/routes/catalog.ts';
import { eur } from '../../lib/money.ts';
import { findProducts, skeleton } from '../match.ts';
import { sayMoney } from '../words.ts';
import { type Handler, dryRun, ask, tell, isStep, cents, card, pickProduct, pickCake, inUnit, UNIT_WORD, staleUnless } from '../flow.ts';

const commaNum = (n: number) => String(n).replace('.', ',');
const priceLink = (id: number) => ({ href: `/prices/${id}`, label: 'Відкрити продукт' });

export const productAdd: Handler = (a, d) => {
  const name = d.slots.product?.trim();
  if (!name) return ask('product', 'Який продукт додати?');
  const same = findProducts(a.db, name).find((p) => skeleton(p.name) === skeleton(name));
  if (same) return tell(`«${same.name}» уже є в цінах.`, priceLink(same.id));
  if (d.slots.qty === null) return ask('qty', 'Скільки в упаковці? Наприклад, 250 грамів.');
  const u = d.slots.unit ?? 'g';
  const unit = u === 'kg' || u === 'g' ? 'g' : u === 'l' || u === 'ml' ? 'ml' : 'pcs';
  const pack = inUnit(d.slots.qty, u, unit);
  if (!d.slots.store) return ask('store', 'У якому магазині?');
  const price = cents(d.slots.amountEur);
  let x: ReturnType<typeof productInput>;
  try { x = productInput({ name, unit, pack: pack === null ? '' : commaNum(pack), price: price === null ? '' : commaNum(price / 100), store: d.slots.store }, { create: true, defaultStore: 'Lidl' }); }
  catch (e) { if (e instanceof DomainError) return tell(`${e.message}.`); throw e; }
  const store = storeFor(a.db, x.store);
  return {
    t: 'card', card: card('Новий продукт', [x.name, `Упаковка: ${x.pack} ${UNIT_WORD[unit]}`, `Магазин: ${store}`, x.price !== null ? `Ціна: ${eur(x.price)}` : 'Ціна: не вказана']),
    say: `Додати продукт ${x.name}, упаковка ${x.pack} ${UNIT_WORD[unit]}, ${store}${x.price !== null ? `, ${sayMoney(x.price)}` : ''}?`,
    run: (b) => { const id = createProduct(b.db, { name: x.name, base_unit: unit, pack_qty: x.pack, store: x.store, price_cents: x.price, price_date: x.price !== null ? b.today : null }, b.now); return { say: 'Продукт додано.', link: priceLink(id) }; },
  };
};

export const productPrice: Handler = (a, d) => {
  const p = pickProduct(a, d, 'Ціну якого продукту змінити?');
  if (isStep(p)) return p;
  const price = cents(d.slots.amountEur);
  if (price === null) return ask('amount', `Яка нова ціна ${p.name}?`);
  let x: ReturnType<typeof productInput>;
  try { x = productInput({ name: p.name, pack: commaNum(p.pack_qty), price: commaNum(price / 100), store: d.slots.store ?? p.store }, { defaultStore: p.store || 'Інше', current: p }); }
  catch (e) { if (e instanceof DomainError) return tell(`${e.message}.`); throw e; }
  const store = storeFor(a.db, x.store);
  return {
    t: 'card', card: card('Нова ціна', [`${p.name} · ${store}`, `Було: ${p.price_cents !== null ? eur(p.price_cents) : 'без ціни'}`, `Стане: ${eur(x.price!)}`]),
    say: `Змінити ціну ${p.name} в ${store} на ${sayMoney(x.price!)}?`,
    run: (b) => {
      // what the card said «Було» must still be stored: a hand change since then → a fresh card, nothing written (review 1 F2)
      const now = getProduct(b.db, p.id);
      if (!now) throw new DomainError('product_gone', 'Цього продукту вже немає', 409);
      staleUnless(now.price_cents === p.price_cents && now.store === p.store && now.pack_qty === p.pack_qty);
      updateProduct(b.db, p.id, { price_cents: x.price, store: x.store }, b.today, b.now); return { say: 'Ціну змінено.', link: priceLink(p.id) }; },
  };
};

export const productDelete: Handler = (a, d) => {
  const p = pickProduct(a, d, 'Який продукт видалити?');
  if (isStep(p)) return p;
  const why = dryRun(a, () => deleteProduct(a.db, p.id));
  if (why) return tell(`${why}.`, priceLink(p.id));
  return {
    t: 'card', card: card('Видалити продукт', [`${p.name} · ${p.store}`, 'Продукт зникне з цін.'], { confirm: 'Так, видалити', danger: true }),
    say: `Видалити продукт ${p.name}? Його не можна буде повернути.`,
    run: (b) => { if (!getProduct(b.db, p.id)) return { say: 'Цього продукту вже немає.' }; deleteProductWithPhoto({ db: b.db, mediaDir: b.mediaDir }, p.id); return { say: 'Продукт видалено.', link: { href: '/prices', label: 'Ціни' } }; },
  };
};

export const cakePrice: Handler = (a, d) => {
  const c = pickCake(a, d, 'Ціну якого торта змінити?', { archivedOk: true });
  if (isStep(c)) return c;
  const price = cents(d.slots.amountEur);
  if (price === null) return ask('amount', `Яка нова ціна ${c.name}?`);
  if (!(price > 0 && price <= 1_000_000)) return tell('Ціна — більше нуля і до 10 000 євро.');
  const per = c.unit === 'kg' ? 'за кг' : 'за штуку';
  return {
    t: 'card', card: card('Ціна торта', [c.name, `Було: ${eur(c.price_cents)} ${per}`, `Стане: ${eur(price)} ${per}`, 'Уже створені замовлення зберігають свою ціну.']),
    say: `Змінити ціну ${c.name} на ${sayMoney(price)} ${per}?`,
    run: (b) => {
      // only the price changes, on the row as it is now (review 1 F1); a price changed by hand since the card → a fresh card
      const now = getCake(b.db, c.id);
      if (!now) throw new DomainError('cake_gone', 'Цього торта вже немає', 409);
      staleUnless(now.price_cents === c.price_cents && now.unit === c.unit);
      saveCake(b.db, { id: now.id, name: now.name, name_pt: now.name_pt, unit: now.unit, price_cents: price, photo_url: now.photo_url, description: now.description }, b.now); return { say: 'Ціну торта змінено.', link: { href: `/recipes/${c.id}`, label: 'Відкрити рецепт' } }; },
  };
};

interface ItemRow { product_id: number | null; raw_name: string; qty: number }
export const recipeAmount: Handler = (a, d) => {
  const c = pickCake(a, d, 'У якому рецепті?', { archivedOk: true });
  if (isStep(c)) return c;
  const p = pickProduct(a, d, 'Який продукт?');
  if (isStep(p)) return p;
  const row = getRecipeRow(a.db, c.id);
  const items = a.db.prepare('SELECT product_id, raw_name, qty FROM recipe_items WHERE cake_id = ? ORDER BY position, id').all(c.id) as ItemRow[];
  const at = items.findIndex((x) => x.product_id === p.id);
  if (!row || at < 0) return tell(`У рецепті ${c.name} немає ${p.name}.`, { href: `/recipes/${c.id}`, label: 'Відкрити рецепт' });
  if (d.slots.qty === null) return ask('qty', `Скільки ${p.name} на ${c.unit === 'kg' ? '1 кг' : 'штуку'}?`);
  const q = inUnit(d.slots.qty, d.slots.unit, p.base_unit);
  if (q === null) return tell(`«${p.name}» рахується в ${UNIT_WORD[p.base_unit]} — скажіть кількість у цих одиницях.`);
  if (!(q > 0 && q <= 100_000)) return tell('Кількість — більше нуля і до 100 000.');
  return {
    t: 'card', card: card('Рецепт', [c.name, `${p.name}: було ${items[at].qty} ${UNIT_WORD[p.base_unit]}, стане ${q} ${UNIT_WORD[p.base_unit]}`]),
    say: `У рецепті ${c.name} змінити ${p.name} на ${q} ${UNIT_WORD[p.base_unit]}?`,
    run: (b) => {
      // only this one item changes, in the recipe as it is now (review 1 F2); its amount changed by hand since the card → a fresh card
      const cur = getRecipeRow(b.db, c.id);
      if (!cur) throw new DomainError('recipe_gone', 'Цього рецепта вже немає', 409);
      const now = b.db.prepare('SELECT product_id, raw_name, qty FROM recipe_items WHERE cake_id = ? ORDER BY position, id').all(c.id) as ItemRow[];
      const i = now.findIndex((x) => x.product_id === p.id);
      staleUnless(i >= 0 && now[i].qty === items[at].qty);
      const next = now.map((x, k) => ({ productId: x.product_id, rawName: x.raw_name, qty: k === i ? q : x.qty }));
      saveRecipe(b.db, c.id, { summary: cur.summary, steps: JSON.parse(cur.steps) as string[], items: next }, { manual: true }, b.now);
      return { say: 'Рецепт змінено.', link: { href: `/recipes/${c.id}`, label: 'Відкрити рецепт' } };
    },
  };
};

export const recipeArchive: Handler = (a, d) => {
  const c = pickCake(a, d, 'Який рецепт в архів?', { archivedOk: true });
  if (isStep(c)) return c;
  if (c.archived) return tell(`${c.name} уже в архіві.`, { href: `/recipes/${c.id}`, label: 'Відкрити рецепт' });
  return {
    t: 'card', card: card('В архів', [c.name, 'Торт зникне з вибору в нових замовленнях. Створені замовлення не зміняться.']),
    say: `Перенести ${c.name} в архів?`,
    run: (b) => { setCakeArchived(b.db, c.id, true); return { say: 'Рецепт в архіві.', link: { href: `/recipes/${c.id}`, label: 'Відкрити рецепт' } }; },
  };
};
