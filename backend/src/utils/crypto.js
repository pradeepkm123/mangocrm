import crypto from 'node:crypto';
import env from '../config/env.js';

const key = () => Buffer.from(env.ENCRYPTION_KEY, 'hex');

/** AES-256-GCM. Output: base64(iv | tag | ciphertext). Used for provider credentials at rest. */
export function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}

export function decrypt(blob) {
  if (!blob) return null;
  const b = Buffer.from(blob, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', key(), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

/** HMAC-SHA256 (base64url) keyed with ENCRYPTION_KEY, for signed URLs and webhook tokens. */
export function sign(data) {
  return crypto.createHmac('sha256', key()).update(String(data)).digest('base64url');
}

export function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export const randomToken = (bytes = 24) => crypto.randomBytes(bytes).toString('base64url');
export const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
/** SHA-256 (hex) of raw bytes: an uploaded file's fingerprint (the same file twice has the same one). */
export const sha256Buffer = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
