import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { BillingDoc, Notification } from '../src/models/index.js';
import { Purchase, VendorPayment } from '../src/modules/billing-plus/model.js';
import { monthOf } from '../src/modules/billing-plus/monthly-credit.js';
import { byMonth, monthLabel, tellMonthEnd } from '../src/modules/partners/monthly-ledger.js';
import { runWithTenant } from '../src/utils/tenantContext.js';

/**
 * The ledger of every distributor and vendor, month by month (modules/partners/monthly-ledger.js): worked out from their
 * statements, for the company's staff and for each account's own portal, and told once when a month closes.
 */
useTestApp();

const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
async function login(org, path, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = ok(await api.post(path).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { id: add.login.id, auth: bearer(acc.accessToken) };
}
/** Noon in India on the day `d` of the month 'YYYY-MM'. */
const noon = (ym, d) => new Date(`${ym}-${String(d).padStart(2, '0')}T12:00:00+05:30`);
const back = (ym, n) => { const [y, m] = ym.split('-').map(Number); const t = new Date(Date.UTC(y, m - 1 - n, 1)); return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}`; };

describe('byMonth', () => {
  const row = (date, kind, debit, credit, balance) => ({ date, kind, debit, credit, balance });
  it('chains the months with no gap, and sorts bills, payments and credits', () => {
    const ledger = {
      opening: 500,
      rows: [
        row(noon('2027-01', 5), 'invoice', 1000, 0, 1500),
        row(noon('2027-01', 9), 'payment', 0, 400, 1100),
        row(noon('2027-03', 2), 'credit_note', 0, 100, 1000),
        row(noon('2027-03', 20), 'invoice', 300, 0, 1300),
      ],
    };
    const got = byMonth(ledger, { now: noon('2027-04', 10), months: 12 });
    expect(got.map((m) => m.month)).toEqual(['2027-04', '2027-03', '2027-02', '2027-01']); // newest first, February with nothing in it
    expect(got.find((m) => m.month === '2027-01')).toMatchObject({ opening: 500, billed: 1000, received: 400, credited: 0, closing: 1100, entries: 2, label: 'January 2027' });
    expect(got.find((m) => m.month === '2027-02')).toMatchObject({ opening: 1100, billed: 0, received: 0, closing: 1100, entries: 0 });
    expect(got.find((m) => m.month === '2027-03')).toMatchObject({ opening: 1100, billed: 300, credited: 100, closing: 1300 });
    expect(got[0]).toMatchObject({ month: '2027-04', opening: 1300, closing: 1300, current: true });
    // The last months only, with the opening of the first one kept true.
    const two = byMonth(ledger, { now: noon('2027-04', 10), months: 2 });
    expect(two.map((m) => m.month)).toEqual(['2027-04', '2027-03']);
    expect(two[1].opening).toBe(1100);
  });
  it('an account with nothing in it still has this month', () => {
    expect(byMonth({ opening: 0, rows: [] }, { now: noon('2027-05', 3) })).toEqual([expect.objectContaining({ month: '2027-05', opening: 0, closing: 0, current: true })]);
    expect(monthLabel('2027-12')).toBe('December 2027');
  });
});

describe('every distributor, dealer and vendor, month by month', () => {
  let org, tenantId, sales, cam, ben, other, corner, vendorX, benCustomer, cornerCustomer, BEN, OTHER, CORNER, VX;
  const M0 = monthOf(); // this month
  const M1 = back(M0, 1);
  const M2 = back(M0, 2);

  beforeAll(async () => {
    org = await newOrg('Monthly ledgers');
    await setOrgPlan(org, 'enterprise');
    tenantId = String(org.user.tenantId);
    sales = await addMember(org, 'sales_executive');
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Camera', sku: 'CAM', price: 2000, gstRate: 18, trackStock: true, openingStock: 1000 }), 201);
    const partner = async (name, phone, kind = 'distributor') => {
      const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
      return { c, p: ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind }), 201) };
    };
    const b = await partner('Ben Distributors', '9840095001');
    const o = await partner('Other Distributors', '9840095002');
    const d = await partner('Corner Dealers', '9840095005', 'dealer');
    ben = b.p; benCustomer = b.c.id; other = o.p; corner = d.p; cornerCustomer = d.c.id;
    BEN = await login(org, `${V}/partners/network/${ben.id}/logins`, 'Person at Ben');
    OTHER = await login(org, `${V}/partners/network/${other.id}/logins`, 'Person at Other');
    CORNER = await login(org, `${V}/partners/network/${corner.id}/logins`, 'Person at Corner');

    // 100 units (₹2.36 lakh) in M2; 200 units (₹4.72 lakh) in M1 and ₹1 lakh paid in M1.
    const sale = async (qty, ym, day, buyer = ben) => {
      const t = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: buyer.id, lines: [{ productId: cam.id, qty }] }), 201);
      await BillingDoc.updateOne({ tenantId, _id: t.invoice.id }, { $set: { date: noon(ym, day), dueDate: noon(ym, day) } });
      return t;
    };
    await sale(100, M2, 15);
    await sale(200, M1, 10);
    ok(await api.post(`${V}/billing/customers/${benCustomer}/receive`).set(org.auth).send({ amount: 100000, mode: 'UPI', reference: 'UTR-1', date: noon(M1, 20).toISOString() }), 201);
    // A dealer that buys from the company directly: 10 units (₹23,600) in M1 and ₹10,000 paid in M1.
    await sale(10, M1, 11, corner);
    ok(await api.post(`${V}/billing/customers/${cornerCustomer}/receive`).set(org.auth).send({ amount: 10000, mode: 'UPI', reference: 'UTR-C', date: noon(M1, 21).toISOString() }), 201);

    // A vendor bought from in M1: one bill of ₹1,180, ₹500 paid. Another with nothing at all.
    vendorX = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Vendor X', phone: '9840095003' }), 201);
    ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Vendor Y', phone: '9840095004' }), 201);
    const bill = ok(await api.post(`${V}/billing/purchases`).set(org.auth).send({ vendorId: vendorX.id, billNo: 'X-1', items: [{ name: 'Stock lot', qty: 1, unitPrice: 1000, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/billing/purchases/${bill.id}/payments`).set(org.auth).send({ amount: 500, mode: 'UPI', reference: 'UTR-X' }), 201);
    await Purchase.updateOne({ tenantId, _id: bill.id }, { $set: { date: noon(M1, 12) } });
    await VendorPayment.updateMany({ tenantId, vendorId: vendorX.id }, { $set: { paidAt: noon(M1, 25) } });
    VX = await login(org, `${V}/partners/vendor/${vendorX.id}/logins`, 'Person at Vendor X');
  });

  const list = (who, query = {}) => api.get(`${V}/partners/ledger/months`).set(who.auth).query(query);

  it('the staff see every distributor, dealer and vendor for a month, worked out by itself', async () => {
    const r = ok(await list(org, { month: M1 }));
    expect(r).toMatchObject({ month: M1, label: expect.stringMatching(/\d{4}$/), total: 5, kinds: ['distributor', 'dealer', 'vendor'] });
    const by = (name) => r.items.find((x) => x.name === name);
    expect(by('Ben Distributors')).toMatchObject({ kind: 'distributor', opening: 23600000, billed: 47200000, received: 10000000, credited: 0, closing: 60800000, entries: 2 });
    expect(by('Other Distributors')).toMatchObject({ kind: 'distributor', opening: 0, billed: 0, closing: 0, entries: 0 });
    // A dealer that buys from the company directly is in the list too, with its own account.
    expect(by('Corner Dealers')).toMatchObject({ kind: 'dealer', id: corner.id, opening: 0, billed: 2360000, received: 1000000, credited: 0, closing: 1360000, entries: 2 });
    expect(by('Vendor X')).toMatchObject({ kind: 'vendor', opening: 0, billed: 118000, received: 50000, closing: 68000 });
    expect(by('Vendor Y')).toMatchObject({ kind: 'vendor', billed: 0, closing: 0 });
    // The month before, and this one (the default): the same balances carried on.
    expect(by('Ben Distributors').id).toBe(ben.id);
    expect(ok(await list(org, { month: M2 })).items.find((x) => x.name === 'Ben Distributors')).toMatchObject({ opening: 0, billed: 23600000, closing: 23600000 });
    const now = ok(await list(org));
    expect(now.month).toBe(M0);
    expect(now.items.find((x) => x.name === 'Ben Distributors')).toMatchObject({ opening: 60800000, billed: 0, closing: 60800000, current: true });
    // Filters.
    expect(ok(await list(org, { month: M1, kind: 'vendor' })).items.map((x) => x.name)).toEqual(['Vendor X', 'Vendor Y']);
    expect(ok(await list(org, { month: M1, kind: 'dealer' })).items.map((x) => [x.kind, x.name])).toEqual([['dealer', 'Corner Dealers']]);
    expect(ok(await list(org, { month: M1, kind: 'distributor' })).items.map((x) => x.name)).toEqual(['Ben Distributors', 'Other Distributors']);
    expect(ok(await list(org, { month: M1, q: 'corner' })).items.map((x) => x.name)).toEqual(['Corner Dealers']);
    expect(ok(await list(org, { month: M1, q: 'ben' })).items.map((x) => x.name)).toEqual(['Ben Distributors']);
    expect(ok(await list(org, { month: M1, limit: 2, page: 2 })).items).toHaveLength(2);
  });

  it('one account’s months run on from each other and end at its statement', async () => {
    const r = ok(await api.get(`${V}/partners/ledger/months/distributor/${ben.id}`).set(org.auth));
    expect(r).toMatchObject({ kind: 'distributor', name: 'Ben Distributors' });
    expect(r.months.map((m) => m.month)).toEqual([M0, M1, M2]);
    for (let i = 0; i < r.months.length - 1; i++) expect(r.months[i].opening).toBe(r.months[i + 1].closing);
    const statement = ok(await api.get(`${V}/billing/ledger/customer/${benCustomer}`).set(org.auth));
    expect(r.months[0].closing).toBe(statement.closing);
    expect(r.closing).toBe(statement.closing);
    // a dealer's months end at its customer statement too
    const dm = ok(await api.get(`${V}/partners/ledger/months/dealer/${corner.id}`).set(org.auth));
    expect(dm).toMatchObject({ kind: 'dealer', name: 'Corner Dealers', closing: 1360000 });
    expect(dm.months.map((m) => m.month)).toEqual([M0, M1]);
    expect(dm.months[0].closing).toBe(ok(await api.get(`${V}/billing/ledger/customer/${cornerCustomer}`).set(org.auth)).closing);
    const v = ok(await api.get(`${V}/partners/ledger/months/vendor/${vendorX.id}`).set(org.auth));
    expect(v.months[0].closing).toBe(ok(await api.get(`${V}/billing/ledger/vendor/${vendorX.id}`).set(org.auth)).closing);
  });

  it('one month of one account, entry by entry', async () => {
    const m = ok(await api.get(`${V}/partners/ledger/months/distributor/${ben.id}/${M1}`).set(org.auth));
    expect(m).toMatchObject({ opening: 23600000, closing: 60800000, month: { month: M1, billed: 47200000, received: 10000000 } });
    expect(m.rows.map((r) => r.kind)).toEqual(['invoice', 'payment']);
    expect(m.rows[1]).toMatchObject({ credit: 10000000, balance: 60800000 });
    refusedWith(await api.get(`${V}/partners/ledger/months/distributor/${ben.id}/${back(M0, -1)}`).set(org.auth), 400);
    refusedWith(await api.get(`${V}/partners/ledger/months/distributor/${ben.id}/2027-13`).set(org.auth), 422);
    // A dealer's month, entry by entry; a distributor is not a dealer (and the other way round), and only the three kinds exist.
    const dmo = ok(await api.get(`${V}/partners/ledger/months/dealer/${corner.id}/${M1}`).set(org.auth));
    expect(dmo).toMatchObject({ opening: 0, closing: 1360000, month: { month: M1, billed: 2360000, received: 1000000 }, party: { kind: 'dealer', id: corner.id, name: 'Corner Dealers' } });
    expect(dmo.rows.map((r) => r.kind)).toEqual(['invoice', 'payment']);
    refusedWith(await api.get(`${V}/partners/ledger/months/dealer/${ben.id}`).set(org.auth), 404);
    refusedWith(await api.get(`${V}/partners/ledger/months/distributor/${corner.id}`).set(org.auth), 404);
    refusedWith(await api.get(`${V}/partners/ledger/months/customer/${ben.id}`).set(org.auth), 422);
    refusedWith(await api.get(`${V}/partners/ledger/months?kind=customer`).set(org.auth), 422);
  });

  it('staff who may not see vendors see the distributors and dealers only', async () => {
    const r = ok(await list(sales, { month: M1 }));
    expect(r.kinds).toEqual(['distributor', 'dealer']);
    expect(r.items.map((x) => x.kind)).toEqual(['distributor', 'dealer', 'distributor']);
    expect(ok(await list(sales, { month: M1, kind: 'vendor' })).items).toEqual([]); // asking for vendors gives them nothing, not the others
    refusedWith(await api.get(`${V}/partners/ledger/months/vendor/${vendorX.id}`).set(sales.auth), 403);
    expect(ok(await api.get(`${V}/partners/ledger/months/dealer/${corner.id}`).set(sales.auth)).name).toBe('Corner Dealers');
    // A partner’s login is not staff.
    refusedWith(await list(BEN), 403);
  });

  it('a distributor sees its own months with the company, and nobody else’s', async () => {
    const mine = ok(await api.get(`${V}/portal/trade/ledger/months`).set(BEN.auth));
    expect(mine).toMatchObject({ with: { name: expect.any(String) }, closing: 60800000 });
    expect(mine.months.map((m) => m.month)).toEqual([M0, M1, M2]);
    expect(mine.months[1]).toMatchObject({ billed: 47200000, received: 10000000, closing: 60800000 });
    const one = ok(await api.get(`${V}/portal/trade/ledger/months/${M1}`).set(BEN.auth));
    expect(one.rows.map((r) => r.kind)).toEqual(['invoice', 'payment']);
    expect(one.party).toBeUndefined();
    // The other distributor sees its own (nothing), never Ben’s.
    const theirs = ok(await api.get(`${V}/portal/trade/ledger/months`).set(OTHER.auth));
    expect(theirs.closing).toBe(0);
    expect(theirs.months.every((m) => m.billed === 0 && m.closing === 0)).toBe(true);
    expect(ok(await api.get(`${V}/portal/trade/ledger/months/${M1}`).set(OTHER.auth)).rows).toEqual([]);
    // Not the vendor’s page, and not the staff’s.
    refusedWith(await api.get(`${V}/portal/vendor/ledger/months`).set(BEN.auth), 403);
    refusedWith(await api.get(`${V}/partners/ledger/months`).set(BEN.auth), 403);
    refusedWith(await api.get(`${V}/portal/trade/ledger/months`).set(org.auth), 403);
  });

  it('a dealer sees its own months with the company, and nobody else’s', async () => {
    const mine = ok(await api.get(`${V}/portal/trade/ledger/months`).set(CORNER.auth));
    expect(mine).toMatchObject({ closing: 1360000 });
    expect(mine.months.map((m) => m.month)).toEqual([M0, M1]);
    expect(mine.months[1]).toMatchObject({ billed: 2360000, received: 1000000, closing: 1360000 });
    expect(ok(await api.get(`${V}/portal/trade/ledger/months/${M1}`).set(CORNER.auth)).rows.map((r) => r.kind)).toEqual(['invoice', 'payment']);
    // a distributor's own page is its own (Ben's balance is not the dealer's)
    expect(ok(await api.get(`${V}/portal/trade/ledger/months`).set(BEN.auth)).closing).toBe(60800000);
    refusedWith(await api.get(`${V}/partners/ledger/months`).set(CORNER.auth), 403);
  });

  it('a vendor sees its own months: what the company owes it', async () => {
    const mine = ok(await api.get(`${V}/portal/vendor/ledger/months`).set(VX.auth));
    expect(mine.months.map((m) => m.month)).toEqual([M0, M1]);
    expect(mine.months[1]).toMatchObject({ billed: 118000, received: 50000, closing: 68000 });
    const one = ok(await api.get(`${V}/portal/vendor/ledger/months/${M1}`).set(VX.auth));
    expect(one.rows.map((r) => r.kind).sort()).toEqual(['payment', 'purchase']);
    refusedWith(await api.get(`${V}/portal/trade/ledger/months`).set(VX.auth), 403);
  });

  it('when a month closes, each account with something in it is told once, and the Super Admin how many are ready', async () => {
    const now = noon(M0, 2); // the 2nd of this month: last month has just closed
    const run = () => runWithTenant(tenantId, () => tellMonthEnd({ tenantId, now }));
    // M1 is what closed (the test’s "now" is M0).
    const told = await run();
    expect(told).toEqual({ distributors: 1, dealers: 1, vendors: 1 });
    const title = `Your ledger for ${monthLabel(M1)} is ready`;
    const got = (userId) => Notification.find({ tenantId, userId, title }).setOptions({ crossTenant: true }).lean();
    const [toBen, toOther, toVendor, toDealer] = await Promise.all([got(BEN.id), got(OTHER.id), got(VX.id), got(CORNER.id)]);
    expect(toBen).toHaveLength(1);
    // The dealer is told the same way, with a link to its own Money page.
    expect(toDealer).toHaveLength(1);
    expect(toDealer[0].body).toMatch(/billed ₹23,600.*paid ₹10,000.*You owe ₹13,600/);
    expect(toDealer[0].link).toBe('/portal/money');
    expect(toBen[0].body).toMatch(/billed ₹4,72,000.*paid ₹1,00,000.*You owe ₹6,08,000/);
    expect(toVendor).toHaveLength(1);
    expect(toVendor[0].body).toMatch(/The company owes you ₹680/);
    expect(toOther).toHaveLength(0); // nothing in its month
    const staff = await Notification.find({ tenantId, title: `Monthly ledgers for ${monthLabel(M1)} are ready` }).setOptions({ crossTenant: true }).lean();
    expect(staff).toHaveLength(1);
    expect(staff[0].body).toBe('2 distributors, 1 dealer and 2 vendors. Distributors owe ₹6,08,000; dealers owe ₹13,600; you owe vendors ₹680.');
    // Once: running it again (or on another server) tells no one twice.
    expect(await run()).toEqual({ distributors: 0, dealers: 0, vendors: 0 });
    expect(await got(BEN.id)).toHaveLength(1);
    expect(await got(CORNER.id)).toHaveLength(1);
  });
});

function refusedWith(r, status) {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
}
