import { test } from 'node:test';
import assert from 'node:assert/strict';
import { web, ORIGIN } from './webkit.ts';
import { talk } from './chatkit.ts';
import { PUBLIC_ROUTES, FORM_LIMIT } from '../src/web/app.ts';
import { cleanText } from '../src/domain/orders.ts';
import { clientIp, netOf } from '../src/web/security.ts';

const fill = (url: string) => url.replace(/:[a-z]+/g, '1').replace('*', 'x');

test('all_routes_require_auth', async () => {
  const w = await web({ login: false });
  let checked = 0;
  for (const r of w.app.routeTable) {
    const url = fill(r.url);
    const pub = PUBLIC_ROUTES.has(r.url) || r.url.startsWith('/static/');
    if (pub) continue;
    const res = await w.app.inject({ method: r.method as 'GET', url, headers: { origin: ORIGIN } });
    if (r.method === 'GET') assert.equal(res.statusCode, 303, `${r.method} ${r.url}`), assert.match(String(res.headers.location), /^\/login/);
    else assert.equal(res.statusCode, 401, `${r.method} ${r.url}`);
    checked++;
  }
  assert.ok(checked > 60, `walked ${checked} routes`);
  assert.deepEqual([...PUBLIC_ROUTES].sort(), ['/favicon.ico', '/healthz', '/login', '/login/code', '/login/recovery', '/manifest.webmanifest', '/static/*', '/sw.js', '/webhooks/instagram'].sort());
});

test('csrf_rules', async () => {
  const w = await web();
  const ok = await w.post('/notifications/read-all', {});
  assert.equal(ok.status, 303);
  assert.equal((await w.post('/notifications/read-all', {}, { origin: null })).status, 403, 'no Origin and no Sec-Fetch-Site');
  assert.equal((await w.post('/notifications/read-all', {}, { origin: 'null' })).status, 403, 'Origin: null');
  assert.equal((await w.post('/notifications/read-all', {}, { origin: 'https://evil.example' })).status, 403);
  const sfs = await w.app.inject({ method: 'POST', url: '/notifications/read-all', headers: { cookie: w.cookie, 'sec-fetch-site': 'cross-site', 'content-type': 'application/x-www-form-urlencoded' }, payload: '' });
  assert.equal(sfs.statusCode, 403);
  const same = await w.app.inject({ method: 'POST', url: '/notifications/read-all', headers: { cookie: w.cookie, 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded' }, payload: '' });
  assert.equal(same.statusCode, 303);
});

test('method_not_allowed', async () => {
  const w = await web();
  const r = await w.app.inject({ method: 'DELETE', url: '/orders', headers: { cookie: w.cookie, origin: ORIGIN } });
  assert.equal(r.statusCode, 405); assert.match(String(r.headers.allow), /GET/);
  // GET never changes state: reading a chat does not clear unread
  const chatId = talk(w.db, 'whatsapp', [['in', 'Olá']]);
  await w.get(`/chats/${chatId}`);
  assert.equal((w.db.prepare('SELECT unread FROM chats WHERE id = ?').get(chatId) as { unread: number }).unread, 1);
  for (const r2 of w.app.routeTable.filter((x) => x.method === 'GET')) assert.ok(!/\/(delete|erase|send|apply|confirm|reject|snooze|unmerge|read-all|accept|accept-all|mark)$/.test(r2.url), `GET ${r2.url} looks like an action`);
});

test('body_limits_and_text_rules', async () => {
  const w = await web();
  const big = await w.app.inject({ method: 'POST', url: '/orders', headers: { cookie: w.cookie, origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' }, payload: 'notes=' + 'a'.repeat(FORM_LIMIT + 10) });
  assert.equal(big.statusCode, 413);
  const bad = await w.app.inject({ method: 'POST', url: '/__nope', headers: { cookie: w.cookie, origin: ORIGIN, 'content-type': 'application/json' }, payload: '{bad' });
  assert.ok([400, 404].includes(bad.statusCode));
  const intl = 'Bolo de chocolate \u{1F382} \u2014 \u0406\u0440\u0438\u043D\u0430, caf\u00E9 com a\u00E7\u00FAcar, e\u0301';
  assert.equal(cleanText(intl, 200, 'notes'), intl.normalize('NFC'), 'Ukrainian, Portuguese, emoji and combining marks accepted');
  assert.throws(() => cleanText('a\u0007b', 200, 'notes'));
});

test('chat_text_escaped', async () => {
  const w = await web();
  const id = talk(w.db, 'telegram', [['in', '<script>alert(1)</script><img src=x onerror=alert(2)>']], { title: '<b>Evil</b>' });
  const r = await w.get(`/chats/${id}`);
  assert.equal(r.status, 200);
  assert.ok(!r.body.includes('<script>alert(1)'), 'script not raw'); assert.ok(r.body.includes('&lt;script&gt;'));
  assert.ok(!r.body.includes('<b>Evil</b>'));
  const s = await w.get(`/chats?q=${encodeURIComponent("' OR 1=1 --")}`);
  assert.equal(s.status, 200); assert.ok(!s.body.includes('Evil'), 'parameterised LIKE finds nothing');
});

test('headers', async () => {
  const w = await web();
  for (const url of ['/', '/login', '/orders']) {
    const r = await w.app.inject({ method: 'GET', url, headers: { cookie: url === '/login' ? '' : w.cookie } });
    assert.match(String(r.headers['content-security-policy']), /frame-ancestors 'none'/);
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
    assert.equal(r.headers['referrer-policy'], 'same-origin');
    assert.equal(r.headers['cache-control'], 'no-store', url);
  }
});

test('healthz', async () => {
  const w = await web({ login: false });
  const r = await w.app.inject({ method: 'GET', url: '/healthz' });
  assert.equal(r.statusCode, 200);
  const j = JSON.parse(r.body);
  assert.equal(j.db, 'ok'); assert.equal(j.worker, 'never');
  assert.ok(!/Ana|password|\+351/.test(r.body));
  w.db.prepare("INSERT INTO heartbeats(name, at) VALUES ('worker', ?)").run(Date.now());
});

test('trusted_proxy_ip', () => {
  assert.equal(clientIp('172.18.0.2', '203.0.113.9', ['172.18.0.2']), '203.0.113.9');
  assert.equal(clientIp('198.51.100.7', '203.0.113.9', ['172.18.0.2']), '198.51.100.7', 'untrusted peer: header ignored');
  // CIDR (deploy: Caddy runs in Docker on iip_iip, 172.18.0.0/16, with a changing address)
  assert.equal(clientIp('172.18.0.7', '203.0.113.9', ['172.18.0.0/16']), '203.0.113.9');
  assert.equal(clientIp('::ffff:172.18.3.4', '203.0.113.9', ['172.18.0.0/16']), '203.0.113.9', 'IPv4-mapped peer');
  assert.equal(clientIp('172.19.0.7', '203.0.113.9', ['172.18.0.0/16']), '172.19.0.7', 'outside the range: header ignored');
  assert.equal(clientIp('172.18.0.7', '203.0.113.9, 172.18.0.5', ['172.18.0.0/16']), '203.0.113.9', 'trusted hops skipped');
  assert.equal(clientIp('172.18.0.7', '203.0.113.9', ['172.18.0.0/99', 'nonsense/8', '']), '172.18.0.7', 'malformed ranges trust nothing');
  assert.equal(clientIp('2001:db8::5', '203.0.113.9', ['2001:db8::/32']), '203.0.113.9', 'IPv6 range');
  assert.equal(clientIp('10.0.0.1', '203.0.113.9', ['2001:db8::/32']), '10.0.0.1', 'family mismatch');
  assert.equal(clientIp('198.51.100.7', '203.0.113.9', ['172.18.0.0/']), '198.51.100.7', 'empty prefix is not /0');
  assert.equal(clientIp('172.18.0.7', '203.0.113.9', ['172.18.0.0/ 16', '172.18.0.0/1x']), '172.18.0.7', 'junk prefix trusts nothing');
  assert.equal(clientIp('172.18.0.7', 'evil, 203.0.113.9', ['172.18.0.0/16']), '203.0.113.9', 'rightmost untrusted address wins');
  assert.equal(clientIp('172.18.0.7', '203.0.113.9, not-an-ip', ['172.18.0.0/16']), '172.18.0.7', 'non-address hop: header ignored');
  assert.equal(clientIp('172.18.0.2', '1.1.1.1, 203.0.113.9', ['172.18.0.2']), '203.0.113.9', 'rightmost hop');
  assert.equal(netOf('2001:db8:1:2:3:4:5:6'), netOf('2001:db8:1:2:ffff::1'), 'same /64');
});

test('upload_type_sniffing', async () => {
  const w = await web();
  const up = async (url: string, name: string, buf: Buffer, type = 'application/octet-stream') => {
    const b = '----abx';
    const payload = Buffer.concat([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\n`), buf, Buffer.from(`\r\n--${b}--\r\n`)]);
    return w.app.inject({ method: 'POST', url, headers: { cookie: w.cookie, origin: ORIGIN, 'content-type': `multipart/form-data; boundary=${b}` }, payload });
  };
  assert.equal((await up('/receipts', 'x.pdf', Buffer.from('MZ\x90\x00 not a pdf'), 'application/pdf')).statusCode, 415, 'extension and type lie');
  assert.equal((await up('/receipts', 'x.html', Buffer.from('<html><script>1</script>'), 'text/html')).statusCode, 415);
  const ok = await up('/receipts', 'r.pdf', Buffer.from('%PDF-1.4 test'), 'application/pdf');
  assert.equal(ok.statusCode, 303);
  const id = Number(/receipts\/(\d+)/.exec(String(ok.headers.location))![1]);
  const file = (w.db.prepare('SELECT file_path FROM receipts WHERE id = ?').get(id) as { file_path: string }).file_path;
  const m = await w.get(`/media/${file}`);
  assert.equal(m.status, 200); assert.match(String(m.headers['cache-control']), /no-store/);
  assert.equal((await w.app.inject({ method: 'GET', url: `/media/${file}` })).statusCode, 303, 'no session → login');
  assert.equal((await w.get('/static/../data/x')).status === 200, false);
  assert.equal((await up('/more/import', 'c.json', Buffer.from('%PDF-1.4'), 'application/json')).statusCode, 415);
});
