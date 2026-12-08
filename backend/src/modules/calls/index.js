import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { requirePerm as P } from '../../middleware/auth.js';
import { validate } from '../../middleware/common.js';
import { sha256 } from '../../utils/crypto.js';
import * as C from './controller.js';
import * as V from './validators.js';
import { deviceAuth, tokenFrom } from './service.js';
import { seed } from './seed.js';

/** Companion-app uploads: 30 requests a minute per device token (per IP without a token). */
export const INGEST_LIMIT = 30;
const ingestLimiter = rateLimit({
  windowMs: 60_000,
  limit: INGEST_LIMIT,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => {
    const t = tokenFrom(req);
    return t ? `dev:${sha256(t).slice(0, 24)}` : ipKeyGenerator(req.ip);
  },
  message: { error: { code: 'RATE_LIMITED', message: 'Too many uploads from this phone. Wait a minute and send the calls in one batch.' } },
});

/**
 * Call leads: phone call logs from staff phones (companion app, device tokens) or logged by hand,
 * reviewed into leads or ignored with a reason (manager approval for staff), missed calls listed
 * until someone calls back, per-staff SIM tracking, per-staff reports, and calling lists of
 * leads. Plan feature `leads`.
 */
export default {
  key: 'calls',
  wipe: [{ key: 'leads', models: ['CallLog', 'LeadList'] }], // call logs and calling lists go with "Leads"
  feature: 'leads',
  paths: ['/calls', '/lead-lists'],
  publicRoutes(r) {
    r.get('/calls/ingest', ingestLimiter, deviceAuth, C.deviceStatus);
    r.post('/calls/ingest', ingestLimiter, deviceAuth, validate({ body: V.ingest }), C.ingest);
  },
  routes(r) {
    const VIEW = P('calls.view');
    const MANAGE = P('calls.manage');
    r.get('/calls/settings', VIEW, C.settings);
    r.put('/calls/settings', MANAGE, validate({ body: V.settings }), C.updateSettings);
    r.get('/calls/devices', VIEW, C.devices);
    r.post('/calls/devices', VIEW, validate({ body: V.device }), C.registerDevice);
    r.delete('/calls/devices/:id', VIEW, C.revokeDevice);
    r.put('/calls/track/:userId', MANAGE, validate({ body: V.track }), C.setTrack);

    r.get('/calls', VIEW, validate({ query: V.q.list }), C.list);
    r.get('/calls/counts', VIEW, validate({ query: V.q.counts }), C.counts);
    r.get('/calls/report', VIEW, validate({ query: V.q.report }), C.report);
    r.get('/calls/report/export', VIEW, validate({ query: V.q.report }), C.exportReport);
    r.post('/calls', VIEW, validate({ body: V.manual }), C.logManual);
    r.delete('/calls/:id', VIEW, C.removeManual);
    r.post('/calls/:id/accept', VIEW, P('leads.create'), validate({ body: V.accept }), C.accept);
    r.post('/calls/:id/ignore', VIEW, validate({ body: V.ignore }), C.ignore);
    r.post('/calls/:id/decide', MANAGE, validate({ body: V.decide }), C.decide);
    r.post('/calls/:id/undo', VIEW, C.undo);
    r.post('/calls/:id/called-back', VIEW, C.calledBack);

    const LISTS = P('lead_lists.manage');
    r.get('/lead-lists', P('leads.view'), C.lists.list);
    r.post('/lead-lists/preview', LISTS, validate({ body: V.lists.preview }), C.lists.preview);
    r.post('/lead-lists', LISTS, validate({ body: V.lists.create }), C.lists.create);
    r.get('/lead-lists/:id', P('leads.view'), C.lists.get);
    r.patch('/lead-lists/:id', LISTS, validate({ body: V.lists.update }), C.lists.update);
    r.delete('/lead-lists/:id', LISTS, C.lists.remove);
    r.post('/lead-lists/:id/items', LISTS, validate({ body: V.lists.add }), C.lists.add);
    r.delete('/lead-lists/:id/items/:leadId', LISTS, C.lists.removeItem);
    r.patch('/lead-lists/:id/items/:leadId', P('leads.view'), validate({ body: V.lists.item }), C.lists.setItem);
  },
  seed,
};
