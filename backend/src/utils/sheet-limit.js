import rateLimit from 'express-rate-limit';
import env from '../config/env.js';
import { apiRateKey } from '../middleware/rateKey.js';

/**
 * The limit on the sheet and PDF routes of the supplier-format invoice and the ledgers: 60 a minute for one person (a sheet or a
 * PDF is built from the records every time, so a loop of requests would cost the server real work). It counts a signed-in person
 * on their own, the way the general API allowance does (middleware/rateKey.js): an office whose staff share one public address, or
 * partners on one mobile network address, must not use up each other's minute. A request that has no valid token counts against
 * its address. Built like the portal upload limiter in modules/partners/index.js; the test runs lift it.
 * Use it on a route as `r.get(path, GUARD, sheetLimiter, validate(...), handler)`.
 * @param {number} limit requests a minute
 */
export const sheetLimit = (limit) =>
  rateLimit({
    windowMs: 60_000,
    limit,
    keyGenerator: apiRateKey,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many requests for a printout. Please wait a minute and try again.' } },
  });

export const sheetLimiter = sheetLimit(env.isTest ? 10000 : 60);
