import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { GoodsReceipt } from '../src/modules/procure/models.js';
import { SerialUnit } from '../src/modules/partners/model.js';

/**
 * A serial's whole life and the vendor's warranty (docs/VENDOR_SCM_PLAN.md phase 7; CHANNEL_NETWORK_PLAN
 * E4): the vendor's warranty months, from its quote line or else the vendor's own, give each unit received
 * a vendor warranty end date counted from the goods receipt. Staff see a unit's life from the order to
 * the vendor's dispatch, the receipt and on to the end customer, and whether the vendor's warranty still
 * covers a unit a partner claims on. Partners never see the vendor's part.
 */
useTestApp();

const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const plusMonths = (d, m) => { const x = new Date(d); x.setMonth(x.getMonth() + m); return x.getTime(); };

async function login(org, path, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/${path}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { id: add.login.id, auth: bearer(acc.accessToken) };
}

describe('the vendor warranty and a serial\'s whole life', () => {
  let org, tenantId, vendor, a, plain, b, cam, cable, dealer, R, technician;
  const unit = (serial) => SerialUnit.findOne({ tenantId, serial }).lean();
  const receiptOf = async (serial) => GoodsReceipt.findOne({ tenantId, _id: (await unit(serial)).receiptId }).lean();

  beforeAll(async () => {
    org = await newOrg('Vendor warranty');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Optic Supplies', phone: '9840078001', warrantyMonths: 12 }), 201);
    a = await login(org, `vendor/${vendor.id}`, 'Person at optic supplies');
    plain = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'No Warranty Traders', phone: '9840078002' }), 201);
    b = await login(org, `vendor/${plain.id}`, 'Person at no warranty traders');
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Bullet Camera', price: 3000, purchasePrice: 1200, gstRate: 18, trackStock: true, openingStock: 0 }), 201);
    cable = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Power Adapter', price: 300, purchasePrice: 120, gstRate: 18, trackStock: true, openingStock: 0 }), 201);
    const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Dealer Orbit Systems', phone: '9840078003', company: 'Dealer Orbit Systems' }), 201);
    dealer = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind: 'dealer' }), 201);
    R = await login(org, `network/${dealer.id}`, 'Dealer orbit person');
    technician = await addMember(org, 'technician');
  });

  it('the months come from the quote line, else the vendor, from the day the goods arrive; none when neither is set', async () => {
    expect(vendor.warrantyMonths).toBe(12);
    expect((await api.patch(`${V}/billing/vendors/${vendor.id}`).set(org.auth).send({ warrantyMonths: 121 })).status).toBe(422);

    // A quote: the vendor gives 24 months on the cameras; the order made from it carries them.
    const [q] = ok(await api.post(`${V}/procure/quotes`).set(org.auth).send({ vendorIds: [vendor.id], items: [{ productId: cam.id, qty: 2 }] }), 201);
    const line = ok(await api.get(`${V}/portal/vendor/quotes/${q.id}`).set(a.auth)).items[0];
    ok(await api.post(`${V}/portal/vendor/quotes/${q.id}/answer`).set(a.auth).send({ terms: 'credit', items: [{ lineId: line.id, available: 2, unitPrice: 1200, gstRate: 18, warrantyMonths: 24 }] }));
    const { orderId } = ok(await api.post(`${V}/procure/quotes/${q.id}/accept`).set(org.auth).send({}));
    const po = ok(await api.get(`${V}/procure/orders/${orderId}`).set(org.auth));
    expect(po.items[0]).toMatchObject({ name: 'Bullet Camera', warrantyMonths: 24 });

    // The vendor confirms and dispatches with the serials; the company receives them.
    ok(await api.post(`${V}/portal/vendor/orders/${orderId}/accept`).set(a.auth));
    ok(await api.post(`${V}/portal/vendor/orders/${orderId}/dispatch`).set(a.auth).send({ carrier: 'Blue Courier', trackingNo: 'BC-7781', lines: [{ lineId: po.items[0].id, qty: 2, serials: ['VW-001', 'VW-002'] }] }));
    ok(await api.post(`${V}/procure/orders/${orderId}/receive`).set(org.auth).send({ items: [{ lineId: po.items[0].id, qty: 2, serials: ['VW-001', 'VW-002'], batch: 'LOT-9' }] }));
    const u1 = await unit('VW-001');
    const g1 = await receiptOf('VW-001');
    expect(u1.vendorWarranty.months).toBe(24);
    expect(new Date(u1.vendorWarranty.endsAt).getTime()).toBe(plusMonths(g1.receivedAt, 24));

    // An order straight to the vendor: no months on the line means the vendor's 12; a line's own 6 or 0 stands.
    const direct = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, terms: 'credit', items: [
      { productId: cam.id, qty: 1, unitPrice: 1200, gstRate: 18 },
      { productId: cable.id, qty: 1, unitPrice: 120, gstRate: 18, warrantyMonths: 6 },
      { name: 'Mounting bracket', qty: 1, unitPrice: 50, gstRate: 18, warrantyMonths: 0 },
    ] }), 201);
    expect(direct.items.map((i) => i.warrantyMonths ?? null)).toEqual([null, 6, 0]);
    ok(await api.post(`${V}/portal/vendor/orders/${direct.id}/accept`).set(a.auth));
    ok(await api.post(`${V}/procure/orders/${direct.id}/receive`).set(org.auth).send({ inspection: true, items: [
      { lineId: direct.items[0].id, qty: 1, serials: ['VD-100'] },
      { lineId: direct.items[1].id, qty: 1, serials: ['VA-100'] },
      { lineId: direct.items[2].id, qty: 1, serials: ['VB-100'] },
    ] }));
    const g2 = await receiptOf('VD-100');
    expect((await unit('VD-100')).vendorWarranty.months).toBe(12);
    expect(new Date((await unit('VD-100')).vendorWarranty.endsAt).getTime()).toBe(plusMonths(g2.receivedAt, 12));
    expect((await unit('VA-100')).vendorWarranty.months).toBe(6);
    expect((await unit('VB-100')).vendorWarranty ?? null).toBeNull();

    // A vendor with no months set, and no months on the line: no vendor warranty.
    const none = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: plain.id, terms: 'credit', items: [{ productId: cam.id, qty: 1, unitPrice: 1100, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${none.id}/accept`).set(b.auth));
    ok(await api.post(`${V}/procure/orders/${none.id}/receive`).set(org.auth).send({ items: [{ lineId: none.items[0].id, qty: 1, serials: ['NW-1'] }] }));
    expect((await unit('NW-1')).vendorWarranty ?? null).toBeNull();

    // The vendor's months are cleared with null.
    expect(ok(await api.patch(`${V}/billing/vendors/${vendor.id}`).set(org.auth).send({ warrantyMonths: null })).warrantyMonths ?? null).toBeNull();
    ok(await api.patch(`${V}/billing/vendors/${vendor.id}`).set(org.auth).send({ warrantyMonths: 12 }));
  });

  it('staff see the whole life from the order on, and the vendor warranty; partners see neither', async () => {
    // Inspected: VD-100 passes.
    const g2 = await receiptOf('VD-100');
    ok(await api.post(`${V}/procure/receipts/${g2._id}/inspect`).set(org.auth).send({ units: [{ serial: 'VD-100', result: 'passed' }] }));

    const s = ok(await api.get(`${V}/partners/serials/VW-001`).set(org.auth));
    const grn = await receiptOf('VW-001');
    expect(s.source).toMatchObject({
      vendorId: vendor.id, vendor: 'Optic Supplies',
      order: { id: String(grn.orderId), number: expect.stringMatching(/^PO/), confirmedAt: expect.any(String) },
      dispatch: { carrier: 'Blue Courier', trackingNo: 'BC-7781', listedAt: expect.any(String) },
      receipt: { id: String(grn._id), number: grn.number },
      batch: 'LOT-9', inspection: null,
      warranty: { state: 'covered', months: 24, endsAt: expect.any(String) },
    });
    expect(s.events.map((e) => e.kind).slice(0, 4)).toEqual(['ordered', 'vendor_confirmed', 'vendor_listed', 'purchased']);
    expect(s.events.find((e) => e.kind === 'vendor_listed')).toMatchObject({ by: 'Optic Supplies', note: 'Blue Courier, tracking BC-7781' });
    const times = s.events.map((e) => new Date(e.at).getTime());
    expect(times).toEqual([...times].sort((x, y) => x - y));

    // Inspected, and not listed on a dispatch (the vendor sent no list): no dispatch, but the inspection.
    const d = ok(await api.get(`${V}/partners/serials/VD-100`).set(org.auth));
    expect(d.source).toMatchObject({ dispatch: null, inspection: { state: 'passed' }, warranty: { state: 'covered', months: 12 } });
    expect(d.events.map((e) => e.kind)).toEqual(expect.arrayContaining(['ordered', 'vendor_confirmed', 'purchased', 'inspected']));
    expect(d.events.map((e) => e.kind)).not.toContain('vendor_listed');
    expect(ok(await api.get(`${V}/partners/serials/NW-1`).set(org.auth)).source.warranty).toEqual({ state: 'none', months: null, endsAt: null });

    // The company sells VW-001 to the dealer, who receives it: the dealer's view has none of the vendor's part.
    const sale = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: dealer.id, lines: [{ productId: cam.id, qty: 1, rate: 3000, serials: ['VW-001'] }] }), 201);
    ok(await api.post(`${V}/partners/transfers/${sale.id}/dispatch`).set(org.auth).send({ courier: 'Road transport' }));
    ok(await api.post(`${V}/portal/trade/transfers/${sale.id}/receive`).set(R.auth).send({}));
    const res = await api.get(`${V}/portal/trade/serials/VW-001`).set(R.auth);
    const mine = ok(res);
    expect(mine.events.map((e) => e.kind)).not.toContain('ordered');
    const text = JSON.stringify(res.body);
    for (const leak of ['Optic Supplies', 'BC-7781', 'Blue Courier', 'LOT-9', grn.number, s.source.order.number, 'vendor', 'ordered']) expect(text).not.toContain(leak);

    // A technician (warranty.view) may search serials; the staff search is not for a partner login.
    expect(ok(await api.get(`${V}/partners/serials/VW-001`).set(technician.auth)).source.vendor).toBe('Optic Supplies');
    expect((await api.get(`${V}/partners/serials/VW-001`).set(R.auth)).status).toBe(403);
  });

  it('a warranty claim shows staff whether the vendor\'s warranty still covers the unit', async () => {
    ok(await api.post(`${V}/portal/trade/retail`).set(R.auth).send({ customer: { name: 'Lakshmi Narayanan', phone: '9840078099' }, lines: [{ productId: cam.id, qty: 1, rate: 3999, serials: ['VW-001'] }] }), 201);
    const claim = ok(await api.post(`${V}/portal/trade/claims`).set(R.auth).send({ serial: 'VW-001', problem: 'No picture at night' }), 201);
    expect(claim).not.toHaveProperty('vendorWarranty');

    const staff = ok(await api.get(`${V}/partners/claims`).set(org.auth)).items.find((c) => c.id === claim.id);
    expect(staff.vendorWarranty).toMatchObject({ vendor: 'Optic Supplies', state: 'covered', months: 24, coveredWhenRaised: true });
    const r = await api.get(`${V}/portal/trade/claims`).set(R.auth);
    expect(ok(r).items[0]).not.toHaveProperty('vendorWarranty');
    expect(JSON.stringify(r.body)).not.toContain('Optic Supplies');

    // Accepted into the warranty desk: the case shows the vendor's warranty too.
    ok(await api.post(`${V}/partners/claims/${claim.id}/accept`).set(org.auth).send({}));
    const caseId = ok(await api.get(`${V}/partners/claims`).set(org.auth)).items.find((c) => c.id === claim.id).case.id;
    expect(ok(await api.get(`${V}/warranty/cases/${caseId}`).set(org.auth)).vendorWarranty).toMatchObject({ vendor: 'Optic Supplies', state: 'covered', months: 24, coveredWhenRaised: true });

    // Its vendor warranty ended before the claim: shown as ended, not covered when raised.
    await SerialUnit.updateOne({ tenantId, serial: 'VW-001' }, { $set: { 'vendorWarranty.endsAt': new Date(Date.now() - 86400000 * 30) } });
    const later = ok(await api.get(`${V}/partners/claims`).set(org.auth)).items.find((c) => c.id === claim.id);
    expect(later.vendorWarranty).toMatchObject({ state: 'ended', coveredWhenRaised: false });
    expect(ok(await api.get(`${V}/warranty/cases/${caseId}`).set(org.auth)).vendorWarranty).toMatchObject({ state: 'ended', coveredWhenRaised: false });

    // A case for a unit not bought on a purchase order has none.
    const walkIn = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Walk in customer', phone: '9840078050' }), 201);
    const own = await api.post(`${V}/warranty/cases`).set(org.auth).send({ kind: 'Warranty', customerId: walkIn.id, item: 'Old camera', serial: 'NOT-OURS-1' });
    expect(ok(own, 201).id).toBeTruthy();
    expect(ok(await api.get(`${V}/warranty/cases/${ok(own, 201).id}`).set(org.auth)).vendorWarranty).toBeNull();
  });
});
