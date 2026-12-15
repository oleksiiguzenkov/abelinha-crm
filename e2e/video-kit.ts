// YouTube is never contacted by the tests: its player address is answered here with a stand-in page.
import type { BrowserContext, Page, Request } from '@playwright/test';
import { isoIn } from './helpers.ts';

export const A = 'dQw4w9WgXcQ'; export const B = 'aqz-KE-bpKQ'; export const S = 'abcdefghi_1';
export async function fakeYouTube(ctx: BrowserContext): Promise<Request[]> {
  const asked: Request[] = [];
  await ctx.route(/youtube|google|youtu\.be/, (r) => {
    asked.push(r.request());
    return r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>player</title><body style="margin:0;background:#111;display:grid;place-items:center;height:100vh"><svg width="68" viewBox="0 0 68 48"><rect width="68" height="48" rx="12" fill="#f00"/><path d="M27 14v20l18-10z" fill="#fff"/></svg>' });
  });
  return asked;
}
/** The n-th cake that is not the Napoleon (recipes.spec.ts checks that one), counted from the end. */
export async function cakeUrl(page: Page, n: number): Promise<string> {
  await page.goto('/recipes');
  const cards = page.locator('a.card').filter({ hasNotText: 'Наполеон' });
  return (await cards.nth((await cards.count()) - 1 - n).getAttribute('href'))!;
}
export const links = (page: Page) => page.locator('ol.vids input[name=video]');
/** Saves exactly these links through the form. */
export async function setVideos(page: Page, url: string, list: string[]) {
  await page.goto(`${url}/edit`);
  while ((await links(page).count()) > 1) await page.locator('[data-remove-video]').last().click();
  for (const [i, l] of list.entries()) { if (i) await page.getByRole('button', { name: 'Додати відео' }).click(); await links(page).nth(i).fill(l); }
  if (!list.length) await links(page).first().fill('');
  await page.getByRole('button', { name: 'Зберегти рецепт' }).click();
  await page.waitForURL(/t=saved/);
}
export const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
/** A new order for the cake at `/recipes/<id>`; returns its address. */
export async function orderFor(page: Page, recipeUrl: string, who: string): Promise<string> {
  await page.goto(`/orders/new?cake=${/\d+/.exec(recipeUrl)![0]}`);
  await page.getByLabel('Вага, кг').fill('1');
  await page.getByLabel('Дата видачі').fill(isoIn(24));
  await page.getByLabel('Клієнт').fill(who);
  await page.getByRole('button', { name: 'Створити замовлення' }).click();
  await page.waitForURL(/t=created/);
  return new URL(page.url()).pathname;
}
