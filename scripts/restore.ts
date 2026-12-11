// Restore a backup into DATA_DIR, then re-apply the erasure ledger before anything is served (A90).
// Usage: stop web and worker, then: docker compose run --rm web npm run restore -- /data/backups/backup-2026-12-10.abk
import fs from 'node:fs';
import { loadConfig } from '../src/config.ts';
import { openDb, migrate } from '../src/db/index.ts';
import { pathsFor } from '../src/paths.ts';
import { restoreBackup } from '../src/jobs/maintenance.ts';
import { reapplyLedger } from '../src/domain/privacy.ts';
import { deriveKey } from '../src/lib/crypto.ts';

const file = process.argv[2];
if (!file || !fs.existsSync(file)) { console.error('Usage: npm run restore -- <backup file>'); process.exit(1); }
const cfg = loadConfig();
const p = pathsFor(cfg.dataDir);
// keep the ledger: it lives outside the backup and must survive the restore
const ledger = fs.existsSync(p.ledger) ? fs.readFileSync(p.ledger) : null;
restoreBackup(file, cfg.dataDir, deriveKey(cfg.appSecret, 'backup'));
if (ledger) fs.writeFileSync(p.ledger, ledger, { mode: 0o600 });
const db = openDb(p.dbFile);
migrate(db);
const n = reapplyLedger(db, { ledger: p.ledger, mediaDir: p.mediaDir });
db.close();
console.log(`Відновлено з ${file}. Повторно стерто записів: ${n}.`);
