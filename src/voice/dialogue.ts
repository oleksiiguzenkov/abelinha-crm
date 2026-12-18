// Dialogues live only in this process's memory (plan C3): bound to the session, gone on confirm, cancel or 15 minutes idle.
// Nothing of a dialogue is written to the database, a file or a log.
import { randomBytes } from 'node:crypto';
import type { ActionName, Slots, Choice, Card, Done } from './types.ts';

export const IDLE_MS = 15 * 60_000;
export const RATE_WINDOW_MS = 10 * 60_000;
export const RATE_TURNS = 30;
export const RATE_SPEECH = 120;
const MAX_DIALOGUES = 200;

export interface Draft {
  action: ActionName; slots: Slots; picks: Record<string, number>; asked: string | null;
  choices: { key: string; list: Choice[] } | null;
  /** answers that did not fill the asked slot (owner 2026-12-18: no question loops; 2 misses → she stops) */
  misses?: number;
  /** what the open question asks (`stepKey`): the slot, or `choose:key:ids`; misses reset only when it changes */
  wanted?: string | null;
  /** said before the next step, e.g. which order she took by the date (owner 2026-12-18) */
  note?: string;
}
export interface Pending { token: string; card: Card; draft: Draft; run: (a: import('./flow.ts').Act, token: string) => Done | Promise<Done> }
export interface Dialogue {
  id: string; owner: string; lastAt: number; draft: Draft | null; pending: Pending | null;
  /** confirmed or cancelled: only its last words can still be spoken; a new turn opens a new dialogue */
  closed: boolean;
  /** her replies of this dialogue by turn id, for /voice/say (the browser never sends the text) */
  said: Map<string, string>;
}

export const newId = () => randomBytes(16).toString('hex');

export class Dialogues {
  private map = new Map<string, Dialogue>();
  private ended = new Map<string, string>();
  private used = new Map<string, { owner: string; at: number }>();
  private hits = new Map<string, number[]>();
  /** tests move the clock of this store only */
  skewMs = 0;

  open(owner: string, now: number): Dialogue {
    this.sweep(now);
    if (this.map.size >= MAX_DIALOGUES) { const oldest = [...this.map.values()].sort((a, b) => a.lastAt - b.lastAt)[0]; this.map.delete(oldest.id); }
    const d: Dialogue = { id: newId(), owner, lastAt: now + this.skewMs, draft: null, pending: null, said: new Map(), closed: false };
    this.map.set(d.id, d);
    return d;
  }
  /** the caller's own dialogue; 'expired' after 15 minutes idle; null when unknown or another session's */
  get(id: string, owner: string, now: number): Dialogue | 'expired' | null {
    const t = now + this.skewMs;
    const d = this.map.get(id);
    if (!d) return this.ended.get(id) === owner ? 'expired' : null;
    if (d.owner !== owner) return null;
    if (t - d.lastAt >= IDLE_MS) { this.end(d); return 'expired'; }
    d.lastAt = t;
    return d;
  }
  close(d: Dialogue): void {
    if (d.pending) this.used.set(d.pending.token, { owner: d.owner, at: d.lastAt });
    d.pending = null; d.draft = null; d.closed = true;
  }
  private end(d: Dialogue) {
    this.map.delete(d.id); this.ended.set(d.id, d.owner);
    if (this.ended.size > 1000) this.ended.delete(this.ended.keys().next().value!);
  }
  private sweep(now: number) {
    const t = now + this.skewMs;
    for (const d of this.map.values()) if (t - d.lastAt >= IDLE_MS) this.end(d);
    for (const [k, u] of this.used) if (t - u.at > 24 * 3600_000) this.used.delete(k);
  }
  /** The pending card with this token in one of the caller's dialogues; the token is spent at once (single use). */
  take(token: string, owner: string, now: number): { d: Dialogue; p: Pending } | 'used' | 'expired' | null {
    const t = now + this.skewMs;
    for (const d of this.map.values()) {
      if (d.owner !== owner || d.closed || d.pending?.token !== token) continue;
      if (t - d.lastAt >= IDLE_MS) { this.end(d); return 'expired'; }
      const p = d.pending; d.pending = null; d.lastAt = t;
      this.used.set(token, { owner, at: t });
      return { d, p };
    }
    const u = this.used.get(token);
    return u && u.owner === owner ? 'used' : null;
  }
  /** The run behind a taken card failed (refused or threw): the card and its token are usable again (review 1 F4). */
  release(d: Dialogue, p: Pending): void {
    this.used.delete(p.token);
    if (!d.closed && !d.pending) d.pending = p;
  }
  /** Replaces the card (an old token is spent). */
  setPending(d: Dialogue, p: Pending | null): void {
    if (d.pending) this.used.set(d.pending.token, { owner: d.owner, at: d.lastAt });
    d.pending = p;
  }
  /** Per-session limit: true when one more request fits in the window. */
  hit(owner: string, kind: 'turn' | 'say', now: number): boolean {
    const t = now + this.skewMs; const key = `${kind}:${owner}`; const max = kind === 'turn' ? RATE_TURNS : RATE_SPEECH;
    const list = (this.hits.get(key) ?? []).filter((x) => t - x < RATE_WINDOW_MS);
    if (list.length >= max) { this.hits.set(key, list); return false; }
    list.push(t); this.hits.set(key, list);
    return true;
  }
  /** for tests: how many dialogues are open */
  get size(): number { return this.map.size; }
  /** every text this store holds (tests prove nothing is kept after a dialogue) */
  texts(): string[] { return [...this.map.values()].flatMap((d) => [...d.said.values(), ...(d.pending ? [d.pending.card.title, ...d.pending.card.lines] : [])]); }
}
