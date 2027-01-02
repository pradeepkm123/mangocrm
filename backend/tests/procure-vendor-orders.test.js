import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Notification, Product } from '../src/models/index.js';
import { Purchase, VendorPayment } from '../src/modules/billing-plus/model.js';
import { PurchaseOrder, PurchaseRequest } from '../src/modules/procure/models.js';

useTestApp();

const V = '/api/v1';
const DAY = 864e5;
const ymd = (ms) => new Date(Date.now() + 5.5 * 36e5 + ms).toISOString().slice(0, 10); // a day in India, `ms` from now
const bearer = (token) => ({ Authorization: `Bearer ${token}` });

/** Gives a vendor a portal login as the Super Admin and signs it in through the invitation. */
async function portalLogin(org, vendorId, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = await api.post(`${V}/partners/vendor/${vendorId}/logins`).set(org.auth).send({ name, email });
  if (add.status !== 201) throw new Error(`add login ${add.status} ${JSON.stringify(add.body)}`);
  const token = new URL(add.body.data.devInviteLink).searchParams.get('token');
  const acc = await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' });
  if (acc.status !== 200) throw new Error(`accept ${acc.status} ${JSON.stringify(acc.body)}`);
  return { id: add.body.data.login.id, auth: bearer(acc.body.data.accessToken) };
}

describe('purchase orders sent to a vendor: its answer, dispatches, and the money', () => {
  let org, tenantId, finance, vendorA, vendorB, cam, a, b;
  const order = (body) => api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendorA.id, ...body });
  const staffView = async (id) => (await api.get(`${V}/procure/orders/${id}`).set(org.auth)).body.data;
  const vendorView = async (id, who = a) => (await api.get(`${V}/portal/vendor/orders/${id}`).set(who.auth)).body.data;

  beforeAll(async () => {
    org = await newOrg('Vendor orders');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    finance = await addMember(org, 'finance');
    vendorA = (await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Vendor A', phone: '9840071001', creditDays: 30 })).body.data;
    vendorB = (await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Vendor B', phone: '9840071002' })).body.data;
    cam = (await api.post(`${V}/products`).set(org.auth).send({ name: 'Bullet Camera', price: 2500, purchasePrice: 1000, gstRate: 18, trackStock: true, openingStock: 0 })).body.data;
    a = await portalLogin(org, vendorA.id, 'Person at Vendor A');
    b = await portalLogin(org, vendorB.id, 'Person at Vendor B');
  });

  it('advance: the vendor accepts once, reports the dispatch; the advance pays each bill as it is recorded', async () => {
    const r = await order({ terms: 'advance', items: [{ productId: cam.id, qty: 4, unitPrice: 1000, gstRate: 18 }] });
    expect(r.status).toBe(201);
    const id = r.body.data.id;
    expect(r.body.data).toMatchObject({ terms: 'advance', creditDays: 0, vendorState: 'sent', shipments: [], money: { total: 472000, paid: 0, balance: 472000, state: 'due' } });

    // The vendor sees it waiting for its answer; the other vendor and staff cannot touch it.
    const list = (await api.get(`${V}/portal/vendor/orders`).set(a.auth)).body.data.items;
    expect(list.find((o) => o.id === id)).toMatchObject({ vendorState: 'sent', terms: 'advance', money: { state: 'due', balance: 472000 } });
    expect((await api.get(`${V}/portal/vendor/summary`).set(a.auth)).body.data.waiting).toBe(1);
    expect((await api.get(`${V}/portal/vendor/orders/${id}`).set(b.auth)).status).toBe(404);
    expect((await api.post(`${V}/portal/vendor/orders/${id}/accept`).set(b.auth)).status).toBe(404);
    expect((await api.post(`${V}/portal/vendor/orders/${id}/accept`).set(org.auth)).status).toBe(403);

    // Dispatch needs an answer first; two accepts at once: one wins.
    const early = await api.post(`${V}/portal/vendor/orders/${id}/dispatch`).set(a.auth).send({ carrier: 'VRL Logistics' });
    expect(early.status).toBe(409);
    expect(early.body.error?.message || early.body.message).toMatch(/Approve the order/);
    const both = await Promise.all([api.post(`${V}/portal/vendor/orders/${id}/accept`).set(a.auth), api.post(`${V}/portal/vendor/orders/${id}/accept`).set(a.auth)]);
    expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
    expect((await staffView(id)).vendorState).toBe('accepted');
    expect(await Notification.countDocuments({ tenantId, title: { $regex: 'Vendor A approved' } })).toBeGreaterThan(0);

    // The advance, in full; not more than is owed.
    const pay = await api.post(`${V}/procure/orders/${id}/pay`).set(org.auth).send({ amount: 4720, mode: 'UPI', reference: 'UTR-9001' });
    expect(pay.status).toBe(201);
    expect(pay.body.data.money).toMatchObject({ paid: 472000, advance: 472000, balance: 0, state: 'paid' });
    expect((await api.post(`${V}/procure/orders/${id}/pay`).set(org.auth).send({ amount: 1 })).status).toBe(400);
    expect((await api.post(`${V}/procure/orders/${id}/pay`).set(finance.auth).send({ amount: 1 })).status).not.toBe(201);
    expect((await vendorView(id)).money).toMatchObject({ paid: 472000, balance: 0, state: 'paid' });
    expect(await Notification.countDocuments({ tenantId, userId: a.id, title: { $regex: 'Payment received' } })).toBe(1);

    // The dispatch: not dated ahead; with its transport and tracking number.
    expect((await api.post(`${V}/portal/vendor/orders/${id}/dispatch`).set(a.auth).send({ carrier: 'VRL Logistics', dispatchedOn: ymd(3 * DAY) })).status).toBe(400);
    const sent = await api.post(`${V}/portal/vendor/orders/${id}/dispatch`).set(a.auth).send({ carrier: 'VRL Logistics', trackingNo: 'LR-55021', expectedOn: ymd(2 * DAY), note: 'First 2 boxes' });
    expect(sent.status).toBe(200);
    expect(sent.body.data).toMatchObject({ vendorState: 'dispatched', shipments: [{ carrier: 'VRL Logistics', trackingNo: 'LR-55021', dispatchedOn: ymd(0), expectedOn: ymd(2 * DAY), byName: 'Person at Vendor A' }] });
    const seen = await staffView(id);
    expect(seen).toMatchObject({ vendorState: 'dispatched', shipments: [{ carrier: 'VRL Logistics', trackingNo: 'LR-55021' }] });
    expect(await Notification.countDocuments({ tenantId, title: { $regex: 'dispatched by Vendor A' } })).toBeGreaterThan(0);

    // Half arrives and is billed: the advance pays that bill and the rest waits for the next one.
    const line = seen.items[0].id;
    expect((await api.post(`${V}/procure/orders/${id}/receive`).set(org.auth).send({ items: [{ lineId: line, qty: 2 }] })).status).toBe(200);
    const b1 = await api.post(`${V}/procure/orders/${id}/bill`).set(org.auth).send({ billNo: 'A-501' });
    expect(b1.status).toBe(201);
    expect(await Purchase.findOne({ tenantId, _id: b1.body.data.bill.id }).lean()).toMatchObject({ status: 'Paid', amountPaid: 236000 });
    expect((await staffView(id)).money).toMatchObject({ billed: 236000, paid: 472000, advance: 236000, balance: 0, state: 'paid' });
    expect((await api.post(`${V}/procure/orders/${id}/receive`).set(org.auth).send({ items: [{ lineId: line, qty: 2 }] })).status).toBe(200);
    const b2 = await api.post(`${V}/procure/orders/${id}/bill`).set(org.auth).send({ billNo: 'A-502' });
    expect(await Purchase.findOne({ tenantId, _id: b2.body.data.bill.id }).lean()).toMatchObject({ status: 'Paid', amountPaid: 236000 });
    const done = await staffView(id);
    expect(done).toMatchObject({ status: 'billed', money: { billed: 472000, paid: 472000, advance: 0, balance: 0, state: 'paid' } });
    // The money moved, not added: the payments still add up to what was paid, each on a bill.
    const rows = await VendorPayment.find({ tenantId, orderId: id }).lean();
    expect(rows.reduce((s, p) => s + p.amount, 0)).toBe(472000);
    expect(rows.every((p) => p.purchaseId)).toBe(true);
    expect((await api.get(`${V}/billing/ledger/vendor/${vendorA.id}`).set(org.auth)).body.data.closing).toBe(0);
    expect((await Product.findOne({ tenantId, _id: cam.id }).lean()).stock).toBe(4);
  });

  it('credit: the bill is due the order\'s credit days later and shows overdue; pay against the order', async () => {
    const r = await order({ terms: 'credit', creditDays: 15, items: [{ productId: cam.id, qty: 2, unitPrice: 1000, gstRate: 18 }] });
    const id = r.body.data.id;
    expect(r.body.data).toMatchObject({ terms: 'credit', creditDays: 15, money: { total: 236000, state: 'not_due' } });
    // Without days given, the vendor's own credit days.
    expect((await order({ terms: 'credit', items: [{ name: 'Cable', qty: 1, unitPrice: 100 }] })).body.data.creditDays).toBe(30);

    expect((await api.post(`${V}/procure/orders/${id}/pay`).set(org.auth).send({ amount: 1000, mode: 'Cash' })).body.data.money).toMatchObject({ paid: 100000, advance: 100000, balance: 136000, state: 'not_due' });
    expect((await api.post(`${V}/portal/vendor/orders/${id}/accept`).set(a.auth)).status).toBe(200);
    const line = (await staffView(id)).items[0].id;
    await api.post(`${V}/procure/orders/${id}/receive`).set(org.auth).send({ items: [{ lineId: line, qty: 2 }] });
    const billDate = new Date(Date.now() - 20 * DAY);
    const bill = (await api.post(`${V}/procure/orders/${id}/bill`).set(org.auth).send({ billNo: 'A-601', date: billDate.toISOString() })).body.data.bill;
    const saved = await Purchase.findOne({ tenantId, _id: bill.id }).lean();
    expect(Math.round((new Date(saved.dueDate) - billDate) / DAY)).toBe(15);
    expect(saved).toMatchObject({ amountPaid: 100000, status: 'Partially Paid' });
    const m = (await staffView(id)).money;
    expect(m).toMatchObject({ paid: 100000, advance: 0, balance: 136000, state: 'overdue' });
    expect((await vendorView(id)).money).toMatchObject({ balance: 136000, state: 'overdue', dueOn: m.dueOn });

    expect((await api.post(`${V}/procure/orders/${id}/pay`).set(org.auth).send({ amount: 2000 })).status).toBe(400);
    expect((await api.post(`${V}/procure/orders/${id}/pay`).set(org.auth).send({ amount: 1360, mode: 'Bank transfer', reference: 'NEFT-1' })).body.data.money).toMatchObject({ balance: 0, state: 'paid' });
    expect(await Purchase.findOne({ tenantId, _id: bill.id }).lean()).toMatchObject({ status: 'Paid', amountPaid: 236000 });
  });

  it('on delivery: due on the day the goods came; a decline cancels the order and frees its request', async () => {
    const pr = (await api.post(`${V}/procure/requests`).set(org.auth).send({ items: [{ productId: cam.id, qty: 3 }], reason: 'Site job' })).body.data;
    await api.post(`${V}/procure/requests/${pr.id}/decide`).set(org.auth).send({ approve: true });
    const declined = (await order({ terms: 'on_delivery', requestIds: [pr.id], items: [{ productId: cam.id, qty: 3, unitPrice: 1000 }] })).body.data;
    expect((await PurchaseRequest.findOne({ tenantId, _id: pr.id }).lean()).status).toBe('ordered');
    expect((await api.post(`${V}/portal/vendor/orders/${declined.id}/decline`).set(a.auth).send({ reason: 'no' })).status).toBe(422); // a reason is needed
    const no = await api.post(`${V}/portal/vendor/orders/${declined.id}/decline`).set(a.auth).send({ reason: 'Out of stock until March' });
    expect(no.status).toBe(200);
    expect(no.body.data).toMatchObject({ status: 'cancelled', vendorState: 'declined', vendorNote: 'Out of stock until March' });
    expect((await PurchaseRequest.findOne({ tenantId, _id: pr.id }).lean())).toMatchObject({ status: 'approved', orderId: null });
    const again = await api.post(`${V}/portal/vendor/orders/${declined.id}/accept`).set(a.auth);
    expect(again.status).toBe(409);
    expect(again.body.error?.message || again.body.message).toMatch(/declined/);
    expect(await Notification.countDocuments({ tenantId, title: { $regex: 'Vendor A declined' } })).toBeGreaterThan(0);

    const od = (await order({ terms: 'on_delivery', items: [{ productId: cam.id, qty: 1, unitPrice: 1000, gstRate: 18 }] })).body.data;
    expect(od.money).toMatchObject({ terms: 'on_delivery', state: 'not_due', dueOn: null });
    await api.post(`${V}/portal/vendor/orders/${od.id}/accept`).set(a.auth);
    await api.post(`${V}/procure/orders/${od.id}/receive`).set(org.auth).send({ items: [{ lineId: od.items[0].id, qty: 1 }] });
    expect((await staffView(od.id)).money).toMatchObject({ state: 'due', dueOn: ymd(0), balance: 118000 });
    // Its bill is due at once.
    const bill = (await api.post(`${V}/procure/orders/${od.id}/bill`).set(org.auth).send({})).body.data.bill;
    const saved = await Purchase.findOne({ tenantId, _id: bill.id }).lean();
    expect(Math.abs(new Date(saved.dueDate) - new Date(saved.date))).toBeLessThan(1000);
  });

  it('orders made before vendors could answer read as waiting; a cancelled order is told to the vendor', async () => {
    const old = (await order({ items: [{ name: 'Old order line', qty: 1, unitPrice: 50 }] })).body.data;
    await PurchaseOrder.collection.updateOne({ _id: PurchaseOrder.castObject({ _id: old.id })._id }, { $unset: { vendorState: '', terms: '', creditDays: '', shipments: '' } });
    expect((await staffView(old.id))).toMatchObject({ vendorState: 'sent', terms: 'credit', shipments: [] });
    expect((await vendorView(old.id))).toMatchObject({ vendorState: 'sent', terms: 'credit' });
    expect((await api.post(`${V}/portal/vendor/orders/${old.id}/accept`).set(a.auth)).status).toBe(200);

    const gone = (await order({ items: [{ name: 'Not needed', qty: 1, unitPrice: 50 }] })).body.data;
    expect((await api.post(`${V}/procure/orders/${gone.id}/cancel`).set(org.auth)).status).toBe(200);
    expect(await Notification.countDocuments({ tenantId, userId: a.id, title: `Purchase order ${gone.number} cancelled` })).toBe(1);
    expect((await api.post(`${V}/portal/vendor/orders/${gone.id}/accept`).set(a.auth)).status).toBe(409);
  });
});
