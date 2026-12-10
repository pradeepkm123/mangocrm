import { z } from 'zod';
import { FEATURES, PLANS, SELLABLE } from '../../config/permissions.js';
import { PlatformConfig } from '../../models/index.js';
import { requirePerm, requireSuperAdmin } from '../../middleware/auth.js';
import { validate } from '../../middleware/common.js';
import { ApiError, ok } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { fields } from '../../validators/index.js';
import { clearPlatformConfigCache, platformConfig, plansOn } from '../../services/plan.service.js';
import { SubscriptionPayment } from './model.js';
import { webhookSignatureValid } from './razorpay.js';
import * as svc from './service.js';

/**
 * Plan & subscription: trial and paid periods, module-by-module or whole-CRM pricing per user,
 * Razorpay checkout (only when configured), renewal requests to the platform owner, GST
 * invoices, expiry reminders, and the platform owner's prices and plan controls.
 * What an organization may use is decided in services/plan.service.js (entitlement).
 */
const { str, ymd, rupees, email, phone } = fields;
const gstin = z.string().trim().toUpperCase().regex(/^[0-9]{2}[A-Z0-9]{13}$/, 'GST number must be 15 characters').or(z.literal('')).optional();
const bill = z.object({ name: str(160).optional(), gstin, address: str(400).optional() }).optional();
const planBody = z.object({
  modules: z.array(z.enum(['all', ...SELLABLE.map((s) => s.key)])).min(1).max(10),
  seats: z.coerce.number().int().min(1).max(10000),
  months: z.coerce.number().int().min(1).max(36),
  bill,
  note: str(500).optional(),
});
const verifyBody = z.object({ razorpay_order_id: z.string().min(1).max(60), razorpay_payment_id: z.string().min(1).max(60), razorpay_signature: z.string().min(1).max(200) });
const configBody = z.object({
  pricing: z.object({
    perModule: rupees.optional(), attendance: rupees.optional(), wholeCrm: rupees.optional(),
    gstRate: z.coerce.number().min(0).max(28).optional(),
    months: z.array(z.coerce.number().int().min(1).max(36)).min(1).max(8).optional(),
  }).optional(),
  freeUsers: z.coerce.number().int().min(1).max(1000).optional(),
  trialDays: z.coerce.number().int().min(0).max(365).optional(),
  seller: z.object({
    name: str(160).optional(), gstin, address: str(400).optional(), state: str(60).optional(),
    email: email.or(z.literal('')).optional(), phone: phone.or(z.literal('')).optional(),
  }).optional(),
  invoicePrefix: z.string().trim().regex(/^[A-Za-z0-9-]{1,10}$/, 'Letters, numbers and - only').optional(),
  selfSignup: z.boolean().optional(),
  plans: z.boolean().optional(),
});
const setPlanBody = z.object({
  plan: z.enum(Object.keys(PLANS)),
  modules: z.array(z.enum(FEATURES)).max(FEATURES.length).optional(),
  seats: z.coerce.number().int().min(1).max(100000).nullable().optional(),
  until: ymd.nullable().optional(),
});
const approveBody = z.object({ amount: rupees.optional(), reference: str(120).optional(), note: str(500).optional() });
const rejectBody = z.object({ reason: str(300).optional() });
const renewalsQuery = z.object({ status: z.enum(['requested', 'paid', 'created', 'failed', 'cancelled', 'rejected', 'all']).optional() });

const admin = requirePerm('settings.manage');
/** A company's own plan pages exist only while the platform sells plans. */
const plansOnly = async (_req, _res, next) => {
  try { return plansOn(await platformConfig()) ? next() : next(ApiError.notFound('Plans and billing are switched off')); } catch (e) { return next(e); }
};

export default {
  key: 'subscription',
  paths: ['/subscription'],

  publicRoutes(r) {
    // Razorpay webhook: confirms payments even if the buyer closed the page before checkout returned.
    r.post('/subscription/webhook', async (req, res) => {
      if (!webhookSignatureValid(req.rawBody, req.get('x-razorpay-signature'))) return res.status(400).json({ error: { code: 'BAD_SIGNATURE', message: 'Invalid signature' } });
      const event = req.body?.event;
      const pay = req.body?.payload?.payment?.entity;
      if (['payment.captured', 'order.paid'].includes(event) && pay?.order_id) {
        const p = await SubscriptionPayment.findOne({ orderId: pay.order_id }).setOptions({ crossTenant: true });
        if (p && p.status === 'created') {
          try { await svc.settleRazorpay(p, pay.id); } catch (err) { logger.warn({ err, orderId: pay.order_id }, 'subscription webhook: could not settle'); }
        }
      }
      res.json({ ok: true });
    });
  },

  routes(r) {
    r.get('/subscription', admin, plansOnly, async (req, res) => ok(res, await svc.overview(req.ctx)));
    r.post('/subscription/order', admin, plansOnly, validate({ body: planBody }), async (req, res) => ok(res, await svc.createOrder(req.ctx, req.body), undefined, 201));
    r.post('/subscription/verify', admin, plansOnly, validate({ body: verifyBody }), async (req, res) => ok(res, await svc.verify(req.ctx, req.body)));
    r.post('/subscription/request', admin, plansOnly, validate({ body: planBody }), async (req, res) => ok(res, await svc.requestRenewal(req.ctx, req.body), undefined, 201));
    r.delete('/subscription/request/:id', admin, plansOnly, async (req, res) => ok(res, await svc.cancelRequest(req.ctx, req.params.id)));
    r.get('/subscription/invoices/:id', admin, plansOnly, async (req, res) => ok(res, await svc.invoice(req.ctx, req.params.id)));

    // Platform owner
    r.get('/platform/plan-config', requireSuperAdmin, async (_req, res) => ok(res, await svc.getConfig()));
    r.put('/platform/plan-config', requireSuperAdmin, validate({ body: configBody }), async (req, res) => ok(res, await svc.updateConfig(req.ctx, req.body)));
    r.get('/platform/renewals', requireSuperAdmin, validate({ query: renewalsQuery }), async (req, res) => ok(res, await svc.renewals(req.valid.query)));
    r.post('/platform/renewals/:id/approve', requireSuperAdmin, validate({ body: approveBody }), async (req, res) => ok(res, await svc.approveRequest(req.ctx, req.params.id, req.body)));
    r.post('/platform/renewals/:id/reject', requireSuperAdmin, validate({ body: rejectBody }), async (req, res) => ok(res, await svc.rejectRequest(req.ctx, req.params.id, req.body)));
    r.get('/platform/tenants/:id/payments', requireSuperAdmin, async (req, res) => ok(res, await svc.tenantPayments(req.params.id)));
    r.put('/platform/tenants/:id/plan', requireSuperAdmin, validate({ body: setPlanBody }), async (req, res) => ok(res, await svc.setTenantPlan(req.ctx, req.params.id, req.body)));
    r.get('/platform/invoices/:id', requireSuperAdmin, async (req, res) => ok(res, await svc.invoice(req.ctx, req.params.id, { platform: true })));
  },

  jobs: [{ name: 'plan-expiry-reminders', everyMs: 6 * 3600_000, run: ({ tenantId, now }) => svc.remindExpiry(tenantId, now) }],

  // Demo only: sample prices so the Plan page can be tried. Real prices are set in the owner console.
  async seed() {
    const cfg = await PlatformConfig.findOne({ key: 'main' });
    if (cfg?.pricing?.wholeCrm || cfg?.pricing?.perModule) return;
    await PlatformConfig.updateOne({ key: 'main' }, { $set: { 'pricing.perModule': 29900, 'pricing.attendance': 10000, 'pricing.wholeCrm': 49900, 'seller.name': 'MangoFlo' } }, { upsert: true });
    clearPlatformConfigCache();
  },
};
