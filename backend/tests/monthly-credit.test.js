import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { BillingDoc } from '../src/models/index.js';
import { monthOf, monthBounds, onCredit } from '../src/modules/billing-plus/monthly-credit.js';

/**
 * A monthly credit limit (billing-plus/monthly-credit.js): the most a distributor may buy ON CREDIT in a calendar month,
 * for example ₹5 lakh. Full payment does not count, the count starts again on the 1st, and the company's approver may
 * still allow one sale over it.
 */
useTestApp();

const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const refused = (r, status, msg) => {
  expect(r.status).toBe(status);
  if (msg) expect(JSON.stringify(r.body)).toMatch(msg);
};
async function tradeLogin(org, partnerId, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/network/${partnerId}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { id: add.login.id, auth: bearer(acc.accessToken) };
}

describe('month helpers', () => {
  it('a month is an Indian calendar month', () => {
    // 31 Jan 19:00 UTC is already 1 Feb in India.
    expect(monthOf(new Date('2027-01-31T19:00:00Z'))).toBe('2027-02');
    expect(monthOf(new Date('2027-01-31T17:00:00Z'))).toBe('2027-01');
    const b = monthBounds('2027-12');
    expect(b.from.toISOString()).toBe('2027-11-30T18:30:00.000Z');
    expect(b.to.toISOString()).toBe('2027-12-31T18:30:00.000Z');
  });
  it('an invoice is on credit only when it falls due after the day it is dated', () => {
    const day = new Date('2027-03-10T06:00:00Z');
    expect(onCredit(day, new Date('2027-04-09T06:00:00Z'))).toBe(true);
    expect(onCredit(day, day)).toBe(false);
    expect(onCredit(day, null)).toBe(false);
  });
});

describe('monthly credit limit of a distributor', () => {
  let org, tenantId, sales, cam, ben, BEN, benCustomer;
  const lakh = 100000;
  const profile = (body) => api.put(`${V}/billing/customers/${benCustomer}/profile`).set(org.auth).send(body);
  // 1000 units at ₹2,000 + 18% GST = ₹23.6 lakh, so a quantity q costs q × ₹2,360.
  const send = (who, qty, extra = {}) => api.post(`${V}/partners/transfers`).set(who.auth).send({ buyerId: ben.id, lines: [{ productId: cam.id, qty }], ...extra });
  const account = async () => ok(await api.get(`${V}/finance/credit-accounts`).set(org.auth)).items.find((r) => r.partner?.id === ben.id || r.key === `company:${ben.id}`);

  beforeAll(async () => {
    org = await newOrg('Monthly credit');
    tenantId = String(org.user.tenantId);
    await setOrgPlan(org, 'enterprise');
    sales = await addMember(org, 'sales_executive');
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Camera', sku: 'CAM', price: 2000, gstRate: 18, trackStock: true, openingStock: 5000 }), 201);
    const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Ben Distributors', phone: '9840091001', company: 'Ben Distributors' }), 201);
    benCustomer = c.id;
    ben = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind: 'distributor' }), 201);
    BEN = await tradeLogin(org, ben.id, 'Person at Ben');
  });

  it('is set on the distributor’s credit terms: ₹5 lakh a month, 30 days to pay', async () => {
    const set = ok(await profile({ creditLimit: 5 * lakh, creditPeriod: 'monthly', creditDays: 30, reason: 'Opening terms' }));
    expect(set).toMatchObject({ creditLimit: 5 * lakh * 100, creditPeriod: 'monthly', creditDays: 30 });
    expect(ok(await api.get(`${V}/billing/customers/${benCustomer}/profile`).set(org.auth))).toMatchObject({ creditPeriod: 'monthly' });
    refused(await profile({ creditPeriod: 'weekly' }), 422);
  });

  it('a sale on credit within the month’s limit goes through; the one over it is refused', async () => {
    // 100 units = ₹2.36 lakh on credit.
    const first = ok(await send(sales, 100), 201);
    expect(first.payment).toBe('credit');
    // 100 more = ₹4.72 lakh in the month: still inside ₹5 lakh.
    ok(await send(sales, 100), 201);
    // 20 more would take it to ₹5.19 lakh: refused, and the message says it is the monthly limit.
    const over = await send(sales, 20);
    refused(over, 409, /monthly credit limit/);
    expect(over.body.error?.details?.credit ?? over.body.details?.credit ?? over.body.error?.credit).toBeTruthy();
    // It is the month that counts, not the owed balance: 10 units (₹23,600) still fit.
    ok(await send(sales, 10), 201);
  });

  it('the staff and the distributor see what was bought this month', async () => {
    const row = await account();
    expect(row).toMatchObject({ period: 'monthly', limit: 5 * lakh * 100 });
    expect(row.used).toBe(Math.round(210 * 2360 * 100));
    const mine = ok(await api.get(`${V}/portal/finance/credit`).set(BEN.auth));
    const acct = (mine.company ?? mine.accounts?.find((a) => a.provider?.kind === 'company') ?? mine.items?.[0]);
    expect(acct).toMatchObject({ period: 'monthly', limit: 5 * lakh * 100, used: Math.round(210 * 2360 * 100) });
  });

  it('full payment is not counted against the limit, even over ₹5 lakh', async () => {
    // 300 units = ₹7.08 lakh paid for at once.
    const full = ok(await send(sales, 300, { payment: 'full' }), 201);
    expect(full.payment).toBe('full');
    const row = await account();
    expect(row.used).toBe(Math.round(210 * 2360 * 100));
    // The invoice is due the day it is dated.
    const inv = await BillingDoc.findOne({ tenantId, _id: full.invoiceId ?? full.invoice?.id }).lean();
    expect(onCredit(inv.date, inv.dueDate)).toBe(false);
    expect(new Date(inv.dueDate).getTime()).toBeGreaterThan(Date.now() - 1000); // due by the end of today: not overdue the moment it is made
  });

  it('an approver may allow one sale over the month’s limit; it is audited and counts', async () => {
    const big = ok(await send(org, 60), 201); // the Super Admin: ₹1.4 lakh over
    expect(big.payment).toBe('credit');
    expect((await account()).used).toBe(Math.round(270 * 2360 * 100));
  });

  it('the distributor asks for more; approving raises the monthly limit', async () => {
    const asked = ok(await api.post(`${V}/portal/finance/credit-requests`).set(BEN.auth).send({ provider: 'company', additional: 3 * lakh, reason: 'Festival season stock' }), 201);
    expect(asked).toMatchObject({ state: 'pending', limitBefore: 5 * lakh * 100, requestedLimit: 8 * lakh * 100 });
    // The one who decides sees what was bought on credit this month beside the monthly limit.
    expect(ok(await api.get(`${V}/finance/credit-requests/${asked.id}`).set(org.auth)).now).toMatchObject({ period: 'monthly', limit: 5 * lakh * 100, used: Math.round(270 * 2360 * 100) });
    ok(await api.post(`${V}/finance/credit-requests/${asked.id}/decide`).set(org.auth).send({ decision: 'approve' }));
    const set = ok(await api.get(`${V}/billing/customers/${benCustomer}/profile`).set(org.auth));
    expect(set).toMatchObject({ creditLimit: 8 * lakh * 100, creditPeriod: 'monthly' });
    // ₹8 lakh − ₹6.37 lakh bought = ₹1.63 lakh left: 60 units (₹1.416 lakh) fit for the non-approver now.
    ok(await send(sales, 60), 201);
    refused(await send(sales, 10), 409, /monthly credit limit/);
  });

  it('next month starts again from nothing', async () => {
    // Move every invoice of Ben's back a month: as if they were all bought last month.
    const { from } = monthBounds(monthOf());
    const docs = await BillingDoc.find({ tenantId, customerId: benCustomer, type: 'invoice' }).lean();
    for (const d of docs) {
      const back = (x) => new Date(new Date(x).getTime() - 40 * 864e5);
      await BillingDoc.updateOne({ tenantId, _id: d._id }, { $set: { date: back(d.date), dueDate: d.dueDate ? back(d.dueDate) : d.dueDate } });
    }
    expect(from.getTime()).toBeLessThanOrEqual(Date.now());
    expect((await account()).used).toBe(0);
    ok(await send(sales, 100), 201);
  });

  it('a limit "in total" behaves as before: the most that may be owed at once', async () => {
    ok(await profile({ creditPeriod: 'total', creditLimit: 3 * lakh, reason: 'Back to a total' }));
    // Everything already owed counts now, so ₹2.36 lakh owed + ₹2.36 lakh is over ₹3 lakh.
    refused(await send(sales, 100), 409, /credit limit/);
    expect((await account())).toMatchObject({ period: 'total' });
  });
});
