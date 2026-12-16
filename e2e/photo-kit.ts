import jpeg from 'jpeg-js';
import { expect, type Page } from '@playwright/test';

export const ORIGIN = 'http://localhost:3999';
/** What the fake AI reads on the next photo. */
export async function reads(page: Page, next: Record<string, unknown> | 'fail' | 'hang') {
  const r = await page.request.post('/__test/photo', { headers: { origin: ORIGIN }, data: { next } });
  expect(r.ok()).toBe(true);
}
/** A JPEG: the top (as stored) is red, the rest is cream; `orientation` goes into EXIF. */
export function jpegOf(w: number, h: number, orientation = 1): Buffer {
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4; const top = y < h / 4; data[i] = top ? 190 : 245; data[i + 1] = top ? 30 : 235; data[i + 2] = top ? 40 : 215; data[i + 3] = 255; }
  const j = Buffer.from(jpeg.encode({ data, width: w, height: h }, 85).data);
  if (orientation === 1) return j;
  const t = Buffer.alloc(26); t.write('MM\0*', 0, 'latin1'); t.writeUInt32BE(8, 4); t.writeUInt16BE(1, 8); t.writeUInt16BE(0x0112, 10); t.writeUInt16BE(3, 12); t.writeUInt32BE(1, 14); t.writeUInt16BE(orientation, 18);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), t]); const head = Buffer.from([0xff, 0xe1, 0, 0]); head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([j.subarray(0, 2), head, body, j.subarray(2)]);
}
export const file = (buffer: Buffer, name = 'IMG_0001.jpg', mimeType = 'image/jpeg') => ({ name, mimeType, buffer });
export const SMALL = file(jpegOf(120, 90));
export const form = (page: Page) => ({ name: page.locator('#f-name textarea, textarea[name=name]'), unit: page.locator('#f-unit'), pack: page.locator('input[name=pack]'), price: page.locator('input[name=price]'), store: page.locator('#f-store'), save: page.getByRole('button', { name: 'Зберегти', exact: true }) });
/** Picks a shop; a name that is not in the list goes through «Інший магазин…». */
export async function pickStore(page: Page, name: string) {
  const s = page.locator('#f-store');
  if (await s.locator('option').evaluateAll((o, n) => o.some((x) => (x as HTMLOptionElement).value === n), name)) { await s.selectOption(name); return; }
  await s.selectOption('+'); await page.locator('#f-store-new').fill(name);
}
/** The picture search: the key on «Підключення» and how the fake service behaves. */
export const FAKE_KEY = 'fake-photo-search-key-0001';
const ORIG = Array.from({ length: 14 }, (_x, i) => ({ title: `Фото ${i + 1}`, source: ['Continente', 'Auchan', 'Royal', 'Pingo Doce', 'El Corte Inglés', 'Mercado da Virtude', 'Made in Market'][i % 7], link: 'https://x.example.pt/', thumbnail: `https://img.example.pt/t/${i + 1}.png`, original: `https://img.example.pt/f/${i + 1}.png`, original_width: 600, original_height: 450 }));
export async function images(page: Page, state: Record<string, unknown> = {}) {
  const r = await page.request.post('/__test/images', { headers: { origin: ORIGIN }, data: { mode: 'ok', key: FAKE_KEY, delayMs: 0, results: ORIG, ...state } }); expect(r.ok()).toBe(true);
}
export const spent = async (page: Page) => ((await (await page.request.get('/__test/images')).json()) as { searches: number }).searches;
export async function keyOn(page: Page) { await images(page); const r = await page.request.post('/more/connections/photo-search', { headers: { origin: ORIGIN }, form: { photoKey: FAKE_KEY } }); expect(r.ok()).toBe(true); }
export async function keyOff(page: Page) { await page.request.post('/more/connections/photo-search/off', { headers: { origin: ORIGIN } }); }
export const cards = (page: Page) => page.locator('[data-find-body] .pcard');
export const lidlCards = (page: Page) => page.locator('[data-lidl-cards] .pcard');
export const size = (page: Page, sel: string) => page.locator(sel).evaluate(async (e: HTMLImageElement) => { await e.decode(); return [e.naturalWidth, e.naturalHeight]; });
