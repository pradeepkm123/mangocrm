import crypto from 'node:crypto';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { useTestApp, api, newOrg, addMember, setPlans } from './helpers.js';
import env from '../src/config/env.js';
import { Tenant, User, Notification, PlatformConfig } from '../src/models/index.js';
import { quote } from '../src/modules/subscription/pricing.js';
import { rzp } from '../src/modules/subscription/razorpay.js';
import { remindExpiry } from '../src/modules/subscription/service.js';
import { entitlement, addMonths, addDays, todayIst, clearPlatformConfigCache } from '../src/services/plan.service.js';
import { FEATURES } from '../src/config/permissions.js';

useTestApp();

const X = { crossTenant: true };
const cfg = { freeUsers: 3, pricing: { perModule: 29900, attendance: 10000, wholeCrm: 49900, gstRate: 18, months: [1, 3, 6, 12] } };
const today = todayIst();

async function owner() {
  const o = await newOrg('Platform');
  await User.updateOne({ _id: o.user.id }, { $set: { platformRole: 'superadmin' } }).setOptions(X);
  return o;
}
async function setPrices(o, body = { pricing: { perModule: 299, attendance: 100, wholeCrm: 499, gstRate: 18 }, freeUsers: 3, seller: { name: 'Seller Pvt Ltd', gstin: '33ABCDE1234F1Z5', state: 'Tamil Nadu' } }) {
  const r = await api.put('/api/v1/platform/plan-config').set(o.auth).send(body);
  expect(r.status).toBe(200);
  return r.body.data;
}
const setTenant = (org, $set) => Tenant.updateOne({ _id: org.user.tenantId }, { $set }).setOptions(X);

afterEach(() => {
  vi.restoreAllMocks();
  env.RAZORPAY_KEY_ID = undefined;
  env.RAZORPAY_KEY_SECRET = undefined;
  env.RAZORPAY_WEBHOOK_SECRET = undefined;
  clearPlatformConfigCache();
});

describe('pricing', () => {
  it('prices modules per user per month with GST', () => {
    const q = quote(cfg, { modules: ['leads', 'attendance'], seats: 4, months: 3, users: 2 });
    expect(q.all).toBe(false);
    expect(q.modules).toEqual(['leads', 'attendance']);
    expect(q.quote).toEqual({ perUser: 39900, monthly: 159600, subtotal: 478800, gstRate: 18, gst: 86184, total: 564984 });
  });
  it('gives the whole CRM when the picked modules cost as much', () => {
    const q = quote(cfg, { modules: ['leads', 'service'], seats: 1, months: 1 });
    expect(q.all).toBe(true);
    expect(q.quote.perUser).toBe(49900);
    expect(q.modules).toContain('whatsapp');
  });
  it('refuses fewer users than the organization has, months not offered, and unset prices', () => {
    expect(() => quote(cfg, { modules: ['all'], seats: 2, months: 1, users: 3 })).toThrow(/at least 3/);
    expect(() => quote(cfg, { modules: ['all'], seats: 2, months: 2 })).toThrow(/months/);
    expect(() => quote({ pricing: {} }, { modules: ['all'], seats: 2, months: 1 })).toThrow(/not set up/);
  });
});

describe('entitlement', () => {
  it('runs a trial until its last day, then leaves only the free plan', () => {
    const trial = entitlement({ plan: 'trial', subscription: { until: '2026-12-10' } }, cfg, '2026-12-10');
    expect(trial).toMatchObject({ kind: 'trial', daysLeft: 0, expired: false });
    expect(trial.modules).toContain('leads');
    const over = entitlement({ plan: 'trial', subscription: { until: '2026-12-10' } }, cfg, '2026-12-11');
    expect(over).toMatchObject({ kind: 'free', was: 'trial', expired: true, modules: ['attendance'], seats: 3 });
  });
  it('uses the bought modules and seats of a custom plan', () => {
    const e = entitlement({ plan: 'custom', subscription: { until: '2027-01-31', seats: 12, modules: ['billing', 'nope'] } }, cfg, '2026-12-07');
    expect(e).toMatchObject({ kind: 'paid', modules: ['billing'], seats: 12, daysLeft: 55, all: false });
    expect(entitlement({ plan: 'enterprise', subscription: {} }, cfg).kind).toBe('none');
  });
  it('adds calendar months', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2026-12-07', 12)).toBe('2027-12-07');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
});

describe('trial and expiry', () => {
  it('starts a new organization on a 14-day trial', async () => {
    const a = await newOrg('Trial');
    const me = await api.get('/api/v1/auth/me').set(a.auth);
    expect(me.body.data.subscription).toMatchObject({ kind: 'trial', until: addDays(today, 13), daysLeft: 13, expired: false });
  });

  it('switches modules off when the period ends, keeping the data', async () => {
    const a = await newOrg('Expired');
    const lead = await api.post('/api/v1/leads').set(a.auth).send({ firstName: 'Kept', phone: '9876543210' });
    expect(lead.status).toBe(201);
    await setTenant(a, { 'subscription.until': addDays(today, -1) });
    const me = await api.get('/api/v1/auth/me').set(a.auth);
    expect(me.body.data.features).toEqual(['attendance']);
    expect(me.body.data.subscription).toMatchObject({ kind: 'free', was: 'trial', expired: true });
    const r = await api.get('/api/v1/leads').set(a.auth);
    expect(r.status).toBe(402);
    expect(r.body.error.code).toBe('PLAN_UPGRADE_REQUIRED');
    // Back on a paid plan, the lead is still there.
    await setTenant(a, { plan: 'enterprise', 'subscription.until': addDays(today, 30) });
    expect((await api.get('/api/v1/leads').set(a.auth)).body.data.length).toBe(1);
  });

  it('limits users to the seats of the plan', async () => {
    const a = await newOrg('Seats');
    await setTenant(a, { plan: 'enterprise', 'subscription.seats': 2 });
    await addMember(a, 'sales_executive');
    const roles = await api.get('/api/v1/roles').set(a.auth);
    const role = roles.body.data.roles.find((x) => x.key === 'sales_executive');
    const r = await api.post('/api/v1/users').set(a.auth).send({ name: 'Third', email: `third-${Date.now()}@example.com`, roleId: role.id, password: 'Passw0rd!' });
    expect(r.status).toBe(403);
    expect(r.body.error.message).toMatch(/2 users/);
  });
});

describe('renewal requests', () => {
  it('lets the organization ask, and the platform owner record the payment and extend the plan', async () => {
    const o = await owner();
    await setPrices(o);
    const a = await newOrg('Renew');
    const view = await api.get('/api/v1/subscription').set(a.auth);
    expect(view.status).toBe(200);
    expect(view.body.data).toMatchObject({ online: false, users: 1, pricing: { set: true, wholeCrm: 49900 } });

    const req = await api.post('/api/v1/subscription/request').set(a.auth).send({ modules: ['leads', 'billing'], seats: 3, months: 3, bill: { name: 'Renew Traders', gstin: '33aaaaa1111a1z1' } });
    expect(req.status).toBe(201);
    expect(req.body.data).toMatchObject({ status: 'requested', seats: 3, months: 3, quote: { perUser: 49900 } });
    expect(req.body.data.all).toBe(true); // two modules cost more than the whole CRM
    expect((await Notification.find({ userId: o.user.id }).setOptions(X)).some((n) => /wants to renew/.test(n.title))).toBe(true);

    const list = await api.get('/api/v1/platform/renewals').set(o.auth);
    expect(list.body.data.map((x) => x.id)).toContain(req.body.data.id);
    expect((await api.get('/api/v1/platform/renewals').set(a.auth)).status).toBe(403);

    const ok = await api.post(`/api/v1/platform/renewals/${req.body.data.id}/approve`).set(o.auth).send({ reference: 'NEFT 123' });
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ status: 'paid', periodFrom: today, paidUntil: addDays(addMonths(today, 3), -1) });
    expect(ok.body.data.invoiceNo).toMatch(/^SUB\/\d{4}-\d{2}\/\d{4}$/);
    expect((await api.post(`/api/v1/platform/renewals/${req.body.data.id}/approve`).set(o.auth).send({})).status).toBe(404);

    const me = await api.get('/api/v1/auth/me').set(a.auth);
    expect(me.body.data.subscription).toMatchObject({ kind: 'paid', seats: 3, all: true, until: ok.body.data.paidUntil });

    const inv = await api.get(`/api/v1/subscription/invoices/${ok.body.data.id}`).set(a.auth);
    expect(inv.status).toBe(200);
    expect(inv.body.data.buyer).toMatchObject({ name: 'Renew Traders', gstin: '33AAAAA1111A1Z1' });
    expect(inv.body.data.tax.cgst + inv.body.data.tax.sgst).toBe(inv.body.data.quote.gst); // same state (33) → CGST + SGST
    const other = await newOrg('Snoop');
    expect((await api.get(`/api/v1/subscription/invoices/${ok.body.data.id}`).set(other.auth)).status).toBe(404);
  });

  it('records an amount the owner enters, and lets requests be cancelled or declined', async () => {
    const o = await owner();
    await setPrices(o);
    const a = await newOrg('Manual');
    const r1 = await api.post('/api/v1/subscription/request').set(a.auth).send({ modules: ['attendance'], seats: 2, months: 1 });
    expect((await api.delete(`/api/v1/subscription/request/${r1.body.data.id}`).set(a.auth)).body.data.status).toBe('cancelled');
    const r2 = await api.post('/api/v1/subscription/request').set(a.auth).send({ modules: ['attendance'], seats: 2, months: 1 });
    const no = await api.post(`/api/v1/platform/renewals/${r2.body.data.id}/reject`).set(o.auth).send({ reason: 'Call us' });
    expect(no.body.data.status).toBe('rejected');
    const r3 = await api.post('/api/v1/subscription/request').set(a.auth).send({ modules: ['attendance'], seats: 2, months: 1 });
    const paid = await api.post(`/api/v1/platform/renewals/${r3.body.data.id}/approve`).set(o.auth).send({ amount: 118 });
    expect(paid.body.data.quote).toMatchObject({ total: 11800, subtotal: 10000, gst: 1800 });
    const me = await api.get('/api/v1/auth/me').set(a.auth);
    expect(me.body.data.features).toEqual(['attendance']);
    expect(me.body.data.subscription.kind).toBe('paid');
  });

  it('is only for organization admins', async () => {
    const a = await newOrg('Perm');
    const sales = await addMember(a, 'sales_executive');
    expect((await api.get('/api/v1/subscription').set(sales.auth)).status).toBe(403);
    expect((await api.post('/api/v1/subscription/request').set(sales.auth).send({ modules: ['all'], seats: 2, months: 1 })).status).toBe(403);
  });
});

describe('platform owner', () => {
  it('opens and closes self sign-up; the sign-in page reads it', async () => {
    const o = await owner();
    const a = await newOrg('Signup');
    expect((await api.put('/api/v1/platform/plan-config').set(a.auth).send({ selfSignup: false })).status).toBe(403);
    try {
      expect((await setPrices(o, { selfSignup: false })).selfSignup).toBe(false);
      expect((await api.get('/api/v1/auth/options')).body.data.selfSignup).toBe(false);
      const r = await api.post('/api/v1/auth/register').send({ organization: 'Late Co', name: 'Lee Tee', email: `late${Date.now()}@example.com`, password: 'Passw0rd!' });
      expect(r.status).toBe(403);
    } finally {
      expect((await setPrices(o, { selfSignup: true })).selfSignup).toBe(true);
    }
    expect((await api.get('/api/v1/auth/options')).body.data.selfSignup).toBe(true);
  });

  it('sets prices and plans; others cannot', async () => {
    const o = await owner();
    const a = await newOrg('Owned');
    expect((await api.get('/api/v1/platform/plan-config').set(a.auth)).status).toBe(403);
    const c = await setPrices(o, { pricing: { wholeCrm: 450.5 }, trialDays: 7, invoicePrefix: 'ORB' });
    expect(c.pricing.wholeCrm).toBe(45050);
    expect(c.trialDays).toBe(7);
    expect(c.online).toBe(false);
    const set = await api.put(`/api/v1/platform/tenants/${a.user.tenantId}/plan`).set(o.auth).send({ plan: 'custom', modules: ['billing', 'field'], seats: 9, until: addDays(today, 60) });
    expect(set.status).toBe(200);
    expect(set.body.data.entitlement).toMatchObject({ kind: 'paid', modules: ['billing', 'field'], seats: 9, daysLeft: 60 });
    expect((await api.put(`/api/v1/platform/tenants/${a.user.tenantId}/plan`).set(o.auth).send({ plan: 'custom' })).status).toBe(400);
    const list = await api.get('/api/v1/platform/tenants').set(o.auth);
    expect(list.body.totals.companies).toBeGreaterThan(1);
    expect(list.body.data.find((t) => t.id === a.user.tenantId).entitlement.seats).toBe(9);
    // New sign-ups get the owner's trial length.
    const b = await newOrg('ShortTrial');
    expect((await api.get('/api/v1/auth/me').set(b.auth)).body.data.subscription.until).toBe(addDays(today, 6));
  });
});

describe('plans & billing switched off (the CRM runs one company)', () => {
  it('is off on a fresh platform', () => {
    expect(new PlatformConfig().plans).toBe(false);
  });

  it('gives every company everything: no trial end, no module or user limits', () => {
    const e = entitlement({ plan: 'trial', subscription: { until: '2026-01-01', seats: 2 } }, { ...cfg, plans: false }, '2026-12-10');
    expect(e).toMatchObject({ kind: 'unlimited', expired: false, all: true, until: null, daysLeft: null, seats: Infinity });
    expect(e.modules).toEqual([...FEATURES]);
    // The same company with plans on is on the free plan.
    expect(entitlement({ plan: 'trial', subscription: { until: '2026-01-01' } }, cfg, '2026-12-10').kind).toBe('free');
  });

  it('hides the Plan & billing API and lifts every limit until the owner switches plans on', async () => {
    const o = await owner();
    const a = await newOrg('OwnCompany');
    await setTenant(a, { 'subscription.until': addDays(today, -30), 'subscription.seats': 1 });
    await setPlans(false);
    try {
      const me = (await api.get('/api/v1/auth/me').set(a.auth)).body.data;
      expect(me.plans).toBe(false);
      expect(me.subscription).toMatchObject({ kind: 'unlimited', expired: false, all: true });
      expect(me.features.sort()).toEqual([...FEATURES].sort());
      expect((await api.get('/api/v1/leads').set(a.auth)).status).toBe(200);
      // The company's own plan page and renewals are gone.
      expect((await api.get('/api/v1/subscription').set(a.auth)).status).toBe(404);
      expect((await api.post('/api/v1/subscription/request').set(a.auth).send({ modules: ['all'], months: 1, seats: 5 })).status).toBe(404);
      // Any number of users.
      await addMember(a, 'sales_executive');
      await addMember(a, 'sales_executive');
      // Nothing ends, so nobody is reminded.
      await remindExpiry(a.user.tenantId);
      expect(await Notification.countDocuments({ userId: a.user.id, type: 'plan' }).setOptions(X)).toBe(0);
      // The platform owner sees the switch and turns it on.
      expect((await api.get('/api/v1/platform/tenants').set(o.auth)).body.totals.plans).toBe(false);
      expect((await api.put('/api/v1/platform/plan-config').set(a.auth).send({ plans: true })).status).toBe(403);
      expect((await setPrices(o, { plans: true })).plans).toBe(true);
      expect((await api.get('/api/v1/auth/me').set(a.auth)).body.data).toMatchObject({ plans: true, subscription: { kind: 'free', expired: true } });
      expect((await api.get('/api/v1/subscription').set(a.auth)).status).toBe(200);
      expect((await api.get('/api/v1/leads').set(a.auth)).status).toBe(402);
    } finally {
      await setPlans(true);
    }
  });
});

describe('online payment (Razorpay, network stubbed)', () => {
  const sig = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('hex');

  it('says so when online payment is not set up', async () => {
    const o = await owner();
    await setPrices(o);
    const a = await newOrg('Offline');
    const r = await api.post('/api/v1/subscription/order').set(a.auth).send({ modules: ['all'], seats: 1, months: 1 });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('PAYMENTS_NOT_CONFIGURED');
  });

  it('opens an order for the server price, verifies the signature, and extends the plan once', async () => {
    const o = await owner();
    await setPrices(o);
    env.RAZORPAY_KEY_ID = 'rzp_test_key';
    env.RAZORPAY_KEY_SECRET = 'test_secret';
    const created = vi.spyOn(rzp, 'createOrder').mockResolvedValue({ id: 'order_T1', amount: 58882 });
    const a = await newOrg('Online');
    const ord = await api.post('/api/v1/subscription/order').set(a.auth).send({ modules: ['all'], seats: 1, months: 1 });
    expect(ord.status).toBe(201);
    expect(ord.body.data).toMatchObject({ key: 'rzp_test_key', orderId: 'order_T1', amount: 58882 });
    expect(created.mock.calls[0][0].amount).toBe(58882); // ₹499 + 18% GST

    const bad = await api.post('/api/v1/subscription/verify').set(a.auth).send({ razorpay_order_id: 'order_T1', razorpay_payment_id: 'pay_1', razorpay_signature: 'nope' });
    expect(bad.status).toBe(400);
    expect((await api.get('/api/v1/auth/me').set(a.auth)).body.data.subscription.kind).toBe('trial');

    vi.spyOn(rzp, 'fetchPayment').mockResolvedValue({ id: 'pay_1', order_id: 'order_T1', amount: 58882, status: 'captured' });
    const body = { razorpay_order_id: 'order_T1', razorpay_payment_id: 'pay_1', razorpay_signature: sig('test_secret', 'order_T1|pay_1') };
    const good = await api.post('/api/v1/subscription/verify').set(a.auth).send(body);
    expect(good.status).toBe(200);
    expect(good.body.data).toMatchObject({ status: 'paid', paidUntil: addDays(addMonths(today, 1), -1) });
    const again = await api.post('/api/v1/subscription/verify').set(a.auth).send(body);
    expect(again.body.data.paidUntil).toBe(good.body.data.paidUntil);
    expect(again.body.data.invoiceNo).toBe(good.body.data.invoiceNo);

    // A second purchase while paid starts the day after the current period.
    vi.spyOn(rzp, 'createOrder').mockResolvedValue({ id: 'order_T2' });
    await api.post('/api/v1/subscription/order').set(a.auth).send({ modules: ['all'], seats: 1, months: 1 });
    vi.spyOn(rzp, 'fetchPayment').mockResolvedValue({ id: 'pay_2', order_id: 'order_T2', amount: 58882, status: 'captured' });
    const second = await api.post('/api/v1/subscription/verify').set(a.auth).send({ razorpay_order_id: 'order_T2', razorpay_payment_id: 'pay_2', razorpay_signature: sig('test_secret', 'order_T2|pay_2') });
    expect(second.body.data.periodFrom).toBe(addDays(good.body.data.paidUntil, 1));
  });

  it('refuses a payment for another amount, and confirms paid orders from the webhook', async () => {
    const o = await owner();
    await setPrices(o);
    env.RAZORPAY_KEY_ID = 'rzp_test_key';
    env.RAZORPAY_KEY_SECRET = 'test_secret';
    env.RAZORPAY_WEBHOOK_SECRET = 'hook_secret';
    vi.spyOn(rzp, 'createOrder').mockResolvedValue({ id: 'order_W1' });
    const a = await newOrg('Hook');
    await api.post('/api/v1/subscription/order').set(a.auth).send({ modules: ['all'], seats: 1, months: 1 });

    vi.spyOn(rzp, 'fetchPayment').mockResolvedValue({ id: 'pay_x', order_id: 'order_W1', amount: 100, status: 'captured' });
    const wrong = await api.post('/api/v1/subscription/verify').set(a.auth).send({ razorpay_order_id: 'order_W1', razorpay_payment_id: 'pay_x', razorpay_signature: sig('test_secret', 'order_W1|pay_x') });
    expect(wrong.status).toBe(400);

    const raw = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_w', order_id: 'order_W1', amount: 58882 } } } });
    expect((await api.post('/api/v1/subscription/webhook').set('Content-Type', 'application/json').set('X-Razorpay-Signature', 'bad').send(raw)).status).toBe(400);
    vi.spyOn(rzp, 'fetchPayment').mockResolvedValue({ id: 'pay_w', order_id: 'order_W1', amount: 58882, status: 'authorized' });
    const captured = vi.spyOn(rzp, 'capture').mockResolvedValue({ id: 'pay_w', order_id: 'order_W1', amount: 58882, status: 'captured' });
    const hook = await api.post('/api/v1/subscription/webhook').set('Content-Type', 'application/json').set('X-Razorpay-Signature', sig('hook_secret', raw)).send(raw);
    expect(hook.status).toBe(200);
    expect(captured).toHaveBeenCalledWith('pay_w', 58882);
    expect((await api.get('/api/v1/auth/me').set(a.auth)).body.data.subscription.kind).toBe('paid');
  });
});

describe('expiry reminders', () => {
  it('tells admins 3 days before, once', async () => {
    const a = await newOrg('Remind');
    await setTenant(a, { 'subscription.until': addDays(today, 3) });
    await remindExpiry(a.user.tenantId);
    await remindExpiry(a.user.tenantId);
    const n = await Notification.find({ userId: a.user.id, type: 'plan' }).setOptions(X);
    expect(n.map((x) => x.title)).toEqual(['Your free trial ends in 3 days']);
    await setTenant(a, { 'subscription.until': addDays(today, -1) });
    await remindExpiry(a.user.tenantId);
    expect((await Notification.find({ userId: a.user.id, type: 'plan' }).setOptions(X)).map((x) => x.title)).toContain('Your free trial has ended');
  });
});
