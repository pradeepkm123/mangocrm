import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Notification, AuditLog } from '../src/models/index.js';
import { Vendor } from '../src/modules/billing-plus/model.js';
import { CreditLimitRequest, PurchaseOrder } from '../src/modules/procure/models.js';

useTestApp();

/**
 * The credit limit a vendor gives the company BINDS (docs/VENDOR_SCM_PLAN.md decision 4, track 2 of the owner's story):
 * a vendor starts with the company's default (Rs 5,00,000, a setting), an order or bill on credit that would take what
 * is owed past it is refused (atomically), the company asks that vendor for more and only the vendor's approval changes it,
 * and both sides are told at 80% once per crossing.
 */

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

describe('the vendor credit limit binds', () => {
  let org, tenantId, finance;
  const vendor = async (body) => (await api.post(`${V}/billing/vendors`).set(org.auth).send(body)).body.data;
  const order = (vendorId, rupees, terms = 'credit', extra = {}) => api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId, terms, items: [{ name: 'Camera', qty: 1, unitPrice: rupees, gstRate: 0 }], ...extra });
  const bill = (vendorId, rupees) => api.post(`${V}/billing/purchases`).set(org.auth).send({ vendorId, items: [{ name: 'Lot', qty: 1, unitPrice: rupees, gstRate: 0 }] });
  const credit = (who, vendorId) => api.get(`${V}/procure/vendors/${vendorId}/credit`).set(who.auth);
  const portal = (who) => api.get(`${V}/portal/vendor/credit`).set(who.auth);
  const decide = (who, reqId, body) => api.post(`${V}/portal/vendor/credit-requests/${reqId}/decide`).set(who.auth).send(body);
  const ask = (who, vendorId, body) => api.post(`${V}/procure/vendors/${vendorId}/credit-requests`).set(who.auth).send(body);
  const setDefault = (who, rupees) => api.put(`${V}/billing/settings`).set(who.auth).send({ vendorCredit: { defaultLimit: rupees } });
  const told = (userId, type, title = /./) => Notification.countDocuments({ tenantId, userId, type, title });

  beforeAll(async () => {
    org = await newOrg('Credit limit');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    finance = await addMember(org, 'finance');
    await CreditLimitRequest.init();
  });

  it('a vendor starts with the company default (Rs 5,00,000, a setting); its own limit is kept; old rows are not rewritten', async () => {
    const settings = (await api.get(`${V}/billing/settings`).set(org.auth)).body.data;
    expect(settings.vendorCredit.defaultLimit).toBe(50000000);

    const none = await vendor({ name: 'Vendor None', phone: '9840074001' });
    const own = await vendor({ name: 'Vendor Own', phone: '9840074002', creditLimit: 100000 });
    expect(none).toMatchObject({ creditLimit: 0 });
    expect((await credit(org, none.id)).body.data).toMatchObject({ limit: 50000000, ownLimit: 0, defaultLimit: 50000000, isDefault: true, available: 50000000, usedPct: 0 });
    expect((await credit(org, own.id)).body.data).toMatchObject({ limit: 10000000, ownLimit: 10000000, isDefault: false });
    // The vendor screens read the limit in force, and `creditLimit` stays what is stored.
    expect((await api.get(`${V}/billing/vendors/${none.id}`).set(org.auth)).body.data).toMatchObject({ creditLimit: 0, creditLimitEffective: 50000000, creditLimitIsDefault: true });
    const listed = (await api.get(`${V}/billing/vendors?limit=50`).set(org.auth)).body.data.find((v) => v.id === own.id);
    expect(listed).toMatchObject({ creditLimit: 10000000, creditLimitEffective: 10000000, creditLimitIsDefault: false });

    // Changed in Billing settings by someone who manages settings; audited with the amounts; the vendors follow, no row is written.
    expect((await setDefault(finance, 800000)).status).toBe(403);
    const put = await setDefault(org, 800000);
    expect(put.status).toBe(200);
    expect(put.body.data.vendorCredit.defaultLimit).toBe(80000000);
    expect((await credit(org, none.id)).body.data).toMatchObject({ limit: 80000000, isDefault: true });
    expect((await credit(org, own.id)).body.data).toMatchObject({ limit: 10000000, isDefault: false });
    expect((await Vendor.findOne({ tenantId, _id: none.id }).lean()).creditLimit).toBe(0);
    const row = await AuditLog.findOne({ tenantId, action: 'vendor.credit.default' }).lean();
    expect(row.summary).toMatch(/from ₹5,00,000 to ₹8,00,000/);
    // Saving other settings leaves it alone.
    expect((await api.put(`${V}/billing/settings`).set(org.auth).send({ template: 'modern' })).body.data.vendorCredit.defaultLimit).toBe(80000000);
    expect((await api.put(`${V}/billing/settings`).set(org.auth).send({ vendorCredit: { defaultLimit: -1 } })).status).toBe(422);

    // 0: no default, so a vendor with none of its own has no limit (as the app reads 0 everywhere), and nothing is refused.
    expect((await setDefault(org, 0)).body.data.vendorCredit.defaultLimit).toBe(0);
    expect((await credit(org, none.id)).body.data).toMatchObject({ limit: 0, isDefault: false, available: null, usedPct: null });
    expect((await order(none.id, 9000000)).status).toBe(201);
    expect((await setDefault(org, 500000)).body.data.vendorCredit.defaultLimit).toBe(50000000);
    // ...and back at Rs 5,00,000, that order makes the vendor over its limit: shown, and new credit refused.
    expect((await credit(org, none.id)).body.data).toMatchObject({ over: true, available: -850000000 });
    expect((await order(none.id, 1)).status).toBe(409);
  });

  it('what counts: unpaid bills and open credit orders not yet billed; never a full-payment order, a paid bill or a cancelled order', async () => {
    const v = await vendor({ name: 'Vendor Count', phone: '9840074003', creditLimit: 100000 });
    const state = async () => (await credit(org, v.id)).body.data;

    const credit1 = await order(v.id, 40000);
    expect(credit1.status).toBe(201);
    expect((await order(v.id, 90000, 'advance')).status).toBe(201); // paid in full before dispatch: never counted, never refused
    expect((await order(v.id, 90000, 'on_delivery')).status).toBe(201);
    expect(await state()).toMatchObject({ used: 0, committed: 4000000, after: 4000000, available: 6000000, usedPct: 40, limit: 10000000 });

    const b1 = await bill(v.id, 30000);
    expect(b1.status).toBe(201);
    expect(await state()).toMatchObject({ used: 3000000, committed: 4000000, after: 7000000, available: 3000000 });
    // Paying the bill gives the room back.
    expect((await api.post(`${V}/billing/purchases/${b1.body.data.id}/payments`).set(org.auth).send({ amount: 30000, mode: 'Bank transfer' })).status).toBe(201);
    expect(await state()).toMatchObject({ used: 0, after: 4000000 });
    // A cancelled order gives it back too.
    expect((await api.post(`${V}/procure/orders/${credit1.body.data.id}/cancel`).set(org.auth)).status).toBe(200);
    expect(await state()).toMatchObject({ used: 0, committed: 0, after: 0, available: 10000000 });

    // An order that is billed moves from "ordered" to "owed": it is counted once, and billing it is never refused.
    const o = (await order(v.id, 90000)).body.data;
    expect(await state()).toMatchObject({ committed: 9000000, used: 0 });
    expect((await api.post(`${V}/procure/orders/${o.id}/receive`).set(org.auth).send({ items: [{ lineId: o.items[0].id, qty: 1 }] })).status).toBe(200);
    expect((await api.post(`${V}/procure/orders/${o.id}/bill`).set(org.auth).send({ billNo: 'CNT-1' })).status).toBe(201);
    expect(await state()).toMatchObject({ used: 9000000, committed: 0, after: 9000000 });
    expect((await order(v.id, 20000)).status).toBe(409); // 90,000 owed + 20,000 is over 1,00,000
    expect((await order(v.id, 10000)).status).toBe(201); // exactly what is left
  });

  it('refused with the amounts and the two ways out; the vendor answers; only its approval changes the limit; then the order goes through', async () => {
    // The owner's example: the contact Ram at the company "RamCO Dealer Pvt Ltd".
    const ram = await vendor({ name: 'Ram', company: 'RamCO Dealer Pvt Ltd', phone: '9840074004', creditDays: 30 });
    const r = await portalLogin(org, ram.id, 'Ram at RamCO');
    expect((await order(ram.id, 300000)).status).toBe(201); // 3,00,000 of 5,00,000

    const no = await order(ram.id, 300000);
    expect(no.status).toBe(409);
    expect(no.body.error.code).toBe('CREDIT_LIMIT');
    expect(no.body.error.message).toMatch(/Ram/);
    expect(no.body.error.message).toMatch(/₹5,00,000/);
    expect(no.body.error.message).toMatch(/₹3,00,000/);
    expect(no.body.error.message).toMatch(/₹2,00,000/);
    expect(no.body.error.message).toMatch(/Pay in full instead, or ask Ram for a higher limit/);
    expect(no.body.error.details.credit).toMatchObject({
      vendorName: 'Ram', limit: 50000000, isDefault: true, owed: 0, ordered: 30000000, used: 30000000, adding: 30000000, room: 20000000, short: 10000000, canAsk: true, requestWaiting: null,
    });
    // Way out 1: pay in full instead: never blocked by the limit.
    expect((await order(ram.id, 300000, 'advance')).status).toBe(201);
    expect((await order(ram.id, 300000, 'on_delivery')).status).toBe(201);

    // Way out 2: ask this vendor for more (amount and reason); one request waits at a time; the limit is unchanged.
    const asked = await ask(org, ram.id, { additional: 100000, reason: 'Order of 1000 cameras for the festive season' });
    expect(asked.status).toBe(201);
    expect(asked.body.data).toMatchObject({ status: 'pending', currentLimit: 50000000, requestedLimit: 60000000, additional: 10000000, told: 1 });
    expect((await ask(org, ram.id, { additional: 1000 })).status).toBe(409);
    expect((await Vendor.findOne({ tenantId, _id: ram.id }).lean()).creditLimit).toBe(0);
    const still = await order(ram.id, 300000);
    expect(still.status).toBe(409);
    expect(still.body.error.details.credit.requestWaiting).toMatchObject({ requestedLimit: 60000000 });
    // The vendor sees the request with the company's reason and its own limit only.
    const seen = (await portal(r)).body.data;
    expect(seen).toMatchObject({ limit: 50000000, isDefault: true, pendingRequest: { id: asked.body.data.id, requestedLimit: 60000000, reason: 'Order of 1000 cameras for the festive season' } });

    // The vendor declines with a reason: the limit stays and the company is told at once.
    const asks = (await Notification.find({ tenantId, userId: org.user.id, type: 'vendor.credit' }).lean()).length;
    expect((await decide(r, asked.body.data.id, { decision: 'reject', note: 'Settle the open orders first' })).status).toBe(200);
    expect((await Vendor.findOne({ tenantId, _id: ram.id }).lean()).creditLimit).toBe(0);
    expect((await Notification.find({ tenantId, userId: org.user.id, type: 'vendor.credit' }).lean()).length).toBe(asks + 1);
    expect((await Notification.findOne({ tenantId, userId: org.user.id, type: 'vendor.credit' }).sort({ createdAt: -1 }).lean()).body).toMatch(/limit stays ₹5,00,000: Settle the open orders first/);
    expect((await order(ram.id, 300000)).status).toBe(409);

    // Ask again; the vendor approves a different amount (less than asked): the limit becomes that, and it is not enough for the order.
    const again = (await ask(org, ram.id, { additional: 100000, reason: 'Second try' })).body.data;
    expect((await decide(r, again.id, { decision: 'partial', approvedLimit: 550000, note: 'Up to 5,50,000 for now' })).status).toBe(200);
    expect((await Vendor.findOne({ tenantId, _id: ram.id }).lean()).creditLimit).toBe(55000000);
    expect((await credit(org, ram.id)).body.data).toMatchObject({ limit: 55000000, ownLimit: 55000000, isDefault: false, available: 25000000 });
    expect((await order(ram.id, 300000)).status).toBe(409);
    // A new default does not touch a vendor that has a limit of its own.
    await setDefault(org, 900000);
    expect((await credit(org, ram.id)).body.data.limit).toBe(55000000);
    await setDefault(org, 500000);

    // A third request for the whole amount asked: approved, and the same order now goes through.
    const third = (await ask(org, ram.id, { additional: 50000, reason: 'Third try' })).body.data;
    expect(third).toMatchObject({ currentLimit: 55000000, requestedLimit: 60000000 });
    expect((await decide(r, third.id, { decision: 'approve' })).status).toBe(200);
    expect((await Vendor.findOne({ tenantId, _id: ram.id }).lean()).creditLimit).toBe(60000000);
    const placed = await order(ram.id, 300000);
    expect(placed.status).toBe(201);
    expect((await credit(org, ram.id)).body.data).toMatchObject({ limit: 60000000, committed: 60000000, available: 0, usedPct: 100 });
    // The answer is in the request history; the company's credit history has each change.
    expect((await credit(org, ram.id)).body.data.requests.map((x) => x.status)).toEqual(['approved', 'partly_approved', 'rejected']);
    expect(await CreditLimitRequest.countDocuments({ tenantId, vendorId: ram.id, status: 'pending' })).toBe(0);
  });

  it('two orders at the same moment cannot both squeeze under the limit (orders and bills, one gate per vendor)', async () => {
    const v = await vendor({ name: 'Vendor Race', phone: '9840074005' }); // the default: Rs 5,00,000
    const w = await portalLogin(org, v.id, 'Person at Vendor Race');
    const calls = [
      ...Array.from({ length: 5 }, () => order(v.id, 150000)),
      ...Array.from({ length: 5 }, () => bill(v.id, 150000)),
    ];
    const res = await Promise.all(calls);
    const made = res.filter((x) => x.status === 201);
    const refused = res.filter((x) => x.status === 409);
    expect(made).toHaveLength(3); // 3 x 1,50,000 = 4,50,000 of 5,00,000; a fourth cannot fit
    expect(refused).toHaveLength(7);
    for (const x of refused) expect(x.body.error.code).toBe('CREDIT_LIMIT');
    const c = (await credit(org, v.id)).body.data;
    expect(c.after).toBe(45000000);
    expect(c.over).toBe(false);
    // Crossing 80% happened once, whichever of them did it: one notice to the buyers, one to the vendor.
    expect(await told(org.user.id, 'vendor.credit', /Vendor Race/)).toBe(1);
    expect(await told(w.id, 'portal.credit')).toBe(1);

    // And the same for several exact fits at once: room for one only.
    const v2 = await vendor({ name: 'Vendor Race Two', phone: '9840074006', creditLimit: 100000 });
    const fits = await Promise.all(Array.from({ length: 6 }, () => order(v2.id, 100000)));
    expect(fits.filter((x) => x.status === 201)).toHaveLength(1);
    expect(fits.filter((x) => x.status === 409)).toHaveLength(5);
    expect(await PurchaseOrder.countDocuments({ tenantId, vendorId: v2.id })).toBe(1);
  });

  it('alerts: at 80% to both sides once per crossing, again after paying down; a lower limit edited by staff can cross too', async () => {
    const v = await vendor({ name: 'Vendor Alert', phone: '9840074007', creditLimit: 100000 });
    const w = await portalLogin(org, v.id, 'Person at Vendor Alert');
    const staff = () => told(org.user.id, 'vendor.credit', /Vendor Alert/);
    const vend = () => told(w.id, 'portal.credit');

    const b = (await bill(v.id, 75000)).body.data; // 75%
    expect(await staff()).toBe(0);
    expect((await api.post(`${V}/billing/purchases/${b.id}/payments`).set(org.auth).send({ amount: 50000, mode: 'Cash' })).status).toBe(201); // owes 25,000
    const o1 = await order(v.id, 60000); // 85%: crossed
    expect(o1.status).toBe(201);
    expect(o1.body.data.creditAlert).toMatchObject({ near: true, usedPct: 85, before: 2500000, after: 8500000, limit: 10000000 });
    expect(await staff()).toBe(1);
    expect(await vend()).toBe(1);
    const n = await Notification.findOne({ tenantId, userId: org.user.id, type: 'vendor.credit', title: /Vendor Alert/ }).lean();
    expect(n.title).toMatch(/85% of Vendor Alert's credit limit is used/);
    expect(n.body).toMatch(/₹85,000 owed or ordered on credit against a limit of ₹1,00,000: ₹15,000 left/);
    expect((await order(v.id, 10000)).body.data.creditAlert).toBeUndefined(); // 95%: told already
    expect(await staff()).toBe(1);

    // Down again (the orders are cancelled), up again: a new crossing, told again.
    for (const o of await PurchaseOrder.find({ tenantId, vendorId: v.id }).lean()) await api.post(`${V}/procure/orders/${o._id}/cancel`).set(org.auth);
    expect((await credit(org, v.id)).body.data.after).toBe(2500000);
    expect((await order(v.id, 60000)).body.data.creditAlert).toMatchObject({ near: true });
    expect(await staff()).toBe(2);
    expect(await vend()).toBe(2);

    // A vendor without a portal login: the company lowers its limit by hand to below what is owed: over, told.
    const plain = await vendor({ name: 'Vendor Plain Alert', phone: '9840074008', creditLimit: 100000 });
    expect((await order(plain.id, 50000)).status).toBe(201);
    expect((await api.patch(`${V}/billing/vendors/${plain.id}`).set(org.auth).send({ creditLimit: 40000 })).status).toBe(200);
    expect(await told(org.user.id, 'vendor.credit', /Over Vendor Plain Alert/)).toBe(1);
    expect((await credit(org, plain.id)).body.data).toMatchObject({ over: true, limit: 4000000, available: -1000000 });
    expect((await order(plain.id, 1)).status).toBe(409);
  });

  it('the vendor sees its own limit and use only; the finance page lists every vendor with the limit in force', async () => {
    const a = await vendor({ name: 'Vendor Mine', phone: '9840074009' });
    const other = await vendor({ name: 'Vendor Not Mine', phone: '9840074010', creditLimit: 77700 });
    const la = await portalLogin(org, a.id, 'Person at Vendor Mine');
    await portalLogin(org, other.id, 'Person at Vendor Not Mine');
    expect((await order(a.id, 1000)).status).toBe(201);
    expect((await order(other.id, 1000)).status).toBe(201);
    const mine = await portal(la);
    expect(mine.status).toBe(200);
    expect(mine.body.data).toMatchObject({ vendorName: 'Vendor Mine', limit: 50000000, isDefault: true, committed: 100000, available: 49900000 });
    expect(JSON.stringify(mine.body)).not.toMatch(/Not Mine|77,?700|7770000/);
    // Its own profile names the limit in force too.
    expect((await api.get(`${V}/portal/vendor/profile`).set(la.auth)).body.data.credit).toMatchObject({ limit: 50000000, isDefault: true });
    // A vendor login cannot read the company's credit account of any vendor.
    expect((await api.get(`${V}/procure/vendors/${other.id}/credit`).set(la.auth)).status).toBe(403);
    // Finance & Credit lists the vendor with the default limit although it has none of its own.
    const accounts = (await api.get(`${V}/finance/credit-accounts?kind=vendor&limit=100`).set(org.auth)).body.data.items;
    expect(accounts.find((x) => x.vendorId === a.id)).toMatchObject({ limit: 50000000, isDefault: true, committed: 100000 });
    expect(accounts.find((x) => x.vendorId === other.id)).toMatchObject({ limit: 7770000, isDefault: false });
  });
});
