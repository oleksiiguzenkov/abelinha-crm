import { test, expect, type Page } from '@playwright/test';
import { incoming, isoIn } from './helpers.ts';

// owner 2026-12-16: «Если пользователь открыл карточку клиента из переписки с ним, то и возвращать его нужно туда, а не на список клиентов»
const db = async () => { const { default: Database } = await import('better-sqlite3'); return new Database('.tmp/e2e/abelinha.sqlite'); };
const path = (p: Page) => { const u = new URL(p.url()); return u.pathname; };
const back = async (p: Page, to: string | RegExp) => {
  await p.locator('.topbar a.back').click();
  await expect.poll(() => path(p)).toEqual(typeof to === 'string' ? to : expect.stringMatching(to));
};
/** a chat tied to a client who has an open order */
async function people(page: Page) {
  await incoming(page, { channel: 'telegram', chat: 'tg-back', title: 'Back Test', text: 'Olá' });
  const d = await db();
  try {
    const chat = (d.prepare("SELECT id FROM chats WHERE external_id = 'tg-back'").get() as { id: number }).id;
    const o = d.prepare("SELECT id, client_id, cake_id FROM orders WHERE client_id IS NOT NULL AND status NOT IN ('closed','cancelled') ORDER BY id LIMIT 1").get() as { id: number; client_id: number; cake_id: number };
    d.prepare('UPDATE chats SET client_id = ? WHERE id = ?').run(o.client_id, chat);
    return { chat, order: o.id, client: o.client_id, cake: o.cake_id };
  } finally { d.close(); }
}

for (const [w, h] of [[390, 844], [1280, 860]] as const) {
  test(`client card returns to the screen it was opened from, ${w}px`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    const x = await people(page);
    // from the conversation
    await page.goto('/chats'); await page.goto(`/chats/${x.chat}`);
    const direct = page.locator(`a[href="/clients/${x.client}"]:visible`);
    if (!(await direct.count())) await page.locator('.chathead [popovertarget]').click();
    await direct.first().click();
    await expect.poll(() => path(page)).toBe(`/clients/${x.client}`);
    // saving the card does not lose the way; nor does going deeper and returning
    await page.getByRole('button', { name: 'Зберегти', exact: true }).click();
    await expect(page).toHaveURL(/t=saved/);
    await page.locator(`a[href="/orders/${x.order}"]`).first().click();
    await expect.poll(() => path(page)).toBe(`/orders/${x.order}`);
    await back(page, `/clients/${x.client}`);
    await back(page, `/chats/${x.chat}`);
    await back(page, '/chats');
    // from the list, its search kept
    await page.goto('/more'); await page.goto('/clients?q=a'); await page.goto(`/clients/${x.client}`);
    await back(page, '/clients'); expect(page.url()).toContain('q=a');
    await back(page, '/more');
  });
}

test('opened directly: the usual list', async ({ browser }) => {
  const c = await browser.newContext({ storageState: '.tmp/e2e-state.json' }); const page = await c.newPage();
  const x = await people(page);
  await page.goto(`/clients/${x.client}`); await back(page, '/clients');
  await c.close();
});

test('forms are never a place to return to; cancel returns to where the form was opened', async ({ page }) => {
  const x = await people(page);
  await page.goto('/'); await page.goto(`/orders/${x.order}`); await page.goto(`/orders/${x.order}/edit`);
  await back(page, `/orders/${x.order}`); await back(page, '/');
  // «Закрити» on «Сьогодні», then «Скасувати» or Esc
  await page.goto(`/orders/${x.order}/close`);
  await page.locator('#close-dlg').getByRole('link', { name: 'Скасувати' }).click();
  await expect.poll(() => path(page)).toBe('/');
  await page.goto(`/orders/${x.order}/close`); await page.keyboard.press('Escape');
  await expect.poll(() => path(page)).toBe('/');
  // a new order from a chat: saved → its page → back to the chat, not to the form
  await page.goto('/chats'); await page.goto(`/chats/${x.chat}`); await page.goto(`/orders/new?chat=${x.chat}`);
  await page.goto(`/orders/${x.order}`); await back(page, `/chats/${x.chat}`);
  // a new product refused by the server answers at /prices: back is still the list
  await page.goto('/more'); await page.goto('/prices'); await page.goto('/prices/new');
  await page.locator('form[action="/prices"]').getByRole('button', { name: 'Зберегти' }).click();
  await expect(page.locator('.errsum')).toBeVisible();
  await back(page, '/prices'); await back(page, '/more');
});

test('a product opened from the shopping list, a receipt or a search: save and delete return there', async ({ page }) => {
  const d = await db();
  const mk = (n: string) => Number(d.prepare("INSERT INTO products(name, base_unit, pack_qty, store, created_at) VALUES (?, 'g', 250, 'Lidl', 1)").run(n).lastInsertRowid);
  const a = mk('Back A'); const b = mk('Back B'); d.close();
  const shop = `/shopping?period=custom&from=${isoIn(0)}&to=${isoIn(5)}`;
  await page.goto(shop); await page.goto(`/prices/${a}`);
  await page.getByRole('button', { name: 'Зберегти', exact: true }).first().click();
  await expect.poll(() => path(page)).toBe('/shopping');
  expect(page.url()).toContain('period=custom'); await expect(page.locator('.toast')).toHaveText('Збережено');
  // deleted: the removed page is not on the way any more
  await page.goto('/more'); await page.goto('/prices?q=Back'); await page.goto(`/prices/${b}`);
  await page.getByRole('button', { name: 'Видалити продукт' }).click(); await page.getByRole('button', { name: 'Так' }).click();
  await expect.poll(() => path(page)).toBe('/prices'); expect(page.url()).toContain('q=Back');
  await back(page, '/more');
});

test('chat to chat is one step; the same place twice makes no loop', async ({ page }) => {
  const x = await people(page);
  await incoming(page, { channel: 'telegram', chat: 'tg-back-2', title: 'Back Two', text: 'Olá' });
  const d = await db(); const two = (d.prepare("SELECT id FROM chats WHERE external_id = 'tg-back-2'").get() as { id: number }).id; d.close();
  await page.goto('/chats'); await page.goto(`/chats/${x.chat}`); await page.goto(`/chats/${two}`);
  await expect(page.locator('.topbar a.back')).toHaveAttribute('href', '/chats');
  await page.goto(`/clients/${x.client}`); await page.goto(`/chats/${x.chat}`); await page.goto(`/clients/${x.client}`);
  await expect(page.locator('.topbar a.back')).toHaveAttribute('href', `/chats/${two}`);
  // the browser's own back agrees
  await page.goBack(); await expect.poll(() => path(page)).toBe(`/chats/${x.chat}`);
});
