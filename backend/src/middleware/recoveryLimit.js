import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import env from '../config/env.js';
import { emailKey } from './signInLimit.js';

/**
 * The limits on asking for a password-reset mail (POST /auth/forgot-password), counted apart from signing in.
 *
 *  - Per address: 20 requests per hour. Every request counts, whether the email has an account or not.
 *  - Per email: 3 requests per hour, from every address together. This is what stops someone from filling a person's mailbox with
 *    reset mails by asking again and again, from one address or many.
 *
 * These counters are their own: asking for a reset mail never counts against, and can never lock anyone out of, signing in (the
 * sign-in limits and the lock of middleware/signInLimit.js and services/sign-in-lock.js are not touched by this route), and the
 * other auth routes' allowance is not used up by it.
 *
 * Every email is counted the same way, with or without an account, and the refusal is the same plain message, so the limit never
 * tells whether an account exists. The refusal tells a real person to look in the inbox: the mails already sent still work (a reset
 * link is valid for an hour), so a stranger who uses up the per-email allowance cannot stop the person from resetting.
 *
 * Counts are kept in the memory of each server (docs/SCALING.md).
 */
export const RECOVERY_WINDOW_MS = 60 * 60 * 1000;
/** What the app enforces. */
export const RECOVERY_LIMITS = Object.freeze({ address: 20, email: 3 });
/** What is enforced now (tests, which ask for many reset mails from one address, run far above the app's limits and tighten them for their own checks). */
export const recoveryLimits = { address: env.isTest ? 1000 : RECOVERY_LIMITS.address, email: env.isTest ? 1000 : RECOVERY_LIMITS.email };

const refuse = (message) => (req, res) => {
  const wait = req.rateLimit?.resetTime ? Math.max(1, Math.ceil((req.rateLimit.resetTime.getTime() - Date.now()) / 1000)) : null;
  if (wait) res.set('Retry-After', String(wait));
  return res.status(429).json({ error: { code: 'RATE_LIMITED', message } });
};

export function createRecoveryLimiters(limits = recoveryLimits) {
  const common = { windowMs: RECOVERY_WINDOW_MS, standardHeaders: 'draft-7', legacyHeaders: false };
  return {
    byAddress: rateLimit({ ...common, limit: () => limits.address, keyGenerator: (req) => ipKeyGenerator(req.ip || ''), handler: refuse('Too many requests to reset a password from here. Please wait a while and try again.') }),
    byEmail: rateLimit({
      ...common,
      limit: () => limits.email,
      skip: (req) => emailKey(req) === null, // not an email: it fails validation and only the address counts
      keyGenerator: (req) => `email:${emailKey(req)}`,
      handler: refuse('A reset link has already been requested for this email several times. Please check your inbox (and spam folder), or try again in an hour.'),
      // The per-email header would show how many reset mails an email has been asked for: not for anyone to read.
      standardHeaders: false,
    }),
  };
}

export const recoveryLimiters = createRecoveryLimiters();
/** For POST /auth/forgot-password: the address first, so a request turned away there is not counted against the email. */
export const forgotPasswordLimit = [recoveryLimiters.byAddress, recoveryLimiters.byEmail];
