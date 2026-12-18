import { test, expect } from '@playwright/test';
import { isoIn } from './helpers.ts';

// owner 2026-12-16: «это ты слепил для американского пользователя, а не для украинского» (mm/dd/yyyy, 12:00 PM).
// An American browser on purpose: the fields must not follow it.
test.use({ locale: 'en-US', timezoneId: 'Europe/Lisbon' });
const ua = (iso: string) => iso.split('-').reverse().join('.');

test('date and time are Ukrainian in an American browser; picked with a mouse or a finger', async ({ page }) => {
  for (const [w, h] of [[390, 844], [1280, 860]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto('/orders/new');
    // orders have a date only (owner 2026-12-18): the clock picker lives on in Налаштування's reminder times
    const date = page.getByLabel('Дата видачі'); const time = page.getByLabel('Ранкові нагадування о');
    await expect(page.getByLabel('Час', { exact: true })).toHaveCount(0);
    await expect(date).toHaveAttribute('placeholder', 'дд.мм.рррр');
    await expect(page.locator('input[type=date]:visible, input[type=time]:visible')).toHaveCount(0);
    await date.click();
    const cal = page.getByRole('dialog', { name: 'Оберіть дату' });
    await expect(cal.locator('.dt-g > span')).toHaveText(['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'нд']);
    await expect(cal.locator('strong')).toHaveText(/^(Січень|Лютий|Березень|Квітень|Травень|Червень|Липень|Серпень|Вересень|Жовтень|Листопад|Грудень) \d{4}$/);
    const box = (await cal.boundingBox())!; expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(w);
    expect(box.y).toBeGreaterThanOrEqual(0); expect(box.y + box.height).toBeLessThanOrEqual(h);
    await page.screenshot({ path: `.tmp/shots/date-${w}.png` });
    await cal.getByRole('button', { name: 'Наступний місяць' }).click();
    await cal.locator('.dt-d:not(.out)', { hasText: /^15$/ }).click();
    await expect(cal).toHaveCount(0); await expect(date).toHaveValue(/^15\.\d\d\.\d{4}$/);
    expect(await page.locator('input[name=dueDate]').inputValue()).toBe((await date.inputValue()).split('.').reverse().join('-'));
    await page.goto('/more/settings');
    await expect(time).toHaveValue(/^\d\d:\d\d$/);
    await time.click();
    const clock = page.getByRole('dialog', { name: 'Оберіть час' });
    await clock.getByRole('group', { name: 'Години' }).getByRole('button', { name: '17' }).click();
    await page.screenshot({ path: `.tmp/shots/time-${w}.png` });
    await clock.getByRole('group', { name: 'Хвилини' }).getByRole('button', { name: '30' }).click();
    await expect(time).toHaveValue('17:30'); await expect(page.locator('input[name=morningTime]')).toHaveValue('17:30');
  }
});

test('typed the way people write; a wrong date says so; keyboard only', async ({ page }) => {
  await page.goto('/orders/new');
  const date = page.getByLabel('Дата видачі'); const sent = page.locator('input[name=dueDate]');
  for (const [typed, want] of [['5.1.2027', '2027-01-05'], ['05/01/27', '2027-01-05'], ['05012027', '2027-01-05'], ['2027-01-05', '2027-01-05']] as const) {
    await date.fill(''); await date.fill(typed); await date.blur();
    await expect(sent).toHaveValue(want); await expect(date).toHaveValue('05.01.2027');
  }
  await date.fill('31.02.2027'); await date.blur();
  await expect(page.getByText('Напишіть дату так: 19.12.2026')).toBeVisible(); await expect(sent).toHaveValue('');
  await date.fill('19.12.2027'); await date.press('ArrowDown'); // from the field into the calendar
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
  await expect(sent).toHaveValue('2027-12-27'); await expect(date).toBeFocused();
  await date.press('ArrowDown'); await page.keyboard.press('Escape'); await expect(page.locator('.dt-p')).toHaveCount(0);
  await expect(page.getByText('Напишіть дату так')).toHaveCount(0);
  // a time typed the way people write: the reminder time in Налаштування (orders have no time since 2026-12-18)
  await page.goto('/more/settings');
  const time = page.getByLabel('Ранкові нагадування о');
  for (const [typed, want] of [['9', '09:00'], ['930', '09:30'], ['15.45', '15:45']] as const) { await time.fill(typed); await time.blur(); await expect(time).toHaveValue(want); await expect(page.locator('input[name=morningTime]')).toHaveValue(want); }
});

test('order form: packaging and decor prices share a row, no decor name; the order keeps the date', async ({ page }) => {
  for (const w of [390, 1280]) {
    await page.setViewportSize({ width: w, height: 860 });
    await page.goto('/orders/new');
    await expect(page.locator('[name=decorLabel]')).toHaveCount(0);
    const a = (await page.locator('#f-packaging').boundingBox())!; const b = (await page.locator('#f-decor').boundingBox())!;
    expect(Math.abs(a.y - b.y)).toBeLessThan(1.5); expect(b.x).toBeGreaterThan(a.x + a.width);
    await page.locator('#f-packaging').scrollIntoViewIfNeeded(); await page.screenshot({ path: `.tmp/shots/order-form-${w}.png`, fullPage: true });
  }
  await page.locator('.cakeopt').first().click();
  await page.locator('#f-weight').fill('1,5'); await page.getByLabel('Дата видачі').fill(ua(isoIn(12))); await page.getByLabel('Клієнт').fill('Dt Test');
  await page.locator('#f-decor').fill('12'); await page.getByLabel(/Нотатки/).fill('квіти зверху');
  await page.locator('form button[type=submit].primary').last().click();
  await expect(page).toHaveURL(/\/orders\/\d+\?t=created/);
  await page.goto(`${new URL(page.url()).pathname}/edit`);
  await expect(page.getByLabel('Дата видачі')).toHaveValue(ua(isoIn(12)));
  await expect(page.getByLabel(/Нотатки/)).toHaveValue('квіти зверху');
});

test('shopping range, settings time', async ({ page }) => {
  await page.goto(`/shopping?period=custom&from=${isoIn(0)}&to=${isoIn(5)}`);
  await expect(page.locator('#f-from')).toHaveValue(ua(isoIn(0)));
  await page.goto('/more/settings');
  await expect(page.getByLabel('Ранкові нагадування о')).toHaveValue(/^\d\d:\d\d$/);
});
