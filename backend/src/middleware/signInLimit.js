import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import env from '../config/env.js';
import { isKnownDevice } from './known-device.js';

/**
 * The limits on signing in, counted on FAILED attempts only, and built so that a stranger who knows only someone's email
 * address cannot keep that person out.
 *
 *  - Per address: 30 failed attempts per 15 minutes. An office whose staff share one public address signs in all morning;
 *    only the failures count, so a shift starting at nine does not lock the last to arrive out.
 *  - Per email AND address: 10 failed attempts per 15 minutes for one email from one address. One staff member who keeps
 *    mistyping their own password stops only themselves, on that address, never a colleague; a stranger guessing at the account
 *    stops only their own address. (The same pair also locks after five wrong passwords, services/sign-in-lock.js.)
 *  - Per email, from every address together: a ceiling of 100 failed attempts per 15 minutes that only SLOWS. Past it, each
 *    further attempt at that email waits a little longer (a step a second, up to ten seconds) before it is looked at; nothing is
 *    refused, so a guessing run spread over many addresses is made slow without the person being shut out.
 *  - A known device (middleware/known-device.js: a browser the person has signed in from before) is never held back by the
 *    per-email-and-address limit or the ceiling, nor by the lock. It still counts in the per-address limit, which is about
 *    addresses, not accounts.
 *
 * A successful sign-in (status below 400) is not counted and locks nobody. A request that one of the limits itself turned away
 * (429) is not counted by the others: a request that never reached the password check is not a guess, and otherwise a stranger
 * could use up a colleague's allowance just by naming their email after exhausting their own address. The second step of a
 * sign-in with two-factor on (the code) counts failures per address only: its challenge is one-time and voided by the lock.
 *
 * Never tells whether an email has an account: every email, real or not, is counted and answered alike.
 *
 * Counts are kept in the memory of each server (docs/SCALING.md): with several servers every limit here is multiplied by their
 * number. The lock after five wrong passwords is in the database and is shared.
 *
 * The other auth routes keep their own counters (routes/index.js authLimiter; the password reset mail, middleware/recoveryLimit.js).
 */

export const WINDOW_MS = 15 * 60 * 1000;
/** What the app enforces. */
export const SIGN_IN_LIMITS = Object.freeze({ address: 30, pair: 10, ceiling: 100 });
/** How the ceiling slows: each failed attempt over it waits one step longer than the last, up to the most. */
export const SLOW_DOWN = Object.freeze({ stepMs: 1000, maxMs: 10_000 });
/** What is enforced now: tests, which sign in all day from one address, run with limits far above those of the app (and tighten them for their own checks). */
const relaxed = (n) => (env.isTest ? 1000 : n);
export const signInLimits = { address: relaxed(SIGN_IN_LIMITS.address), pair: relaxed(SIGN_IN_LIMITS.pair), ceiling: env.isTest ? 100_000 : SIGN_IN_LIMITS.ceiling, ...SLOW_DOWN };

const MESSAGE = { error: { code: 'RATE_LIMITED', message: 'Too many attempts. Please wait a few minutes.' } };
/** Most emails the ceiling follows at once; a flood of made-up emails cannot grow the server's memory past this. */
const MAX_TRACKED = 50_000;
const SWEEP_EVERY = 1024;

/** The email a sign-in names as the validator will read it (trimmed, lower case), or null when there is none to count (the request fails validation and is counted per address only). */
export function emailKey(req) {
  const raw = req.body?.email;
  if (typeof raw !== 'string') return null;
  const key = raw.trim().toLowerCase();
  return key && key.length <= 160 ? key : null;
}

/** What is not counted (express-rate-limit's "successful request"): below 400 is a success, and 429 is a request a limit turned away. Neither is a guess. */
const notAGuess = (_req, res) => res.statusCode < 400 || res.statusCode === 429;

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * The ceiling: counts the attempts at one email from every address and, past the limit, holds each further one back by a growing
 * wait. Known devices are not counted or held. The returned middleware has `reset()` and `count(email)` for tests and tooling.
 */
export function createCeiling(limits = signInLimits, wait = pause) {
  const seen = new Map(); // email -> { n, resetAt }
  const sweep = (now) => { for (const [k, v] of seen) if (v.resetAt <= now) seen.delete(k); };
  const middleware = async (req, res, next) => {
    const email = emailKey(req);
    if (email === null || isKnownDevice(req, email)) return next();
    const now = Date.now();
    let entry = seen.get(email);
    if (!entry || entry.resetAt <= now) {
      // Emails that have run out are dropped as new ones arrive (every SWEEP_EVERY new ones), and the table never passes MAX_TRACKED.
      if (!entry && ((seen.size + 1) % SWEEP_EVERY === 0 || seen.size >= MAX_TRACKED)) sweep(now);
      if (!entry && seen.size >= MAX_TRACKED) return next();
      entry = { n: 0, resetAt: now + WINDOW_MS };
      seen.set(email, entry);
    }
    entry.n += 1;
    const mine = entry;
    res.on('finish', () => { if (notAGuess(req, res)) mine.n = Math.max(0, mine.n - 1); });
    const over = mine.n - limits.ceiling;
    if (over > 0) {
      await wait(Math.min(limits.maxMs, over * limits.stepMs));
      if (res.destroyed) return undefined; // the caller gave up while waiting: no password check for nobody
    }
    return next();
  };
  middleware.reset = () => seen.clear();
  middleware.count = (email) => seen.get(email)?.n ?? 0;
  return middleware;
}

/** The limiters over `limits` (read on every request). Each instance has its own counts; the app uses the set below. */
export function createSignInLimiters(limits = signInLimits, wait = pause) {
  const common = { windowMs: WINDOW_MS, skipSuccessfulRequests: true, requestWasSuccessful: notAGuess, standardHeaders: 'draft-7', legacyHeaders: false, message: MESSAGE };
  const byAddress = rateLimit({ ...common, limit: () => limits.address, keyGenerator: (req) => ipKeyGenerator(req.ip || '') });
  const byPair = rateLimit({
    ...common,
    limit: () => limits.pair,
    skip: (req) => { const email = emailKey(req); return email === null || isKnownDevice(req, email); },
    keyGenerator: (req) => `pair:${emailKey(req)}|${ipKeyGenerator(req.ip || '')}`,
  });
  return { byAddress, byPair, ceiling: createCeiling(limits, wait) };
}

export const signInLimiters = createSignInLimiters();
/** Password sign-in, in this order: a request a limit turns away is not counted by the ones after it, and the ceiling only ever sees the attempts that get through. */
export const passwordSignInLimit = [signInLimiters.byPair, signInLimiters.byAddress, signInLimiters.ceiling];
/** The code step of a sign-in with two-factor on. */
export const codeSignInLimit = [signInLimiters.byAddress];
