import rateLimit from 'express-rate-limit';
import multer from 'multer';
import env from '../../config/env.js';
import { validate } from '../../middleware/common.js';
import { requirePerm as P } from '../../middleware/auth.js';
import { ok } from '../../utils/errors.js';
import { Tenant } from '../../models/index.js';
import { tenantStore } from '../../utils/tenantContext.js';
import { requirePartner } from '../partners/service.js';
import * as A from './auth.js';
import * as S from './service.js';
import * as R from './requests.js';
import { invoicePdf } from './pdf.js';
import { V } from './validators.js';

/**
 * The end customer's pages (docs/CHANNEL_NETWORK_PLAN.md, I4), at /my/<company>: sign in with a
 * one-time code by SMS or email, My products with their warranty, Product registration, the public
 * warranty check, My invoices as PDFs, service requests and how they are going, notifications and the
 * profile. They have their own session (auth.js), so they are mounted before the staff session; the
 * Super Admin opens them (Customer requests › Your customers’ pages). The requests are handled by the dealer that
 * sold the unit, in its portal, or by the company's service team (Customer requests).
 */
const limiter = (limit, windowMs = 60_000) => rateLimit({
  windowMs, limit: env.isTest ? 10000 : limit, standardHeaders: 'draft-7', legacyHeaders: false,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many requests. Please wait a few minutes.' } },
});
const codeLimiter = limiter(10, 15 * 60_000);
const signLimiter = limiter(30, 15 * 60_000);
const lookupLimiter = limiter(30);
const pageLimiter = limiter(120);
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1 } });

const q = (req) => req.valid?.query || req.query;
const created = (res, data) => ok(res, data, undefined, 201);
const C = [pageLimiter, A.requireCustomer];
const slug = validate({ params: V.slug });
const slugId = validate({ params: V.slugId });
const DEALER = requirePartner('dealer');

export default {
  key: 'mypages',
  publicRoutes(r) {
    R.listen();
    // Open to anyone: which company, and how its customers can get a code.
    r.get('/my/:slug', lookupLimiter, slug, async (req, res) => {
      const { tenant } = await A.companyOf(req.params.slug);
      const ways = await tenantStore.run({ tenantId: tenant._id }, () => A.codeChannels({ tenantId: tenant._id }));
      ok(res, { company: { name: tenant.name, phone: tenant.settings?.phone || '', email: tenant.settings?.email || '' }, signIn: ways });
    });
    r.post('/my/:slug/code', codeLimiter, slug, validate({ body: V.code }), async (req, res) => ok(res, await A.requestCode(req.params.slug, req.body, req)));
    r.post('/my/:slug/sign-in', signLimiter, slug, validate({ body: V.signIn }), async (req, res) => ok(res, await A.signIn(req.params.slug, req.body, req)));
    r.get('/my/:slug/warranty/:serial', lookupLimiter, validate({ params: V.slugSerial }), async (req, res) => {
      const { tenant } = await A.companyOf(req.params.slug);
      ok(res, await tenantStore.run({ tenantId: tenant._id }, () => S.verify(tenant, req.params.serial)));
    });

    // Signed in.
    r.get('/my/:slug/me', ...C, async (req, res) => ok(res, await S.profile(req.cust)));
    r.patch('/my/:slug/me', ...C, validate({ body: V.profile }), async (req, res) => ok(res, await S.updateProfile(req.cust, req.body)));
    r.post('/my/:slug/sign-out', ...C, async (req, res) => ok(res, await A.signOutEverywhere(req.cust)));
    r.get('/my/:slug/products', ...C, async (req, res) => ok(res, await S.products(req.cust)));
    r.post('/my/:slug/products/register', ...C, validate({ body: V.register }), async (req, res) => ok(res, await S.register(req.cust, req.body)));
    r.get('/my/:slug/invoices', ...C, async (req, res) => ok(res, await S.invoices(req.cust)));
    r.get('/my/:slug/invoices/:id/pdf', ...C, slugId, async (req, res) => {
      const { sale, shop } = await S.invoice(req.cust, req.params.id);
      const buf = await invoicePdf(req.cust.tenant._id, sale, shop);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `${req.query.download === '1' ? 'attachment' : 'inline'}; filename="${sale.number.replace(/[^A-Za-z0-9_-]+/g, '-')}.pdf"`);
      res.send(buf);
    });
    r.get('/my/:slug/requests', ...C, async (req, res) => ok(res, await S.myRequests(req.cust)));
    r.get('/my/:slug/requests/:id', ...C, slugId, async (req, res) => ok(res, await S.myRequest(req.cust, req.params.id)));
    r.post('/my/:slug/requests', ...C, validate({ body: V.request }), async (req, res) => created(res, await S.createRequest(req.cust, req.body)));
    r.post('/my/:slug/files', ...C, upload.single('file'), async (req, res) => created(res, await S.upload(req.cust, req.file)));
    r.get('/my/:slug/notices', ...C, async (req, res) => ok(res, await S.notices(req.cust)));
    r.post('/my/:slug/notices/read', ...C, async (req, res) => ok(res, await S.readNotices(req.cust)));
  },
  routes(r) {
    // The Super Admin opens the pages and sees the link to give customers.
    r.get('/settings/customer-pages', P('settings.manage'), async (req, res) => {
      const [s, ways] = await Promise.all([A.loadPageSettings(req.ctx), A.codeChannels(req.ctx)]);
      const t = await Tenant.findOne({ _id: req.ctx.tenantId }).select('slug').lean();
      ok(res, { ...s, link: `${env.APP_URL}/my/${t.slug}`, signIn: ways });
    });
    r.put('/settings/customer-pages', P('settings.manage'), validate({ body: V.settings }), async (req, res) => ok(res, await A.savePageSettings(req.ctx, req.body)));

    // The company's service team.
    r.get('/customer-requests', P('services.view'), validate({ query: V.list }), async (req, res) => ok(res, await R.companyRequests(req.ctx, q(req))));
    r.post('/customer-requests/:id/ticket', P('services.create'), validate({ params: V.idParam, body: V.claim }), async (req, res) => ok(res, await R.ticketFromRequest(req.ctx, req.params.id, req.body)));
    r.post('/customer-requests/:id/close', P('services.edit'), validate({ params: V.idParam, body: V.close }), async (req, res) => ok(res, await R.closeRequest(req.ctx, req.params.id, req.body)));

    // The dealer that sold the unit, in its portal (Warranty › Customer requests).
    r.get('/portal/trade/customer-requests', DEALER, validate({ query: V.list }), async (req, res) => ok(res, await R.dealerRequests(req.ctx, q(req))));
    r.post('/portal/trade/customer-requests/:id/claim', DEALER, validate({ params: V.idParam, body: V.claim }), async (req, res) => ok(res, await R.claimFromRequest(req.ctx, req.params.id, req.body)));
    r.post('/portal/trade/customer-requests/:id/close', DEALER, validate({ params: V.idParam, body: V.close }), async (req, res) => ok(res, await R.closeRequest(req.ctx, req.params.id, req.body)));
  },
};
