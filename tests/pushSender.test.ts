import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateVAPIDKeys } from 'web-push';
import { webPushSender } from '../src/jobs/push.ts';

// Regression: the worker crashed at start because web-push 4 has no default export.
test('real_web_push_sender_builds_with_vapid_keys', async () => {
  const k = generateVAPIDKeys();
  const send = await webPushSender({ publicKey: k.publicKey, privateKey: k.privateKey, subject: 'https://crm.example.test' });
  assert.equal(typeof send, 'function');
});
