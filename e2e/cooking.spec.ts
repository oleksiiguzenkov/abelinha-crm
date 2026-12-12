import { test, expect, type Page } from '@playwright/test';
import { isoIn } from './helpers.ts';

async function newOrder(page: Page, who: string, kg: string, days: number) {
  await page.goto('/orders/new');
  await page.locator('label.cakeopt', { hasText: 'Наполеон класичний' }).click();
  await page.getByLabel('Вага, кг').fill(kg);
  await page.getByLabel('Дата видачі').fill(isoIn(days));
  await page.getByLabel('Клієнт').fill(who);
  await page.getByRole('button', { name: 'Створити замовлення' }).click();
  await expect(page).toHaveURL(/t=created/);
  return Number(/\/orders\/(\d+)/.exec(page.url())![1]);
}

const num = (s: string | null) => Number((s ?? '').replace(/[^\d,]/g, '').replace(',', '.'));

test('ticks persist and what-if is live', async ({ page }) => {
  const id = await newOrder(page, 'Cook Test', '1,5', 4);
  // the order page opens the same view
  await expect(page.getByRole('link', { name: 'Приготування' })).toHaveAttribute('href', `/cooking/order/${id}`);
  await page.goto('/more');
  await page.getByRole('link', { name: /Приготування/ }).click();
  await expect(page).toHaveURL(/\/cooking$/);
  await page.locator('a.cookrow', { hasText: 'Cook Test' }).click();
  await expect(page).toHaveURL(new RegExp(`/cooking/order/${id}$`));
  const first = page.locator('ul.cook > li').first();
  const tick = first.locator('button.check');
  await expect(tick).toHaveAttribute('aria-pressed', 'false');
  await tick.click();
  await expect(tick).toHaveAttribute('aria-pressed', 'true');
  await expect(first).toHaveClass(/done/);
  await page.reload();
  await expect(page.locator('ul.cook > li').first().locator('button.check')).toHaveAttribute('aria-pressed', 'true');
  // «Інша вага»: live, saves nothing
  const amt = page.locator('ul.cook > li .amt').first();
  const base = num(await amt.textContent());
  await page.getByLabel(/Інша вага, кг/).fill('3');
  await expect(page.locator('[data-cook-out]')).toContainText('нічого не збережено');
  await expect.poll(async () => num(await amt.textContent())).toBe(base * 2);
  await expect(page.locator('ul.cook > li').first().locator('button.check')).toHaveAttribute('aria-pressed', 'true');
  await page.getByLabel(/Інша вага, кг/).fill('0');
  await expect(page.locator('#e-w')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel(/Інша вага, кг/)).toHaveValue('');
  expect(num(await page.locator('ul.cook > li .amt').first().textContent())).toBe(base);
  await expect(page.locator('[data-cook-out]')).not.toContainText('нічого не збережено');
  // «Скинути» clears this cake's ticks
  await page.getByRole('button', { name: 'Скинути' }).click();
  await page.getByRole('button', { name: 'Так' }).click();
  await expect(page.locator('ul.cook > li').first().locator('button.check')).toHaveAttribute('aria-pressed', 'false');
  await page.reload();
  await expect(page.locator('ul.cook button.check[aria-pressed="true"]')).toHaveCount(0);
});

test('cooking screens', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/cooking');
  const href = await page.locator('a.cookrow').first().getAttribute('href');
  expect(href).toMatch(/^\/cooking\/(order|bake)\/\d+$/);
  const sizes = [[430, 932, 'phone430'], [390, 844, 'phone390'], [360, 780, 'phone360'], [820, 1180, 'tablet'], [1280, 800, 'laptop']] as const;
  for (const [w, h, tag] of sizes) {
    await page.setViewportSize({ width: w, height: h });
    for (const [name, url] of [['list', '/cooking'], ['cake', href!]] as const) {
      await page.goto(url);
      await page.evaluate(() => document.fonts.ready);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${tag} ${name}: no sideways scroll`).toBe(true);
      if (name === 'cake' || tag === 'phone390' || tag === 'laptop') await page.screenshot({ path: `test-results/design/cooking-${tag}-${name}.png`, fullPage: true });
    }
  }
});
