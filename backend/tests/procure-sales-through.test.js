import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { SalesThrough } from '../src/modules/procure/models.js';
import { SerialUnit } from '../src/modules/partners/model.js';

/**
 * Sales-through for vendors (docs/VENDOR_SCM_PLAN.md phase 6, decision 6; CHANNEL_NETWORK_PLAN E3):
 * the company's dispatch of units bought from a vendor makes a record for that vendor; its portal shows
 * where each unit is now, and never the buyer, its details, the price or the margin. Staff see each
 * vendor's units per product, from the receipt to the end customer.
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
  const add = ok(await api.post(`${V}/partners/${path}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { id: add.login.id, auth: bearer(acc.accessToken) };
}

describe('sales-through: the vendor sees where its units went, never to whom or at what price', () => {
  let org, tenantId, vendor, a, other, b, cam, dealer, R, sales, technician;
  const order = async (qty, vendorId = vendor.id, who = a) => {
    const po = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId, terms: 'credit', items: [{ productId: cam.id, qty, unitPrice: 1000, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${po.id}/accept`).set(who.auth));
    return po;
  };
  const receive = (po, body) => api.post(`${V}/procure/orders/${po.id}/receive`).set(org.auth).send(body);

  beforeAll(async () => {
    org = await newOrg('Sales through');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Lens Vendor', phone: '9840077001' }), 201);
    a = await login(org, `vendor/${vendor.id}`, 'Person at the lens vendor');
    other = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Second Vendor', phone: '9840077002' }), 201);
    b = await login(org, `vendor/${other.id}`, 'Person at the second vendor');
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Turret Camera', price: 2777, purchasePrice: 1000, gstRate: 18, trackStock: true, openingStock: 0 }), 201);
    const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Dealer Zenith Traders', phone: '9840077003', company: 'Dealer Zenith Traders', gstin: '33ABCDE1234F1Z5' }), 201);
    dealer = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind: 'dealer' }), 201);
    R = await login(org, `network/${dealer.id}`, 'Dealer person');
    sales = await addMember(org, 'sales_executive');
    technician = await addMember(org, 'technician');
  });

  it('the company dispatch makes the record; the vendor sees in the market, sold and back, and no buyer, customer or price', async () => {
    // Bought from the vendor on two orders, two batches; one more on another vendor's order; one unit not bought on an order.
    const po1 = await order(3);
    ok(await receive(po1, { items: [{ lineId: po1.items[0].id, qty: 3, serials: ['V-1', 'V-2', 'V-3'], batch: 'LOT-A' }] }));
    const po2 = await order(2);
    ok(await receive(po2, { items: [{ lineId: po2.items[0].id, qty: 2, serials: ['W-1', 'W-2'], batch: 'LOT-B' }] }));
    const po3 = await order(1, other.id, b);
    ok(await receive(po3, { items: [{ lineId: po3.items[0].id, qty: 1, serials: ['O-1'] }] }));
    // Still with the company: one waiting for inspection, one in quarantine.
    const po4 = await order(2);
    const grn = ok(await receive(po4, { inspection: true, items: [{ lineId: po4.items[0].id, qty: 2, serials: ['Q-1', 'Q-2'] }] })).receipts[0];
    ok(await api.post(`${V}/procure/receipts/${grn.id}/inspect`).set(org.auth).send({ units: [{ serial: 'Q-2', result: 'damaged', reason: 'Scratched dome' }] }));
    expect(await SalesThrough.countDocuments({ tenantId })).toBe(0); // received is not sent

    // The company sells five to the dealer, at its own price, and dispatches.
    const sale = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: dealer.id, lines: [{ productId: cam.id, qty: 5, rate: 2777, serials: ['V-1', 'V-2', 'V-3', 'W-1', 'O-1'] }] }), 201);
    expect(await SalesThrough.countDocuments({ tenantId })).toBe(0); // packed is not sent
    ok(await api.post(`${V}/partners/transfers/${sale.id}/dispatch`).set(org.auth).send({ courier: 'Road transport' }));
    const recs = await SalesThrough.find({ tenantId }).sort({ batch: 1 }).lean();
    expect(recs.map((r) => [String(r.vendorId), r.batch || '', r.serials, r.qty])).toEqual([
      [other.id, '', ['O-1'], 1],
      [vendor.id, 'LOT-A', ['V-1', 'V-2', 'V-3'], 3],
      [vendor.id, 'LOT-B', ['W-1'], 1],
    ]);
    expect(String(recs[1].transferId)).toBe(sale.id);

    // The vendor's portal: its own records, each unit in the market.
    let mine = ok(await api.get(`${V}/portal/vendor/sales-through`).set(a.auth));
    expect(mine.total).toBe(2);
    expect(mine.totals).toEqual({ sent: 4, market: 4, sold: 0, back: 0 });
    const lotA = mine.items.find((x) => x.batch === 'LOT-A');
    expect(lotA).toMatchObject({ name: 'Turret Camera', qty: 3, orders: [po1.number], market: 3, sold: 0, back: 0, serials: [{ serial: 'V-1', where: 'market', soldAt: null }, { serial: 'V-2' }, { serial: 'V-3' }] });
    expect(ok(await api.get(`${V}/portal/vendor/sales-through`).set(b.auth))).toMatchObject({ total: 1, totals: { sent: 1 }, items: [{ serials: [{ serial: 'O-1' }] }] });

    // The dealer receives, sells V-1 to an end customer and returns V-2 to the company.
    ok(await api.post(`${V}/portal/trade/transfers/${sale.id}/receive`).set(R.auth).send({}));
    ok(await api.post(`${V}/portal/trade/retail`).set(R.auth).send({ customer: { name: 'Meenakshi Sundaram', phone: '9840077099' }, lines: [{ productId: cam.id, qty: 1, rate: 3999, serials: ['V-1'] }] }), 201);
    const ret = ok(await api.post(`${V}/portal/trade/returns`).set(R.auth).send({ transferId: sale.id, lines: [{ productId: cam.id, qty: 1, serials: ['V-2'] }], reason: 'Wrong model' }), 201);
    ok(await api.post(`${V}/partners/returns/${ret.id}/decide`).set(org.auth).send({ accept: true }));
    expect((await SerialUnit.findOne({ tenantId, serial: 'V-2' }).lean()).status).toBe('returned');

    const res = await api.get(`${V}/portal/vendor/sales-through?from=2000-01-01`).set(a.auth);
    mine = ok(res);
    expect(mine.totals).toEqual({ sent: 4, market: 2, sold: 1, back: 1 });
    const again = mine.items.find((x) => x.batch === 'LOT-A');
    expect(again).toMatchObject({ market: 1, sold: 1, back: 1 });
    expect(again.serials.find((x) => x.serial === 'V-1')).toMatchObject({ where: 'sold', soldAt: expect.any(String) });
    expect(again.serials.find((x) => x.serial === 'V-2')).toMatchObject({ where: 'back', soldAt: null });

    // Never the buyer, its details, the customer, the sale or its price: not in the reply at all.
    const text = JSON.stringify(res.body);
    for (const leak of ['Dealer Zenith', '33ABCDE1234F1Z5', '9840077003', 'Meenakshi', '9840077099', sale.number, sale.id, dealer.id, '277700', '2777', '399900', '3999']) expect(text).not.toContain(leak);
    for (const key of ['buyer', 'customer', 'price', 'rate', 'amount', 'margin', 'transfer', 'owner', 'dealer', 'distributor']) expect(text.toLowerCase()).not.toContain(`"${key}`);

    // A date range: nothing was sent by the end of 1999; a date not as YYYY-MM-DD is refused.
    expect(ok(await api.get(`${V}/portal/vendor/sales-through?to=1999-12-31`).set(a.auth)).total).toBe(0);
    expect((await api.get(`${V}/portal/vendor/sales-through?from=31-12-2026`).set(a.auth)).status).toBe(422);
    // Not for a dealer's login, nor for staff routes.
    expect((await api.get(`${V}/portal/vendor/sales-through`).set(R.auth)).status).toBe(403);

    // Staff: the vendor's units per product, from the receipt to the end customer.
    const flow = ok(await api.get(`${V}/procure/vendors/${vendor.id}/stock-flow`).set(sales.auth)); // seeing stock is enough
    expect(flow).toMatchObject({
      vendor: 'Lens Vendor',
      products: [{ productId: cam.id, name: 'Turret Camera', received: 7, inspection: 1, quarantined: 1, sentBack: 0, inStock: 2, market: 2, sold: 1 }],
      totals: { received: 7, inStock: 2, market: 2, sold: 1 },
    });
    expect((await api.get(`${V}/procure/vendors/${vendor.id}/stock-flow`).set(technician.auth)).status).toBe(403);
    expect((await api.get(`${V}/procure/vendors/${vendor.id}/stock-flow`).set(a.auth)).status).toBe(403);
  });
});
