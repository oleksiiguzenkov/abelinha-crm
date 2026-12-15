import { test, expect, type Page } from '@playwright/test';
import { A, B, S, cakeUrl, fakeYouTube, links, noSideScroll, orderFor, setVideos } from './video-kit.ts';
import { fakeDrag, type Step } from './pwa-kit.ts';

// The same on Safari's engine with an iPhone profile. Real playback on an iPhone cannot be proved here.
const PULL: Step[] = [[0, 30], [0, 90], [0, 150]];
const install = () => { Object.defineProperty(navigator, 'standalone', { value: true, configurable: true }); };
const mark = (page: Page) => page.evaluate(() => { (window as unknown as { __kept: number }).__kept = 1; });
const kept = (page: Page) => page.evaluate(() => (window as unknown as { __kept?: number }).__kept === 1);

test('add and save, edge to edge', async ({ page, context }) => {
  await fakeYouTube(context);
  const errs: string[] = []; page.on('pageerror', (e) => errs.push(String(e)));
  const url = await cakeUrl(page, 0);
  await page.goto(`${url}/edit`);
  await links(page).first().tap(); await links(page).first().fill(`https://youtu.be/${A}?si=x`);
  await page.getByRole('button', { name: 'Додати відео' }).tap();
  await expect(links(page).nth(1)).toBeFocused();
  await links(page).nth(1).fill(`https://youtube.com/shorts/${S}`);
  await page.getByRole('button', { name: 'Зберегти рецепт' }).tap();
  await expect(page).toHaveURL(/t=saved/);
  const width = page.viewportSize()!.width;
  await expect(page.locator('.video iframe')).toHaveCount(2);
  for (const f of await page.locator('.video iframe').all()) { const b = (await f.boundingBox())!; expect(b.x).toBe(0); expect(b.width).toBe(width); }
  expect(await noSideScroll(page)).toBe(true);
  expect(errs).toEqual([]);
});

test('pull to refresh', async ({ page, context }) => {
  await fakeYouTube(context);
  const url = await cakeUrl(page, 1);
  await setVideos(page, url, [`https://youtu.be/${A}`, `https://youtu.be/${B}`]);
  await page.addInitScript(install);
  // the form: untouched reloads; an added, removed or changed link is kept
  for (const change of [
    () => page.getByRole('button', { name: 'Додати відео' }).tap(),
    () => page.getByRole('button', { name: 'Прибрати відео 2' }).tap(),
    () => links(page).first().fill('https://youtu.be/x'),
  ]) {
    await page.goto(`${url}/edit`);
    await change();
    await mark(page);
    // a pull counts only at the top: the new field's focus may still be scrolling the page, then pull again
    await expect(async () => {
      await page.evaluate(() => scrollTo(0, 0));
      await fakeDrag(page, '.topbar h1', PULL);
      await expect(page.locator('.ptr [role=status]')).toHaveText(/незбережені зміни/, { timeout: 1000 });
    }).toPass({ timeout: 10_000 });
    expect(await kept(page)).toBe(true);
  }
  for (const u of [`${url}/edit`, url]) {
    await page.goto(u); await mark(page);
    await fakeDrag(page, '.topbar h1', PULL);
    await expect.poll(() => kept(page).catch(() => true)).toBe(false);
  }
  await expect(page.locator('.video iframe')).toHaveCount(2);
});

test('order page, edge to edge', async ({ page, context }) => {
  await fakeYouTube(context);
  const url = await cakeUrl(page, 0);
  await setVideos(page, url, [`https://youtu.be/${A}`, `https://youtube.com/shorts/${S}`]);
  await page.goto(await orderFor(page, url, 'Video iPhone'));
  const width = page.viewportSize()!.width;
  await expect(page.locator('.video iframe')).toHaveCount(2);
  for (const f of await page.locator('.video iframe').all()) { const b = (await f.boundingBox())!; expect(b.x).toBe(0); expect(b.width).toBe(width); }
  expect(await noSideScroll(page)).toBe(true);
});
