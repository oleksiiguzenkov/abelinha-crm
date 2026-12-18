// Абелінья against the REAL model, read-only: realistic phrases go through OpenAiBrain.understand (and .query for free questions)
// and the same routing the bee uses (src/voice/engine.ts voiceTurn); prints kind / action / her reply. Nothing is confirmed or run,
// and the database is an in-memory copy of the live one, so no row anywhere changes (the AI usage of these calls is not recorded).
//
// On the server, after deploy:  docker compose exec web node --import tsx scripts/voice-smoke.ts
// Extra phrases as arguments:   docker compose exec web node --import tsx scripts/voice-smoke.ts "Міра дала 20 євро"
// Costs a few cents of OpenAI (one or two small requests per phrase). Needs OPENAI_API_KEY and DATA_DIR as the app has them.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import { loadConfig, type Config } from '../src/config.ts';
import { pathsFor } from '../src/paths.ts';
import { OpenAiClient } from '../src/ai/openai.ts';
import { FakeAi } from '../src/ai/client.ts';
import { OpenAiBrain, type VoiceBrain } from '../src/voice/brain.ts';
import { Dialogues } from '../src/voice/dialogue.ts';
import { voiceTurn, type VoiceDeps, type Out } from '../src/voice/engine.ts';
import type { ElevenLabs } from '../src/voice/speech.ts';
import type { Intent } from '../src/voice/types.ts';
import type { QuerySpec } from '../src/voice/free.ts';
import { getSettings } from '../src/domain/settings.ts';
import { localDate } from '../src/lib/time.ts';
import type { Act } from '../src/voice/flow.ts';

/** single phrases; each starts a new conversation */
export const PHRASES = [
  // a synonym of a catalogue cake (owner 2026-12-18 17:10): must become «Червоний оксамит» when the catalogue has it
  'Створи замовлення на наступний вівторок для Марії, три кілограми червоного бархату',
  'Обіліня, що за торт ми сьогодні закрили.',
  'Абеліня, що сьогодні видали?',
  'Абелінья, які замовлення на завтра?',
  'Сьогодні отримала передоплату. Скільки вона складала?',
  'Скільки передоплат прийшло за тиждень?',
  'Скільки грошей я отримала за грудень?',
  'Хто ще не доплатив за грудень?',
  'Скільки медовиків цього місяця?',
  'Що треба купити на суботу?',
  'Скільки винна Міра?',
  'Що з замовленням Олени?',
  'Який виторг цього місяця?',
  'Скільки коштує масло?',
  'Запиши нове замовлення: медовик півтора кіло на суботу на третю.',
  'Олена закинула двадцять євро передоплати.',
  'Перенеси замовлення Міри на неділю.',
  'Додай у закупи харчову плівку.',
  'Яка завтра погода?',
  'Надрукуй мені чек.',
  'е-е-е м',
];
/** the owner's live dialogue (2026-12-18), one conversation */
export const DIALOGUE = ['Обіліня, що за торт ми сьогодні закрили.', 'Ти маєш знати, чи є це замовлення.', 'Не знаю.'];

/** Runs the phrases (each a new conversation) and the owner's dialogue against an in-memory copy of `file`; returns the printed lines. */
export async function smoke(file: string, cfg: Pick<Config, 'openaiKey' | 'openaiBaseUrl' | 'sttApiKey' | 'sttBaseUrl' | 'sttModel'>, o: { fetchFn?: typeof fetch; phrases?: string[]; print?: (l: string) => void } = {}): Promise<string[]> {
  const lines: string[] = [];
  const say = (l: string) => { lines.push(l); (o.print ?? console.log)(l); };
  const live = new Database(file, { readonly: true, fileMustExist: true });
  const bytes = live.serialize();
  // a WAL database copied into memory cannot be read until its header says rollback journal (bytes 18 and 19: 2 → 1)
  bytes[18] = 1; bytes[19] = 1;
  const db = new Database(bytes);
  live.close();
  db.pragma('foreign_keys = ON');
  const now = () => Date.now();
  const ai = new OpenAiClient(db, cfg, now, o.fetchFn ?? fetch);
  const real = new OpenAiBrain(ai);
  let lastI: Intent | null = null; let lastQ: QuerySpec | null = null;
  const brain: VoiceBrain = {
    transcribe: (b, m) => real.transcribe(b, m),
    understand: async (u, c) => { lastI = await real.understand(u, c); return lastI; },
    query: async (u, c) => { lastQ = await real.query(u, c); return lastQ; },
  };
  const v: VoiceDeps = { brain, eleven: null as unknown as ElevenLabs, store: new Dialogues() };
  const act = (): Act => {
    const t = now();
    return {
      db, now: t, today: localDate(t), settings: getSettings(db), ai: new FakeAi(db, now), secretKey: Buffer.alloc(32),
      lidlPlus: () => { throw new Error('read-only smoke: Lidl Plus is not called'); }, mediaDir: '/nonexistent',
    };
  };
  const show = (phrase: string, r: Out | Error) => {
    say(`\n» ${phrase}`);
    if (r instanceof Error) { say(`  ERROR ${r.name}: ${r.message}`); return; }
    const i = lastI as Intent | null;
    say(`  kind=${i?.kind ?? '-'} action=${i?.action ?? '-'}${lastQ ? ` query=${JSON.stringify(lastQ)}` : ''}`);
    say(`  ← ${r.say}${r.listen ? '  [listens]' : ''}`);
    if (r.choices?.length) say(`  choices: ${r.choices.map((c) => c.label).join(' | ')}`);
    if (r.card) say(`  card (NOT confirmed): ${r.card.title} — ${r.card.lines.join('; ')}`);
    if (r.info) say(`  info: ${r.info.title} — ${r.info.lines.slice(0, 5).join('; ')}${r.info.lines.length > 5 ? ' …' : ''}`);
  };
  const run = async (list: string[], one: boolean) => {
    let dlg = v.store.open('smoke', now());
    for (const p of list) {
      if (one) dlg = v.store.open('smoke', now());
      lastI = null; lastQ = null;
      try { show(p, await voiceTurn(v, act(), dlg, p)); } catch (e) { show(p, e as Error); }
    }
  };
  say(`Абелінья smoke — ${new Date().toISOString()} — read-only copy of ${file}`);
  await run(o.phrases ?? PHRASES, true);
  if (!o.phrases) { say("\n=== the owner's dialogue (one conversation) ==="); await run(DIALOGUE, false); }
  db.close();
  return lines;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cfg = loadConfig();
  if (cfg.fakes) { console.error('ABELINHA_FAKES=1: this script is for the real model'); process.exit(1); }
  const file = pathsFor(cfg.dataDir).dbFile;
  if (!fs.existsSync(file)) { console.error(`No database at ${file}`); process.exit(1); }
  const extra = process.argv.slice(2);
  await smoke(file, cfg, { phrases: extra.length ? extra : undefined });
}
