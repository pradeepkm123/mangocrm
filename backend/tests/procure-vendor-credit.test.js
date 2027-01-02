import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Notification } from '../src/models/index.js';
import { Vendor, VendorPayment, Purchase } from '../src/modules/billing-plus/model.js';
import { CreditLimitRequest, PurchaseOrder } from '../src/modules/procure/models.js';

useTestApp();

const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });

async function portalLogin(org, vendorId, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = await api.post(`${V}/partners/vendor/${vendorId}/logins`).set(org.auth).send({ name, email });
  if (add.status !== 201) throw new Error(`add login ${add.status} ${JSON.stringify(add.body)}`);
  const token = new URL(add.body.data.devInviteLink).searchParams.get('token');
  const acc = await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' });
  if (acc.status !== 200) throw new Error(`accept ${acc.status} ${JSON.stringify(acc.body)}`);
  return { id: add.body.data.login.id, auth: bearer(acc.body.data.accessToken) };
}

describe('vendor credit: the account, requests the vendor decides, alerts, debit and credit notes', () => {
  let org, tenantId, finance;
  const vendor = async (body) => (await api.post(`${V}/billing/vendors`).set(org.auth).send(body)).body.data;
  const bill = (vendorId, rupees, extra = {}) => api.post(`${V}/billing/purchases`).set(org.auth).send({ vendorId, items: [{ name: 'Lot', qty: 1, unitPrice: rupees, gstRate: 0 }], ...extra });
  const credit = (who, vendorId) => api.get(`${V}/procure/vendors/${vendorId}/credit`).set(who.auth);
  const portal = (who) => api.get(`${V}/portal/vendor/credit`).set(who.auth);
  const decide = (who, reqId, body) => api.post(`${V}/portal/vendor/credit-requests/${reqId}/decide`).set(who.auth).send(body);
  const ask = (who, vendorId, body) => api.post(`${V}/procure/vendors/${vendorId}/credit-requests`).set(who.auth).send(body);
  const limitOf = async (id) => (await Vendor.findOne({ tenantId, _id: id }).lean()).creditLimit;

  beforeAll(async () => {
    org = await newOrg('Vendor credit');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    finance = await addMember(org, 'finance');
    await CreditLimitRequest.init(); // the one-pending-request index
  });

  it('the credit account; the limit changes only when the vendor approves; one request at a time', async () => {
    const va = await vendor({ name: 'Vendor A', phone: '9840073001', creditLimit: 50000, creditDays: 30 });
    const vb = await vendor({ name: 'Vendor B', phone: '9840073002', creditLimit: 10000 });
    const vc = await vendor({ name: 'Vendor C', phone: '9840073003' });
    const a = await portalLogin(org, va.id, 'Person at Vendor A');
    const c = await portalLogin(org, vc.id, 'Person at Vendor C');

    const b1 = await bill(va.id, 30000);
    expect(b1.status).toBe(201);
    expect(b1.body.data.creditAlert).toBeUndefined();
    const acct = (await credit(org, va.id)).body.data;
    expect(acct).toMatchObject({ limit: 5000000, days: 30, used: 3000000, committed: 0, available: 2000000, usedPct: 60, over: false, portal: true, pending: { count: 1, amount: 3000000 }, overdue: { count: 0 } });

    // With portal access the company does not set the vendor's limit itself; without, it does.
    const locked = await api.patch(`${V}/billing/vendors/${va.id}`).set(org.auth).send({ creditLimit: 80000 });
    expect(locked.status).toBe(409);
    expect(await limitOf(va.id)).toBe(5000000);
    expect((await api.patch(`${V}/billing/vendors/${va.id}`).set(org.auth).send({ creditLimit: 50000, phone: '9840073011' })).status).toBe(200); // unchanged limit: fine
    expect((await api.patch(`${V}/billing/vendors/${vb.id}`).set(org.auth).send({ creditLimit: 20000 })).status).toBe(200);
    expect(await limitOf(vb.id)).toBe(2000000);
    expect((await ask(org, vb.id, { additional: 5000 })).status).toBe(409); // no portal: nobody to decide

    // The company asks for ₹25,000 more; one request waits at a time.
    const r1 = await ask(finance, va.id, { additional: 25000, reason: 'Festive season stock' });
    expect(r1.status).toBe(201);
    expect(r1.body.data).toMatchObject({ status: 'pending', currentLimit: 5000000, requestedLimit: 7500000, outstanding: 3000000, told: 1 });
    expect((await ask(org, va.id, { additional: 1000 })).status).toBe(409);
    expect(await Notification.countDocuments({ tenantId, userId: a.id, type: 'portal.credit' })).toBe(1);

    // In the vendor's portal: the request, never who in the company raised it. Another vendor cannot decide it.
    const seen = (await portal(a)).body.data;
    expect(seen.pendingRequest).toMatchObject({ id: r1.body.data.id, requestedLimit: 7500000 });
    expect(seen.requests[0]).not.toHaveProperty('raisedByName');
    expect(JSON.stringify(seen)).not.toMatch(/finance \d/); // the finance member's name
    expect((await decide(c, r1.body.data.id, { decision: 'approve' })).status).toBe(404);
    // Vendor C has no limit of its own: the company's starting limit (Rs 5,00,000) is its limit.
    expect((await portal(c)).body.data).toMatchObject({ vendorName: 'Vendor C', limit: 50000000, ownLimit: 0, isDefault: true, pendingRequest: null, requests: [] });
    expect((await api.get(`${V}/procure/vendors/${va.id}/credit`).set(a.auth)).status).toBe(403);

    // Part approval must be between the current and the asked limit.
    expect((await decide(a, r1.body.data.id, { decision: 'partial', approvedLimit: 80000 })).status).toBe(400);
    expect((await decide(a, r1.body.data.id, { decision: 'partial', approvedLimit: 40000 })).status).toBe(400);
    expect((await decide(a, r1.body.data.id, { decision: 'partial' })).status).toBe(422);

    // Two answers at once: one wins, and the limit matches it.
    const both = await Promise.all([
      decide(a, r1.body.data.id, { decision: 'partial', approvedLimit: 60000, note: 'Up to 60k this quarter' }),
      decide(a, r1.body.data.id, { decision: 'approve' }),
    ]);
    expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
    const won = await CreditLimitRequest.findOne({ tenantId, _id: r1.body.data.id }).lean();
    expect(await limitOf(va.id)).toBe(won.status === 'approved' ? 7500000 : 6000000);
    expect(await Notification.countDocuments({ tenantId, userId: org.user.id, type: 'vendor.credit' })).toBe(1);
    expect((await decide(a, r1.body.data.id, { decision: 'reject' })).status).toBe(409);

    // Rejected: the limit stays. Withdrawn: the vendor can no longer decide it.
    const before = await limitOf(va.id);
    const r2 = (await ask(org, va.id, { additional: 10000 })).body.data;
    expect((await decide(a, r2.id, { decision: 'reject', note: 'Clear the open bill first' })).status).toBe(200);
    expect(await limitOf(va.id)).toBe(before);
    const r3 = (await ask(org, va.id, { additional: 10000 })).body.data;
    expect((await api.post(`${V}/procure/credit-requests/${r3.id}/withdraw`).set(org.auth)).status).toBe(200);
    expect((await decide(a, r3.id, { decision: 'approve' })).status).toBe(409);
    expect(await limitOf(va.id)).toBe(before);
    const list = (await credit(org, va.id)).body.data.requests.map((r) => r.status);
    expect(list).toEqual(['withdrawn', 'rejected', won.status]);
  });

  it('the limit binds: an order or bill on credit past it is refused (the alert at 80% is told once); paid in advance is never refused', async () => {
    // Was 'going over the limit raises an alert, never a block' (decision 4 of docs/VENDOR_SCM_PLAN.md): the owner wants a real limit.
    const vd = await vendor({ name: 'Vendor D', phone: '9840073004', creditLimit: 10000 });
    const d = await portalLogin(org, vd.id, 'Person at Vendor D');
    const order = (rupees, terms = 'credit') => api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vd.id, terms, items: [{ name: 'Cable roll', qty: 1, unitPrice: rupees, gstRate: 0 }] });
    const staffAlerts = () => Notification.countDocuments({ tenantId, userId: org.user.id, type: 'vendor.credit', title: /Vendor D/ });

    const o1 = await order(7000); // 70%: nothing yet
    expect(o1.status).toBe(201);
    expect(o1.body.data.creditAlert).toBeUndefined();
    expect((await order(9000, 'advance')).body.data.creditAlert).toBeUndefined(); // paid ahead: not credit, never refused
    const o2 = await order(1500); // 85%: told once, to both sides
    expect(o2.status).toBe(201);
    expect(o2.body.data.creditAlert).toMatchObject({ limit: 1000000, before: 700000, after: 850000, usedPct: 85, near: true, over: 0 });
    expect(await staffAlerts()).toBe(1);
    expect(await Notification.countDocuments({ tenantId, userId: d.id, type: 'portal.credit' })).toBe(1);
    const o3 = await order(500); // 90%: already told
    expect(o3.status).toBe(201);
    expect(o3.body.data.creditAlert).toBeUndefined();
    expect(await staffAlerts()).toBe(1);

    // Past the limit: refused, nothing is made, and it says why and what to do.
    const before = await PurchaseOrder.countDocuments({ tenantId, vendorId: vd.id });
    const no = await order(1500);
    expect(no.status).toBe(409);
    expect(no.body.error.code).toBe('CREDIT_LIMIT');
    expect(no.body.error.message).toMatch(/₹10,000/);
    expect(no.body.error.details.credit).toMatchObject({ limit: 1000000, used: 900000, adding: 150000, room: 100000, short: 50000, canAsk: true, vendorName: 'Vendor D' });
    expect(await PurchaseOrder.countDocuments({ tenantId, vendorId: vd.id })).toBe(before);

    // A bill typed in counts the same way, and so does editing it bigger.
    const b = await bill(vd.id, 1500);
    expect(b.status).toBe(409);
    expect(b.body.error.code).toBe('CREDIT_LIMIT');
    const small = await bill(vd.id, 1000);
    expect(small.status).toBe(201); // exactly the room left
    const grow = await api.patch(`${V}/billing/purchases/${small.body.data.id}`).set(org.auth).send({ items: [{ name: 'Lot', qty: 1, unitPrice: 1200, gstRate: 0 }] });
    expect(grow.status).toBe(409);
    expect((await credit(org, vd.id)).body.data).toMatchObject({ over: false, available: 0, used: 100000, committed: 900000 });
  });

  it('debit and credit notes: approved by the Super Admin, settle the bill, never money; cancelled ones come off', async () => {
    const ve = await vendor({ name: 'Vendor E', phone: '9840073005' });
    const vf = await vendor({ name: 'Vendor F', phone: '9840073006' });
    const e = await portalLogin(org, ve.id, 'Person at Vendor E');
    const billE = (await bill(ve.id, 10000, { billNo: 'E-501' })).body.data;
    const billF = (await bill(vf.id, 2000)).body.data;
    const note = (who, body) => api.post(`${V}/procure/vendor-notes`).set(who.auth).send({ vendorId: ve.id, ...body });
    const billNow = async (id) => Purchase.findOne({ tenantId, _id: id }).lean();

    // Checked: bigger than the bill, another vendor's bill, no reason.
    expect((await note(finance, { kind: 'debit_note', purchaseId: billE.id, taxable: 9000, gstRate: 18, reason: 'Too much' })).status).toBe(400);
    expect((await note(finance, { kind: 'debit_note', purchaseId: billF.id, taxable: 100, reason: 'Wrong vendor' })).status).toBe(400);
    expect((await note(finance, { kind: 'debit_note', purchaseId: billE.id, taxable: 100 })).status).toBe(422);

    // Finance records a debit note: it waits for the Super Admin, and the bill is unchanged.
    const dn = await note(finance, { kind: 'debit_note', purchaseId: billE.id, taxable: 1000, gstRate: 18, reason: '2 cameras damaged in transit' });
    expect(dn.status).toBe(201);
    expect(dn.body.data).toMatchObject({ status: 'pending', taxable: 100000, tax: 18000, amount: 118000, billNumber: `${billE.number} · bill E-501` });
    expect(dn.body.data.number).toMatch(/^DN\//);
    expect((await billNow(billE.id)).amountPaid).toBe(0);
    expect(await Notification.countDocuments({ tenantId, userId: org.user.id, type: 'vendor.note' })).toBe(1);
    expect((await portal(e)).body.data.notes).toHaveLength(0); // not approved: the vendor does not see it
    expect((await api.post(`${V}/procure/vendor-notes/${dn.body.data.id}/approve`).set(finance.auth)).status).toBe(403);

    const ok1 = await api.post(`${V}/procure/vendor-notes/${dn.body.data.id}/approve`).set(org.auth);
    expect(ok1.status).toBe(200);
    expect(ok1.body.data).toMatchObject({ status: 'approved', history: [{ action: 'created' }, { action: 'approved' }] });
    expect(await billNow(billE.id)).toMatchObject({ amountPaid: 118000, status: 'Partially Paid' });
    expect((await api.post(`${V}/procure/vendor-notes/${dn.body.data.id}/approve`).set(org.auth)).status).toBe(409);
    let acct = (await credit(org, ve.id)).body.data;
    expect(acct.outstanding).toBe(1000000 - 118000);
    // Not money: not in the vendor payments list, and its row is not deleted as a payment.
    const pays = (await api.get(`${V}/billing/vendor-payments?vendorId=${ve.id}`).set(org.auth)).body.data;
    expect(pays).toHaveLength(0);
    const row = await VendorPayment.findOne({ tenantId, noteId: dn.body.data.id }).lean();
    expect(row).toMatchObject({ kind: 'note', mode: 'Debit note', accountId: null, amount: 118000 });
    expect((await api.delete(`${V}/billing/vendor-payments/${row._id}`).set(org.auth)).status).toBe(409);
    const ledger = (await api.get(`${V}/billing/ledger/vendor/${ve.id}`).set(org.auth)).body.data;
    expect(ledger.rows.find((r) => r.kind === 'note')).toMatchObject({ credit: 118000 });
    expect(ledger.closing).toBe(1000000 - 118000);
    // The vendor sees it, without who made or approved it.
    const pn = (await portal(e)).body.data.notes;
    expect(pn).toHaveLength(1);
    expect(pn[0]).toMatchObject({ number: dn.body.data.number, amount: 118000, label: 'Debit note' });
    for (const k of ['createdByName', 'approvedByName', 'history', 'vendorId']) expect(pn[0]).not.toHaveProperty(k);

    // The Super Admin's own credit note, on account, is approved as it is made; the same vendor number is not taken twice.
    const cn = await note(org, { kind: 'credit_note', taxable: 500, gstRate: 0, vendorRef: 'CN-77', reason: 'Rate difference on last month' });
    expect(cn.status).toBe(201);
    expect(cn.body.data).toMatchObject({ status: 'approved', amount: 50000, purchaseId: null, history: [{ action: 'created' }, { action: 'approved (own note)' }] });
    expect((await note(org, { kind: 'credit_note', taxable: 10, vendorRef: 'CN-77', reason: 'Again' })).status).toBe(409);
    acct = (await credit(org, ve.id)).body.data;
    expect(acct.advance.onAccount).toBe(50000);
    expect(acct.outstanding).toBe(1000000 - 168000);

    // Put on the bill.
    const moved = await api.post(`${V}/procure/vendors/${ve.id}/apply-credit`).set(finance.auth).send({});
    expect(moved.status).toBe(200);
    expect(moved.body.data.moved).toBe(50000);
    expect(moved.body.data.credit.advance.onAccount).toBe(0);
    expect((await billNow(billE.id)).amountPaid).toBe(168000);

    // Cancelled: taken off the bill again. An approved note is cancelled by the Super Admin only.
    expect((await api.post(`${V}/procure/vendor-notes/${cn.body.data.id}/cancel`).set(finance.auth).send({ note: 'Wrong' })).status).toBe(403);
    expect((await api.post(`${V}/procure/vendor-notes/${cn.body.data.id}/cancel`).set(org.auth).send({ note: 'Vendor withdrew it' })).status).toBe(200);
    expect((await billNow(billE.id)).amountPaid).toBe(118000);
    expect(await VendorPayment.countDocuments({ tenantId, noteId: cn.body.data.id })).toBe(0); // soft-deleted
    expect((await api.post(`${V}/procure/vendor-notes/${dn.body.data.id}/cancel`).set(org.auth).send({ note: 'Goods were fine after all' })).status).toBe(200);
    expect(await billNow(billE.id)).toMatchObject({ amountPaid: 0, status: 'Unpaid' });
    expect((await credit(org, ve.id)).body.data.outstanding).toBe(1000000);

    // A note waiting is dropped by whoever records notes.
    const p = (await note(finance, { kind: 'debit_note', taxable: 200, reason: 'Short supply' })).body.data;
    expect((await api.post(`${V}/procure/vendor-notes/${p.id}/cancel`).set(finance.auth).send({ note: 'Typed twice' })).status).toBe(200);
    expect((await api.get(`${V}/procure/vendor-notes?vendorId=${ve.id}`).set(org.auth)).body.data.map((n) => n.status)).toEqual(['cancelled', 'cancelled', 'cancelled']);
  });
});
