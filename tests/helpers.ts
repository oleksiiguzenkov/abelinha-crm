import { openDb, type DB } from '../src/db/index.ts';
import { seedCatalog, createProduct, saveRecipe } from '../src/domain/catalog.ts';
import { zonedToUtc } from '../src/lib/time.ts';
import { setLogSink } from '../src/lib/log.ts';
import { ensureChannels } from '../src/channels/registry.ts';

setLogSink(() => {});

export const TEST_ENV: Record<string, string> = {
  NODE_ENV: 'test',
  ABELINHA_FAKES: '1',
  APP_SECRET_KEY: 'k3J9xQ2mV7pL5sT8wZ1nB4cF6hD0gR3yU9eA2iO5',
  SESSION_SECRET: 's8Fq2Lw9Zx4Cv7Bn1Mk5Hj3Gd6Sa0Pp2Oi8Uy4Tr',
  OPENAI_API_KEY: 'sk-proj-test-0123456789abcdefghij',
  TELEGRAM_API_ID: '2871043',
  TELEGRAM_API_HASH: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
  VAPID_PUBLIC_KEY: 'BOr8x0Vf4c3s2bN9q7m6k5j4h3g2f1e0d9c8b7a6Z5Y4X3W2V1U0T9S8R7Q6P5O4N3M2L1K0J9I8H7G6F5E4D3C2B1',
  VAPID_PRIVATE_KEY: 'p7r6i5v4a3t2e1k0e9y8x7w6v5u4',
  VAPID_SUBJECT: 'mailto:owner@abelinhafeliz.pt',
  PUBLIC_ORIGIN: 'http://localhost:3999',
  INSTAGRAM_APP_SECRET: 'igsecret_0123456789abcdef',
  INSTAGRAM_VERIFY_TOKEN: 'igverify_0123456789',
};

/** 2026-12-11 12:00 Lisbon */
export const NOW = zonedToUtc('2026-12-11', '12:00');
export const TODAY = '2026-12-11';

export function freshDb(): DB {
  const db = openDb(':memory:');
  ensureChannels(db);
  seedCatalog(db, NOW);
  return db;
}

export function cakeId(db: DB, slug: string): number {
  return (db.prepare('SELECT id FROM cakes WHERE slug = ?').get(slug) as { id: number }).id;
}

/** Napoleon recipe per 1 kg with priced products. */
export function withNapoleonRecipe(db: DB): { cake: number; butter: number; cream: number; eggs: number } {
  const cake = cakeId(db, 'napoleao-classico');
  const butter = createProduct(db, { name: 'Масло 82%', base_unit: 'g', pack_qty: 250, store: 'Lidl', price_cents: 249, price_date: '2026-12-01', group_name: 'Молочне' }, NOW);
  const cream = createProduct(db, { name: 'Вершки 35%', base_unit: 'ml', pack_qty: 200, store: 'Continente', price_cents: 119, price_date: '2026-12-01', group_name: 'Молочне' }, NOW);
  const eggs = createProduct(db, { name: 'Яйця L', base_unit: 'pcs', pack_qty: 10, store: 'Lidl', price_cents: 274, price_date: '2026-12-01', group_name: 'Яйця' }, NOW);
  saveRecipe(db, cake, {
    summary: 'Листкові коржі, заварний крем', bakeMinPerUnit: 46.6667, assemblyMinPerUnit: 30, steps: ['Спекти коржі', 'Зібрати'],
    items: [{ productId: butter, rawName: '', qty: 300 }, { productId: cream, rawName: '', qty: 300 }, { productId: eggs, rawName: '', qty: 5 }],
  }, { manual: true }, NOW);
  return { cake, butter, cream, eggs };
}

/** Analytics count only closed orders and cakes (owner 2026-12-14): mark everything open as done. */
export function closeAll(db: DB): void {
  db.prepare("UPDATE orders SET status = 'closed' WHERE status NOT IN ('cancelled', 'closed')").run();
  db.prepare("UPDATE bakes SET status = 'closed' WHERE status NOT IN ('cancelled', 'closed')").run();
}
