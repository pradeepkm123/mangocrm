import crypto from 'node:crypto';

/**
 * Time-based one-time codes (RFC 6238 over RFC 4226), the kind authenticator apps make: HMAC-SHA1,
 * 30-second steps, 6 digits. The shared key is given to the app as base32 (RFC 4648, no padding).
 */
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const STEP_SECONDS = 30;

export function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text) {
  const clean = String(text).toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) throw new Error('Not a base32 key');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** A new shared key: 20 random bytes (160 bits, as RFC 4226 recommends), in base32. */
export const newSecret = () => base32Encode(crypto.randomBytes(20));

/** The code for one counter value (RFC 4226 dynamic truncation). */
export function hotp(key, counter, digits = 6) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', key).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 10 ** digits).padStart(digits, '0');
}

export const stepAt = (ms = Date.now()) => Math.floor(ms / 1000 / STEP_SECONDS);
export const totp = (secret, ms = Date.now(), digits = 6) => hotp(base32Decode(secret), stepAt(ms), digits);

/**
 * Checks a 6-digit code against the steps around now (one either side, for clocks a little apart).
 * Returns the step it matched, or null. A step at or before `after` is refused: a code is used once.
 */
export function verifyTotp(secret, code, { ms = Date.now(), window = 1, after = -1 } = {}) {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const key = base32Decode(secret);
  const now = stepAt(ms);
  for (let d = -window; d <= window; d += 1) {
    const step = now + d;
    if (step <= after) continue;
    const want = hotp(key, step);
    if (crypto.timingSafeEqual(Buffer.from(want), Buffer.from(c))) return step;
  }
  return null;
}

/** The link an authenticator app reads from the QR code (Key Uri Format). */
export function otpauthUrl({ secret, account, issuer }) {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${STEP_SECONDS}`;
}
