import { createCipheriv, createDecipheriv, createHash, randomBytes, hkdfSync, timingSafeEqual, randomInt } from 'node:crypto';

export function deriveKey(secret: string, purpose: string): Buffer {
  return Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'utf8'), Buffer.alloc(0), Buffer.from(purpose), 32));
}
export function encryptBuf(plain: Buffer, key: Buffer): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([Buffer.from('AB1'), iv, c.getAuthTag(), ct]);
}
export function decryptRaw(buf: Buffer, key: Buffer): Buffer {
  if (buf.subarray(0, 3).toString() !== 'AB1') throw new Error('bad box');
  const iv = buf.subarray(3, 15); const tag = buf.subarray(15, 31); const ct = buf.subarray(31);
  const d = createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]);
}
export function encrypt(plain: string, key: Buffer): string {
  return 'v1.' + encryptBuf(Buffer.from(plain, 'utf8'), key).toString('base64');
}
export function decrypt(box: string, key: Buffer): string {
  if (!box.startsWith('v1.')) throw new Error('bad box');
  return decryptRaw(Buffer.from(box.slice(3), 'base64'), key).toString('utf8');
}
export function sha256(s: string | Buffer): string { return createHash('sha256').update(s).digest('hex'); }
export function token(bytes = 32): string { return randomBytes(bytes).toString('base64url'); }
export function digits(n: number): string { let s = ''; for (let i = 0; i < n; i++) s += randomInt(10); return s; }
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a); const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}
