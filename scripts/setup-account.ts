// One-time owner setup: sets the password and prints 10 recovery codes once.
// Usage: docker compose run --rm web npm run setup-account   (asks for the password twice)
import { createInterface } from 'node:readline/promises';
import { loadConfig } from '../src/config.ts';
import { openDb, migrate } from '../src/db/index.ts';
import { pathsFor } from '../src/paths.ts';
import { setupAccount, hasAccount, checkPasswordRules } from '../src/web/auth.ts';

const cfg = loadConfig();
const db = openDb(pathsFor(cfg.dataDir).dbFile);
migrate(db);
const rl = createInterface({ input: process.stdin, output: process.stdout });
if (hasAccount(db) && !process.argv.includes('--reset')) {
  console.log('Обліковий запис уже є. Щоб задати новий пароль і нові коди відновлення: npm run setup-account -- --reset');
  process.exit(1);
}
const p1 = await rl.question('Новий пароль (мінімум 12 символів): ');
const p2 = await rl.question('Ще раз: ');
rl.close();
if (p1 !== p2) { console.error('Паролі не збігаються.'); process.exit(1); }
try { checkPasswordRules(p1); } catch (e) { console.error((e as Error).message); process.exit(1); }
const codes = await setupAccount(db, p1, Date.now());
console.log('\nКоди відновлення (кожен діє один раз). Запишіть їх і збережіть офлайн:\n');
for (const c of codes) console.log('  ' + c);
console.log('\nУсі інші сеанси завершено.');
db.close();
