import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const read = (f: string) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('compose_valid_no_80_443', () => {
  const y = read('docker-compose.yml');
  assert.match(y, /^\s{2}web:/m); assert.match(y, /^\s{2}worker:/m);
  assert.ok(!/["\s-](0\.0\.0\.0:)?(80|443):/.test(y), 'no host port 80/443');
  for (const m of y.matchAll(/-\s*"([^"]+)"/g)) if (/:\d+$/.test(m[1])) assert.match(m[1], /^127\.0\.0\.1:/, `port ${m[1]} bound to loopback`);
  assert.match(read('OPERATOR.md'), /reverse_proxy 127\.0\.0\.1:3010/);
  assert.match(read('deploy/Caddyfile.snippet'), /reverse_proxy 127\.0\.0\.1:3010/);
  // docker compose config, when docker is available here
  let out = '';
  try { out = execFileSync('docker', ['compose', '-f', 'docker-compose.yml', '--env-file', '/dev/null', 'config', '--no-interpolate', '--quiet'], { cwd: new URL('..', import.meta.url), stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, COMPOSE_DISABLE_ENV_FILE: '1' } }).toString(); }
  catch (e) {
    const msg = String((e as { stderr?: Buffer }).stderr ?? e);
    if (/ENOENT|not found|Cannot connect|is not a docker command/i.test(msg)) return; // no docker: static checks above stand
    if (/env file .*\.env not found/i.test(msg)) return; // .env is created on the server
    throw new Error(msg);
  }
  void out;
});

test('operator_privacy_section', () => {
  const o = read('OPERATOR.md');
  for (const h of ['Record of processing', 'Privacy notice for clients', 'Privacy policy text for the Meta app']) assert.ok(o.includes(h), h);
  for (const w of ['Purpose', 'Retention', 'Data subjects', 'Recipients', 'Transfers', '24 months', '30 days']) assert.ok(o.includes(w), w);
  assert.match(o, /\*\*Português\*\*[\s\S]*apaguemos[\s\S]*CNPD/);
  assert.match(o, /\*\*English\*\*[\s\S]*erased[\s\S]*CNPD/);
  assert.match(o, /Data deletion requests/);
});
