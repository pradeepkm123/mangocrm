import crypto from 'node:crypto';
import env from '../config/env.js';

/**
 * A "known device": a browser (or app) where this person has already signed in. After a successful sign-in the server leaves a
 * signed cookie for that one email, and from then on the limits that exist to slow a stranger (the failed-attempt limit of an email,
 * the lock after wrong passwords, the ceiling on one email's failures from everywhere) do not hold that device back. A stranger
 * who guesses at someone's password has no such cookie, so the person's own phone or laptop still signs in however many guesses
 * are being made at their account from elsewhere.
 *
 * The cookie proves nothing by itself: it never signs anyone in, the password is still needed. It is signed with the server's
 * refresh secret and bound to the email (a cookie of one email says nothing about another), it is HttpOnly, and it lasts
 * KNOWN_DEVICE_DAYS after the last sign-in. The name carries a short code of the email so that a browser used for several accounts
 * keeps one cookie each.
 */
export const KNOWN_DEVICE_DAYS = 180;

const sign = (label, text) => crypto.createHmac('sha256', env.JWT_REFRESH_SECRET).update(`${label}:${text}`).digest('base64url');
export const deviceCookieName = (email) => `kd_${sign('name', email).slice(0, 16)}`;

/** Remembers this device for `email` (already trimmed and in lower case). `options` are the cookie options of the refresh cookie (path, Secure, SameSite). */
export function rememberDevice(res, email, options = {}) {
  if (!email) return;
  const expires = Math.floor(Date.now() / 1000) + KNOWN_DEVICE_DAYS * 86400;
  res.cookie(deviceCookieName(email), `${expires}.${sign('value', `${email}:${expires}`)}`, { ...options, httpOnly: true, maxAge: KNOWN_DEVICE_DAYS * 864e5 });
}

/** True when the request carries the device cookie that a sign-in of `email` left (and it has not run out). */
export function isKnownDevice(req, email) {
  if (!email) return false;
  const value = req.cookies?.[deviceCookieName(email)];
  if (typeof value !== 'string') return false;
  const [expires, signature = ''] = value.split('.');
  if (!(Number(expires) > Date.now() / 1000)) return false;
  const want = Buffer.from(sign('value', `${email}:${expires}`));
  const got = Buffer.from(signature);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
