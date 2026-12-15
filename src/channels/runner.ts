// Runs the Telegram and WhatsApp connections from their channel_login rows. Called every few seconds by the worker.
// Each press of «Підключити», «Почати знову» or «Відключити» has its own number (loginAttempt): a connection made for an
// older press is closed here, and until then it can no longer write anything (see guard() in live.ts).
import { getAdapter, setAdapter, unregisterChannel } from './registry.ts';
import { loginAttempt, shouldStartChannel, startTelegram, startWhatsApp, type LiveCtx } from './live.ts';
import type { ChannelAdapter } from './types.ts';
import { errCode, log } from '../lib/log.ts';

type Start = (ctx: LiveCtx) => Promise<ChannelAdapter | null>;

export function channelRunner(ctx: LiveCtx, starters: Record<string, Start> = { telegram: (c) => startTelegram(c), whatsapp: (c) => startWhatsApp(c) }): () => void {
  const running = new Map<string, number>(); // channel → the press it was started for
  return () => {
    const rows = ctx.db.prepare('SELECT l.channel, l.step, c.session_enc IS NOT NULL AS has_session FROM channel_login l LEFT JOIN channels c ON c.id = l.channel').all() as { channel: string; step: string; has_session: number }[];
    for (const { channel, step, has_session } of rows) {
      if (!starters[channel]) continue;
      const mine = loginAttempt(ctx.db, channel);
      if (running.has(channel) && running.get(channel) !== mine) {
        getAdapter(channel)?.close?.(); unregisterChannel(channel); running.delete(channel);
        if (step === 'stop') ctx.lost(channel, 'stopped');
      }
      if (running.has(channel) || !shouldStartChannel({ step, has_session })) continue;
      running.set(channel, mine);
      starters[channel](ctx).then((a) => {
        if (running.get(channel) !== mine) a?.close?.();
        else if (a) setAdapter(a);
        else running.delete(channel);
      }).catch((e) => {
        if (running.get(channel) === mine) running.delete(channel);
        if (loginAttempt(ctx.db, channel) !== mine) { log('channel_login_cancelled', { channel }); return; } // the owner's own choice, not a lost connection
        ctx.lost(channel, errCode(e));
        log('channel_start_failed', { channel, err: errCode(e), msg: String((e as { errorMessage?: string })?.errorMessage ?? (e as Error)?.message ?? '').slice(0, 80) });
      });
    }
  };
}
