import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { BillingDoc, Notification } from '../src/models/index.js';
import { BillingProfile } from '../src/modules/billing-plus/model.js';
import { onCredit } from '../src/modules/billing-plus/monthly-credit.js';

/**
 * A dealer buys from the company on credit only once the Super Admin has approved credit for it (partners/credit-gate.js):
 * it asks in its portal, the Super Admin approves (all, part) or rejects; until then it pays the full amount. A distributor is
 * not held to this: the company's own terms for it are as they were.
 */
useTestApp();

const V = '/api/v1';
const DAY = 864e5;
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
async function tradeLogin(org, partnerId, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/network/${partnerId}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { id: add.login.id, auth: bearer(acc.accessToken) };
}

describe('a dealer pays in full until the Super Admin approves its credit', () => {
  let org, tenantId, sales, cam, ben, tom, sam, raj, TOM, RAJ;
  const customers = {};
  const soon = (days) => new Date(Date.now() + days * DAY).toISOString();
  // One camera costs ₹2,000 + 18% GST = ₹2,360.
  const send = (buyer, qty, extra = {}, who = org) => api.post(`${V}/partners/transfers`).set(who.auth).send({ buyerId: buyer.id, lines: [{ productId: cam.id, qty }], ...extra });
  const invoiceOf = async (sale) => BillingDoc.findOne({ tenantId, number: sale.number }).lean();
  const ask = (who, body = {}) => api.post(`${V}/portal/finance/credit-requests`).set(who.auth).send({ provider: 'company', additional: 100000, reason: 'Festival season orders', ...body });
  const decide = (id, body) => api.post(`${V}/finance/credit-requests/${id}/decide`).set(org.auth).send(body);
  const mine = async (who) => ok(await api.get(`${V}/portal/finance/credit`).set(who.auth));
  const limitOf = async (partner) => (await BillingProfile.findOne({ tenantId, customerId: customers[partner.id] }).lean())?.creditLimit;

  beforeAll(async () => {
    org = await newOrg('Dealer credit');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    sales = await addMember(org, 'sales_executive');
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Dome Camera', sku: 'DC-1', price: 2000, gstRate: 18, trackStock: true, openingStock: 1000 }), 201);
    const partner = async (name, phone, kind) => {
      const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
      const p = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind }), 201);
      customers[p.id] = c.id;
      return p;
    };
    ben = await partner('Ben Distributors', '9840090001', 'distributor');
    tom = await partner('Tom Dealer', '9840090002', 'dealer');
    sam = await partner('Sam Dealer', '9840090003', 'dealer'); // credit already approved: ₹50,000
    raj = await partner('Raj Dealer', '9840090004', 'dealer');
    ok(await api.put(`${V}/billing/customers/${customers[sam.id]}/profile`).set(org.auth).send({ creditLimit: 50000, creditDays: 30 }));
    TOM = await tradeLogin(org, tom.id, 'Person at Tom');
    RAJ = await tradeLogin(org, raj.id, 'Person at Raj');
  });

  it('with no approved credit, a dealer is sold to in full: nothing said about payment means full payment', async () => {
    const sale = ok(await send(tom, 2), 201);
    const inv = await invoiceOf(sale);
    expect(inv.totals.grandTotal).toBe(2 * 236000);
    expect(onCredit(inv.date, inv.dueDate)).toBe(false); // dated and due the same day
  });

  it('credit is refused for it, asked for or by a later due date, with the reason; full payment is always fine', async () => {
    for (const body of [{ payment: 'credit' }, { dueDate: soon(30) }]) {
      const r = await send(tom, 1, body);
      expect(r.status).toBe(409);
      expect(r.body.error).toMatchObject({ code: 'NO_CREDIT', message: expect.stringMatching(/no approved credit/) });
    }
    ok(await send(tom, 1, { payment: 'full' }), 201);
    ok(await send(tom, 1, { payment: 'full', dueDate: soon(30) }), 201); // "full" wins: due the day it is dated
  });

  it('a distributor and a dealer with approved credit are not held back', async () => {
    const a = await invoiceOf(ok(await send(ben, 1, { payment: 'credit', dueDate: soon(30) }), 201));
    expect(onCredit(a.date, a.dueDate)).toBe(true);
    const b = await invoiceOf(ok(await send(sam, 1, { payment: 'credit', dueDate: soon(30) }), 201));
    expect(onCredit(b.date, b.dueDate)).toBe(true);
    // Ben's are as they were: nothing said is credit on his terms.
    const c = await invoiceOf(ok(await send(ben, 1, { dueDate: soon(15) }), 201));
    expect(onCredit(c.date, c.dueDate)).toBe(true);
  });

  it('the dealer asks for credit in its portal: a first request, with no limit to raise', async () => {
    const page = await mine(TOM);
    expect(page.accounts).toEqual([expect.objectContaining({ provider: expect.objectContaining({ id: 'company' }), limit: 0, firstRequest: true, canAsk: true })]);
    const r = ok(await ask(TOM), 201);
    expect(r).toMatchObject({ limitBefore: 0, additional: 10000000, requestedLimit: 10000000, state: 'pending', provider: { id: 'company' } });
    // One waiting at a time.
    expect((await ask(TOM)).status).toBe(409);
    expect((await mine(TOM)).accounts[0]).toMatchObject({ canAsk: false, why: expect.stringMatching(/waiting/) });
    // The Super Admin is told, in Finance → Requests.
    expect(await Notification.exists({ tenantId, userId: org.user.id, title: 'Tom Dealer asks for credit' })).toBeTruthy();
    const list = ok(await api.get(`${V}/finance/credit-requests`).query({ state: 'pending' }).set(org.auth));
    expect(list.items[0]).toMatchObject({ buyer: { name: 'Tom Dealer' }, limitBefore: 0, canDecide: true });
    // Still paying in full while it waits.
    expect((await send(tom, 1, { payment: 'credit' })).status).toBe(409);
  });

  it('the Super Admin approves part of it: the dealer can then buy on credit up to that limit', async () => {
    const [waiting] = ok(await api.get(`${V}/finance/credit-requests`).query({ state: 'pending' }).set(org.auth)).items;
    // Part: between what it has (nothing) and what it asked.
    expect((await decide(waiting.id, { decision: 'partial', approvedLimit: 0 })).status).toBe(422);
    expect((await decide(waiting.id, { decision: 'partial', approvedLimit: 200000 })).status).toBe(400);
    const done = ok(await decide(waiting.id, { decision: 'partial', approvedLimit: 50000, note: 'Start with ₹50,000' }));
    expect(done).toMatchObject({ state: 'partly_approved', approvedLimit: 5000000 });
    expect(await limitOf(tom)).toBe(5000000); // its credit terms were made by the approval
    expect((await decide(waiting.id, { decision: 'approve' })).status).toBe(409); // once
    expect(await Notification.exists({ tenantId, userId: TOM.id, title: /approved part of your request for credit/ })).toBeTruthy();
    const page = await mine(TOM);
    expect(page.accounts[0]).toMatchObject({ limit: 5000000, firstRequest: false, canAsk: true });
    expect(page.history[0]).toMatchObject({ why: 'request', from: { limit: 0 }, to: { limit: 5000000 } });

    // On credit now, within the limit (the full-payment bills above are still owed too); over it the salesperson is stopped, the Super Admin may allow it.
    const inv = await invoiceOf(ok(await send(tom, 2, { payment: 'credit', dueDate: soon(30) }), 201));
    expect(onCredit(inv.date, inv.dueDate)).toBe(true);
    const over = await send(tom, 400, { payment: 'credit', dueDate: soon(30) }, sales);
    expect(over.status).toBe(409);
    expect(over.body.error.code).toBe('CREDIT_LIMIT');
    expect(over.body.error.message).toMatch(/over the credit limit/);
    // Paying in full needs no credit: a salesperson may sell it, within what the dealer may owe at once.
    ok(await send(tom, 1, { payment: 'full' }, sales), 201);
  });

  it('a rejected request leaves the dealer paying in full, and it can ask again', async () => {
    const r = ok(await ask(RAJ, { additional: 50000 }), 201);
    expect((await decide(r.id, { decision: 'reject' })).status).toBe(422); // a reason is needed
    expect(ok(await decide(r.id, { decision: 'reject', note: 'Clear the old bills first' }))).toMatchObject({ state: 'rejected', approvedLimit: null });
    expect(await limitOf(raj)).toBeUndefined();
    expect(await Notification.exists({ tenantId, userId: RAJ.id, title: /rejected your request for credit/ })).toBeTruthy();
    expect((await send(raj, 1, { payment: 'credit' })).status).toBe(409);
    ok(await send(raj, 1), 201); // in full
    const again = await mine(RAJ);
    expect(again.accounts[0]).toMatchObject({ firstRequest: true, canAsk: true });
    expect(again.requests[0]).toMatchObject({ state: 'rejected', decisionNote: 'Clear the old bills first' });
    ok(await ask(RAJ, { additional: 20000 }), 201);
  });

  it('approving all of it sets the limit asked; a credit limit set by hand meanwhile cannot be overwritten', async () => {
    const [waiting] = ok(await api.get(`${V}/finance/credit-requests`).query({ state: 'pending' }).set(org.auth)).items;
    // The terms were set by hand after it was asked: the request is out of date.
    ok(await api.put(`${V}/billing/customers/${customers[raj.id]}/profile`).set(org.auth).send({ creditLimit: 5000, creditDays: 15 }));
    const stale = await decide(waiting.id, { decision: 'approve' });
    expect(stale.status).toBe(409);
    expect(await limitOf(raj)).toBe(500000);
  });

  it('billing agrees: a salesperson cannot invoice such a dealer on credit; in full is fine; the approver may allow it', async () => {
    const lee = await partner2();
    const check = ok(await api.get(`${V}/billing/credit-check`).query({ customerId: customers[lee.id], amount: 1000 }).set(sales.auth));
    expect(check).toMatchObject({ noCredit: true, blocked: true });
    const invoice = (who, body) => api.post(`${V}/billing/docs`).set(who.auth).send({ type: 'invoice', customerId: customers[lee.id], items: [{ name: 'Camera', qty: 1, unitPrice: 1000, gstRate: 18 }], ...body });
    const refused = await invoice(sales, { dueDate: soon(30) });
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toMatch(/no approved credit/);
    ok(await invoice(sales, { dueDate: new Date().toISOString() }), 201); // due the day it is dated
    ok(await invoice(org, { dueDate: soon(30) }), 201); // the approver may allow it (audited)
    // A distributor with no limit is still unlimited.
    const open = ok(await api.get(`${V}/billing/credit-check`).query({ customerId: customers[ben.id], amount: 1000 }).set(sales.auth));
    expect(open).toMatchObject({ noCredit: false, blocked: false });
  });

  async function partner2() {
    const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Lee Dealer', phone: '9840090009', company: 'Lee Dealer' }), 201);
    const p = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind: 'dealer' }), 201);
    customers[p.id] = c.id;
    return p;
  }
});
