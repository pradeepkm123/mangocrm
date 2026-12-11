import { z } from 'zod';
import rateLimit from 'express-rate-limit';
import env from '../../config/env.js';
import { validate } from '../../middleware/common.js';
import { ok } from '../../utils/errors.js';
import * as G from './service.js';
import { MODES, LANGS } from './model.js';

const KEY = z.string().trim().min(3).max(200).regex(/^[a-z-]+:[A-Za-z0-9:_-]+$/, 'Unknown recommendation');
const WALK_ID = z.string().trim().min(2).max(60).regex(/^[a-z0-9-]+$/);
const YMD = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const limiter = rateLimit({
  windowMs: 60_000, limit: env.isTest ? 10000 : 120, standardHeaders: 'draft-7', legacyHeaders: false,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many requests. Please wait a minute.' } },
});

/**
 * MangoFlo Guide: what to do now, why, where, and what comes next — for the signed-in person.
 *
 * No permission or plan feature of its own: every recommendation comes from a source that runs only
 * when the person could open its page (same permission, plan feature and record scope; see
 * sources.js), so nobody is guided to a record they cannot open. Settings, snoozes and walkthrough
 * progress belong to the person alone.
 */
export default {
  key: 'guide',
  paths: ['/guide'],
  routes(r) {
    r.get('/guide/today', limiter, async (req, res) => ok(res, await G.today(req.ctx)));
    r.get('/guide/day', limiter, validate({ query: z.object({ date: YMD.optional() }) }), async (req, res) => ok(res, await G.daySummary(req.ctx, req.valid.query)));
    r.post('/guide/snooze', limiter, validate({ body: z.object({ key: KEY, for: z.enum(['1h', '3h', 'tomorrow']) }) }), async (req, res) => ok(res, await G.snooze(req.ctx, req.body)));
    r.post('/guide/dismiss', limiter, validate({ body: z.object({ key: KEY }) }), async (req, res) => ok(res, await G.dismiss(req.ctx, req.body)));
    r.post('/guide/restore', limiter, validate({ body: z.object({ key: KEY }) }), async (req, res) => ok(res, await G.restore(req.ctx, req.body)));
    r.get('/guide/prefs', async (req, res) => ok(res, await G.getPrefs(req.ctx)));
    r.patch('/guide/prefs', validate({ body: z.object({ mode: z.enum(MODES).optional(), voice: z.boolean().optional(), lang: z.enum(LANGS).optional() }).strict() }), async (req, res) => ok(res, await G.setPrefs(req.ctx, req.body)));
    r.get('/guide/walkthroughs', async (req, res) => ok(res, await G.walkthroughs(req.ctx)));
    r.put('/guide/walkthroughs/:id', limiter, validate({
      params: z.object({ id: WALK_ID }),
      body: z.object({ step: z.number().int().min(0).max(100), status: z.enum(['active', 'paused', 'done', 'skipped']), path: z.string().max(200).regex(/^\/[A-Za-z0-9/_?=&%.-]*$/).optional().nullable() }).strict(),
    }), async (req, res) => ok(res, await G.saveWalkthrough(req.ctx, req.params.id, req.body)));
  },
};
