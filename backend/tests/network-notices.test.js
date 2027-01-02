import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Notification } from '../src/models/index.js';
import { http } from '../src/modules/outreach/channels.js';
import { CustomerNotice, EndCustomer } from '../src/modules/mypages/model.js';
import { WorkflowRule } from '../src/modules/rules/models.js';
import { remindDues } from '../src/modules/partners/dues.js';

useTestApp();

/**
 * Phase I5: the brief's notification events (19.1) that were missing or partial: a dealer assigned
 * by the company (to the distributor and the dealer), a dealer's sales invoice (to the Super Admin),
 * a warranty started (to its holder: the customer, or the dealer at a receipt), a payment due (to
 * the buyer, always, once a week per bill).
 */
const V = '/api/v1';
const DAY = 864e5;
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
let n = 0;
const mail = (who) => `${who}.${Date.now()}.${(n += 1)}@example.com`;
const ago = (days) => new Date(Date.now() - days * DAY);
afterEach(() => vi.restoreAllMocks());

describe('the brief’s notices to the network', () => {
  let org, tenantId, slug, cam, dist, dealer, D, R, sales;
  const told = (userId, filter) => Notification.countDocuments({ tenantId, userId, ...filter });
  const login = async (pid, name) => {
    const add = ok(await api.post(`${V}/partners/network/${pid}/logins`).set(org.auth).send({ name, email: mail('login') }), 201);
    const token = new URL(add.devInviteLink).searchParams.get('token');
    return { id: add.login.id, auth: bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' })).accessToken) };
  };
  const companySale = async (buyer, who, serials, extra = {}) => {
    const t = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: buyer.id, lines: [{ productId: cam.id, qty: serials.length, serials }], ...extra }), 201);
    ok(await api.post(`${V}/partners/transfers/${t.id}/dispatch`).set(org.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${t.id}/receive`).set(who.auth).send({}));
    return t;
  };

  beforeAll(async () => {
    org = await newOrg('Network Notices Co');
    await setOrgPlan(org, 'enterprise');
    tenantId = new mongoose.Types.ObjectId(String(org.user.tenantId));
    slug = (await mongoose.model('Tenant').findById(tenantId).select('slug').lean()).slug;
    sales = await addMember(org, 'sales_executive');
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Camera', sku: 'NN-CAM', price: 2000, gstRate: 18, trackStock: true, openingStock: 30 }), 201);
    const customer = async (name, phone) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
    dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: (await customer('NN Distributor', '9840097001')).id, kind: 'distributor' }), 201);
    const dealerCustomer = await customer('NN Dealer', '9840097002');
    dealer = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: dealerCustomer.id, kind: 'dealer' }), 201);
    // The company has approved this dealer's credit (a dealer with none pays in full).
    ok(await api.put(`${V}/billing/customers/${dealerCustomer.id}/profile`).set(org.auth).send({ creditLimit: 500000, creditDays: 30 }));
    D = await login(dist.id, 'Person at NN Distributor');
    R = await login(dealer.id, 'Person at NN Dealer');
  });

  it('the company assigns a dealer to a distributor: both are told, once', async () => {
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: dealer.id, creditDays: 30, creditLimit: 5000000 }), 201);
    expect(await told(D.id, { title: 'New dealer: NN Dealer', link: '/portal/selling?tab=dealers' })).toBe(1);
    expect(await told(R.id, { title: 'Your distributor is NN Distributor' })).toBe(1);
    // Changing the terms of a link already there is not a new dealer.
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: dealer.id, creditDays: 30 }), 201);
    expect(await told(D.id, { title: 'New dealer: NN Dealer' })).toBe(1);
  });

  it('a dealer’s sales invoice reaches the Super Admin; its warranty, the customer who signed in', async () => {
    // Asha signs in on the company's pages before she buys (the SMS gateway is stubbed).
    const sms = [];
    vi.spyOn(http, 'fetch').mockImplementation(async (url) => { sms.push(new URL(url)); return new Response('{"type":"success"}', { status: 200 }); });
    ok(await api.put(`${V}/settings/customer-pages`).set(org.auth).send({ enabled: true }));
    ok(await api.put(`${V}/outreach/settings`).set(org.auth).send({ sms: {
      enabled: true, url: 'https://api.sms-gateway.test/send', method: 'GET', senderId: 'MNGFLO', successText: 'success',
      params: [{ name: 'mobiles', value: '{to}' }, { name: 'message', value: '{message}' }],
    } }));
    ok(await api.post(`${V}/my/${slug}/code`).send({ to: '9840098001' }));
    const code = /(\d{6}) is your/.exec(sms.at(-1).searchParams.get('message'))[1];
    ok(await api.post(`${V}/my/${slug}/sign-in`).send({ to: '9840098001', code }));
    const asha = await EndCustomer.findOne({ tenantId, phone: '919840098001' }).lean();

    await companySale(dealer, R, ['NN-0001', 'NN-0002', 'NN-0003']);
    const bill = ok(await api.post(`${V}/portal/trade/retail`).set(R.auth).send({ customer: { name: 'Asha', phone: '+91 98400 98001' }, lines: [{ productId: cam.id, qty: 1, rate: 3200, serials: ['NN-0001'] }] }), 201);
    expect(await told(org.user.id, { type: 'partner.retail', title: `NN Dealer billed Asha: ${bill.number}`, link: '/network-reports?r=end_customer' })).toBe(1);
    expect(await told(sales.id, { type: 'partner.retail' })).toBe(0); // the Super Admin's, not everyone's
    expect(await CustomerNotice.findOne({ tenantId, customerId: asha._id }).lean()).toMatchObject({ title: 'Warranty started on NN-0001', link: '/' });

    // A buyer who has never signed in has no pages to be told on.
    ok(await api.post(`${V}/portal/trade/retail`).set(R.auth).send({ customer: { name: 'Balu', phone: '9840098002' }, lines: [{ productId: cam.id, qty: 1, rate: 3200, serials: ['NN-0002'] }] }), 201);
    expect(await CustomerNotice.countDocuments({ tenantId })).toBe(1);
    expect(await told(org.user.id, { type: 'partner.retail' })).toBe(2);
  });

  it('a warranty that starts as the dealer receives (the dealer_purchase rule) is told to the dealer', async () => {
    ok(await api.put(`${V}/partners/policies`).set(org.auth).send({ scope: 'default', months: 24, graceMonths: 4, startRule: 'dealer_purchase', replacement: 'remaining' }));
    await companySale(dist, D, ['NN-0101']);
    const t = ok(await api.post(`${V}/portal/trade/sales`).set(D.auth).send({ buyerId: dealer.id, date: ago(150).toISOString(), lines: [{ productId: cam.id, qty: 1, rate: 2500, serials: ['NN-0101'] }] }), 201);
    ok(await api.post(`${V}/portal/trade/sales/${t.id}/dispatch`).set(D.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${t.id}/receive`).set(R.auth).send({}));
    const w = await Notification.findOne({ tenantId, userId: R.id, type: 'portal.warranty' }).lean();
    expect(w).toMatchObject({ title: 'Warranty started on 1 unit in your stock', link: '/portal/warranty' });
    expect(w.body).toBe(`The months after your purchase had already passed when ${t.number} arrived: NN-0101. Their warranty runs from that day.`);
  });

  it('a bill due is told to its buyer once a week, always, unless the rule does it', async () => {
    // The distributor's bill to the dealer, dated 150 days back on 30 days' credit: overdue.
    const now = new Date();
    const first = await remindDues({ tenantId, now });
    expect(first.told).toBeGreaterThanOrEqual(1);
    const overdue = await Notification.findOne({ tenantId, userId: R.id, type: 'portal.payment_due' }).lean();
    expect(overdue).toMatchObject({ title: expect.stringMatching(/^Overdue to NN Distributor: ₹/), link: '/portal/money' });
    expect(overdue.body).toMatch(/was due on .+ days ago\.$/);
    expect(await told(D.id, { type: 'portal.payment_due' })).toBe(0); // the buyer is told, not the seller
    expect((await remindDues({ tenantId, now })).told).toBe(0); // once a week
    expect((await remindDues({ tenantId, now: new Date(+now + 7 * DAY) })).told).toBeGreaterThanOrEqual(1);

    // The company's invoice to the dealer, due in two days (India-time days, as the reminders count them): the 3-day step of the ladder.
    await companySale(dealer, R, ['NN-0201'], { dueDate: new Date(+now + 2 * DAY).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) });
    await remindDues({ tenantId, now });
    expect(await told(R.id, { type: 'portal.payment_due', title: /^Due soon: ₹/ })).toBe(1);

    // The Super Admin's "Partner bill due" rule, once switched on (by the person whose permissions it works with), does it instead.
    await WorkflowRule.create({ tenantId, key: 'partner_bill_due', on: true, ownerId: org.user.id });
    expect(await remindDues({ tenantId, now: new Date(+now + 14 * DAY) })).toEqual({ told: 0, rule: true });
  });
});
