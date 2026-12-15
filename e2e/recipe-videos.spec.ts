import { test, expect } from '@playwright/test';
import { A, B, S, cakeUrl, fakeYouTube, links, noSideScroll, orderFor, setVideos } from './video-kit.ts';
import { phone } from './pwa-kit.ts';

// YouTube videos in a recipe (spec 2026-12-15-recipe-videos).
const ALL = [`https://youtu.be/${A}?t=1m30s`, `https://www.youtube.com/watch?v=${B}`, `https://youtube.com/shorts/${S}`];
const frames = '.video iframe';

test('add, remove and save', async ({ page, context }) => {
  await fakeYouTube(context);
  const url = await cakeUrl(page, 0);
  await page.goto(url);
  await expect(page.locator('.videos')).toHaveCount(0);
  await page.goto(`${url}/edit`);
  await expect(links(page)).toHaveCount(1);
  const add = page.getByRole('button', { name: 'Додати відео' });
  await links(page).first().fill(`  youtu.be/${A}?t=90 `);
  await add.click();
  await expect(links(page).nth(1)).toBeFocused();
  await expect(page.getByLabel('Посилання на відео 2')).toBeFocused();
  await page.keyboard.type(`https://youtube.com/shorts/${S}`);
  await add.click();
  await page.keyboard.type(`https://m.youtube.com/watch?v=${B}`);
  await page.getByRole('button', { name: 'Прибрати відео 2' }).click();
  await expect(links(page)).toHaveCount(2);
  await expect(page.getByLabel('Посилання на відео 2')).toHaveValue(`https://m.youtube.com/watch?v=${B}`);
  await page.getByRole('button', { name: 'Зберегти рецепт' }).click();
  await expect(page).toHaveURL(/t=saved/);
  await page.reload();
  await expect(page.locator(frames)).toHaveCount(2);
  await expect(page.locator(frames).nth(0)).toHaveAttribute('src', new RegExp(`/embed/${A}\\?.*start=90`));
  await expect(page.locator(frames).nth(1)).toHaveAttribute('src', new RegExp(`/embed/${B}\\?`));
  // ten fields, no eleventh
  await page.goto(`${url}/edit`);
  await expect(links(page).first()).toHaveValue(`youtu.be/${A}?t=90`);
  for (let i = 2; i < 10; i++) await add.click();
  await expect(links(page)).toHaveCount(10);
  await expect(page.getByText('Не більше 10 відео')).toBeHidden();
  await add.click();
  await expect(links(page)).toHaveCount(10);
  await expect(page.getByText('Не більше 10 відео')).toBeVisible();
  // «×» on the only field empties it; saving removes the block
  await setVideos(page, url, []);
  await expect(page.locator('.videos')).toHaveCount(0);
});

test('wrong link keeps what was typed', async ({ page, context }) => {
  await fakeYouTube(context);
  const url = await cakeUrl(page, 1);
  await page.goto(`${url}/edit`);
  await page.locator('#f-summary').fill('Новий опис');
  await page.locator('#f-steps').fill('Мій крок');
  await links(page).first().fill(ALL[0]);
  await page.getByRole('button', { name: 'Додати відео' }).click();
  await links(page).nth(1).fill('https://www.youtube.com/playlist?list=PL123');
  await page.getByRole('button', { name: 'Зберегти рецепт' }).click();
  await expect(page).toHaveTitle(/^Помилка/);
  await expect(page.locator('.errsum')).toBeFocused();
  await page.locator('.errsum a').click();
  await expect(links(page).nth(1)).toBeFocused();
  await expect(links(page).nth(1)).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('.vid .err')).toContainText('не посилання на відео YouTube');
  await expect(links(page).first()).toHaveValue(ALL[0]);
  await expect(links(page).nth(1)).toHaveValue('https://www.youtube.com/playlist?list=PL123');
  await expect(page.locator('#f-summary')).toHaveValue('Новий опис');
  await expect(page.locator('#f-steps')).toHaveValue('Мій крок');
  await page.goto(url);
  await expect(page.locator('main')).not.toContainText('Новий опис');
  await expect(page.locator('.videos')).toHaveCount(0);
});

test('edge to edge on a phone', async ({ page, browser, context }) => {
  await fakeYouTube(context);
  const url = await cakeUrl(page, 2);
  await setVideos(page, url, ALL);
  for (const width of [320, 390]) {
    const p = await phone(browser, { width });
    await fakeYouTube(p.ctx);
    await p.page.goto(url);
    const box = async (i: number) => (await p.page.locator(frames).nth(i).boundingBox())!;
    for (const i of [0, 1]) { const b = await box(i); expect(b.x).toBe(0); expect(b.width).toBe(width); expect(b.height).toBeCloseTo(width * 9 / 16, 0); }
    const s = await box(2); expect(s.x).toBe(0); expect(s.width).toBe(width); expect(s.height).toBeCloseTo(width * 16 / 9, 0);
    expect(await noSideScroll(p.page), `${width}`).toBe(true);
    // right under the photo card, before the ingredients
    const card = (await p.page.locator('.r-photo').boundingBox())!; const items = (await p.page.locator('.r-items').boundingBox())!;
    const first = await box(0);
    expect(first.y).toBeGreaterThan(card.y + card.height); expect(first.y).toBeLessThan(card.y + card.height + 80); expect(items.y).toBeGreaterThan(s.y + s.height);
    for (const l of await p.page.getByRole('link', { name: /Відкрити на YouTube/ }).all()) expect((await l.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    // the form does not scroll sideways either
    await p.page.goto(`${url}/edit`);
    expect(await noSideScroll(p.page), `form ${width}`).toBe(true);
    await p.ctx.close();
  }
});

test('full content width on a computer', async ({ page, context }) => {
  await fakeYouTube(context);
  const url = await cakeUrl(page, 2);
  await setVideos(page, url, ALL);
  for (const [w, h] of [[1280, 800], [800, 600], [1440, 900]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(url);
    const main = (await page.locator('.topbar').boundingBox())!;
    const b = []; for (const i of [0, 1, 2]) b.push((await page.locator(frames).nth(i).boundingBox())!);
    for (const x of b.slice(0, 2)) { expect(x.x).toBeCloseTo(main.x, 0); expect(x.width).toBeCloseTo(main.width, 0); }
    expect(b[1].y).toBeGreaterThan(b[0].y + b[0].height); expect(b[2].y).toBeGreaterThan(b[1].y + b[1].height);
    expect(b[2].height, 'the Short fits the window').toBeLessThan(h); expect(b[2].width).toBeGreaterThanOrEqual(200);
    expect(b[2].height / b[2].width).toBeCloseTo(16 / 9, 1);
    const card = (await page.locator('.r-photo').boundingBox())!;
    expect(b[0].y).toBeGreaterThan(card.y + card.height);
    expect(await noSideScroll(page), `${w}`).toBe(true);
  }
});

test('player request and rights', async ({ page, context }) => {
  const asked = await fakeYouTube(context);
  const errs: string[] = []; page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  const url = await cakeUrl(page, 3);
  await setVideos(page, url, [ALL[0]]);
  asked.length = 0;
  await page.goto(url);
  await page.locator(frames).scrollIntoViewIfNeeded();
  await expect.poll(() => asked.length).toBeGreaterThan(0);
  expect(new URL(asked[0].url()).origin).toBe('https://www.youtube-nocookie.com');
  expect((await asked[0].allHeaders()).referer, 'the origin, never the recipe address').toBe('http://localhost:3999/');
  for (const r of asked) expect(r.url()).not.toMatch(/recipes|autoplay/);
  const name = await page.locator('h1').innerText();
  await expect(page.getByTitle(`Відео 1: ${name}`, { exact: true })).toBeVisible();
  const frame = page.frames().find((f) => f.url().includes('youtube-nocookie'))!;
  expect(await frame.evaluate(() => document.fullscreenEnabled), 'full screen is available').toBe(true);
  // any other outside frame is refused by the page's policy
  const blocked = await page.evaluate(() => new Promise<string>((done) => {
    document.addEventListener('securitypolicyviolation', (e) => done(e.effectiveDirective));
    const f = document.createElement('iframe'); f.src = 'https://www.youtube.com/embed/x'; document.body.append(f);
  }));
  expect(blocked).toBe('frame-src');
  expect(errs.filter((e) => !/youtube\.com\/embed\/x|www\.youtube\.com/.test(e))).toEqual([]);
});

test('works without JS', async ({ page, browser }) => {
  const url = await cakeUrl(page, 4);
  const ctx = await browser.newContext({ javaScriptEnabled: false, storageState: '.tmp/e2e-state.json' });
  await fakeYouTube(ctx);
  const p = await ctx.newPage();
  await p.goto(`http://localhost:3999${url}/edit`);
  await p.locator('#f-steps').fill('Крок без JS');
  await links(p).first().fill(ALL[0]);
  await p.getByRole('button', { name: 'Додати відео' }).click();
  await expect(links(p)).toHaveCount(2);
  await links(p).nth(1).fill(ALL[1]);
  await p.getByRole('button', { name: 'Прибрати відео 1' }).click();
  await expect(links(p)).toHaveCount(1);
  await expect(links(p).first()).toHaveValue(ALL[1]);
  await expect(p.locator('#f-steps')).toHaveValue('Крок без JS');
  await p.getByRole('button', { name: 'Зберегти рецепт' }).click();
  await expect(p).toHaveURL(/t=saved/);
  await expect(p.locator(frames)).toHaveCount(1);
  await expect(p.locator(frames)).toHaveAttribute('src', new RegExp(B));
  await ctx.close();
});

test('offline', async ({ page, context }) => {
  await fakeYouTube(context);
  const url = await cakeUrl(page, 5);
  await setVideos(page, url, ALL.slice(0, 2));
  await page.goto(url);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.locator(frames).first().scrollIntoViewIfNeeded();
  await expect.poll(() => page.frames().filter((f) => f.url().includes('nocookie')).length).toBeGreaterThan(0);
  // the connection drops: a player already there stays
  await context.setOffline(true);
  await expect(page.locator('#offline')).toBeVisible();
  await expect(page.locator(frames).first()).toBeVisible();
  // opened offline from the saved copy
  await page.reload();
  await expect(page.locator('#offline')).toBeVisible();
  await expect(page.locator(frames)).toHaveCount(0);
  await expect(page.getByText('Відео можна дивитися лише з інтернетом.')).toHaveCount(2);
  await expect(page.getByRole('link', { name: /Відкрити на YouTube/ })).toHaveCount(2);
  await context.setOffline(false);
  await expect(page.locator(frames)).toHaveCount(2);
  await expect(page.locator('.video-off')).toHaveCount(0);
});

test('video screens', async ({ page, browser, context }) => {
  await fakeYouTube(context);
  const url = await cakeUrl(page, 2);
  await page.goto(`${url}/edit`);
  await page.locator('#f-steps').fill('Спекти коржі\nЗварити крем\nЗібрати торт');
  await page.getByRole('button', { name: 'Зберегти рецепт' }).click();
  await setVideos(page, url, ALL);
  const shot = async (p: typeof page, name: string) => {
    await p.evaluate(() => document.fonts.ready);
    for (const f of await p.locator(frames).all()) { await f.scrollIntoViewIfNeeded(); await p.waitForTimeout(150); }
    await p.evaluate(() => scrollTo(0, 0));
    await p.waitForTimeout(300);
    await p.screenshot({ path: `test-results/design/video-${name}.png`, fullPage: true });
  };
  const bad = async (p: typeof page) => {
    await p.goto(`${url}/edit`); await links(p).nth(1).fill('https://www.youtube.com/playlist?list=PL123');
    await p.getByRole('button', { name: 'Зберегти рецепт' }).click(); await expect(p.locator('.errsum')).toBeVisible();
  };
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(url); await shot(page, 'laptop');
  await bad(page); await shot(page, 'laptop-form-error');
  const ph = await phone(browser, { width: 390 }); await fakeYouTube(ph.ctx);
  await ph.page.goto(url); await shot(ph.page, 'phone');
  await ph.page.goto(`${url}/edit`); await shot(ph.page, 'phone-form');
  await bad(ph.page); await shot(ph.page, 'phone-form-error');
  await ph.ctx.close();
});

test('on the order page', async ({ page, browser, context }) => {
  await fakeYouTube(context);
  const url = await cakeUrl(page, 2);
  await setVideos(page, url, ALL);
  const order = await orderFor(page, url, 'Video Order');
  const shot = async (p: typeof page, name: string) => {
    await p.evaluate(() => document.fonts.ready);
    for (const f of await p.locator(frames).all()) { await f.scrollIntoViewIfNeeded(); await p.waitForTimeout(150); }
    await p.evaluate(() => scrollTo(0, 0)); await p.waitForTimeout(300);
    await p.screenshot({ path: `test-results/design/video-order-${name}.png`, fullPage: true });
  };
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(order);
  await expect(page.locator(frames)).toHaveCount(3);
  const ing = (await page.locator('#ingredients').boundingBox())!;
  for (const i of [0, 1]) { const b = (await page.locator(frames).nth(i).boundingBox())!; expect(b.x).toBeCloseTo(ing.x, 0); expect(b.width).toBeCloseTo(ing.width, 0); expect(b.y).toBeGreaterThan(ing.y + ing.height); }
  expect((await page.locator(frames).nth(2).boundingBox())!.height).toBeLessThan(800);
  expect(await noSideScroll(page)).toBe(true);
  await shot(page, 'laptop');
  for (const width of [320, 390]) {
    const p = await phone(browser, { width }); await fakeYouTube(p.ctx);
    await p.page.goto(order);
    for (const i of [0, 1, 2]) { const b = (await p.page.locator(frames).nth(i).boundingBox())!; expect(b.x).toBe(0); expect(b.width).toBe(width); }
    expect(await noSideScroll(p.page), `${width}`).toBe(true);
    if (width === 390) await shot(p.page, 'phone');
    await p.ctx.close();
  }
});
