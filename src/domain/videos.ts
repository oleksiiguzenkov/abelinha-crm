// YouTube videos of a recipe (owner 2026-12-15). Only the video id, the start second and «Short» are stored; every address
// (the player, the link, the form field) is built from them, so pasted text never reaches the markup.
import type { DB } from '../db/index.ts';
import { DomainError } from './catalog.ts';

export interface Video { id: string; start: number; short: boolean }

export const MAX_VIDEOS = 10;
export const TOO_MANY_VIDEOS = `Не більше ${MAX_VIDEOS} відео`;
/** One pasted link (builder's cap): far above any real YouTube address. */
const MAX_LINK = 2000;
/** The only outside origin the pages may put in a frame (security.ts allows exactly this one). */
export const PLAYER_ORIGIN = 'https://www.youtube-nocookie.com';

const ID = /^[\w-]{11}$/;
const HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com']);
const SHORT_HOSTS = new Set(['youtu.be', 'www.youtu.be']);
/** /embed/ words that look like an id (11 characters) but open a playlist or a channel */
const NOT_IDS = new Set(['videoseries', 'live_stream']);

/** «90», «90s», «1m30s», «1h2m3s» → seconds; anything else → 0 (the video plays from the beginning). */
function seconds(t: string | null): number {
  const m = /^(?:(\d{1,3})h)?(?:(\d{1,4})m)?(?:(\d{1,6})s?)?$/.exec(t ?? '');
  return m ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : 0;
}

/** A pasted YouTube link → the video; null when it is not a link to one video. */
export function parseVideo(text: string): Video | null {
  const s = text.trim();
  if (!s || s.length > MAX_LINK || /\s/.test(s)) return null;
  let u: URL;
  try { u = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(s) ? s : `https://${s}`); } catch { return null; }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password || u.port) return null;
  const path = u.pathname.split('/').filter(Boolean);
  let id: string | undefined; let short = false;
  if (SHORT_HOSTS.has(u.hostname)) id = path.length === 1 ? path[0] : undefined;
  else if (HOSTS.has(u.hostname)) {
    if (path.length === 1 && path[0] === 'watch') id = u.searchParams.get('v') ?? undefined;
    else if (path.length === 2 && ['shorts', 'live', 'embed', 'v'].includes(path[0])) { id = path[1]; short = path[0] === 'shorts'; }
  }
  if (!id || !ID.test(id) || NOT_IDS.has(id)) return null;
  const hash = new URLSearchParams(u.hash.slice(1));
  return { id, start: seconds(u.searchParams.get('t')) || seconds(u.searchParams.get('start')) || seconds(hash.get('t')), short };
}

/** The form's fields → the list to store: empty fields skipped, a repeated video kept at its first place. Errors name the field («video-<index>»). */
export function parseVideos(fields: string[]): Video[] {
  const out: Video[] = [];
  fields.forEach((f, i) => {
    if (!f.trim()) return;
    const v = parseVideo(f);
    if (!v) throw new DomainError('video', `Відео ${i + 1}: це не посилання на відео YouTube. Відкрийте відео, натисніть «Поділитися» і скопіюйте посилання`, 400, `video-${i}`);
    if (!out.some((x) => x.id === v.id)) out.push(v);
  });
  if (out.length > MAX_VIDEOS) throw new DomainError('videos', TOO_MANY_VIDEOS, 400, 'videos');
  return out;
}

/** The video on YouTube: the link under the player. */
export function watchUrl(v: Video): string {
  if (v.short) return `https://www.youtube.com/shorts/${v.id}${v.start ? `?t=${v.start}` : ''}`;
  return `https://www.youtube.com/watch?v=${v.id}${v.start ? `&t=${v.start}` : ''}`;
}
/** The text of a saved video in the form, short so that the id is visible on a phone. parseVideo() reads it back unchanged. */
export function linkText(v: Video): string {
  return `${v.short ? 'youtube.com/shorts/' : 'youtu.be/'}${v.id}${v.start ? `?t=${v.start}` : ''}`;
}
/** The player's address: inside the page on iPhone, never by itself, Ukrainian buttons, afterwards only videos of the same channel. */
export function embedUrl(v: Video): string {
  return `${PLAYER_ORIGIN}/embed/${v.id}?playsinline=1&rel=0&hl=uk${v.start ? `&start=${v.start}` : ''}`;
}

export function loadVideos(db: DB, cakeId: number): Video[] {
  return (db.prepare('SELECT video_id, start_s, is_short FROM recipe_videos WHERE cake_id = ? ORDER BY position').all(cakeId) as { video_id: string; start_s: number; is_short: number }[])
    .map((r) => ({ id: r.video_id, start: r.start_s, short: !!r.is_short }));
}
