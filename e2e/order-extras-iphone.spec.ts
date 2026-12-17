import { test } from '@playwright/test';
import { orderWithCherry } from './order-extras.kit.ts';

test('a product outside the recipe, on an iPhone', async ({ page }) => {
  await orderWithCherry(page, { product: 'Вишня айфон', client: 'Klient iPhone', shot: 'iphone' });
});
