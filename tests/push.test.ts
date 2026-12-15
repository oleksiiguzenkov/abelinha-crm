import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, NOW } from './helpers.ts';
import { saveSubscription, sendPending, type PushSub } from '../src/jobs/push.ts';
import { notify } from '../src/domain/notify.ts';
import { counts } from '../src/web/views/common.ts';
import { talk } from './chatkit.ts';

test('expired_subscription_removed', async () => {
  const db = freshDb();
  const gone = { endpoint: 'https://web.push.apple.com/gone', p256dh: 'BKey1', auth: 'a1' };
  const live = { endpoint: 'https://fcm.googleapis.com/fcm/send/live', p256dh: 'BKey2', auth: 'a2' };
  saveSubscription(db, gone, NOW); saveSubscription(db, live, NOW);
  saveSubscription(db, live, NOW); // re-subscribe is an upsert
  assert.throws(() => saveSubscription(db, { endpoint: 'http://insecure', p256dh: 'k', auth: 'a' }, NOW));
  assert.throws(() => saveSubscription(db, { endpoint: 'https://x', p256dh: '', auth: 'a' }, NOW));
  notify(db, { dedupe: 'n1', kind: 'weight', title: 'Медовик видано?', body: 'Скільки важив?', link: '/orders/1/close' }, NOW);
  notify(db, { dedupe: 'n1', kind: 'weight', title: 'дубль', link: '/' }, NOW);
  const calls: { sub: PushSub; payload: string }[] = [];
  const sender = async (sub: PushSub, payload: string) => { calls.push({ sub, payload }); return sub.endpoint.endsWith('gone') ? 410 : 201; };
  assert.equal(await sendPending(db, sender), 1);
  assert.equal(calls.length, 2);
  const left = db.prepare('SELECT endpoint FROM push_subscriptions').all() as { endpoint: string }[];
  assert.deepEqual(left.map((r) => r.endpoint), [live.endpoint]);
  const p = JSON.parse(calls[0].payload) as { title: string; link: string; badge: number };
  assert.deepEqual([p.title, p.link, p.badge], ['Медовик видано?', '/orders/1/close', 0], 'the badge counts unread chats, not notifications');
  assert.equal(await sendPending(db, sender), 0, 'each notification is pushed once');
  // 404 is removed too
  notify(db, { dedupe: 'n2', kind: 'x', title: 't' }, NOW);
  assert.equal(await sendPending(db, async () => 404), 0);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').get() as { n: number }).n, 0);
});

test('push_badge_counts_unread_chats', async () => {
  const db = freshDb();
  saveSubscription(db, { endpoint: 'https://web.push.apple.com/x', p256dh: 'BKey1', auth: 'a1' }, NOW);
  // two chats under the same name stay two; three messages in one chat count once
  const a = talk(db, 'telegram', [['in', 'Olá'], ['in', 'Está aí?'], ['in', 'Bom dia']], { chat: 'a', title: 'Ana', backfill: false });
  talk(db, 'telegram', [['in', 'Olá']], { chat: 'b', title: 'Ana' });
  const hidden = talk(db, 'telegram', [['in', 'Olá']], { chat: 'c', title: 'Прихований' });
  const erased = talk(db, 'telegram', [['in', 'Olá']], { chat: 'd', title: 'Стертий' });
  talk(db, 'telegram', [['out', 'Olá']], { chat: 'e', title: 'Наш' });
  db.prepare('UPDATE chats SET hidden = 1 WHERE id = ?').run(hidden);
  db.prepare('UPDATE chats SET erased = 1 WHERE id = ?').run(erased);
  const badges = async (key: string) => {
    db.prepare('UPDATE notifications SET pushed = 1').run();
    notify(db, { dedupe: key, kind: 'weight', title: 'Вага?', link: '/' }, NOW);
    const got: number[] = [];
    await sendPending(db, async (_s, p) => { got.push((JSON.parse(p) as { badge: number }).badge); return 201; });
    assert.deepEqual(got, [counts(db).chats], 'the payload carries the number shown on «Чати»');
    return got[0];
  };
  assert.equal(await badges('k1'), 2);
  db.prepare('UPDATE chats SET unread = 0 WHERE id = ?').run(a);
  assert.equal(await badges('k2'), 1);
  db.prepare('UPDATE chats SET unread = 0').run();
  assert.equal(await badges('k3'), 0);
});
