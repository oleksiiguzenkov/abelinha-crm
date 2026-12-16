// Photos the way a phone writes them, for the snapshot tests: a small real JPEG (from the HEIC fixture) with private data put in.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { heicToJpeg } from '../src/lib/heic.ts';
import { stripMetadata } from '../src/lib/imageMeta.ts';
import { TINY_PNG } from '../src/integrations/lidlFixtures.ts';

export const HEIC = fs.readFileSync(new URL('./fixtures/heic/small.heic', import.meta.url));
/** what must never leave the file it came in */
export const SECRETS = ['GPS-38.5244N', 'PhoneMaker X1', '2026:12:16 10:11:12', 'xmp-secret', 'comment-secret', 'mpf-secret', 'TRAILER-SECRET', 'iptc-secret', 'thumb-secret'];
/** A clean JPEG without any metadata. */
export const plainJpeg = async () => stripMetadata(await heicToJpeg(HEIC)).bytes;

const seg = (m: number, body: Buffer) => { const h = Buffer.from([0xff, m, 0, 0]); h.writeUInt16BE(body.length + 2, 2); return Buffer.concat([h, body]); };
const s = (t: string) => Buffer.from(t, 'latin1');
/** EXIF: the orientation (big-endian, as iPhones write it) followed by text standing in for the GPS, camera and time tags. */
export function exif(orientation: number): Buffer {
  const t = Buffer.alloc(26);
  t.write('MM\0*', 0, 'latin1'); t.writeUInt32BE(8, 4); t.writeUInt16BE(1, 8); t.writeUInt16BE(0x0112, 10); t.writeUInt16BE(3, 12); t.writeUInt32BE(1, 14); t.writeUInt16BE(orientation, 18);
  return Buffer.concat([t, s('GPS-38.5244N PhoneMaker X1 2026:12:16 10:11:12 thumb-secret')]);
}
export async function phoneJpeg(orientation = 1): Promise<Buffer> {
  const clean = await plainJpeg();
  const jfif = clean[3] === 0xe0 ? 4 + clean.readUInt16BE(4) : 2;
  const at = clean[3] === 0xe0 ? jfif : 2;
  return Buffer.concat([clean.subarray(0, at), seg(0xe1, Buffer.concat([s('Exif\0\0'), exif(orientation)])), seg(0xe1, s('http://ns.adobe.com/xap/1.0/\0<x>xmp-secret</x>')),
    seg(0xe2, s('MPF\0mpf-secret')), seg(0xe2, s('ICC_PROFILE\0\x01\x01icc-kept')), seg(0xed, s('Photoshop 3.0\0iptc-secret')), seg(0xfe, s('comment-secret')),
    clean.subarray(at), clean.subarray(0, 40), s('TRAILER-SECRET')]);
}
const chunk = (type: string, data: Buffer) => { const td = Buffer.concat([s(type), data]); const o = Buffer.alloc(td.length + 8); o.writeUInt32BE(data.length, 0); td.copy(o, 4); o.writeUInt32BE(zlib.crc32(td) >>> 0, td.length + 4); return o; };
/** TINY_PNG with text, EXIF, time and an unknown chunk. */
export function phonePng(orientation = 1): Buffer {
  return Buffer.concat([TINY_PNG.subarray(0, 33), chunk('tEXt', s('Comment\0comment-secret')), chunk('iTXt', s('XML:com.adobe.xmp\0\0\0\0\0xmp-secret')), chunk('tIME', Buffer.from([7, 0xea, 12, 16, 10, 11, 12])),
    chunk('eXIf', exif(orientation)), chunk('pHYs', Buffer.from([0, 0, 0x0b, 0x13, 0, 0, 0x0b, 0x13, 1])), chunk('prVt', s('mpf-secret')), TINY_PNG.subarray(33), s('TRAILER-SECRET')]);
}
const riff = (parts: Buffer[]) => { const b = Buffer.concat(parts); const h = Buffer.alloc(12); h.write('RIFF', 0); h.writeUInt32LE(b.length + 4, 4); h.write('WEBP', 8); return Buffer.concat([h, b]); };
const wchunk = (type: string, d: Buffer) => { const h = Buffer.alloc(8); h.write(type, 0); h.writeUInt32LE(d.length, 4); return Buffer.concat([h, d, Buffer.alloc(d.length & 1)]); };
/** a real 1×1 lossless WebP picture */
const VP8L = Buffer.from('2f00000010071011118888fe0700', 'hex');
export const WEBP_DATA = VP8L;
export function phoneWebp(orientation = 1): Buffer {
  const x = Buffer.alloc(10); x[0] = 0x0c | 0x20;
  return Buffer.concat([riff([wchunk('VP8X', x), wchunk('ICCP', s('icc-kept')), wchunk('VP8L', VP8L), wchunk('EXIF', exif(orientation)), wchunk('XMP ', s('<x>xmp-secret</x>'))]), s('TRAILER-SECRET')]);
}
export const leaks = (b: Buffer) => SECRETS.filter((x) => b.includes(Buffer.from(x, 'latin1')));
