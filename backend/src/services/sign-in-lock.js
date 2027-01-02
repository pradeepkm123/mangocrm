import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { ipKeyGenerator } from 'express-rate-limit';
import env from '../config/env.js';

/**
 * The lock after wrong passwords (and wrong sign-in codes), kept per EMAIL AND ADDRESS, not per account.
 *
 * It used to lock the account: five wrong passwords from anywhere and the person could not sign in for 15 minutes, even with the
 * right password. That lets a stranger who only knows an email address keep the person out for ever (five guesses every 15
 * minutes). Now the five failures, and the lock they cause, belong to the pair (this email, this address): the stranger locks
 * only their own address out of that email, and the person on their own address, or on a device they have signed in from
 * before (middleware/known-device.js), is not touched. An email with no account is counted and locked in the same way, so that
 * the answers never tell whether an account exists.
 *
 * The row is the only state, in the database, so every server sees the same lock. It lives until the lock or the failure window ends
 * (TTL on expireAt). Guessing at one account from many addresses at once is slowed by the ceiling of middleware/signInLimit.js.
 */
export const LOCK_AFTER = 5;
export const LOCK_MINUTES = 15;
const WINDOW_MS = LOCK_MINUTES * 60_000;

const schema = new mongoose.Schema({
  _id: { type: String }, // a code of (email, address)
  emailHash: { type: String, index: true }, // a code of the email alone: who is locked somewhere (the Team page)
  failed: { type: Number, default: 0 },
  lockedUntil: { type: Date, default: null },
  expireAt: { type: Date },
}, { versionKey: false });
schema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });
export const SignInLock = mongoose.models.SignInLock || mongoose.model('SignInLock', schema);

const code = (text) => crypto.createHmac('sha256', env.JWT_REFRESH_SECRET).update(`sign-in-lock:${text}`).digest('hex').slice(0, 40);
/** The address a request comes from, as the limits count it (an IPv6 address counts as its /56). */
export const addressKey = (ip) => ipKeyGenerator(ip || '');
const emailCode = (email) => code(`email:${email}`);
const pairId = (email, ip) => code(`pair:${email}|${addressKey(ip)}`);

/** When the lock on this email from this address ends, or null when there is none now. */
export async function lockedUntil(email, ip) {
  const row = await SignInLock.findById(pairId(email, ip)).lean();
  return row?.lockedUntil && row.lockedUntil > new Date() ? row.lockedUntil : null;
}

/**
 * Counts one wrong password or code of this email from this address. The fifth locks the pair; the end of the lock is returned then
 * (null otherwise). The count is one update, so two wrong guesses at the same moment are both counted.
 */
export async function recordFailure(email, ip, now = new Date()) {
  const _id = pairId(email, ip);
  const row = await SignInLock.findOneAndUpdate(
    { _id },
    [{ $set: {
      failed: { $add: [{ $cond: [{ $gt: ['$expireAt', now] }, { $ifNull: ['$failed', 0] }, 0] }, 1] },
      lockedUntil: { $cond: [{ $gt: ['$expireAt', now] }, { $ifNull: ['$lockedUntil', null] }, null] },
      expireAt: new Date(now.getTime() + WINDOW_MS),
      emailHash: emailCode(email),
    } }],
    { upsert: true, returnDocument: 'after', updatePipeline: true },
  ).lean();
  if (row.failed < LOCK_AFTER) return null;
  const until = new Date(now.getTime() + WINDOW_MS);
  const locked = await SignInLock.updateOne({ _id, failed: { $gte: LOCK_AFTER } }, { $set: { lockedUntil: until, failed: 0, expireAt: until } });
  return locked.modifiedCount ? until : (await lockedUntil(email, ip));
}

/** A successful sign-in clears what this address had against this email. */
export async function clearFailures(email, ip) {
  await SignInLock.deleteOne({ _id: pairId(email, ip) });
}

/** A password reset by the person's own email link clears every address's count and lock on that email. */
export async function clearAll(email) {
  await SignInLock.deleteMany({ emailHash: emailCode(email) });
}

/** Of these emails, those that some address is locked out of right now. */
export async function lockedAmong(emails) {
  const byCode = new Map(emails.map((e) => [emailCode(e), e]));
  const hit = await SignInLock.distinct('emailHash', { emailHash: { $in: [...byCode.keys()] }, lockedUntil: { $gt: new Date() } });
  return new Set(hit.map((h) => byCode.get(h)));
}
