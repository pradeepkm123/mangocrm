import rateLimit from 'express-rate-limit';
import multer from 'multer';
import env from '../../config/env.js';
import { validate } from '../../middleware/common.js';
import { ApiError, ok } from '../../utils/errors.js';
import { requirePartner } from '../partners/service.js';
import { requireCustomer } from '../mypages/auth.js';
import * as S from './service.js';
import { V } from './validators.js';

/**
 * Business conversations (brief 19.2; docs/CHANNEL_NETWORK_PLAN.md, I5): staff in Messages, partners
 * in the portal's Messages, end customers on their pages. service.js decides who may write to whom.
 */
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } });
const writeLimiter = rateLimit({ windowMs: 60_000, limit: env.isTest ? 10000 : 30, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: { code: 'RATE_LIMITED', message: 'Too many messages. Please wait a minute.' } } });
const q = (req) => req.valid?.query || req.query;
const created = (res, data) => ok(res, data, undefined, 201);
const PARTNER = requirePartner();
const FILE_TYPES = /^(image\/(jpeg|png|webp)|application\/pdf)$/;
const fileOnly = (req, _res, next) => (req.file && !FILE_TYPES.test(req.file.mimetype) ? next(ApiError.badRequest('Attach a photo (JPG, PNG or WebP) or a PDF')) : next());

/** Staff with any of the permissions that read a kind of conversation. */
const anyReader = (req, _res, next) => (['purchases.view', 'billing.view', 'warranty.view', 'services.view'].some((p) => req.ctx.permissions.has(p))
  ? next()
  : next(ApiError.forbidden('Missing permission: purchases.view, billing.view, warranty.view or services.view')));
anyReader.permissions = ['purchases.view', 'billing.view', 'warranty.view', 'services.view'];

const staff = (req) => S.readerOf(req.ctx);
const cust = (req) => S.readerOf(null, req.cust);

export default {
  key: 'conversations',
  publicRoutes(r) {
    // The end customer's conversations, on their pages (their own session).
    const C = [requireCustomer];
    r.get('/my/:slug/messages', ...C, validate({ query: V.contacts }), async (req, res) => ok(res, await S.list(cust(req), { q: q(req).q })));
    r.get('/my/:slug/messages/unread', ...C, async (req, res) => ok(res, await S.unread(cust(req))));
    r.get('/my/:slug/messages/contacts', ...C, validate({ query: V.contacts }), async (req, res) => ok(res, await S.contacts(cust(req), q(req))));
    r.post('/my/:slug/messages', ...C, writeLimiter, validate({ body: V.start }), async (req, res) => created(res, await S.start(cust(req), req.body)));
    r.get('/my/:slug/messages/:id', ...C, validate({ params: V.slugId }), async (req, res) => ok(res, await S.open(cust(req), req.params.id)));
    r.post('/my/:slug/messages/:id', ...C, writeLimiter, validate({ params: V.slugId, body: V.message }), async (req, res) => ok(res, await S.send(cust(req), req.params.id, req.body)));
  },
  routes(r) {
    // Staff.
    r.get('/conversations', anyReader, validate({ query: V.list }), async (req, res) => ok(res, await S.list(staff(req), q(req))));
    r.get('/conversations/unread', anyReader, async (req, res) => ok(res, await S.unread(staff(req))));
    r.get('/conversations/contacts', anyReader, validate({ query: V.contacts }), async (req, res) => ok(res, await S.contacts(staff(req), q(req))));
    r.post('/conversations', anyReader, writeLimiter, validate({ body: V.start }), async (req, res) => created(res, await S.start(staff(req), req.body)));
    r.get('/conversations/:id', anyReader, validate({ params: V.idParam }), async (req, res) => ok(res, await S.open(staff(req), req.params.id)));
    r.post('/conversations/:id/messages', anyReader, writeLimiter, validate({ params: V.idParam, body: V.message }), async (req, res) => ok(res, await S.send(staff(req), req.params.id, req.body)));

    // A partner's portal (messages.view; writing messages.manage: partners/staff.js RULES).
    r.get('/portal/messages', PARTNER, validate({ query: V.list }), async (req, res) => ok(res, await S.list(staff(req), q(req))));
    r.get('/portal/messages/unread', PARTNER, async (req, res) => ok(res, await S.unread(staff(req))));
    r.get('/portal/messages/contacts', PARTNER, validate({ query: V.contacts }), async (req, res) => ok(res, await S.contacts(staff(req), q(req))));
    r.post('/portal/messages', PARTNER, writeLimiter, validate({ body: V.start }), async (req, res) => created(res, await S.start(staff(req), req.body)));
    r.post('/portal/messages/files', PARTNER, upload.single('file'), fileOnly, async (req, res) => created(res, await S.upload(staff(req), req.file)));
    r.get('/portal/messages/:id', PARTNER, validate({ params: V.idParam }), async (req, res) => ok(res, await S.open(staff(req), req.params.id)));
    r.post('/portal/messages/:id', PARTNER, writeLimiter, validate({ params: V.idParam, body: V.message }), async (req, res) => ok(res, await S.send(staff(req), req.params.id, req.body)));
  },
};
