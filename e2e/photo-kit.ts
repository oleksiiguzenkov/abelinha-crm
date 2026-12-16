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
export const size = (page: Page, sel: string) => page.locator(sel).evaluate(async (e: HTMLImageElement) => { await e.decode(); return [e.naturalWidth, e.naturalHeight]; });
/** What the shop search finds for the next photo, and how many searches were paid for so far. */
export async function finds(page: Page, next: Record<string, unknown> | 'fail' | 'hang') {
  expect((await page.request.post('/__test/offers', { headers: { origin: ORIGIN }, data: { next } })).ok()).toBe(true);
}
export const searches = async (page: Page) => ((await (await page.request.get('/__test/offers')).json()) as { searches: number }).searches;
/** [size in g, price, shop, page] */
export const offers = (rows: [number, number | null, string, string?][], over: Record<string, unknown> = {}) => ({ nameUk: 'Розпушувач тіста Royal', namePt: 'Fermento em Pó Royal',
  offers: rows.map(([packQty, priceEur, store, page]) => ({ title: 'Royal', unit: 'g', packQty, priceEur, store, productUrl: `https://shop.example.pt/${page ?? `p${packQty}`}` })), ...over });
/** the owner's tin: the size is not in the photo */
export const TIN = { nameUk: 'Розпушувач Royal', namePt: 'Royal', unit: null, packQty: null, packPriceEur: null, unitPriceEur: null, store: '' };
export const ROYAL: [number, number | null, string][] = [[80, 1.89, 'Continente'], [80, 1.29, 'Auchan'], [113, 2.34, 'Continente'], [113, 1.59, 'Auchan'], [226, 4.39, 'Continente'], [226, 2.99, 'Auchan']];
export const row = (page: Page, text: string) => page.locator('[data-web-offers] label', { hasText: text });
export const found = (page: Page) => page.locator('[data-web-say][data-state=found]');
