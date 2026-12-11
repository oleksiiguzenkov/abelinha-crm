// One-off real-world check of the lidl.pt photo lookup (A38): three receipt names → query → best match on the live site.
// Usage: bash scripts/n22.sh npx tsx scripts/lidl-probe.ts   (3 requests, 1 per second, generic User-Agent, no personal data)
import Database from 'better-sqlite3';
import { LidlSite, searchQuery, rankCandidates } from '../src/integrations/lidlSite.ts';

const NAMES = ['MANTEIGA S/SAL 250G', 'FARINHA T65 1KG', 'OVOS L 10UN'];

async function main() {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE kv(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)');
  const site = new LidlSite(db as never);
  let ok = 0;
  for (const name of NAMES) {
    const q = searchQuery(name);
    const cands = await site.search(q);
    const { best } = rankCandidates(q, cands);
    if (best) ok++;
    console.log(`${name} → «${q}» → ${cands.length} tiles → ${best ? `${best.title} ${best.url} ${best.image}` : 'no match'}`);
  }
  console.log(`${ok}/${NAMES.length} matched`);
  process.exit(ok === NAMES.length ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(2); });
