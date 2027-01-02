import mongoose from 'mongoose';
import env from '../../config/env.js';
import { Tenant, User, PlatformConfig } from '../../models/index.js';
import { permissionFilter } from '../../services/access.service.js';
import { PLANS, SELLABLE, FEATURES } from '../../config/permissions.js';
import { SubscriptionPayment } from './model.js';
import { quote, pricingSet, fromTotal, financialYear } from './pricing.js';
import { rzp, razorpayOn, razorpayKeyId, checkoutSignatureValid } from './razorpay.js';
import { entitlement, platformConfig, clearPlatformConfigCache, addDays, addMonths, todayIst } from '../../services/plan.service.js';
import { notify } from '../../services/notification.service.js';
import { judge } from '../../services/notification-guard.js';
import { audit } from '../../services/audit.service.js';
import { sendMail } from '../../utils/mailer.js';
import { assertId } from '../../middleware/auth.js';
import { ApiError } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';

const X = { crossTenant: true };
const inr = (paise) => `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
const planLabel = (p) => (p.all ? 'Whole CRM' : SELLABLE.filter((s) => p.modules?.includes(s.key)).map((s) => s.label).join(', '));

const activeUsers = (tenantId) => User.countDocuments({ tenantId, status: 'active' }).setOptions(X);

/** Users of a tenant who manage its settings (they get plan reminders). */
async function tenantAdmins(tenantId) {
  return User.find({ tenantId, status: 'active', ...(await permissionFilter(tenantId, 'settings.manage', X)) }).select('_id name email').setOptions(X);
}
const platformOwners = () => User.find({ platformRole: 'superadmin', status: 'active' }).select('_id tenantId').setOptions(X);

export function publicPayment(p) {
  const j = p.toJSON ? p.toJSON() : p;
  return {
    id: j.id || String(j._id), status: j.status, method: j.method, all: j.all, modules: j.modules, label: planLabel(j),
    seats: j.seats, months: j.months, quote: j.quote, bill: j.bill, invoiceNo: j.invoiceNo, paidAt: j.paidAt,
    periodFrom: j.periodFrom, paidUntil: j.paidUntil, note: j.note, createdAt: j.createdAt,
  };
}

function billDefaults(tenant) {
  const b = tenant.toObject().subscription?.bill || {};
  return { name: b.name || tenant.settings?.legalName || tenant.name, gstin: b.gstin || tenant.settings?.gstin || '', address: b.address || tenant.settings?.address || '' };
}

/** Plan page: current entitlement, prices, invoices, and how the organization can renew. */
export async function overview(ctx) {
  const [tenant, cfg, users, payments] = await Promise.all([
    Tenant.findById(ctx.tenantId), platformConfig(), activeUsers(ctx.tenantId),
    SubscriptionPayment.find({ tenantId: ctx.tenantId, status: { $in: ['paid', 'requested'] } }).sort({ createdAt: -1 }).limit(50),
  ]);
  const p = cfg.pricing || {};
  const s = cfg.seller || {};
  return {
    entitlement: entitlement(tenant, cfg),
    planName: PLANS[tenant.plan]?.name,
    users,
    pricing: { set: pricingSet(p), perModule: p.perModule || 0, attendance: p.attendance || 0, wholeCrm: p.wholeCrm || 0, gstRate: p.gstRate ?? 18, months: p.months?.length ? p.months : [1, 3, 6, 12], freeUsers: cfg.freeUsers },
    modules: SELLABLE,
    online: razorpayOn(),
    contact: { name: s.name || null, email: s.email || null, phone: s.phone || null },
    bill: billDefaults(tenant),
    current: tenant.plan === 'custom' ? tenant.subscription?.modules || [] : PLANS[tenant.plan]?.modules || [],
    payments: payments.filter((x) => x.status === 'paid').map(publicPayment),
    request: payments.find((x) => x.status === 'requested') ? publicPayment(payments.find((x) => x.status === 'requested')) : null,
  };
}

async function quoteFor(ctx, body) {
  const [cfg, users] = await Promise.all([platformConfig(), activeUsers(ctx.tenantId)]);
  return quote(cfg, { modules: body.modules, seats: body.seats, months: body.months, users });
}

/** Opens a Razorpay order for the chosen plan. The amount comes from the server's quote. */
export async function createOrder(ctx, body) {
  if (!razorpayOn()) throw new ApiError(409, 'PAYMENTS_NOT_CONFIGURED', 'Online payment is not set up yet. Send a renewal request instead.');
  const q = await quoteFor(ctx, body);
  const [tenant, me, cfg] = await Promise.all([Tenant.findById(ctx.tenantId), User.findById(ctx.userId), platformConfig()]);
  const p = await SubscriptionPayment.create({ tenantId: ctx.tenantId, status: 'created', method: 'razorpay', ...q, bill: body.bill, requestedBy: ctx.userId });
  try {
    const order = await rzp.createOrder({ amount: q.quote.total, receipt: String(p._id), notes: { tenant: String(ctx.tenantId), payment: String(p._id) } });
    p.orderId = order.id;
    await p.save();
  } catch (e) {
    p.status = 'failed';
    p.note = e.message;
    await p.save();
    throw e;
  }
  await audit(ctx, 'subscription.order', { entity: 'SubscriptionPayment', entityId: p._id, summary: `Opened payment ${inr(q.quote.total)} for ${planLabel(q)}` });
  return {
    id: String(p._id), key: razorpayKeyId(), orderId: p.orderId, amount: q.quote.total, currency: 'INR',
    name: cfg.seller?.name || 'Subscription', description: `${tenant.name} · ${q.seats} users · ${q.months} month${q.months > 1 ? 's' : ''}`,
    prefill: { name: me?.name, email: me?.email, contact: me?.phone },
  };
}

/**
 * Checks a Razorpay payment really is captured for this order and amount, capturing an authorized
 * one, then extends the plan. Used by the checkout handler and the webhook; safe to call twice.
 */
export async function settleRazorpay(payment, paymentId) {
  if (payment.status === 'paid') return payment;
  let rp = await rzp.fetchPayment(paymentId);
  if (rp.order_id !== payment.orderId || Number(rp.amount) !== payment.quote.total) throw ApiError.badRequest('This payment does not match the order');
  if (rp.status === 'authorized') rp = await rzp.capture(paymentId, payment.quote.total);
  if (rp.status !== 'captured') throw new ApiError(402, 'PAYMENT_NOT_CAPTURED', 'The payment has not gone through yet. If money was taken, it will be refunded by Razorpay or applied shortly.');
  return markPaid(payment._id, payment.tenantId, { paymentId });
}

export async function verify(ctx, { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature }) {
  const p = await SubscriptionPayment.findOne({ tenantId: ctx.tenantId, orderId });
  if (!p) throw ApiError.notFound('Payment not found');
  if (!checkoutSignatureValid(orderId, paymentId, signature)) throw ApiError.badRequest('Payment could not be verified');
  return publicPayment(await settleRazorpay(p, paymentId));
}

async function nextInvoiceNo(session, today) {
  const cfg = await PlatformConfig.findOneAndUpdate({ key: 'main' }, { $inc: { invoiceSeq: 1 } }, { returnDocument: 'after', upsert: true, session });
  return `${cfg.invoicePrefix || 'SUB'}/${financialYear(today)}/${String(cfg.invoiceSeq).padStart(4, '0')}`;
}

/**
 * Marks a payment paid and extends the organization's plan, in one transaction. Only a payment
 * still `created` or `requested` is applied, so a repeated call (webhook + checkout) changes nothing.
 * The new period starts the day after a running paid period ends, otherwise today.
 */
export async function markPaid(paymentId, tenantId, extra = {}) {
  const session = await mongoose.startSession();
  let result = null;
  let applied = false;
  try {
    await session.withTransaction(async () => {
      const now = new Date();
      const p = await SubscriptionPayment.findOneAndUpdate(
        { _id: paymentId, tenantId, status: { $in: ['created', 'requested'] } },
        { $set: { status: 'paid', paidAt: now, ...extra } },
        { returnDocument: 'after', session },
      ).setOptions(X);
      if (!p) { result = await SubscriptionPayment.findOne({ _id: paymentId, tenantId }).session(session).setOptions(X); applied = false; return; }
      const [tenant, cfg] = [await Tenant.findById(tenantId).session(session), await platformConfig()];
      const today = todayIst(now);
      const ent = entitlement(tenant, cfg, today);
      const start = ent.kind === 'paid' && ent.until >= today ? addDays(ent.until, 1) : today;
      const until = addDays(addMonths(start, p.months), -1);
      const prev = tenant.toObject().subscription || {};
      tenant.plan = p.all ? 'enterprise' : 'custom';
      tenant.subscription = { ...prev, until, seats: p.seats, modules: p.all ? undefined : p.modules, lastPaidAt: now, bill: p.bill?.name ? { name: p.bill.name, gstin: p.bill.gstin, address: p.bill.address } : prev.bill, remindedFor: undefined };
      await tenant.save({ session });
      p.periodFrom = start;
      p.paidUntil = until;
      p.invoiceNo = await nextInvoiceNo(session, today);
      await p.save({ session });
      result = p;
      applied = true;
    });
  } finally {
    await session.endSession();
  }
  if (applied) afterPaid(result).catch((err) => logger.warn({ err }, 'subscription: after-payment notices failed'));
  return result;
}

async function afterPaid(p) {
  const tenant = await Tenant.findById(p.tenantId);
  const text = `${planLabel(p)} for ${p.seats} users is active till ${p.paidUntil}. Invoice ${p.invoiceNo}, ${inr(p.quote.total)}.`;
  for (const a of await tenantAdmins(p.tenantId)) {
    await notify(p.tenantId, a._id, { type: 'plan', title: 'Plan renewed', body: text, link: '/plan' });
  }
  // The receipt by mail goes to the person who asked for the renewal, only while they may still be told of the plan: the bell's own check
  // (a live login of this company that manages its settings), so an account switched off or removed since, or no longer trusted with the plan, gets nothing.
  const payer = p.requestedBy && (await User.findById(p.requestedBy).setOptions(X));
  if (payer?.email && (await judge(p.tenantId, [payer._id], { type: 'plan', link: '/plan' })).get(String(payer._id))?.ok) {
    await sendMail({ to: payer.email, subject: `Payment received — invoice ${p.invoiceNo}`, text: `Thank you. ${text}` });
  }
  for (const o of await platformOwners()) {
    await notify(o.tenantId, o._id, { type: 'plan', title: `${tenant.name} paid ${inr(p.quote.total)}`, body: text, link: '/companies' });
  }
}

/** Without online payment: ask the platform owner to renew. Replaces an earlier open request. */
export async function requestRenewal(ctx, body) {
  const [cfg, users, tenant] = await Promise.all([platformConfig(), activeUsers(ctx.tenantId), Tenant.findById(ctx.tenantId)]);
  let q;
  if (pricingSet(cfg.pricing)) q = quote(cfg, { ...body, users });
  else {
    if (body.seats < users) throw ApiError.badRequest(`You have ${users} active users — choose at least ${users}`);
    const all = body.modules.includes('all');
    const picked = SELLABLE.filter((s) => body.modules.includes(s.key)).map((s) => s.key);
    if (!all && !picked.length) throw ApiError.badRequest('Choose at least one module');
    q = { all, modules: all ? [...FEATURES] : picked, seats: body.seats, months: body.months, quote: undefined };
  }
  await SubscriptionPayment.updateMany({ tenantId: ctx.tenantId, status: 'requested' }, { $set: { status: 'cancelled' } });
  const p = await SubscriptionPayment.create({ tenantId: ctx.tenantId, status: 'requested', method: 'manual', ...q, bill: body.bill, note: body.note, requestedBy: ctx.userId });
  await audit(ctx, 'subscription.request', { entity: 'SubscriptionPayment', entityId: p._id, summary: `Asked to renew: ${planLabel(q)}, ${q.seats} users, ${q.months} months` });
  for (const o of await platformOwners()) {
    await notify(o.tenantId, o._id, { type: 'plan', title: `${tenant.name} wants to renew`, body: `${planLabel(q)} · ${q.seats} users · ${q.months} month${q.months > 1 ? 's' : ''}${q.quote ? ` · ${inr(q.quote.total)}` : ''}`, link: '/companies' });
  }
  return publicPayment(p);
}

export async function cancelRequest(ctx, id) {
  const p = await SubscriptionPayment.findOneAndUpdate({ tenantId: ctx.tenantId, _id: assertId(id), status: 'requested' }, { $set: { status: 'cancelled' } }, { returnDocument: 'after' });
  if (!p) throw ApiError.notFound('No open request');
  return publicPayment(p);
}

/** Printable invoice data. Organizations see their own; the platform owner sees any. */
export async function invoice(ctx, id, { platform = false } = {}) {
  const filter = { _id: assertId(id), status: 'paid' };
  const p = platform ? await SubscriptionPayment.findOne(filter).setOptions(X) : await SubscriptionPayment.findOne({ ...filter, tenantId: ctx.tenantId });
  if (!p) throw ApiError.notFound('Invoice not found');
  const [tenant, cfg] = await Promise.all([Tenant.findById(p.tenantId), platformConfig()]);
  const seller = cfg.seller || {};
  const buyerGstin = p.bill?.gstin || '';
  const sellerCode = seller.gstin?.slice(0, 2);
  const intra = sellerCode && buyerGstin ? buyerGstin.slice(0, 2) === sellerCode
    : Boolean(seller.state && tenant.settings?.state && seller.state.toLowerCase() === tenant.settings.state.toLowerCase());
  const q = p.quote;
  const cgst = intra ? Math.round(q.gst / 2) : 0;
  return {
    ...publicPayment(p),
    seller: { name: seller.name || '', gstin: seller.gstin || '', address: seller.address || '', state: seller.state || '', email: seller.email || '', phone: seller.phone || '' },
    buyer: { name: p.bill?.name || tenant.name, gstin: buyerGstin, address: p.bill?.address || tenant.settings?.address || '' },
    tax: intra ? { cgst, sgst: q.gst - cgst, igst: 0 } : { cgst: 0, sgst: 0, igst: q.gst },
  };
}

// ---------- Platform owner ----------

export async function getConfig() {
  const cfg = await PlatformConfig.findOneAndUpdate({ key: 'main' }, { $setOnInsert: { key: 'main' } }, { upsert: true, returnDocument: 'after' });
  return { ...cfg.toJSON(), online: razorpayOn(), webhook: Boolean(env.RAZORPAY_WEBHOOK_SECRET) };
}

export async function updateConfig(ctx, data) {
  const $set = {};
  for (const [k, v] of Object.entries(data)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) for (const [kk, vv] of Object.entries(v)) $set[`${k}.${kk}`] = vv;
    else $set[k] = v;
  }
  await PlatformConfig.updateOne({ key: 'main' }, { $set }, { upsert: true });
  clearPlatformConfigCache();
  await audit(ctx, 'platform.plan_config', { entity: 'PlatformConfig', summary: `Updated plan prices / seller: ${Object.keys($set).join(', ')}` });
  return getConfig();
}

export async function renewals({ status = 'requested' } = {}) {
  const rows = await SubscriptionPayment.find(status === 'all' ? {} : { status }).sort({ createdAt: -1 }).limit(200).setOptions(X);
  const tenants = new Map((await Tenant.find({ _id: { $in: rows.map((r) => r.tenantId) } }).select('name')).map((t) => [String(t._id), t.name]));
  return rows.map((r) => ({ ...publicPayment(r), tenantId: String(r.tenantId), tenantName: tenants.get(String(r.tenantId)) || '—' }));
}

export async function tenantPayments(tenantId) {
  const rows = await SubscriptionPayment.find({ tenantId: assertId(tenantId) }).sort({ createdAt: -1 }).limit(100).setOptions(X);
  return rows.map(publicPayment);
}

/** Owner confirms an offline payment for a request: records the amount and extends the plan. */
export async function approveRequest(ctx, id, { amount, reference, note }) {
  const p = await SubscriptionPayment.findOne({ _id: assertId(id), status: 'requested' }).setOptions(X);
  if (!p) throw ApiError.notFound('No open request');
  const cfg = await platformConfig();
  const total = amount ?? p.quote?.total;
  if (!total) throw ApiError.badRequest('Enter the amount received');
  let q = p.quote?.toObject?.() || p.quote;
  if (amount != null || !q?.total) {
    const base = fromTotal(total, cfg.pricing?.gstRate ?? 18);
    q = { ...base, perUser: Math.round(base.subtotal / p.seats / p.months), monthly: Math.round(base.subtotal / p.months) };
  }
  const done = await markPaid(p._id, p.tenantId, { quote: q, reference, note: note ?? p.note, recordedBy: ctx.userId });
  await audit(ctx, 'platform.plan_payment', { entity: 'Tenant', entityId: p.tenantId, summary: `Recorded ${inr(q.total)} for ${planLabel(p)} · ${p.seats} users · ${p.months} months${reference ? ` (ref ${reference})` : ''}` });
  return publicPayment(done);
}

export async function rejectRequest(ctx, id, { reason }) {
  const p = await SubscriptionPayment.findOneAndUpdate({ _id: assertId(id), status: 'requested' }, { $set: { status: 'rejected', note: reason } }, { returnDocument: 'after' }).setOptions(X);
  if (!p) throw ApiError.notFound('No open request');
  for (const a of await tenantAdmins(p.tenantId)) {
    await notify(p.tenantId, a._id, { type: 'plan', title: 'Renewal request declined', body: reason || 'Please contact the platform owner.', link: '/plan' });
  }
  await audit(ctx, 'platform.plan_request_rejected', { entity: 'Tenant', entityId: p.tenantId, summary: `Declined renewal request${reason ? `: ${reason}` : ''}` });
  return publicPayment(p);
}

/** Owner sets a plan directly (complimentary period, correction). Records no payment. */
export async function setTenantPlan(ctx, id, { plan, modules, seats, until }) {
  const t = await Tenant.findById(assertId(id));
  if (!t) throw ApiError.notFound('Organization not found');
  if (String(t._id) === String(ctx.tenantId)) throw ApiError.badRequest('The platform organization always has every module');
  if (plan === 'custom' && !modules?.length) throw ApiError.badRequest('Choose the modules for a custom plan');
  const prev = t.toObject().subscription || {};
  t.plan = plan;
  t.subscription = { ...prev, until: until || undefined, seats: seats || undefined, modules: plan === 'custom' ? modules : undefined, remindedFor: undefined };
  await t.save();
  await audit(ctx, 'platform.plan_set', { entity: 'Tenant', entityId: t._id, summary: `${t.name}: ${PLANS[plan].name}${plan === 'custom' ? ` (${modules.join(', ')})` : ''}, ${seats || PLANS[plan].maxUsers} users, ${until ? `till ${until}` : 'no end date'}` });
  return { id: String(t._id), plan: t.plan, subscription: t.subscription, entitlement: entitlement(t, await platformConfig()) };
}

// ---------- Reminders ----------

/** Tells a tenant's admins 7, 3 and 1 days before (and on) the last day, and once after it ends. */
export async function remindExpiry(tenantId, now = new Date()) {
  const tenant = await Tenant.findById(tenantId);
  if (!tenant?.subscription?.until || tenant.status !== 'active') return;
  const ent = entitlement(tenant, await platformConfig(), todayIst(now));
  if (ent.kind === 'unlimited') return; // plans & billing are off: nothing ends
  const key = ent.expired ? `${ent.until}:ended` : [7, 3, 1, 0].includes(ent.daysLeft) ? `${ent.until}:${ent.daysLeft}` : null;
  if (!key || tenant.subscription.remindedFor === key) return;
  const what = (ent.expired ? ent.was : ent.kind) === 'trial' ? 'Your free trial' : 'Your plan';
  const title = ent.expired ? `${what} has ended` : ent.daysLeft === 0 ? `${what} ends today` : `${what} ends in ${ent.daysLeft} day${ent.daysLeft > 1 ? 's' : ''}`;
  const body = ent.expired ? 'Only the free plan is on now. Your data is safe — renew to switch everything back on.' : `Last day: ${ent.until}. Renew so your team keeps working without a break.`;
  for (const a of await tenantAdmins(tenantId)) await notify(tenantId, a._id, { type: 'plan', title, body, link: '/plan' });
  await Tenant.updateOne({ _id: tenantId }, { $set: { 'subscription.remindedFor': key } });
}
