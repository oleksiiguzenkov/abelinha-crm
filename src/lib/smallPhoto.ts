// Small copies of product photos for lists (owner 2026-12-17: «каждый раз долго грузятся»): the stored picture is 100–600 KB, a list
// shows it at most 88 px wide. Made on the first request and kept in media/lidl-cache: never backed up, made again when missing.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { log, errCode } from './log.ts';

/** The shorter side: 80 px on a phone with three dots per pixel. */
const SIDE = 240;
sharp.cache(false); sharp.concurrency(1);
const making = new Map<string, Promise<Buffer | null>>();
export const smallPath = (mediaDir: string, name: string) => path.join(mediaDir, 'lidl-cache', `small-${name}.webp`);

/** The small copy of media/products/<name>, or null when the picture cannot be read (the caller shows the full one). */
export function smallPhoto(mediaDir: string, name: string): Promise<Buffer | null> {
  const at = smallPath(mediaDir, name); const live = making.get(at); if (live) return live;
  const p = (async () => {
    try { return await fs.promises.readFile(at); } catch { /* not made yet */ }
    try {
      const src = path.join(mediaDir, 'products', name);
      const bytes = await sharp(src).autoOrient().resize(SIDE, SIDE, { fit: 'outside', withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
      try {
        fs.mkdirSync(path.dirname(at), { recursive: true, mode: 0o700 });
        const tmp = `${at}.${randomUUID().slice(0, 8)}`; fs.writeFileSync(tmp, bytes, { mode: 0o600 }); fs.renameSync(tmp, at);
        if (!fs.existsSync(src)) fs.rmSync(at, { force: true }); // the photo was removed meanwhile
      } catch (e) { log('small_photo_not_kept', { err: errCode(e) }); }
      return bytes;
    } catch (e) { log('small_photo_failed', { err: errCode(e) }); return null; }
  })().finally(() => making.delete(at));
  making.set(at, p); return p;
}
