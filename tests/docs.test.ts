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
  // the VPS Caddy runs in Docker (IIP): it reaches the web container by its alias on the shared network
  assert.match(read('OPERATOR.md'), /reverse_proxy abelinha-web:3000/);
  assert.match(read('deploy/Caddyfile.snippet'), /reverse_proxy abelinha-web:3000/);
  assert.match(y, /aliases: \[abelinha-web\]/);
  assert.match(y, /external: true/);
  assert.match(y, /max-size: "10m"/, 'container logs capped');
  assert.match(y, /worker:[\s\S]*healthcheck:[\s\S]*web:3000\/healthz[\s\S]*j\.worker==='ok'/, 'worker has its own healthcheck (no web server inside)');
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

test('no_anthropic_dependency', () => {
  const pkg = JSON.parse(read('package.json')) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
  assert.equal(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).some((d) => /anthropic/i.test(d)), false);
  assert.doesNotMatch(read('package-lock.json'), /@anthropic-ai/);
  const walk = (d: URL): URL[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(new URL(`${e.name}/`, d)) : [new URL(e.name, d)]);
  for (const f of walk(new URL('../src/', import.meta.url))) assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /@anthropic-ai|ANTHROPIC_API_KEY/, f.pathname);
});

test('docs_name_openai_processor', () => {
  const r = read('README.md'); const o = read('OPERATOR.md');
  assert.match(r, /\| `OPENAI_API_KEY` \| yes \|/);
  assert.doesNotMatch(r, /ANTHROPIC_API_KEY|Groq/);
  assert.doesNotMatch(r, /\| `STT_API_KEY` \| yes/);
  assert.doesNotMatch(o, /Anthropic|Groq/);
  const record = o.slice(o.indexOf('Record of processing'), o.indexOf('Privacy notice for clients'));
  assert.match(record, /OpenAI/); assert.match(record, /store: false/); assert.match(record, /30 days/); assert.match(record, /not used for training/);
  assert.match(record, /Transfers outside the EU \| OpenAI \(USA\)[^|]*Standard Contractual Clauses/);
  assert.match(o, /\*\*Português\*\*[\s\S]*IA \(OpenAI, EUA/);
  assert.match(o, /\*\*English\*\*[\s\S]*AI assistant \(OpenAI, USA/);
});

test('operator_guide_covers_iphone_app', () => {
  const o = read('OPERATOR.md');
  for (const w of ['На Початковий екран', 'Відкрити як вебпрограму', 'Увімкнути сповіщення', 'scripts/splash.ts', 'Phone check list']) assert.ok(o.includes(w), w);
  assert.match(o, /number on the icon[^\n]*chats with unread messages/i);
});
