// Data layout under DATA_DIR (one volume): database, media, erasure ledger, backups.
import path from 'node:path';
import { DB_FILE } from './jobs/maintenance.ts';
import type { Paths } from './web/app.ts';

export function pathsFor(dataDir: string): Paths & { dbFile: string } {
  return { dataDir, mediaDir: path.join(dataDir, 'media'), ledger: path.join(dataDir, 'erasures.jsonl'), dbFile: path.join(dataDir, DB_FILE) };
}
