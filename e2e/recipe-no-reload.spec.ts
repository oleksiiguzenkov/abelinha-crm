import { test, expect } from '@playwright/test';

// The chats' live poller once matched the recipe form's own status line (data-live): every 5 s the recipe edit page
// reloaded (unsaved edits lost) or put «Нові повідомлення — оновити» over «Зберегти рецепт».
test('the recipe form is never reloaded by the chats poller', async ({ page }) => {
  await page.goto('/recipes');
  const href = await page.locator('a.card').first().getAttribute('href');
  await page.goto(`${href}/edit`);
  await page.evaluate(() => { (window as unknown as { __kept: number }).__kept = 1; });
  await page.locator('#f-steps').fill('Незбережений крок');
  await page.locator('h1').click(); // not typing any more: the poller would reload now
  await page.waitForTimeout(11_000); // two poll rounds
  expect(await page.evaluate(() => (window as unknown as { __kept?: number }).__kept), 'no reload').toBe(1);
  await expect(page.locator('#f-steps')).toHaveValue('Незбережений крок');
  await expect(page.locator('.livenote')).toHaveCount(0);
});
