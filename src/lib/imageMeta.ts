// Removes what a photo says about its owner (GPS place, camera, time, comments, embedded second pictures) before it is stored
// or sent to OpenAI. The picture data is copied byte for byte, nothing is decoded. Only the orientation survives, as the single
// tag of a new EXIF block, so an upright photo stays upright. Colour profiles stay: they change how the photo looks.
import zlib from 'node:zlib';

/** The file is not a whole JPEG, PNG or WebP. */
export class ImageError extends Error { name = 'ImageError'; }
export interface Stripped { bytes: Buffer; /** EXIF orientation 1–8 (1 = upright as stored) */ orientation: number }

/** The orientation tag of a TIFF block (the body of EXIF); 1 when absent or unreadable. */
function tiffOrientation(t: Buffer): number {
  try {
    const le = t.toString('latin1', 0, 2) === 'II';
    if (!le && t.toString('latin1', 0, 2) !== 'MM') return 1;
    const u16 = (o: number) => (le ? t.readUInt16LE(o) : t.readUInt16BE(o));
    const ifd = le ? t.readUInt32LE(4) : t.readUInt32BE(4);
    for (let i = 0, n = u16(ifd); i < n; i++) {
      const e = ifd + 2 + i * 12;
      if (u16(e) === 0x0112) { const v = u16(e + 8); return v >= 1 && v <= 8 ? v : 1; }
    }
  } catch { /* a damaged block: no orientation */ }
  return 1;
}
const EXIF = Buffer.from('Exif\0\0', 'latin1');
const exifBody = (b: Buffer) => (b.subarray(0, 6).equals(EXIF) ? b.subarray(6) : b);
/** A TIFF block holding the orientation and nothing else. */
function orientationTiff(v: number): Buffer {
  const t = Buffer.alloc(26);
  t.write('II*\0', 0, 'latin1'); t.writeUInt32LE(8, 4);
  t.writeUInt16LE(1, 8); t.writeUInt16LE(0x0112, 10); t.writeUInt16LE(3, 12); t.writeUInt32LE(1, 14); t.writeUInt16LE(v, 18);
  return t;
}

function stripJpeg(b: Buffer): Stripped {
  const kept: Buffer[] = [];
  let orientation = 1; let frame = false; let scan = false;
  let i = 2;
  for (;;) {
    if (b[i] !== 0xff) throw new ImageError('jpeg_marker');
    while (b[i] === 0xff) i++; // fill bytes
    const m = b[i++];
    if (m === undefined || m === 0) throw new ImageError('jpeg_cut');
    if (m === 0xd9) break; // the end: anything after it (a second picture, a motion clip) is dropped
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) continue;
    if (i + 2 > b.length) throw new ImageError('jpeg_cut');
    const len = b.readUInt16BE(i);
    if (len < 2 || i + len > b.length) throw new ImageError('jpeg_cut');
    const body = b.subarray(i + 2, i + len);
    const id = body.toString('latin1', 0, 14);
    let seg: Buffer | null = Buffer.concat([Buffer.from([0xff, m]), b.subarray(i, i + len)]);
    if (m === 0xe0) {
      // JFIF without its thumbnail
      if (id.startsWith('JFIF\0') && body.length >= 12) { const j = Buffer.alloc(18); j.writeUInt16BE(0xffe0, 0); j.writeUInt16BE(16, 2); body.copy(j, 4, 0, 12); seg = j; } else seg = null;
    } else if (m === 0xe1) {
      if (body.subarray(0, 6).equals(EXIF) && orientation === 1) orientation = tiffOrientation(body.subarray(6));
      seg = null;
    } else if (m === 0xe2) { if (!id.startsWith('ICC_PROFILE\0')) seg = null; }
    else if (m === 0xee) { if (!id.startsWith('Adobe')) seg = null; } // how the colours are stored
    else if ((m >= 0xe3 && m <= 0xef) || m === 0xfe) seg = null;
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      if (body.length < 6 || !body.readUInt16BE(3)) throw new ImageError('jpeg_size');
      frame = true;
    }
    if (seg) kept.push(seg);
    i += len;
    if (m === 0xda) {
      if (!frame) throw new ImageError('jpeg_frame');
      scan = true;
      const from = i;
      for (;;) {
        i = b.indexOf(0xff, i);
        if (i < 0 || i + 1 >= b.length) throw new ImageError('jpeg_cut');
        const n = b[i + 1];
        if (n === 0 || (n >= 0xd0 && n <= 0xd7)) { i += 2; continue; }
        if (n === 0xff) { i++; continue; }
        break;
      }
      kept.push(b.subarray(from, i));
    }
  }
  if (!scan) throw new ImageError('jpeg_empty');
  const head: Buffer[] = [Buffer.from([0xff, 0xd8])];
  // JFIF, when there is one, stays first
  if (kept[0][1] === 0xe0) head.push(kept.shift()!);
  if (orientation !== 1) {
    const t = Buffer.concat([EXIF, orientationTiff(orientation)]);
    const h = Buffer.from([0xff, 0xe1, 0, 0]); h.writeUInt16BE(t.length + 2, 2);
    head.push(h, t);
  }
  return { bytes: Buffer.concat([...head, ...kept, Buffer.from([0xff, 0xd9])]), orientation };
}

/** Besides the critical chunks: transparency, colour, animation. Text, EXIF, time and unknown chunks go. */
const PNG_KEEP = new Set(['tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'cICP', 'sBIT', 'bKGD', 'pHYs', 'acTL', 'fcTL', 'fdAT']);
function pngChunk(type: string, data: Buffer): Buffer {
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const out = Buffer.alloc(td.length + 8);
  out.writeUInt32BE(data.length, 0); td.copy(out, 4); out.writeUInt32BE(zlib.crc32(td) >>> 0, td.length + 4);
  return out;
}
function stripPng(b: Buffer): Stripped {
  const kept: Buffer[] = [b.subarray(0, 8)];
  let orientation = 1; let data = false; let i = 8; let first = true;
  for (;;) {
    if (i + 12 > b.length) throw new ImageError('png_cut');
    const len = b.readUInt32BE(i); const type = b.toString('latin1', i + 4, i + 8); const end = i + 12 + len;
    if (end > b.length || !/^[A-Za-z]{4}$/.test(type)) throw new ImageError('png_cut');
    if (first !== (type === 'IHDR')) throw new ImageError('png_head');
    first = false;
    if (type === 'eXIf') orientation = tiffOrientation(exifBody(b.subarray(i + 8, i + 8 + len)));
    if (type === 'IDAT') data = true;
    if (/^[A-Z]/.test(type) || PNG_KEEP.has(type)) kept.push(b.subarray(i, end));
    i = end;
    if (type === 'IEND') break;
  }
  if (!data) throw new ImageError('png_empty');
  if (orientation !== 1) kept.splice(2, 0, pngChunk('eXIf', orientationTiff(orientation))); // right after IHDR
  return { bytes: Buffer.concat(kept), orientation };
}

const WEBP_KEEP = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF', 'ICCP']);
function stripWebp(b: Buffer): Stripped {
  const end = 8 + b.readUInt32LE(4);
  if (end > b.length) throw new ImageError('webp_cut');
  const kept: Buffer[] = []; let orientation = 1; let image = false; let x: Buffer | null = null;
  for (let i = 12; i < end;) {
    if (i + 8 > end) throw new ImageError('webp_cut');
    const type = b.toString('latin1', i, i + 4); const len = b.readUInt32LE(i + 4); const next = i + 8 + len + (len & 1);
    if (i + 8 + len > end) throw new ImageError('webp_cut');
    if (type === 'EXIF') orientation = tiffOrientation(exifBody(b.subarray(i + 8, i + 8 + len)));
    if (type === 'VP8 ' || type === 'VP8L' || type === 'ANMF') image = true;
    if (WEBP_KEEP.has(type)) {
      const c = Buffer.concat([b.subarray(i, i + 8 + len), Buffer.alloc(len & 1)]);
      if (type === 'VP8X' && len >= 10) x = c;
      kept.push(c);
    }
    i = next;
  }
  if (!image) throw new ImageError('webp_empty');
  const turned = orientation !== 1 && !!x; // the extra chunk is allowed only beside VP8X
  if (x) x[8] = (x[8] & ~0x0c) | (turned ? 0x08 : 0);
  if (turned) { const t = orientationTiff(orientation); const h = Buffer.alloc(8); h.write('EXIF', 0, 'latin1'); h.writeUInt32LE(t.length, 4); kept.push(h, t); }
  const body = Buffer.concat(kept);
  const head = Buffer.from(b.subarray(0, 12)); head.writeUInt32LE(body.length + 4, 4);
  return { bytes: Buffer.concat([head, body]), orientation: turned ? orientation : 1 };
}

/** A JPEG, PNG or WebP without its metadata; throws ImageError when the file is broken or cut off. */
export function stripMetadata(b: Buffer): Stripped {
  try {
    if (b[0] === 0xff && b[1] === 0xd8) return stripJpeg(b);
    if (b.length > 8 && b[0] === 0x89) return stripPng(b);
    if (b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF') return stripWebp(b);
  } catch (e) { if (e instanceof ImageError) throw e; throw new ImageError('image_cut'); }
  throw new ImageError('image_type');
}

/** Width and height as stored (the orientation is not applied); null when the file does not say. */
export function imageSize(b: Buffer): { w: number; h: number } | null {
  try {
    if (b[0] === 0x89) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
    if (b[0] === 0xff && b[1] === 0xd8) {
      for (let i = 2; i + 9 < b.length;) {
        if (b[i] !== 0xff) return null;
        const m = b[i + 1];
        if (m === 0xff) { i++; continue; }
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
        i += 2 + b.readUInt16BE(i + 2);
      }
      return null;
    }
    const kind = b.toString('latin1', 12, 16);
    if (kind === 'VP8X') return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
    if (kind === 'VP8 ') return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
    if (kind === 'VP8L') { const v = b.readUInt32LE(21); return { w: 1 + (v & 0x3fff), h: 1 + ((v >>> 14) & 0x3fff) }; }
  } catch { /* cut off */ }
  return null;
}
