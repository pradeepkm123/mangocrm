import jwt from 'jsonwebtoken';
import { ipKeyGenerator } from 'express-rate-limit';
import env from '../config/env.js';

/**
 * Who a request counts against in the general API allowance.
 *
 * A request with a valid access token counts against that person, so an office whose staff share one
 * public address does not share one allowance (every open page of every colleague refreshes its
 * counts whenever anything changes). Anything else (no token, an expired or forged one, the sign-in
 * and refresh calls) counts against the address. The token is checked here, not merely read, so
 * nobody can pick another person's allowance by naming them.
 */
export function apiRateKey(req) {
  const h = req.headers?.authorization;
  if (typeof h === 'string' && h.startsWith('Bearer ')) {
    try {
      const p = jwt.verify(h.slice(7), env.JWT_ACCESS_SECRET, { algorithms: ['HS256'] });
      if (p?.sub && p?.tid) return `u:${p.tid}:${p.sub}`;
    } catch {
      /* not a valid token: counted by address below */
    }
  }
  return `ip:${ipKeyGenerator(req.ip || '')}`;
}

/** A signed-in person's allowance a minute, and an address's (no token) allowance a minute. */
export const PERSON_LIMIT = 1200;
export const ADDRESS_LIMIT = 600;
export const apiRateLimit = (req) => (env.isTest ? 100000 : apiRateKey(req).startsWith('u:') ? PERSON_LIMIT : ADDRESS_LIMIT);
