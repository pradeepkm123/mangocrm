import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Notification } from '../src/models/index.js';
import { PurchaseOrder } from '../src/modules/procure/models.js';

useTestApp();

const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const msg = (r) => r.body.error?.message || r.body.message || '';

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

/**
 * The owner's story, first part: the Super Admin picks one vendor among many, raises a purchase order, the vendor
 * approves it and the Super Admin is told at once; nobody is told who may not see purchasing; an answer is given once;
 * and the vendor can never change what the company ordered.
 */
describe('a purchase order to one vendor among many: the vendor approves it and the Super Admin knows', () => {
  let org, tenantId, finance, buyer, otherBuyer, sales, ram, ramTwo, other, cam, ramLogin, otherLogin;
  const order = (body, who = org) => api.post(`${V}/procure/orders`).set(who.auth).send({ vendorId: ram.id, ...body });
  const staffView = async (id) => (await api.get(`${V}/procure/orders/${id}`).set(org.auth)).body.data;
  const vendorView = async (id, who = ramLogin) => (await api.get(`${V}/portal/vendor/orders/${id}`).set(who.auth)).body.data;
  const told = (userId, number, word) => Notification.countDocuments({ tenantId, userId, type: 'purchase.order', title: { $regex: `${word} ${number.replace(/\//g, '\\/')}` } });

  beforeAll(async () => {
    org = await newOrg('Vendor PO');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    finance = await addMember(org, 'finance'); // holds purchases.edit: may approve and pay
    const avadi = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'Avadi', code: 'AVD' })).body.data.id;
    const guindy = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'Guindy', code: 'GDY' })).body.data.id;
    buyer = await addMember(org, 'branch_admin', { branchId: avadi }); // may see and make purchase orders, not approve them
    otherBuyer = await addMember(org, 'branch_admin', { branchId: guindy }); // the same, in another branch, and did not make this one
    sales = await addMember(org, 'sales_executive'); // may not see purchasing at all
    // Many vendors; two of them have a contact called Ram, told apart by their company.
    await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Chennai Electronics', phone: '9840070001' });
    ram = (await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Ram', company: 'RamCO Dealer Pvt Ltd', contactPerson: 'Ram', phone: '9840070002', creditDays: 30 })).body.data;
    ramTwo = (await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Ram', company: 'Ram Electricals', phone: '9840070003' })).body.data;
    other = (await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Other Vendor', phone: '9840070004' })).body.data;
    cam = (await api.post(`${V}/products`).set(org.auth).send({ name: 'Bullet Camera', price: 2500, purchasePrice: 1000, gstRate: 18, trackStock: true, openingStock: 0 })).body.data;
    ramLogin = await portalLogin(org, ram.id, 'Ram at RamCO');
    otherLogin = await portalLogin(org, other.id, 'Person at Other Vendor');
  });

  it('the order goes to the vendor chosen, with the company named, and the vendor sees only its own', async () => {
    const r = await order({ terms: 'advance', notes: 'Send with two invoice copies', items: [{ productId: cam.id, qty: 10, unitPrice: 1000, gstRate: 18 }] });
    expect(r.status).toBe(201);
    const id = r.body.data.id;
    // The order remembers which Ram it is: the company's name is on it.
    expect(r.body.data.vendorSnapshot).toMatchObject({ name: 'Ram', company: 'RamCO Dealer Pvt Ltd' });
    expect(ramTwo.company).toBe('Ram Electricals');

    const mine = await vendorView(id);
    expect(mine).toMatchObject({ id, vendorState: 'sent', terms: 'advance', note: 'Send with two invoice copies', totals: { grandTotal: 1180000 } });
    // Only what the vendor needs: nothing of the company's own records on it.
    for (const k of ['createdBy', 'vendorSnapshot', 'requestIds', 'quoteId', 'tenantId', 'billIds', 'receiptIds']) expect(mine).not.toHaveProperty(k);
    expect((await api.get(`${V}/portal/vendor/orders`).set(ramLogin.auth)).body.data.items.map((o) => o.id)).toContain(id);
    // Another vendor cannot see it, list it, approve it or decline it.
    expect((await api.get(`${V}/portal/vendor/orders`).set(otherLogin.auth)).body.data.items.map((o) => o.id)).not.toContain(id);
    expect((await api.get(`${V}/portal/vendor/orders/${id}`).set(otherLogin.auth)).status).toBe(404);
    expect((await api.post(`${V}/portal/vendor/orders/${id}/accept`).set(otherLogin.auth)).status).toBe(404);
    expect((await api.post(`${V}/portal/vendor/orders/${id}/decline`).set(otherLogin.auth).send({ reason: 'not mine' })).status).toBe(404);
    expect((await staffView(id)).vendorState).toBe('sent');
  });

  it('when the vendor approves, the Super Admin, the approvers and whoever made it are told; others are not', async () => {
    // Made by the buyer (who may see and make orders but not approve them).
    const r = await order({ terms: 'credit', creditDays: 30, items: [{ productId: cam.id, qty: 4, unitPrice: 1000, gstRate: 18 }] }, buyer);
    expect(r.status).toBe(201);
    const { id, number } = r.body.data;
    expect(await told(org.user.id, number, 'Ram approved')).toBe(0);

    const okd = await api.post(`${V}/portal/vendor/orders/${id}/accept`).set(ramLogin.auth);
    expect(okd.status).toBe(200);
    expect(okd.body.data).toMatchObject({ vendorState: 'accepted', acceptedByName: 'Ram at RamCO' });

    expect(await told(org.user.id, number, 'Ram approved')).toBe(1); // the Super Admin
    expect(await told(finance.id, number, 'Ram approved')).toBe(1); // holds purchases.edit
    expect(await told(buyer.id, number, 'Ram approved')).toBe(1); // made it
    expect(await told(sales.id, number, 'Ram approved')).toBe(0); // may not see purchasing
    expect(await told(otherBuyer.id, number, 'Ram approved')).toBe(0); // may see purchasing, but neither made it nor approves orders
    const note = await Notification.findOne({ tenantId, userId: org.user.id, type: 'purchase.order', title: { $regex: 'approved' } }).sort({ createdAt: -1 }).lean();
    expect(note.link).toBe(`/billing?tab=buying&po=${id}`);
    expect(note.body).toMatch(/Ram at RamCO approved the order worth ₹4,720/);

    // What the company sees: who approved it and when, on the order, in the list and in its journey.
    const staff = await staffView(id);
    expect(staff).toMatchObject({ vendorState: 'accepted', acceptedByName: 'Ram at RamCO' });
    expect(staff.acceptedAt).toBeTruthy();
    const listed = (await api.get(`${V}/procure/orders`).set(org.auth)).body.data.find((o) => o.id === id);
    expect(listed).toMatchObject({ vendorState: 'accepted', acceptedByName: 'Ram at RamCO' });
    const j = (await api.get(`${V}/procure/orders/${id}/journey`).set(org.auth)).body.data;
    expect(j.stages.find((s) => s.key === 'accepted')).toMatchObject({ label: 'Approved by the vendor', state: 'done' });
    expect(j.events.find((e) => e.kind === 'vendor')).toMatchObject({ title: 'Ram approved the order', by: 'Ram at RamCO' });
  });

  it('an order is answered once: not approved twice, not declined after approval, not approved after a decline or a cancel', async () => {
    const a = (await order({ terms: 'on_delivery', items: [{ productId: cam.id, qty: 1, unitPrice: 1000 }] })).body.data;
    const both = await Promise.all([api.post(`${V}/portal/vendor/orders/${a.id}/accept`).set(ramLogin.auth), api.post(`${V}/portal/vendor/orders/${a.id}/accept`).set(ramLogin.auth)]);
    expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
    const again = await api.post(`${V}/portal/vendor/orders/${a.id}/accept`).set(ramLogin.auth);
    expect(again.status).toBe(409);
    expect(msg(again)).toMatch(/already approved/);
    // The answer is final: to change it the company makes a new order.
    const late = await api.post(`${V}/portal/vendor/orders/${a.id}/decline`).set(ramLogin.auth).send({ reason: 'changed my mind' });
    expect(late.status).toBe(409);
    expect((await staffView(a.id))).toMatchObject({ status: 'open', vendorState: 'accepted' });

    // Declined with a reason: the company is told why, and a declined order cannot then be approved.
    const d = (await order({ terms: 'advance', items: [{ productId: cam.id, qty: 1, unitPrice: 1000 }] })).body.data;
    expect((await api.post(`${V}/portal/vendor/orders/${d.id}/decline`).set(ramLogin.auth).send({ reason: 'Out of stock until March' })).status).toBe(200);
    expect(await told(org.user.id, d.number, 'Ram declined')).toBe(1);
    expect(await told(finance.id, d.number, 'Ram declined')).toBe(1);
    const n = await Notification.findOne({ tenantId, userId: org.user.id, title: { $regex: 'Ram declined' } }).sort({ createdAt: -1 }).lean();
    expect(n.body).toMatch(/Out of stock until March/);
    expect(msg(await api.post(`${V}/portal/vendor/orders/${d.id}/accept`).set(ramLogin.auth))).toMatch(/declined/);

    // Cancelled by the company first: the vendor cannot approve it, and nobody is told it was approved.
    const c = (await order({ terms: 'advance', items: [{ productId: cam.id, qty: 1, unitPrice: 1000 }] })).body.data;
    expect((await api.post(`${V}/procure/orders/${c.id}/cancel`).set(org.auth)).status).toBe(200);
    const gone = await api.post(`${V}/portal/vendor/orders/${c.id}/accept`).set(ramLogin.auth);
    expect(gone.status).toBe(409);
    expect(msg(gone)).toMatch(/cancelled/);
    expect(await told(org.user.id, c.number, 'Ram approved')).toBe(0);
    expect((await PurchaseOrder.findOne({ tenantId, _id: c.id }).lean()).acceptedAt).toBeFalsy();
  });

  it('approving and cancelling at the same moment leaves one honest answer', async () => {
    for (let i = 0; i < 4; i += 1) {
      const o = (await order({ terms: 'advance', items: [{ productId: cam.id, qty: 1, unitPrice: 1000 }] })).body.data;
      const [acc, can] = await Promise.all([api.post(`${V}/portal/vendor/orders/${o.id}/accept`).set(ramLogin.auth), api.post(`${V}/procure/orders/${o.id}/cancel`).set(org.auth)]);
      expect(can.status).toBe(200); // the company can always cancel what has not arrived
      const now = await PurchaseOrder.findOne({ tenantId, _id: o.id }).lean();
      expect(now.status).toBe('cancelled');
      // Approved only if the approval won the race, and then it is said so; never approved after the cancel.
      if (acc.status === 200) expect(now.vendorState).toBe('accepted');
      else { expect(acc.status).toBe(409); expect(now.vendorState).toBe('sent'); expect(now.acceptedAt).toBeFalsy(); }
    }
  });

  it('the vendor cannot change the price, the quantity or the terms: there is no way to, before or after approval', async () => {
    const o = (await order({ terms: 'credit', creditDays: 15, items: [{ productId: cam.id, qty: 3, unitPrice: 1000, gstRate: 18 }] })).body.data;
    // Approving takes no body: what is sent with it is ignored.
    const sneaky = await api.post(`${V}/portal/vendor/orders/${o.id}/accept`).set(ramLogin.auth).send({ terms: 'advance', creditDays: 0, items: [{ id: o.items[0].id, qty: 99, unitPrice: 999999 }], totals: { grandTotal: 1 } });
    expect(sneaky.status).toBe(200);
    for (const who of [org, ramLogin]) {
      const x = who === org ? await staffView(o.id) : await vendorView(o.id);
      expect(x).toMatchObject({ terms: 'credit', creditDays: 15, items: [{ qty: 3, unitPrice: 100000 }], totals: { grandTotal: 354000 } });
    }
    // No route edits an order from the portal, and a portal login cannot use the company's.
    for (const method of ['patch', 'put']) expect((await api[method](`${V}/portal/vendor/orders/${o.id}`).set(ramLogin.auth).send({ items: [] })).status).toBe(404);
    expect((await api.post(`${V}/procure/orders/${o.id}/cancel`).set(ramLogin.auth)).status).toBe(403);
    expect((await api.post(`${V}/procure/orders`).set(ramLogin.auth).send({ vendorId: ram.id, items: [{ name: 'x', qty: 1, unitPrice: 1 }] })).status).toBe(403);
    expect(await PurchaseOrder.findOne({ tenantId, _id: o.id }).lean()).toMatchObject({ terms: 'credit', creditDays: 15, totals: { grandTotal: 354000 } });
  });
});
