import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Customer, Lead, Notification, User, Role } from '../src/models/index.js';
import { Vendor, Purchase } from '../src/modules/billing-plus/model.js';
import { PurchaseOrder } from '../src/modules/procure/models.js';
import { TradePartner } from '../src/modules/partners/model.js';
import { tenantStore } from '../src/utils/tenantContext.js';

useTestApp();

const V = '/api/v1';
const DAY = 864e5;
const ago = (d) => new Date(Date.now() - d * DAY).toISOString();
const ahead = (d) => new Date(Date.now() + d * DAY).toISOString();
const ymd = (iso) => iso.slice(0, 10);
const bearer = (token) => ({ Authorization: `Bearer ${token}` });

/** Gives a vendor a portal login as the Super Admin and signs it in through the invitation. */
async function portalLogin(org, vendorId, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = await api.post(`${V}/partners/vendor/${vendorId}/logins`).set(org.auth).send({ name, email });
  if (add.status !== 201) throw new Error(`add login ${add.status} ${JSON.stringify(add.body)}`);
  const token = new URL(add.body.data.devInviteLink).searchParams.get('token');
  const acc = await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' });
  if (acc.status !== 200) throw new Error(`accept ${acc.status} ${JSON.stringify(acc.body)}`);
  return { id: add.body.data.login.id, email, auth: bearer(acc.body.data.accessToken) };
}

describe('partner portal: vendor logins', () => {
  let org, tenantId, finance, sales, vendorA, vendorB, billA, billB, billLate, poA, poB, a, b;
  beforeAll(async () => {
    org = await newOrg('Portal');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    finance = await addMember(org, 'finance');
    sales = await addMember(org, 'sales_executive');
    vendorA = (await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Vendor A', phone: '9840070001' })).body.data;
    vendorB = (await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Vendor B', phone: '9840070002' })).body.data;
    const bill = async (vendor, body) => {
      const r = await api.post(`${V}/billing/purchases`).set(org.auth).send({ vendorId: vendor.id, items: [{ name: 'Stock lot', qty: 1, unitPrice: 1000, gstRate: 18 }], ...body });
      if (r.status !== 201) throw new Error(`bill ${r.status} ${JSON.stringify(r.body)}`);
      return r.body.data;
    };
    billA = await bill(vendorA, { billNo: 'A-101', dueDate: ahead(2), notes: 'Internal: argue the price next time' });
    billLate = await bill(vendorA, { billNo: 'A-102', date: ago(30), dueDate: ago(5) });
    billB = await bill(vendorB, { billNo: 'B-201', dueDate: ahead(10) });
    expect((await api.post(`${V}/billing/purchases/${billA.id}/payments`).set(org.auth).send({ amount: 500, mode: 'UPI', reference: 'UTR-1', note: 'Internal note' })).status).toBe(201);
    expect((await api.post(`${V}/billing/vendor-payments`).set(org.auth).send({ vendorId: vendorB.id, amount: 300 })).status).toBe(201);
    poA = (await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendorA.id, expectedAt: ymd(ago(4)), notes: 'Internal: second source', items: [{ name: 'Dome Camera', qty: 4, unitPrice: 1500, gstRate: 18 }] })).body.data;
    poB = (await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendorB.id, items: [{ name: 'Cable', qty: 2, unitPrice: 900, gstRate: 18 }] })).body.data;
    a = await portalLogin(org, vendorA.id, 'Person at Vendor A');
    b = await portalLogin(org, vendorB.id, 'Person at Vendor B');
  });

  it('only the Super Admin gives a login; people who see vendors see who has one', async () => {
    const add = await api.post(`${V}/partners/vendor/${vendorA.id}/logins`).set(finance.auth).send({ name: 'Someone Else', email: `else.${Date.now()}@example.com` });
    expect(add.status).toBe(403);
    expect((await api.get(`${V}/partners/vendor/${vendorA.id}`).set(sales.auth)).status).toBe(403);
    const seen = await api.get(`${V}/partners/vendor/${vendorA.id}`).set(finance.auth);
    expect(seen.status).toBe(200);
    expect(seen.body.data).toMatchObject({ partner: { status: 'active' }, canManage: false, logins: [{ id: a.id, email: a.email, status: 'active' }] });
    // The same email cannot sign in for two accounts.
    expect((await api.post(`${V}/partners/vendor/${vendorB.id}/logins`).set(org.auth).send({ name: 'Copy', email: a.email })).status).toBe(409);
    expect(await TradePartner.countDocuments({ tenantId })).toBe(2);
  });

  it('Billing › Partners lists every vendor with a login and its figures, for people who see vendors', async () => {
    const r = await api.get(`${V}/partners/vendors`).set(org.auth);
    expect(r.status).toBe(200);
    expect(r.body.data.canManage).toBe(true);
    expect(r.body.data.items.map((x) => x.name)).toEqual(['Vendor A', 'Vendor B']);
    const balA = (await api.get(`${V}/billing/ledger/vendor/${vendorA.id}`).set(org.auth)).body.data.closing;
    expect(r.body.data.items[0]).toMatchObject({
      vendorId: vendorA.id, status: 'active', vendorActive: true, logins: 1, activeLogins: 1,
      bills: 2, paid: 50000, outstanding: balA, openOrders: 1, overdue: { count: 1, amount: billLate.totals.grandTotal },
    });
    expect(r.body.data.items[1]).toMatchObject({ vendorId: vendorB.id, logins: 1, bills: 1, paid: 30000, overdue: { count: 0, amount: 0 } });
    // Search by name; people who see vendors see the list (but do not manage it); others do not.
    expect((await api.get(`${V}/partners/vendors?q=vendor b`).set(org.auth)).body.data.items.map((x) => x.name)).toEqual(['Vendor B']);
    const fin = await api.get(`${V}/partners/vendors`).set(finance.auth);
    expect(fin.status).toBe(200);
    expect(fin.body.data).toMatchObject({ canManage: false });
    expect(fin.body.data.items).toHaveLength(2);
    expect((await api.get(`${V}/partners/vendors`).set(sales.auth)).status).toBe(403);
    expect((await api.get(`${V}/partners/vendors`).set(a.auth)).status).toBe(403);
  });

  it('a portal login is not staff: not in Team, people pickers or roles, and not managed from Team', async () => {
    const team = await api.get(`${V}/users`).set(org.auth);
    const emails = JSON.stringify(team.body);
    expect(emails).not.toContain(a.email);
    const people = await api.get(`${V}/users/people`).set(org.auth);
    expect(people.body.data.map((p) => p.id)).not.toContain(a.id);
    const roles = await api.get(`${V}/roles`).set(org.auth);
    expect(roles.body.data.roles.map((r) => r.key)).not.toContain('trade_partner');
    const hidden = await Role.findOne({ tenantId, key: 'trade_partner' }).lean();
    expect(hidden).toMatchObject({ permissions: [], scope: 'own' });
    expect((await api.post(`${V}/users`).set(org.auth).send({ name: 'Sneaky', email: `sneaky.${Date.now()}@example.com`, roleId: String(hidden._id), password: 'Passw0rd!' })).status).toBe(400);
    expect((await api.patch(`${V}/users/${a.id}`).set(org.auth).send({ name: 'Renamed' })).status).toBe(400);
    expect((await api.get(`${V}/users/${a.id}/features`).set(org.auth)).status).toBe(404);
    // Still found by id or email (sign-in, links) and by its partner.
    expect(await User.exists({ tenantId, _id: a.id })).toBeTruthy();
    expect(await User.countDocuments({ tenantId, tradePartnerId: { $ne: null } })).toBe(2);
    expect(await User.countDocuments({ tenantId })).toBe(3); // the Super Admin, finance and sales
  });

  it('a portal login reaches the portal, its account and its notifications only', async () => {
    for (const path of ['/leads', '/customers', '/billing/vendors', `/billing/purchases/${billA.id}`, '/procure/orders', '/users/people', '/settings/organization', '/dashboard', '/search?q=Vendor', '/auth/login-history', `/partners/vendor/${vendorA.id}`, '/assist/mango/settings']) {
      const r = await api.get(`${V}${path}`).set(a.auth);
      expect(r.status, path).toBe(403);
    }
    expect((await api.patch(`${V}/users/me`).set(a.auth).send({ name: 'Me' })).status).toBe(403);
    expect((await api.post(`${V}/files`).set(a.auth)).status).toBe(403);
    const me = await api.get(`${V}/auth/me`).set(a.auth);
    expect(me.status).toBe(200);
    expect(me.body.data).toMatchObject({ partner: { kind: 'vendor', name: 'Vendor A' }, permissions: [], features: [] });
    expect(me.body.data.tenant.settings).toBeUndefined();
    expect((await api.get(`${V}/notifications`).set(a.auth)).status).toBe(200);
    // A staff login is refused on the portal.
    expect((await api.get(`${V}/portal/vendor/summary`).set(org.auth)).status).toBe(403);
  });

  it('each vendor sees its own orders, bills, payments and statement, never the other’s', async () => {
    const sum = (await api.get(`${V}/portal/vendor/summary`).set(a.auth)).body.data;
    const balA = (await api.get(`${V}/billing/ledger/vendor/${vendorA.id}`).set(org.auth)).body.data.closing;
    expect(sum).toMatchObject({ outstanding: balA, bills: 2, openOrders: 1, overdue: { count: 1, amount: billLate.totals.grandTotal } });
    expect(sum.paid).toBe(50000);

    const bills = (await api.get(`${V}/portal/vendor/bills`).set(a.auth)).body.data;
    expect(bills.total).toBe(2);
    expect(bills.items.map((x) => x.billNo).sort()).toEqual(['A-101', 'A-102']);
    expect((await api.get(`${V}/portal/vendor/bills/${billB.id}`).set(a.auth)).status).toBe(404);
    expect((await api.get(`${V}/portal/vendor/bills/${billB.id}/pdf`).set(a.auth)).status).toBe(404);
    const one = (await api.get(`${V}/portal/vendor/bills/${billA.id}`).set(a.auth)).body.data;
    expect(one).toMatchObject({ billNo: 'A-101', paid: 50000, payments: [{ amount: 50000, mode: 'UPI', reference: 'UTR-1' }] });
    for (const k of ['notes', 'attachmentIds', 'createdBy', 'branchId', 'vendorSnapshot']) expect(one, k).not.toHaveProperty(k);
    expect(one.payments[0]).not.toHaveProperty('note');
    expect(one.payments[0]).not.toHaveProperty('accountId');
    const pdf = await api.get(`${V}/portal/vendor/bills/${billA.id}/pdf`).set(a.auth).buffer(true);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');

    const orders = (await api.get(`${V}/portal/vendor/orders`).set(a.auth)).body.data;
    expect(orders.items.map((o) => o.id)).toEqual([poA.id]);
    const po = (await api.get(`${V}/portal/vendor/orders/${poA.id}`).set(a.auth)).body.data;
    expect(po).toMatchObject({ number: poA.number, status: 'open', items: [{ name: 'Dome Camera', qty: 4, received: 0 }] });
    for (const k of ['notes', 'requestIds', 'requests', 'createdBy']) expect(po, k).not.toHaveProperty(k);
    expect((await api.get(`${V}/portal/vendor/orders/${poB.id}`).set(a.auth)).status).toBe(404);
    expect((await api.get(`${V}/portal/vendor/orders/${poA.id}`).set(b.auth)).status).toBe(404);

    const pays = (await api.get(`${V}/portal/vendor/payments`).set(b.auth)).body.data;
    expect(pays.items).toHaveLength(1);
    expect(pays.items[0]).toMatchObject({ amount: 30000, bill: null });
    const st = (await api.get(`${V}/portal/vendor/statement`).set(b.auth)).body.data;
    expect(st.party.name).toBe('Vendor B');
    expect(st.rows.map((r) => r.kind).sort()).toEqual(['payment', 'purchase']);
  });

  it('the database guard holds a partner request to its records whatever the query asks', async () => {
    const tp = await TradePartner.findOne({ tenantId, vendorId: vendorA.id }).lean();
    const partner = { id: tp._id, kind: 'vendor', vendorId: tp.vendorId, customerId: null, userId: a.id };
    const asPartner = (fn) => tenantStore.run({ tenantId: tp.tenantId, partner }, fn);
    await asPartner(async () => {
      expect((await Vendor.find({}).lean()).map((v) => v.name)).toEqual(['Vendor A']);
      expect(await Purchase.find({ vendorId: vendorB.id }).lean()).toEqual([]);
      expect(await Purchase.findOne({ _id: billB.id }).lean()).toBeNull();
      expect(await Purchase.countDocuments({})).toBe(2);
      const agg = await Purchase.aggregate([{ $match: { tenantId: tp.tenantId } }, { $group: { _id: '$vendorId', n: { $sum: 1 } } }]);
      expect(agg.map((g) => String(g._id))).toEqual([vendorA.id]);
      expect((await User.find({}).lean()).map((u) => String(u._id))).toEqual([a.id]);
      // Not opened to partners: refused, reads and writes alike.
      await expect(Customer.find({})).rejects.toMatchObject({ status: 403 });
      await expect(Lead.aggregate([{ $match: { tenantId: tp.tenantId } }])).rejects.toMatchObject({ status: 403 });
      await expect(Purchase.updateMany({}, { $set: { notes: 'x' } })).rejects.toMatchObject({ status: 403 });
      await expect(Vendor.create({ tenantId: tp.tenantId, name: 'Fake vendor' })).rejects.toMatchObject({ status: 403 });
      await expect(Purchase.insertMany([])).rejects.toMatchObject({ status: 403 });
    });
    expect(await Purchase.countDocuments({ tenantId })).toBe(3);
    expect(await Vendor.countDocuments({ tenantId, name: 'Fake vendor' })).toBe(0);
  });

  it('a new purchase order tells the vendor’s logins only', async () => {
    const po = (await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendorA.id, expectedAt: ymd(ahead(7)), items: [{ name: 'NVR', qty: 1, unitPrice: 8000, gstRate: 18 }] })).body.data;
    const n = await Notification.findOne({ tenantId, userId: a.id, type: 'portal.order', link: `/portal/orders/${po.id}` }).lean();
    expect(n).toMatchObject({ title: `New purchase order ${po.number}` });
    expect(n.body).toMatch(/ordered 1 item worth ₹9,440\. Wanted by /);
    expect(await Notification.exists({ tenantId, userId: b.id, link: `/portal/orders/${po.id}` })).toBeNull();
    const list = await api.get(`${V}/notifications`).set(a.auth);
    expect(JSON.stringify(list.body)).toContain(po.number);
    expect(JSON.stringify((await api.get(`${V}/notifications`).set(b.auth)).body)).not.toContain(po.number);
  });

  it('switching a login or the whole vendor off signs them out', async () => {
    const extra = await portalLogin(org, vendorB.id, 'Second at Vendor B');
    const off = await api.patch(`${V}/partners/vendor/${vendorB.id}/logins/${extra.id}`).set(org.auth).send({ status: 'disabled' });
    expect(off.body.data.status).toBe('disabled');
    expect((await api.get(`${V}/portal/vendor/summary`).set(extra.auth)).status).toBe(401);
    expect((await api.get(`${V}/portal/vendor/summary`).set(b.auth)).status).toBe(200);
    expect((await api.patch(`${V}/partners/vendor/${vendorB.id}`).set(finance.auth).send({ status: 'disabled' })).status).toBe(403);
    const all = await api.patch(`${V}/partners/vendor/${vendorB.id}`).set(org.auth).send({ status: 'disabled' });
    expect(all.body.data.partner.status).toBe('disabled');
    expect((await api.get(`${V}/portal/vendor/summary`).set(b.auth)).status).toBe(401);
    expect((await api.post(`${V}/auth/login`).send({ email: b.email, password: 'Passw0rd!' })).status).not.toBe(200);
    // Back on: they sign in again.
    await api.patch(`${V}/partners/vendor/${vendorB.id}`).set(org.auth).send({ status: 'active' });
    const again = await api.post(`${V}/auth/login`).send({ email: b.email, password: 'Passw0rd!' });
    expect(again.status).toBe(200);
    expect((await api.get(`${V}/portal/vendor/summary`).set(bearer(again.body.data.accessToken))).status).toBe(200);
  });

  it('rules: a supplier bill coming due and a late purchase order tell the buyers, not the vendor', async () => {
    expect((await api.put(`${V}/rules/vendor_bill_due`).set(org.auth).send({ on: true })).status).toBe(200);
    const due = await api.post(`${V}/rules/vendor_bill_due/check`).set(org.auth);
    expect(due.status, JSON.stringify(due.body)).toBe(200);
    expect(due.body.data.result.found).toBe(2); // A-101 due in 2 days, A-102 overdue; B-201 is 10 days out
    // Two findings in one run: one notice per person, naming both.
    const told = await Notification.findOne({ tenantId, userId: finance.id, type: 'mango.rule', title: 'Supplier bill due: 2 to look at' }).lean();
    expect(told.body).toMatch(/Overdue to Vendor A: .* on PUR\//);
    expect(told.body).toMatch(/^Due .* to Vendor A \(PUR\/|· Due .* to Vendor A \(PUR\//);
    expect(told.body).not.toContain('Vendor B');

    expect((await api.put(`${V}/rules/late_purchase_order`).set(org.auth).send({ on: true })).status).toBe(200);
    const late = await api.post(`${V}/rules/late_purchase_order/check`).set(org.auth);
    expect(late.body.data.result.found).toBe(1);
    expect(await Notification.findOne({ tenantId, userId: org.user.id, type: 'mango.rule', link: `/billing?tab=buying&po=${poA.id}` }).lean()).toMatchObject({ title: `Late: ${poA.number} from Vendor A` });
    expect(await Notification.exists({ tenantId, userId: { $in: [a.id, b.id] }, type: 'mango.rule' })).toBeNull();
    // Once a week per bill / order.
    expect((await api.post(`${V}/rules/late_purchase_order/check`).set(org.auth)).body.data.result.told || 0).toBe(0);
    expect(await PurchaseOrder.countDocuments({ tenantId })).toBe(3);
  });
});
