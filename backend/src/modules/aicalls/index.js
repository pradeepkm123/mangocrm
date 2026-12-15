import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { requirePerm as P } from '../../middleware/auth.js';
import { validate } from '../../middleware/common.js';
import env from '../../config/env.js';
import * as C from './controller.js';
import * as V from './validators.js';
import { tick } from './service.js';
import { seed } from './seed.js';

/** Bolna's call reports: generous (status changes come in bursts) but bounded per address. */
const hookLimiter = rateLimit({
  windowMs: 60_000,
  limit: env.isTest ? 100000 : 300,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(req.ip),
  message: { error: { code: 'RATE_LIMITED', message: 'Too many reports. Wait a minute.' } },
});

/**
 * AI calls: upload a list (Excel or CSV), see what the CRM knows about each person, and let the AI
 * assistant (the company's Bolna voice agent) phone them one at a time inside calling hours; each
 * call's transcript is read into notes, follow-ups and to-dos. Public: POST /ai-calls/hook/:token
 * (Bolna's call reports; the token is the company's private link). Plan feature `leads`.
 * Off unless AI_CALLS_ENABLED=true: then no route, call report, job or demo data of it exists.
 */
export default {
  key: 'aicalls',
  enabled: env.aiCallsEnabled,
  feature: 'leads',
  paths: ['/ai-calls'],
  wipe: [{ key: 'aicalls', label: 'AI call campaigns, calls & transcripts', models: ['AiCallCampaign', 'AiCallItem'] }],
  publicRoutes(r) {
    r.post('/ai-calls/hook/:token', hookLimiter, C.hook);
  },
  routes(r) {
    const manage = P('ai_calls.manage');
    r.get('/ai-calls/settings', manage, C.getSettings);
    r.put('/ai-calls/settings', manage, validate({ body: V.settings }), C.updateSettings);
    r.post('/ai-calls/settings/new-link', manage, C.newHook);
    r.post('/ai-calls/test-call', manage, validate({ body: V.testCall }), C.testCall);

    r.post('/ai-calls/preview', manage, validate({ body: V.preview }), C.preview);
    r.get('/ai-calls/campaigns', manage, validate({ query: V.list }), C.campaigns);
    r.post('/ai-calls/campaigns', manage, validate({ body: V.create }), C.createCampaign);
    r.get('/ai-calls/campaigns/:id', manage, C.campaign);
    r.get('/ai-calls/campaigns/:id/calls', manage, validate({ query: V.items }), C.items);
    r.post('/ai-calls/campaigns/:id/start', manage, C.start);
    r.post('/ai-calls/campaigns/:id/pause', manage, C.pause);
    r.post('/ai-calls/campaigns/:id/cancel', manage, C.cancel);
    r.delete('/ai-calls/campaigns/:id', manage, C.remove);

    r.get('/ai-calls/calls/:id', manage, C.item);
    r.post('/ai-calls/calls/:id/retry', manage, C.retry);
    r.post('/ai-calls/calls/:id/skip', manage, C.skip);

    r.get('/ai-calls/do-not-call', manage, validate({ query: V.optOut.list }), C.optOuts);
    r.post('/ai-calls/do-not-call', manage, validate({ body: V.optOut.create }), C.addOptOut);
    r.delete('/ai-calls/do-not-call/:id', manage, C.removeOptOut);
  },
  jobs: [
    // One call at a time per company, inside calling hours; also checks on calls that went quiet.
    { name: 'aicalls.tick', everyMs: 30_000, run: ({ tenantId, now }) => tick({ tenantId, now }) },
  ],
  seed,
};
