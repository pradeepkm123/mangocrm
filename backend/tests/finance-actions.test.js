import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { BillingDoc, Notification } from '../src/models/index.js';
import { BillingProfile } from '../src/modules/billing-plus/model.js';
import { PurchaseRequest } from '../src/modules/procure/models.js';
import { PaymentCheck } from '../src/modules/payproof/model.js';
import { ActionItem } from '../src/modules/finance/model.js';

/**
 * Finance, G3 (docs/CHANNEL_NETWORK_PLAN.md phase G; the brief's 2.2): the action centre. Everything
 * waiting on the company, from the sources the person may see, with counts by source; each item can be
 * given to a person who may see it, a priority, a due date and remarks; the simple decisions are made
 * there through the same code as their own pages; a dealer registered by a distributor waits until
 * someone reviews it.
 */
useTestApp();

const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const refused = (r, status, text) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  if (text) expect(r.body.error.message).toMatch(text);
};
async function tradeLogin(org, partnerId, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/network/${partnerId}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { auth: bearer(acc.accessToken) };
}
const ymdAgo = (days) => new Date(Date.now() - days * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

describe('Finance: the action centre', () => {
  let org, tenantId, dist, dealer, cr, D, R, finance, sales, tech, hr, pr, creditReq, approval, order, newDealer, check, inv;
  const list = async (query = {}, who = org) => ok(await api.get(`${V}/actions`).query({ limit: 100, ...query }).set(who.auth));
  const item = (l, source, id) => l.items.find((i) => i.source === source && i.id === String(id));
  const count = (l, source) => l.counts.find((c) => c.source === source);
  const patch = (source, id, body, who = org) => api.patch(`${V}/actions/${source}/${id}`).set(who.auth).send(body);
  const decide = (source, id, body, who = org) => api.post(`${V}/actions/${source}/${id}/decide`).set(who.auth).send(body);

  beforeAll(async () => {
    org = await newOrg('Action org');
    await setOrgPlan(org, 'enterprise');
    tenantId = String(org.user.tenantId);
    const cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Bullet Camera', sku: 'AC-CAM', price: 2500, gstRate: 18, trackStock: true, openingStock: 50 }), 201);
    const customer = async (name, phone) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
    let cd;
    [cd, cr] = [await customer('Kavin Distributor', '9840086001'), await customer('Ravi Dealer', '9840086002')];
    dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: cd.id, kind: 'distributor' }), 201);
    dealer = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: cr.id, kind: 'dealer' }), 201);
    ok(await api.put(`${V}/billing/customers/${cr.id}/profile`).set(org.auth).send({ creditLimit: 20000, creditDays: 15 }));
    D = await tradeLogin(org, dist.id, 'Kavin person');
    R = await tradeLogin(org, dealer.id, 'Ravi person');
    finance = await addMember(org, 'finance');
    sales = await addMember(org, 'sales_executive');
    tech = await addMember(org, 'technician');
    hr = await addMember(org, 'hr');

    // One of each: a purchase request, a credit increase request, a credit approval, an order from a
    // partner, a dealer the distributor registered, a payment check, an overdue invoice.
    pr = ok(await api.post(`${V}/procure/requests`).set(org.auth).send({ items: [{ name: 'Hard disk 2TB', qty: 4 }], reason: 'Stock for January' }), 201);
    creditReq = ok(await api.post(`${V}/portal/finance/credit-requests`).set(R.auth).send({ provider: 'company', additional: 10000, reason: 'Pongal season stock' }), 201);
    // An invoice of ₹90,000 to the dealer, over its ₹20,000 limit, needs an approval.
    approval = ok(await api.post(`${V}/billing/credit-approvals`).set(org.auth).send({ customerId: cr.id, amount: 90000, note: 'Big order' }), 201).approval;
    order = ok(await api.post(`${V}/portal/trade/orders`).set(R.auth).send({ lines: [{ productId: cam.id, qty: 2 }] }), 201);
    newDealer = ok(await api.post(`${V}/portal/trade/dealers`).set(D.auth).send({ name: 'Sundar Dealer', phone: '9840086003', city: 'Madurai' }), 201).dealer;
    inv = ok(await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: cd.id, date: ymdAgo(20), dueDate: ymdAgo(5), items: [{ name: 'Camera kit', qty: 1, unitPrice: 5000, gstRate: 0 }] }), 201);
    const paid = ok(await api.post(`${V}/payments`).set(org.auth).send({ docId: inv.id, amount: 1000, mode: 'UPI', reference: '412300001111' }), 201);
    check = await PaymentCheck.findOne({ tenantId, kind: 'receipt', paymentIds: paid._id || paid.id }).lean();
    expect(check?.state).toMatch(/waiting|flagged/);
  });

  it('lists what waits on the company from the sources each person may see, with counts by source', async () => {
    const all = await list();
    for (const [source, id] of [['purchase_request', pr.id], ['credit_request', creditReq.id], ['credit_approval', approval.id], ['partner_order', order.id], ['dealer_registration', newDealer.id], ['payment_check', check._id], ['overdue_invoice', inv.id]]) {
      expect(item(all, source, id), source).toBeTruthy();
      expect(count(all, source).n, source).toBeGreaterThanOrEqual(1);
    }
    expect(item(all, 'credit_request', creditReq.id)).toMatchObject({ party: 'Ravi Dealer', amount: 1000000, decide: 'credit', link: '/finance?tab=requests', priority: 'normal', assignee: null });
    expect(item(all, 'partner_order', order.id)).toMatchObject({ party: 'Ravi Dealer', decide: null, link: '/partners?view=orders' });
    expect(item(all, 'dealer_registration', newDealer.id)).toMatchObject({ title: 'Sundar Dealer', party: 'Kavin Distributor', decide: 'review' });
    expect(item(all, 'overdue_invoice', inv.id)).toMatchObject({ amount: 400000, title: expect.stringMatching(/5 days overdue/) });
    expect(all.total).toBe(all.counts.reduce((a, c) => a + c.n, 0));

    // A filter by source.
    const credit = await list({ source: 'credit_request' });
    expect(credit.items.every((i) => i.source === 'credit_request')).toBe(true);
    expect(credit.counts.length).toBe(all.counts.length);

    // Sales staff see billing and customers, not payment checks nor purchases, and cannot decide credit.
    const s = await list({}, sales);
    expect(s.counts.map((c) => c.source)).not.toContain('payment_check');
    expect(s.counts.map((c) => c.source)).not.toContain('purchase_request');
    expect(item(s, 'credit_request', creditReq.id)).toMatchObject({ decide: null, canManage: false });
    refused(await api.get(`${V}/actions`).query({ source: 'payment_check' }).set(sales.auth), 403, /payments.verify/);
    refused(await decide('payment_check', check._id, { decision: 'approve' }, sales), 403, /payments.verify/);
    // A technician sees only the dealers (customers.view) and warranty claims; HR sees none of the sources.
    expect((await list({}, tech)).counts.map((c) => c.source)).toEqual(['dealer_registration', 'warranty_claim']);
    refused(await api.get(`${V}/actions`).set(hr.auth), 403, /Missing permission/);
    // Finance verifies payments: it sees the checks and may verify them here.
    expect(item(await list({}, finance), 'payment_check', check._id)).toMatchObject({ decide: 'simple' });
  });

  it('an item is given to a person who may see it, with a priority, a due date and remarks', async () => {
    // Not to someone who cannot see it, nor to a partner's login.
    refused(await patch('credit_request', creditReq.id, { assigneeId: tech.id }), 400, /cannot see/);
    refused(await patch('credit_request', creditReq.id, { assigneeId: hr.id }), 400, /cannot see/);
    // Sales may add a remark but not give it to anyone or set its priority.
    refused(await patch('credit_request', creditReq.id, { priority: 'high' }, sales), 403, /billing.approve/);
    ok(await patch('credit_request', creditReq.id, { remark: 'He paid last month on time' }, sales));
    refused(await patch('credit_request', creditReq.id, {}), 422);

    const out = ok(await patch('credit_request', creditReq.id, { assigneeId: finance.id, priority: 'urgent', due: ymdAgo(1), remark: 'Check his ledger first' }));
    expect(out).toMatchObject({ assignee: { id: finance.id }, priority: 'urgent', due: ymdAgo(1) });
    expect(out.remarks.map((r) => r.text)).toEqual(['He paid last month on time', 'Check his ledger first']);
    expect(await Notification.exists({ tenantId, userId: finance.id, type: 'actions.assigned' }).setOptions({ crossTenant: true })).toBeTruthy();

    // Most urgent first; a due date gone by is late; the person sees it as theirs.
    const all = await list();
    expect(all.items[0]).toMatchObject({ source: 'credit_request', id: creditReq.id, priority: 'urgent', late: true });
    const mine = await list({ mine: 'true' }, finance);
    expect(mine.items.map((i) => i.key)).toEqual([`credit_request:${creditReq.id}`]);
    expect(mine.mine).toBe(1);
    expect(count(mine, 'credit_request')).toMatchObject({ mine: 1 });
    expect(ok(await api.get(`${V}/actions/mine-count`).set(finance.auth))).toEqual({ mine: 1 });
    expect((await list({ priority: 'urgent' })).items.map((i) => i.key)).toEqual([`credit_request:${creditReq.id}`]);
    expect((await list({ assigned: 'none' })).items.some((i) => i.key === `credit_request:${creditReq.id}`)).toBe(false);

    // Taken back: no longer given to anyone.
    const back = ok(await patch('credit_request', creditReq.id, { assigneeId: null }));
    expect(back.assignee).toBeNull();
    ok(await patch('credit_request', creditReq.id, { assigneeId: finance.id }));
  });

  it('simple decisions are made in the centre, through the same rules as their own pages', async () => {
    // A credit request approved in part: the limit changes, the item leaves the list (and "mine").
    refused(await decide('credit_request', creditReq.id, { decision: 'approve' }, sales), 403, /billing.approve/);
    refused(await decide('credit_request', creditReq.id, { decision: 'reject' }), 422);
    ok(await decide('credit_request', creditReq.id, { decision: 'partial', approvedLimit: 25000, note: 'Half for now' }));
    expect((await BillingProfile.findOne({ tenantId, customerId: cr.id }).lean()).creditLimit).toBe(2500000);
    expect(item(await list(), 'credit_request', creditReq.id)).toBeUndefined();
    refused(await decide('credit_request', creditReq.id, { decision: 'approve' }), 409, /no longer waiting/);
    expect(ok(await api.get(`${V}/actions/mine-count`).set(finance.auth))).toEqual({ mine: 0 });
    refused(await patch('credit_request', creditReq.id, { priority: 'low' }), 409);

    // A purchase request rejected, with a reason.
    ok(await decide('purchase_request', pr.id, { decision: 'reject', note: 'Use the stock in the North branch' }));
    expect((await PurchaseRequest.findOne({ tenantId, _id: pr.id }).lean()).status).toBe('rejected');

    // A credit approval approved; a payment check verified by Finance.
    ok(await decide('credit_approval', approval.id, { decision: 'approve' }));
    refused(await decide('payment_check', check._id, { decision: 'partial', approvedLimit: 100 }, finance), 400, /in part/);
    ok(await decide('payment_check', check._id, { decision: 'approve', note: 'Seen in the bank app' }, finance));
    expect((await PaymentCheck.findOne({ tenantId, _id: check._id }).lean()).state).toBe('verified');

    // An order from a partner is decided on its own page; only a credit request is approved in part.
    refused(await decide('partner_order', order.id, { decision: 'approve' }), 400, /own page/);

    const after = await list();
    for (const s of ['credit_request', 'purchase_request', 'credit_approval', 'payment_check']) expect(count(after, s).n, s).toBe(0);
    expect(count(after, 'partner_order').n).toBe(1);
  });

  it('a dealer registered by a distributor waits until someone reviews it', async () => {
    refused(await decide('dealer_registration', newDealer.id, { decision: 'approve' }), 400, /reviewed/);
    ok(await decide('dealer_registration', newDealer.id, { decision: 'review', note: 'GST checked' }, tech));
    expect(item(await list(), 'dealer_registration', newDealer.id)).toBeUndefined();
    const m = await ActionItem.findOne({ tenantId, source: 'dealer_registration', refId: newDealer.id }).lean();
    expect(m).toMatchObject({ reviewedByName: expect.any(String), remarks: [expect.objectContaining({ text: 'GST checked' })] });
    refused(await decide('dealer_registration', newDealer.id, { decision: 'review' }), 409);
    // The dealers the company added itself never wait here.
    expect(item(await list(), 'dealer_registration', dealer.id)).toBeUndefined();
  });
  it('an item filed in a branch is not given to someone held to another branch, nor shown to them', async () => {
    const north = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'North' }), 201);
    const south = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'South' }), 201);
    const northAdmin = await addMember(org, 'branch_admin', { branchId: north.id });
    await BillingDoc.updateOne({ tenantId, _id: inv.id }, { $set: { branchId: south.id } });
    refused(await patch('overdue_invoice', inv.id, { assigneeId: northAdmin.id }), 400, /another branch/);
    expect(item(await list({}, northAdmin), 'overdue_invoice', inv.id)).toBeUndefined();
    refused(await patch('overdue_invoice', inv.id, { remark: 'Mine?' }, northAdmin), 404);
    // The Super Admin with North open does not see it either; with South open, or all branches, does.
    const viewing = async (b) => ok(await api.get(`${V}/actions`).query({ source: 'overdue_invoice' }).set({ ...org.auth, 'X-Branch': b }));
    expect(item(await viewing(north.id), 'overdue_invoice', inv.id)).toBeUndefined();
    expect(item(await viewing(south.id), 'overdue_invoice', inv.id)).toBeTruthy();
    // Someone of that branch is given it.
    const southAdmin = await addMember(org, 'branch_admin', { branchId: south.id });
    expect(ok(await patch('overdue_invoice', inv.id, { assigneeId: southAdmin.id, due: ymdAgo(-3) })).assignee.id).toBe(southAdmin.id);
    expect(item(await list({ mine: 'true' }, southAdmin), 'overdue_invoice', inv.id)).toMatchObject({ mine: true, late: false });
  });
});
