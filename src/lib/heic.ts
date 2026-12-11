// HEIC/HEIF photos (iPhone default) → JPEG on the server, before anything is stored or sent to OpenAI (spec §4).
// heic-convert 2.1.0 (ISC) → heic-decode → libheif-js 1.23 (LGPL-3.0, WebAssembly): pure JS, no native build in the Docker image.
import convert from 'heic-convert';

export const MAX_HEIC_PIXELS = 50_000_000;

export class HeicError extends Error { name = 'HeicError'; }

/** HEIC/HEIF by magic bytes: an ISO-BMFF `ftyp` box with a HEIF image brand (AVIF brands are not HEIC). */
export function isHeic(b: Buffer): boolean {
  if (b.length < 12 || b.subarray(4, 8).toString('latin1') !== 'ftyp') return false;
  const size = Math.min(b.readUInt32BE(0), b.length, 64);
  const brands = [b.subarray(8, 12).toString('latin1')];
  for (let i = 16; i + 4 <= size; i += 4) brands.push(b.subarray(i, i + 4).toString('latin1'));
  if (brands.some((x) => x === 'avif' || x === 'avis')) return false;
  return brands.some((x) => /^(heic|heix|hevc|hevx|heim|heis|mif1|msf1)$/.test(x));
}

/** Largest width × height declared in the file's `ispe` boxes, so a decompression bomb is refused before decoding. */
export function declaredPixels(b: Buffer): number {
  let max = 0;
  for (let i = b.indexOf('ispe', 0, 'latin1'); i >= 4 && i + 16 <= b.length; i = b.indexOf('ispe', i + 4, 'latin1')) {
    const w = b.readUInt32BE(i + 8); const h = b.readUInt32BE(i + 12);
    max = Math.max(max, w * h);
  }
  return max;
}

/** Converts a HEIC/HEIF photo to a JPEG (quality 0.85); throws HeicError for anything it cannot open. */
export async function heicToJpeg(b: Buffer): Promise<Buffer> {
  if (!isHeic(b)) throw new HeicError('not_heic');
  const px = declaredPixels(b);
  if (!px || px > MAX_HEIC_PIXELS) throw new HeicError('heic_size');
  let out: Uint8Array;
  try { out = await convert({ buffer: new Uint8Array(b), format: 'JPEG', quality: 0.85 }); }
  catch { throw new HeicError('heic_decode'); }
  const jpg = Buffer.from(out);
  if (!(jpg[0] === 0xff && jpg[1] === 0xd8 && jpg[2] === 0xff)) throw new HeicError('heic_decode');
  return jpg;
}
