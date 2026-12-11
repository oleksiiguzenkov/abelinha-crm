// Content-hashed static URLs. Every page links /static/app.css?v=<hash>, so a deploy that changes the CSS
// or JS changes the URL: neither the browser cache nor an old service worker can hand new HTML an old file.
// The service worker's cache name comes from the same build hash, so a new deploy also evicts the old cache.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public');
/** files linked from HTML with a version; the service worker precaches these */
export const VERSIONED = ['app.css', 'app.js'] as const;

const sha = (b: Buffer | string): string => crypto.createHash('sha256').update(b).digest('hex').slice(0, 10);

const fileHash: Record<string, string> = {};
for (const f of VERSIONED) fileHash[f] = sha(fs.readFileSync(path.join(PUBLIC, f)));
const swSource = fs.readFileSync(path.join(PUBLIC, 'sw.js'), 'utf8');

/** one hash for the whole build: the versioned files plus the service worker itself */
export const BUILD = sha(VERSIONED.map((f) => fileHash[f]).join('.') + sha(swSource));

/** `/static/app.css?v=1a2b3c4d5e` for a versioned file; other files keep their plain path */
export function asset(file: string): string {
  const h = fileHash[file];
  return h ? `/static/${file}?v=${h}` : `/static/${file}`;
}

/** the service worker with its build hash and versioned shell filled in */
export function serviceWorkerSource(): string {
  return swSource
    .replace("'__BUILD__'", JSON.stringify(BUILD))
    .replace("['__VERSIONED__']", JSON.stringify(VERSIONED.map(asset)));
}
