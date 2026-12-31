import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import { AuditLog, BillingDoc, Notification, Product } from '../src/models/index.js';
import { ReturnNote, SerialEvent, SerialUnit, StockBalance, TradeTransfer } from '../src/modules/partners/model.js';
import { RewardAccount, RewardAward } from '../src/modules/rewards/model.js';
import { Purchase, VendorPayment } from '../src/modules/billing-plus/model.js';

/**
 * Phase J (docs/CHANNEL_NETWORK_PLAN.md), end to end through the API:
 *  J1 one lifecycle page per purchase order (GET /procure/orders/:id/journey);
 *  J2 one replacement register (the 'replacements' network report: warranty claims and vendors' replacements);
 *  J3 a shortage reported when a sale is received: out of the buyer's stock, a note to the seller,
 *     credited (a credit note, or the distributor's credit) or said delivered (into the buyer's stock).
 */
useTestApp();

const V = '/api/v1';
const ALL = { from: '2020-01-01' };
const DAY = 864e5;
const day = (n) => new Date(Date.now() + 5.5 * 36e5 + n * DAY).toISOString().slice(0, 10); // a day in India, n days from today
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const msg = (r) => r.body.error?.message || r.body.message || '';
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const states = (journey) => journey.stages.map((s) => [s.key, s.state]);
/** A return line's value as the sale priced it: the units at its rate, less its coupon discount, plus GST (paise). */
const priced = (rate, qty, pct, gst) => {
  const gross = Math.round(qty * rate);
  const taxable = gross - Math.round((gross * pct) / 100);
  return taxable + Math.round((taxable * gst) / 100);
};

let seq = 0;
/** A member with a role of exactly these permissions, signed in. */
async function member(org, name, permissions) {
  const role = ok(await api.post(`${V}/roles`).set(org.auth).send({ name, scope: 'all', permissions }), 201);
  seq += 1;
  const email = `phasej${seq}-${Date.now()}@example.com`;
  const made = ok(await api.post(`${V}/users`).set(org.auth).send({ name, email, roleId: role.id, password: 'Passw0rd!' }), 201);
  const login = ok(await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!' }));
  return { id: made.user.id, auth: bearer(login.accessToken) };
}
/** A portal login for a vendor (`vendor/<id>`) or a distributor or dealer (`network/<id>`), signed in through its invitation. */
async function portalLogin(org, path, name) {
  seq += 1;
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${seq}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/${path}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { id: add.login.id, auth: bearer(acc.accessToken) };
}

// ------------------------------------------------------------------------------------------------
// J1 and J2
// ------------------------------------------------------------------------------------------------
describe('J1 a purchase order’s journey and J2 the replacement register', () => {
  let org, vendor, other, a, b, cam, cable, dealer, R, billingOnly, warrantyOnly, purchasesOnly;
  let pr, quote, po, camLine, cableLine, grn, vclaim, rep, bill, wclaim;
  const journey = async (id = po.id, who = org) => ok(await api.get(`${V}/procure/orders/${id}/journey`).set(who.auth));
  const run = async (key, query = {}, who = org) => ok(await api.get(`${V}/network-reports/${key}`).query({ ...ALL, ...query }).set(who.auth));

  beforeAll(async () => {
    org = await newOrg('Journey org');
    await setOrgPlan(org, 'enterprise');
    vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Journey Vendor', phone: '9840078001', creditDays: 30 }), 201);
    other = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Second Vendor', phone: '9840078002' }), 201);
    a = await portalLogin(org, `vendor/${vendor.id}`, 'Person at Journey Vendor');
    b = await portalLogin(org, `vendor/${other.id}`, 'Person at Second Vendor');
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Bullet Camera', price: 2500, purchasePrice: 1000, gstRate: 18, trackStock: true, openingStock: 0 }), 201);
    cable = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Coax roll', price: 500, purchasePrice: 200, gstRate: 18, trackStock: true, openingStock: 0 }), 201);
    const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Journey Dealer', phone: '9840078003', company: 'Journey Dealer' }), 201);
    dealer = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind: 'dealer' }), 201);
    R = await portalLogin(org, `network/${dealer.id}`, 'Person at Journey Dealer');
    billingOnly = await member(org, 'Billing only', ['billing.view']);
    warrantyOnly = await member(org, 'Warranty reports', ['reports.view', 'warranty.view']);
    purchasesOnly = await member(org, 'Purchase reports', ['reports.view', 'purchases.view']);
  });

  it('J1: request, quotes, order, the vendor’s answer and dispatch, a short receipt, the claim, its replacement, the bill and the payments, on one page', async () => {
    // Asked for, approved, quoted by two vendors; one quote accepted becomes the order.
    pr = ok(await api.post(`${V}/procure/requests`).set(org.auth).send({ items: [{ productId: cam.id, qty: 4 }, { productId: cable.id, qty: 10 }], reason: 'Stock for the east site' }), 201);
    ok(await api.post(`${V}/procure/requests/${pr.id}/decide`).set(org.auth).send({ approve: true }));
    const asked = ok(await api.post(`${V}/procure/quotes`).set(org.auth).send({ vendorIds: [vendor.id, other.id], requestId: pr.id }), 201);
    quote = asked.find((q) => q.vendorId === vendor.id);
    const [l1, l2] = ok(await api.get(`${V}/portal/vendor/quotes/${quote.id}`).set(a.auth)).items;
    ok(await api.post(`${V}/portal/vendor/quotes/${quote.id}/answer`).set(a.auth).send({
      terms: 'credit', creditDays: 30, validUntil: day(7), deliveryDays: 5,
      items: [{ lineId: l1.id, available: 4, unitPrice: 1000, gstRate: 18 }, { lineId: l2.id, available: 10, unitPrice: 200, gstRate: 18 }],
    }));
    const accepted = ok(await api.post(`${V}/procure/quotes/${quote.id}/accept`).set(org.auth).send({}));
    po = ok(await api.get(`${V}/procure/orders/${accepted.orderId}`).set(org.auth));
    [camLine, cableLine] = po.items;
    const total = 4 * 100000 * 1.18 + 10 * 20000 * 1.18; // ₹7,080 with GST

    // Sent, waiting for the vendor.
    let j = await journey();
    expect(j.order).toEqual({ id: po.id, number: po.number, status: 'open', vendor: 'Journey Vendor', date: expect.any(String) });
    expect(states(j)).toEqual([['request', 'done'], ['quote', 'done'], ['order', 'done'], ['accepted', 'current'], ['dispatched', 'waiting'], ['received', 'waiting'], ['billed', 'waiting'], ['paid', 'waiting']]);
    expect(j).toMatchObject({ openClaims: 0, money: { total, billed: 0, paid: 0, balance: total } });
    expect(j.events.map((e) => e.kind)).toEqual(['request', 'request', 'quote', 'quote', 'quote', 'order']);
    expect(j.events[0]).toMatchObject({ title: `Purchase request ${pr.number}`, link: `/billing?tab=buying&pr=${pr.id}`, detail: expect.stringContaining('Stock for the east site') });
    expect(j.events[2]).toMatchObject({ title: `Quotation asked: ${quote.number}`, link: `/billing?tab=buying&rfq=${quote.id}`, detail: 'Also asked: Second Vendor (not chosen)' });

    // The vendor accepts and dispatches; two cameras and three rolls do not arrive.
    ok(await api.post(`${V}/portal/vendor/orders/${po.id}/accept`).set(a.auth));
    expect(states(await journey()).slice(3, 5)).toEqual([['accepted', 'done'], ['dispatched', 'current']]);
    const shipment = ok(await api.post(`${V}/portal/vendor/orders/${po.id}/dispatch`).set(a.auth).send({
      carrier: 'Road transport', trackingNo: 'LR-J1',
      lines: [{ lineId: camLine.id, qty: 4, serials: ['J1-S1', 'J1-S2', 'J1-S3', 'J1-S4'] }, { lineId: cableLine.id, qty: 10 }],
    })).shipments[0];
    grn = ok(await api.post(`${V}/procure/orders/${po.id}/receive`).set(org.auth).send({ shipmentId: shipment.id, items: [{ lineId: camLine.id, qty: 2, serials: ['J1-S1', 'J1-S2'] }, { lineId: cableLine.id, qty: 7 }] })).receipts[0];

    // The midpoint: received in part, nothing billed or paid (billing is under way: goods came in).
    j = await journey();
    expect(j.order.status).toBe('partly_received');
    expect(states(j)).toEqual([['request', 'done'], ['quote', 'done'], ['order', 'done'], ['accepted', 'done'], ['dispatched', 'done'], ['received', 'current'], ['billed', 'current'], ['paid', 'waiting']]);
    expect(j.stages.find((s) => s.key === 'received')).toMatchObject({ note: '9 of 14', at: expect.any(String) });
    expect(j.events.find((e) => e.kind === 'dispatch')).toMatchObject({ title: 'Dispatched by Road transport, LR-J1', detail: expect.stringContaining('14 items'), by: 'Person at Journey Vendor' });
    expect(j.events.find((e) => e.kind === 'receipt')).toMatchObject({ title: `Goods received: ${grn.number}`, link: `/billing?tab=buying&grn=${grn.id}`, detail: expect.stringContaining('2 listed but not in the goods') });

    // The shortage claimed and acknowledged: an open claim.
    vclaim = ok(await api.post(`${V}/procure/claims`).set(org.auth).send({ receiptId: grn.id, kind: 'shortage', lines: [{ lineId: camLine.id, serials: ['J1-S3', 'J1-S4'] }, { lineId: cableLine.id, qty: 3 }], note: 'Two cameras and three rolls short' }), 201);
    ok(await api.post(`${V}/portal/vendor/claims/${vclaim.id}/answer`).set(a.auth).send({ answer: 'acknowledged', note: 'Sending them this week' }));
    j = await journey();
    expect(j.openClaims).toBe(1);
    expect(j.events.filter((e) => e.kind === 'claim').map((e) => [e.title, e.link])).toEqual([
      [`Shortage claim ${vclaim.number}`, `/billing?tab=buying&claim=${vclaim.id}`], [`${vclaim.number}: acknowledged`, null],
    ]);

    // The replacement comes in against the claim: all received, the claim settled.
    const settled = ok(await api.post(`${V}/procure/claims/${vclaim.id}/replacement`).set(org.auth).send({ items: [{ lineId: camLine.id, qty: 2, serials: ['J1-S3', 'J1-S4'] }, { lineId: cableLine.id, qty: 3 }], challanNo: 'R-J1' }));
    expect(settled.state).toBe('settled');
    rep = settled.replacements[0];
    j = await journey();
    expect(j.openClaims).toBe(0);
    expect(states(j).slice(5)).toEqual([['received', 'done'], ['billed', 'current'], ['paid', 'waiting']]);
    expect(j.events.filter((e) => e.kind === 'receipt').map((e) => [e.title, e.link])).toEqual([
      [`Goods received: ${grn.number}`, `/billing?tab=buying&grn=${grn.id}`], [`Replacement for ${vclaim.number} received: ${rep.number}`, `/billing?tab=buying&grn=${rep.id}`],
    ]);

    // Billed in full, then paid in two parts.
    bill = ok(await api.post(`${V}/procure/orders/${po.id}/bill`).set(org.auth).send({ billNo: 'JV-101' }), 201).bill;
    expect(bill.grandTotal).toBe(total);
    j = await journey();
    expect(states(j).slice(6)).toEqual([['billed', 'done'], ['paid', 'waiting']]);
    expect(j.money).toMatchObject({ billed: total, paid: 0, balance: total, state: 'due' });
    expect(j.events.find((e) => e.kind === 'bill')).toMatchObject({ title: `Bill ${bill.number} recorded`, link: `/billing/purchases/${bill.id}`, detail: expect.stringContaining("vendor's bill JV-101") });
    ok(await api.post(`${V}/procure/orders/${po.id}/pay`).set(org.auth).send({ amount: 1000, mode: 'Bank transfer', reference: 'NEFT-J1-1' }), 201);
    j = await journey();
    expect(j.stages.find((s) => s.key === 'paid').state).toBe('current');
    expect(j.money).toMatchObject({ paid: 100000, balance: total - 100000, state: 'due' });
    ok(await api.post(`${V}/procure/orders/${po.id}/pay`).set(org.auth).send({ amount: (total - 100000) / 100, mode: 'Bank transfer', reference: 'NEFT-J1-2' }), 201);

    // The end: every stage done, nothing owed, no claim open; every step in the order it happened.
    j = await journey();
    expect(j.order.status).toBe('billed');
    expect(j.stages.every((s) => s.state === 'done' && s.at)).toBe(true);
    expect(j.stages.map((s) => s.key)).toEqual(['request', 'quote', 'order', 'accepted', 'dispatched', 'received', 'billed', 'paid']);
    expect(j).toMatchObject({ openClaims: 0, money: { total, billed: total, paid: total, balance: 0, state: 'paid' } });
    const at = j.events.map((e) => Date.parse(e.at));
    expect(at.every((t, i) => !Number.isNaN(t) && (i === 0 || t >= at[i - 1]))).toBe(true);
    expect(j.events.map((e) => e.kind)).toEqual([
      'request', 'request', 'quote', 'quote', 'quote', 'order', 'vendor', 'dispatch', 'receipt', 'claim', 'claim', 'receipt', 'claim', 'bill', 'payment', 'payment',
    ]);
    expect(j.events.find((e) => e.kind === 'vendor').title).toBe('Journey Vendor accepted the order');
    expect(j.events.filter((e) => e.kind === 'claim').at(-1).title).toBe(`${vclaim.number}: settled by replacement`);
    expect(j.events.filter((e) => e.kind === 'payment').map((e) => [e.title, e.detail])).toEqual([
      ['Paid ₹1,000', `Bank transfer · NEFT-J1-1 · on ${bill.number}`], [`Paid ₹${((total - 100000) / 100).toLocaleString('en-IN')}`, `Bank transfer · NEFT-J1-2 · on ${bill.number}`],
    ]);
    // Every link goes to where the step is recorded.
    expect(j.events.filter((e) => e.link).map((e) => e.link)).toEqual([
      `/billing?tab=buying&pr=${pr.id}`, `/billing?tab=buying&rfq=${quote.id}`, `/billing?tab=buying&grn=${grn.id}`, `/billing?tab=buying&claim=${vclaim.id}`, `/billing?tab=buying&grn=${rep.id}`, `/billing/purchases/${bill.id}`,
    ]);
  });

  it('J1: the journey needs purchases.view, is the tenant’s own, and takes a well-formed id', async () => {
    const no = await api.get(`${V}/procure/orders/${po.id}/journey`).set(billingOnly.auth);
    expect(no.status).toBe(403);
    expect(msg(no)).toMatch(/purchases\.view/);
    expect((await api.get(`${V}/procure/orders/${po.id}/journey`).set(purchasesOnly.auth)).status).toBe(200);
    const stranger = await newOrg('Another journey org');
    await setOrgPlan(stranger, 'enterprise');
    expect((await api.get(`${V}/procure/orders/${po.id}/journey`).set(stranger.auth)).status).toBe(404);
    expect((await api.get(`${V}/procure/orders/${new mongoose.Types.ObjectId()}/journey`).set(org.auth)).status).toBe(404);
    expect((await api.get(`${V}/procure/orders/not-an-id/journey`).set(org.auth)).status).toBe(422);
    // A portal login is not staff.
    expect((await api.get(`${V}/procure/orders/${po.id}/journey`).set(a.auth)).status).toBeGreaterThanOrEqual(401);
    expect((await api.get(`${V}/procure/orders/${po.id}/journey`).set(b.auth)).status).toBeGreaterThanOrEqual(401);
  });

  it('J2: warranty replacements and vendors’ replacements in one register, each held to its permission', async () => {
    // The dealer's camera (one the vendor sent) fails; the company's warranty desk replaces it.
    const sale = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: dealer.id, lines: [{ productId: cam.id, qty: 1, rate: 2500, serials: ['J1-S1'] }] }), 201);
    ok(await api.post(`${V}/partners/transfers/${sale.id}/dispatch`).set(org.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${sale.id}/receive`).set(R.auth).send({}));
    wclaim = ok(await api.post(`${V}/portal/trade/claims`).set(R.auth).send({ serial: 'J1-S1', problem: 'No picture at night', customerName: 'Kavya' }), 201);
    ok(await api.post(`${V}/partners/claims/${wclaim.id}/accept`).set(org.auth).send({}));
    ok(await api.post(`${V}/partners/claims/${wclaim.id}/resolve`).set(org.auth).send({ outcome: 'replaced', replacementSerial: 'j2-new1' }));

    const company = expect.stringMatching(/^Journey org/);
    const network = { source: 'Warranty claim', ref: wclaim.number, name: 'Bullet Camera', qty: 1, old: 'J1-S1', fresh: 'J2-NEW1', raisedBy: 'Journey Dealer (DLR-001)', by: company, customer: 'Kavya' };
    const vendorCam = { id: `${rep.id}:${camLine.id}`, source: 'Shortage claim to a vendor', ref: `${vclaim.number} · ${rep.number}`, name: 'Bullet Camera', qty: 2, old: 'J1-S3, J1-S4', fresh: 'J1-S3, J1-S4', raisedBy: company, by: 'Journey Vendor', link: `/billing?tab=buying&claim=${vclaim.id}` };
    const vendorCable = { id: `${rep.id}:${cableLine.id}`, source: 'Shortage claim to a vendor', ref: `${vclaim.number} · ${rep.number}`, name: 'Coax roll', qty: 3, old: 'Goods short', fresh: '3 without serials', by: 'Journey Vendor' };

    // Both permissions: both kinds.
    const all = await run('replacements');
    expect(all.rows).toHaveLength(3);
    expect(all.rows).toEqual(expect.arrayContaining([expect.objectContaining(network), expect.objectContaining(vendorCam), expect.objectContaining(vendorCable)]));
    expect(all.totals.qty).toBe(6);
    // Units on every card: 1 on the warranty claim, 2 cameras and 3 rolls from the vendor.
    expect(all.cards).toEqual([{ label: 'Units replaced', value: 6, type: 'num' }, { label: 'On warranty claims', value: 1, type: 'num' }, { label: 'From vendors', value: 5, type: 'num' }]);

    // warranty.view only: the network's rows; purchases.view only: the vendors'.
    expect(ok(await api.get(`${V}/network-reports`).set(warrantyOnly.auth)).map((r) => r.key)).toContain('replacements');
    const w = await run('replacements', {}, warrantyOnly);
    expect(w.rows).toEqual([expect.objectContaining(network)]);
    expect(w.cards.map((c) => c.label)).toEqual(['Units replaced', 'On warranty claims']);
    expect(w.notes).toMatch(/Vendors’ replacements are shown to those who may see purchases/);
    const p = await run('replacements', {}, purchasesOnly);
    expect(p.rows.map((r) => r.source)).toEqual(['Shortage claim to a vendor', 'Shortage claim to a vendor']);
    expect(p.rows).toEqual(expect.arrayContaining([expect.objectContaining(vendorCam), expect.objectContaining(vendorCable)]));
    expect(p.notes).toMatch(/Warranty claims are shown to those who may see warranty/);
    // Neither: refused, with what is missing.
    const none = await api.get(`${V}/network-reports/replacements`).query(ALL).set((await member(org, 'Reports only', ['reports.view'])).auth);
    expect(none.status).toBe(403);
    expect(msg(none)).toMatch(/one of warranty\.view, purchases\.view/);

    // A partner chosen: the vendors' rows are the company's own purchases, so they drop out.
    const mine = await run('replacements', { partnerId: dealer.id });
    expect(mine.rows).toEqual([expect.objectContaining(network)]);
    expect(mine.notes).toMatch(/shown without a partner chosen/);
    expect((await run('replacements', { partnerId: dealer.id }, purchasesOnly)).rows).toEqual([]);
    // By serial number (old or new) and by product.
    expect((await run('replacements', { serial: 'j1-s3' })).rows).toEqual([expect.objectContaining(vendorCam)]);
    expect((await run('replacements', { serial: 'J2-NEW' })).rows).toEqual([expect.objectContaining(network)]);
    expect((await run('replacements', { productId: cable.id })).rows).toEqual([expect.objectContaining(vendorCable)]);
    expect((await run('replacements', { from: '2020-01-01', to: '2020-12-31' })).rows).toEqual([]);
  });

  it('J2: a dealer’s claim that came through its distributor is asked by the dealer via it, and replaced by the company', async () => {
    const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Journey Distributor', phone: '9840078004', company: 'Journey Distributor' }), 201);
    const dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind: 'distributor' }), 201);
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: dealer.id, creditDays: 15 }), 201);
    const Dj = await portalLogin(org, `network/${dist.id}`, 'Person at Journey Distributor');
    const s1 = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: dist.id, lines: [{ productId: cam.id, qty: 1, rate: 2500, serials: ['J2-D1'] }] }), 201);
    ok(await api.post(`${V}/partners/transfers/${s1.id}/dispatch`).set(org.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${s1.id}/receive`).set(Dj.auth).send({}));
    const s2 = ok(await api.post(`${V}/portal/trade/sales`).set(Dj.auth).send({ buyerId: dealer.id, lines: [{ productId: cam.id, qty: 1, rate: 3000, serials: ['J2-D1'] }] }), 201);
    ok(await api.post(`${V}/portal/trade/sales/${s2.id}/dispatch`).set(Dj.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${s2.id}/receive`).set(R.auth).send({}));
    const cl = ok(await api.post(`${V}/portal/trade/claims`).set(R.auth).send({ serial: 'J2-D1', problem: 'Lens fogged', customerName: 'Arun' }), 201);
    ok(await api.post(`${V}/portal/trade/claims/${cl.id}/forward`).set(Dj.auth).send({}));
    ok(await api.post(`${V}/partners/claims/${cl.id}/accept`).set(org.auth).send({}));
    ok(await api.post(`${V}/partners/claims/${cl.id}/resolve`).set(org.auth).send({ outcome: 'replaced', replacementSerial: 'J2-NEW2' }));
    expect((await run('replacements', { serial: 'J2-D1' })).rows).toEqual([expect.objectContaining({
      source: 'Warranty claim', ref: cl.number, old: 'J2-D1', fresh: 'J2-NEW2',
      raisedBy: expect.stringMatching(/^Journey Dealer \(DLR-001\), via Journey Distributor \(DST-\d+\)$/), by: expect.stringMatching(/^Journey org/),
    })]);
  });

  it('J1: a cancelled order stops every stage it had not reached; an advance paid on it is to recover', async () => {
    const o = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, terms: 'advance', items: [{ productId: cable.id, qty: 5, unitPrice: 200, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${o.id}/accept`).set(a.auth));
    expect(states(await journey(o.id)).slice(1, 3)).toEqual([['accepted', 'done'], ['dispatched', 'current']]);
    ok(await api.post(`${V}/procure/orders/${o.id}/pay`).set(org.auth).send({ amount: 500, mode: 'Bank transfer', reference: 'ADV-J1' }), 201);
    ok(await api.post(`${V}/procure/orders/${o.id}/cancel`).set(org.auth));
    const j = await journey(o.id);
    expect(j.order.status).toBe('cancelled');
    // Accepted by the vendor before it was cancelled: that stays done; dispatch never came.
    expect(states(j)).toEqual([['order', 'done'], ['accepted', 'done'], ['dispatched', 'stopped'], ['received', 'stopped'], ['billed', 'stopped'], ['paid', 'stopped']]);
    expect(j.stages.find((s) => s.key === 'paid').note).toBe('₹500 paid ahead, to recover from the vendor');
    expect(j.money).toMatchObject({ paid: 50000, balance: -50000 });
  });

  it('J1: a shortage closed as not coming: received and billed are done once the rest is in, and the bill is what is owed', async () => {
    const unit = 23600; // ₹200 + 18% GST, in paise
    const o = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, items: [{ productId: cable.id, qty: 10, unitPrice: 200, gstRate: 18 }] }), 201);
    const line = o.items[0];
    ok(await api.post(`${V}/portal/vendor/orders/${o.id}/accept`).set(a.auth));
    const sh = ok(await api.post(`${V}/portal/vendor/orders/${o.id}/dispatch`).set(a.auth).send({ carrier: 'Courier', lines: [{ lineId: line.id, qty: 10 }] })).shipments[0];
    const g = ok(await api.post(`${V}/procure/orders/${o.id}/receive`).set(org.auth).send({ shipmentId: sh.id, items: [{ lineId: line.id, qty: 9 }] })).receipts[0];
    // Billing is under way as soon as anything received is not billed.
    expect(states(await journey(o.id)).slice(3)).toEqual([['received', 'current'], ['billed', 'current'], ['paid', 'waiting']]);
    const c = ok(await api.post(`${V}/procure/claims`).set(org.auth).send({ receiptId: g.id, kind: 'shortage', lines: [{ lineId: line.id, qty: 1 }] }), 201);
    ok(await api.post(`${V}/procure/claims/${c.id}/short`).set(org.auth).send({ note: 'The vendor has no more' }));
    let j = await journey(o.id);
    expect(j.stages.find((s) => s.key === 'received')).toMatchObject({ state: 'done', note: '9 of 10, 1 not coming' });
    expect(j.stages.find((s) => s.key === 'billed').state).toBe('current');
    const b = ok(await api.post(`${V}/procure/orders/${o.id}/bill`).set(org.auth).send({ billNo: 'JV-SHORT' }), 201).bill;
    expect(b.grandTotal).toBe(9 * unit);
    j = await journey(o.id);
    expect(j.stages.find((s) => s.key === 'billed').state).toBe('done');
    // Owed: the bill, not the order (the tenth roll is not coming).
    expect(j.money).toMatchObject({ total: 10 * unit, billed: 9 * unit, paid: 0, balance: 9 * unit });
    ok(await api.post(`${V}/procure/orders/${o.id}/pay`).set(org.auth).send({ amount: (9 * unit) / 100, mode: 'Bank transfer', reference: 'NEFT-SHORT' }), 201);
    j = await journey(o.id);
    expect(j.money).toMatchObject({ paid: 9 * unit, balance: 0, state: 'paid' });
    expect(states(j).every(([, s]) => s === 'done')).toBe(true);
    // The order sheet and list say the same (nothing else is to come, and what came is billed: the order
    // is billed, phase K): nothing more to pay.
    const sheet = ok(await api.get(`${V}/procure/orders/${o.id}`).set(org.auth));
    expect(sheet.status).toBe('billed');
    expect(sheet.money).toMatchObject({ billed: 9 * unit, balance: 0, state: 'paid' });
    expect(ok(await api.get(`${V}/procure/orders`).set(org.auth)).find((x) => x.id === o.id).money).toMatchObject({ balance: 0, state: 'paid' });
    const more = await api.post(`${V}/procure/orders/${o.id}/pay`).set(org.auth).send({ amount: unit / 100, mode: 'Bank transfer', reference: 'NEFT-SHORT-2' });
    expect(more.status).toBe(400);
    expect(msg(more)).toMatch(/Nothing is owed/);
  });

  it('J1: an advance paid in full, then a shortage closed as not coming: the rest is to recover, on the journey and the sheet', async () => {
    const unit = 23600;
    const o = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, terms: 'advance', items: [{ productId: cable.id, qty: 10, unitPrice: 200, gstRate: 18 }] }), 201);
    const line = o.items[0];
    ok(await api.post(`${V}/procure/orders/${o.id}/pay`).set(org.auth).send({ amount: (10 * unit) / 100, mode: 'Bank transfer', reference: 'ADV-FULL' }), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${o.id}/accept`).set(a.auth));
    const sh = ok(await api.post(`${V}/portal/vendor/orders/${o.id}/dispatch`).set(a.auth).send({ carrier: 'Courier', lines: [{ lineId: line.id, qty: 10 }] })).shipments[0];
    const g = ok(await api.post(`${V}/procure/orders/${o.id}/receive`).set(org.auth).send({ shipmentId: sh.id, items: [{ lineId: line.id, qty: 9 }] })).receipts[0];
    const c = ok(await api.post(`${V}/procure/claims`).set(org.auth).send({ receiptId: g.id, kind: 'shortage', lines: [{ lineId: line.id, qty: 1 }] }), 201);
    ok(await api.post(`${V}/procure/claims/${c.id}/short`).set(org.auth).send({ note: 'Out of stock at the vendor' }));
    ok(await api.post(`${V}/procure/orders/${o.id}/bill`).set(org.auth).send({ billNo: 'JV-ADV-SHORT' }), 201);
    const j = await journey(o.id);
    expect(j.toRecover).toBe(unit);
    expect(j.money).toMatchObject({ billed: 9 * unit, paid: 10 * unit, advance: unit, balance: -unit, state: 'paid' });
    expect(j.stages.find((s) => s.key === 'paid')).toMatchObject({ state: 'done', note: '₹236 paid ahead, to recover from the vendor' });
    // The sheet owes nothing either, and takes no more money.
    expect(ok(await api.get(`${V}/procure/orders/${o.id}`).set(org.auth)).money).toMatchObject({ balance: -unit, state: 'paid' });
    expect((await api.post(`${V}/procure/orders/${o.id}/pay`).set(org.auth).send({ amount: 1, mode: 'Bank transfer', reference: 'ADV-MORE' })).status).toBe(400);
  });

  it('J1: goods that came after a shortage was closed as not coming are not counted twice', async () => {
    const o = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, items: [{ productId: cable.id, qty: 10, unitPrice: 200, gstRate: 18 }] }), 201);
    const line = o.items[0];
    ok(await api.post(`${V}/portal/vendor/orders/${o.id}/accept`).set(a.auth));
    const sh = ok(await api.post(`${V}/portal/vendor/orders/${o.id}/dispatch`).set(a.auth).send({ carrier: 'Courier', lines: [{ lineId: line.id, qty: 10 }] })).shipments[0];
    const g = ok(await api.post(`${V}/procure/orders/${o.id}/receive`).set(org.auth).send({ shipmentId: sh.id, items: [{ lineId: line.id, qty: 8 }] })).receipts[0];
    const c = ok(await api.post(`${V}/procure/claims`).set(org.auth).send({ receiptId: g.id, kind: 'shortage', lines: [{ lineId: line.id, qty: 2 }] }), 201);
    ok(await api.post(`${V}/procure/claims/${c.id}/short`).set(org.auth).send({ note: 'Not coming' }));
    expect((await journey(o.id)).stages.find((s) => s.key === 'received')).toMatchObject({ state: 'done', note: '8 of 10, 2 not coming' });
    // One of the two turns up after all, on an ordinary receipt: 9 came, so only 1 is not coming.
    ok(await api.post(`${V}/procure/orders/${o.id}/receive`).set(org.auth).send({ items: [{ lineId: line.id, qty: 1 }] }));
    expect((await journey(o.id)).stages.find((s) => s.key === 'received')).toMatchObject({ state: 'done', note: '9 of 10, 1 not coming' });
  });

  it('J1: fractional quantities are compared as they are kept, so parts received and billed add up', async () => {
    const wire = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Copper wire', price: 900, purchasePrice: 600, gstRate: 18, trackStock: true, openingStock: 0 }), 201);
    // 0.8 kg in two parts, billed after each: 0.1 + 0.7 is not 0.8 in floating point.
    const o = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, items: [{ productId: wire.id, qty: 0.8, unitPrice: 600, gstRate: 18 }] }), 201);
    const line = o.items[0];
    ok(await api.post(`${V}/procure/orders/${o.id}/receive`).set(org.auth).send({ items: [{ lineId: line.id, qty: 0.1 }] }));
    ok(await api.post(`${V}/procure/orders/${o.id}/bill`).set(org.auth).send({ billNo: 'JV-W1' }), 201);
    ok(await api.post(`${V}/procure/orders/${o.id}/receive`).set(org.auth).send({ items: [{ lineId: line.id, qty: 0.7 }] }));
    ok(await api.post(`${V}/procure/orders/${o.id}/bill`).set(org.auth).send({ billNo: 'JV-W2' }), 201);
    let j = await journey(o.id);
    expect(j.order.status).toBe('billed');
    expect(states(j).slice(-3)).toEqual([['received', 'done'], ['billed', 'done'], ['paid', 'waiting']]);

    // 1 sent, 0.3 came, 0.7 closed as not coming: 1 - 0.7 is not 0.3 in floating point either.
    const o2 = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, items: [{ productId: wire.id, qty: 1, unitPrice: 600, gstRate: 18 }] }), 201);
    const l2 = o2.items[0];
    ok(await api.post(`${V}/portal/vendor/orders/${o2.id}/accept`).set(a.auth));
    const sh = ok(await api.post(`${V}/portal/vendor/orders/${o2.id}/dispatch`).set(a.auth).send({ carrier: 'Courier', lines: [{ lineId: l2.id, qty: 1 }] })).shipments[0];
    const g = ok(await api.post(`${V}/procure/orders/${o2.id}/receive`).set(org.auth).send({ shipmentId: sh.id, items: [{ lineId: l2.id, qty: 0.3 }] })).receipts[0];
    const c = ok(await api.post(`${V}/procure/claims`).set(org.auth).send({ receiptId: g.id, kind: 'shortage', lines: [{ lineId: l2.id, qty: 0.7 }] }), 201);
    ok(await api.post(`${V}/procure/claims/${c.id}/short`).set(org.auth).send({ note: 'The rest is not coming' }));
    j = await journey(o2.id);
    expect(j.stages.find((s) => s.key === 'received')).toMatchObject({ state: 'done', note: '0.3 of 1, 0.7 not coming' });
    const b2 = ok(await api.post(`${V}/procure/orders/${o2.id}/bill`).set(org.auth).send({ billNo: 'JV-W3' }), 201).bill;
    j = await journey(o2.id);
    expect(j.stages.find((s) => s.key === 'billed').state).toBe('done');
    expect(j.money).toMatchObject({ billed: b2.grandTotal, balance: b2.grandTotal });
  });

  it('J1: "Also asked" names other vendors only, and never a quote that became another order', async () => {
    const r3 = ok(await api.post(`${V}/procure/requests`).set(org.auth).send({ items: [{ productId: cable.id, qty: 2 }], reason: 'Three rounds' }), 201);
    ok(await api.post(`${V}/procure/requests/${r3.id}/decide`).set(org.auth).send({ approve: true }));
    const answer = async (who, q) => {
      const [l] = ok(await api.get(`${V}/portal/vendor/quotes/${q.id}`).set(who.auth)).items;
      ok(await api.post(`${V}/portal/vendor/quotes/${q.id}/answer`).set(who.auth).send({ terms: 'credit', creditDays: 30, validUntil: day(7), deliveryDays: 3, items: [{ lineId: l.id, available: 2, unitPrice: 200, gstRate: 18 }] }));
    };
    // Round 1: the vendor cannot quote. Round 2: asked again, it quotes and gets the order.
    const [x1] = ok(await api.post(`${V}/procure/quotes`).set(org.auth).send({ vendorIds: [vendor.id], requestId: r3.id }), 201);
    ok(await api.post(`${V}/portal/vendor/quotes/${x1.id}/decline`).set(a.auth).send({ reason: 'No stock this week' }));
    const [x2] = ok(await api.post(`${V}/procure/quotes`).set(org.auth).send({ vendorIds: [vendor.id], requestId: r3.id }), 201);
    await answer(a, x2);
    const po1 = ok(await api.post(`${V}/procure/quotes/${x2.id}/accept`).set(org.auth).send({})).orderId;
    const quoteStep = async (id) => (await journey(id)).events.find((e) => e.kind === 'quote');
    // Its own vendor's earlier answer is not another vendor asked.
    expect((await quoteStep(po1)).detail).toBe('');
    // Cancelled; round 3 asks the second vendor, whose quote becomes the next order.
    ok(await api.post(`${V}/procure/orders/${po1}/cancel`).set(org.auth));
    const [y] = ok(await api.post(`${V}/procure/quotes`).set(org.auth).send({ vendorIds: [other.id], requestId: r3.id }), 201);
    await answer(b, y);
    const po2 = ok(await api.post(`${V}/procure/quotes/${y.id}/accept`).set(org.auth).send({})).orderId;
    expect((await quoteStep(po2)).detail).toBe('Also asked: Journey Vendor (declined by the vendor)');
    expect((await quoteStep(po1)).detail).toBe('');
  });

  it('J1: the other vendors asked for the same request in another round show under "Also asked"', async () => {
    const r2 = ok(await api.post(`${V}/procure/requests`).set(org.auth).send({ items: [{ productId: cable.id, qty: 4 }], reason: 'Two rounds' }), 201);
    ok(await api.post(`${V}/procure/requests/${r2.id}/decide`).set(org.auth).send({ approve: true }));
    const [q1] = ok(await api.post(`${V}/procure/quotes`).set(org.auth).send({ vendorIds: [vendor.id], requestId: r2.id }), 201);
    ok(await api.post(`${V}/procure/quotes`).set(org.auth).send({ vendorIds: [other.id], requestId: r2.id }), 201);
    const [l] = ok(await api.get(`${V}/portal/vendor/quotes/${q1.id}`).set(a.auth)).items;
    ok(await api.post(`${V}/portal/vendor/quotes/${q1.id}/answer`).set(a.auth).send({ terms: 'credit', creditDays: 30, validUntil: day(7), deliveryDays: 3, items: [{ lineId: l.id, available: 4, unitPrice: 200, gstRate: 18 }] }));
    const acc = ok(await api.post(`${V}/procure/quotes/${q1.id}/accept`).set(org.auth).send({}));
    const j = await journey(acc.orderId);
    expect(j.events.find((e) => e.kind === 'quote')).toMatchObject({ title: `Quotation asked: ${q1.number}`, detail: 'Also asked: Second Vendor (not chosen)' });
  });

  it('J1: goods closed as not coming are not on order, and once the rest is billed the order commits no more credit', async () => {
    const unit = 23600; // ₹200 + 18% GST, in paise
    const spool = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Fibre spool', price: 400, purchasePrice: 200, gstRate: 18, trackStock: true, openingStock: 0, lowStockAt: 20 }), 201);
    const committed = async () => ok(await api.get(`${V}/procure/vendors/${vendor.id}/credit`).set(org.auth)).committed;
    const account = async () => ok(await api.get(`${V}/finance/credit-accounts`).query({ kind: 'vendor', q: 'Journey Vendor' }).set(org.auth)).items.find((x) => x.vendorId === vendor.id).committed;
    const reorder = async () => ok(await api.get(`${V}/procure/reorder`).set(org.auth)).find((x) => x.productId === spool.id);
    const c0 = await committed();
    const f0 = await account();
    const o = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, terms: 'credit', items: [{ productId: spool.id, qty: 10, unitPrice: 200, gstRate: 18 }] }), 201);
    const line = o.items[0];
    ok(await api.post(`${V}/portal/vendor/orders/${o.id}/accept`).set(a.auth));
    const sh = ok(await api.post(`${V}/portal/vendor/orders/${o.id}/dispatch`).set(a.auth).send({ carrier: 'Courier', lines: [{ lineId: line.id, qty: 10 }] })).shipments[0];
    const g = ok(await api.post(`${V}/procure/orders/${o.id}/receive`).set(org.auth).send({ shipmentId: sh.id, items: [{ lineId: line.id, qty: 8 }] })).receipts[0];
    expect(await reorder()).toMatchObject({ stock: 8, onOrder: 2, onOrderIn: [o.number], suggest: 30 });
    expect(await committed()).toBe(c0 + 10 * unit);
    const c = ok(await api.post(`${V}/procure/claims`).set(org.auth).send({ receiptId: g.id, kind: 'shortage', lines: [{ lineId: line.id, qty: 2 }] }), 201);
    ok(await api.post(`${V}/procure/claims/${c.id}/short`).set(org.auth).send({ note: 'Discontinued' }));
    // Not on its way: nothing on order, the whole quantity suggested.
    expect(await reorder()).toMatchObject({ stock: 8, onOrder: 0, onOrderIn: [], suggest: 32 });
    // Billed: the bill is what the order owes (outstanding), not also credit committed for the two never coming.
    ok(await api.post(`${V}/procure/orders/${o.id}/bill`).set(org.auth).send({ billNo: 'JV-CREDIT' }), 201);
    expect(await committed()).toBe(c0);
    expect(await account()).toBe(f0);
  });
});

// ------------------------------------------------------------------------------------------------
// J1 across branches
// ------------------------------------------------------------------------------------------------
describe('J1 an order’s records across branches', () => {
  let org, tenantId, vendor, item, A, B;
  const total = 118000; // two at ₹500 + 18% GST, in paise
  const at = (branch) => ({ ...org.auth, 'X-Branch': branch });

  beforeAll(async () => {
    org = await newOrg('Branch journey org');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    A = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'Adyar', code: 'ADY' }), 201).id;
    B = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'Besant Nagar', code: 'BSN' }), 201).id;
    vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Branch Vendor', phone: '9840078101' }), 201);
    item = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Switch', price: 900, purchasePrice: 500, gstRate: 18, trackStock: true, openingStock: 0 }), 201);
  });

  const orderOf = async (headers) => {
    const o = ok(await api.post(`${V}/procure/orders`).set(headers).send({ vendorId: vendor.id, items: [{ productId: item.id, qty: 2, unitPrice: 500, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/procure/orders/${o.id}/receive`).set(headers).send({ items: [{ lineId: o.items[0].id, qty: 2 }] }));
    return o;
  };

  it('the Super Admin viewing another branch sees the bill of a billed order, and paying it pays the bill (never an advance), nor bills it twice', async () => {
    const o = await orderOf(at(A));
    const bill = ok(await api.post(`${V}/procure/orders/${o.id}/bill`).set(at(A)).send({ billNo: 'BR-1' }), 201).bill;
    const sheet = ok(await api.get(`${V}/procure/orders/${o.id}`).set(at(B)));
    expect(sheet.bills.map((x) => x.id)).toEqual([bill.id]);
    expect(sheet.money).toMatchObject({ billed: total, balance: total });
    ok(await api.post(`${V}/procure/orders/${o.id}/pay`).set(at(B)).send({ amount: total / 100, mode: 'Bank transfer', reference: 'NEFT-BR-1' }), 201);
    expect(await Purchase.findOne({ tenantId, _id: bill.id }).setOptions({ allBranches: true }).lean()).toMatchObject({ amountPaid: total, status: 'Paid' });
    const rows = await VendorPayment.find({ tenantId, orderId: o.id }).setOptions({ allBranches: true }).lean();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((x) => String(x.purchaseId) === bill.id)).toBe(true);
    // Nothing left to bill, whichever branch is viewed.
    const again = await api.post(`${V}/procure/orders/${o.id}/bill`).set(at(B)).send({ billNo: 'BR-2' });
    expect(again.status).toBe(409);
    expect(msg(again)).toMatch(/Nothing has arrived that is not billed yet/);
  });

  it('someone held to a branch reads only its own and the shared records of an order with no branch', async () => {
    const role = ok(await api.post(`${V}/roles`).set(org.auth).send({ name: 'Adyar purchases', scope: 'branch', permissions: ['purchases.view'] }), 201);
    seq += 1;
    const email = `adyar${seq}-${Date.now()}@example.com`;
    ok(await api.post(`${V}/users`).set(org.auth).send({ name: 'Adyar buyer', email, roleId: role.id, branchId: A, password: 'Passw0rd!' }), 201);
    const L = bearer(ok(await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!' })).accessToken);
    // Ordered with "All branches" viewed (no branch); received, billed and paid while viewing branch B.
    const o = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, items: [{ productId: item.id, qty: 2, unitPrice: 500, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/procure/orders/${o.id}/receive`).set(at(B)).send({ items: [{ lineId: o.items[0].id, qty: 2 }] }));
    ok(await api.post(`${V}/procure/orders/${o.id}/bill`).set(at(B)).send({ billNo: 'BR-3' }), 201);
    ok(await api.post(`${V}/procure/orders/${o.id}/pay`).set(at(B)).send({ amount: total / 100, mode: 'Bank transfer', reference: 'NEFT-BR-3' }), 201);
    const kinds = (j) => j.events.map((e) => e.kind);
    const all = ok(await api.get(`${V}/procure/orders/${o.id}/journey`).set(org.auth));
    expect(kinds(all)).toEqual(expect.arrayContaining(['receipt', 'bill', 'payment']));
    // Branch A's buyer sees the order (it has no branch), but none of branch B's receipt or payment; its
    // bill only as billed in another branch, with no number, amount or link of its own (phase K). The
    // order's own money is its whole, the same for every reader, so its totals count that bill (phase K).
    const mine = ok(await api.get(`${V}/procure/orders/${o.id}/journey`).set(L));
    expect(kinds(mine).filter((k) => ['receipt', 'payment'].includes(k))).toEqual([]);
    expect(mine.events.filter((e) => e.kind === 'bill')).toEqual([expect.objectContaining({ title: 'Billed in another branch', detail: '', link: null })]);
    expect(mine.money).toMatchObject({ billed: total, paid: total, balance: 0, state: 'paid' });
    expect(mine.stages.find((s) => s.key === 'paid').state).toBe('done');
  });

  it('someone held to a branch never bills or pays again what another branch billed on an order with no branch', async () => {
    const role = ok(await api.post(`${V}/roles`).set(org.auth).send({ name: 'Adyar buying', scope: 'branch', permissions: ['purchases.view', 'purchases.create', 'purchases.edit'] }), 201);
    seq += 1;
    const email = `adyarbuy${seq}-${Date.now()}@example.com`;
    ok(await api.post(`${V}/users`).set(org.auth).send({ name: 'Adyar purchaser', email, roleId: role.id, branchId: A, password: 'Passw0rd!' }), 201);
    const L = bearer(ok(await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!' })).accessToken);
    // Ordered with "All branches" viewed (no branch); received and billed while viewing branch B, not paid.
    const o = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, items: [{ productId: item.id, qty: 2, unitPrice: 500, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/procure/orders/${o.id}/receive`).set(at(B)).send({ items: [{ lineId: o.items[0].id, qty: 2 }] }));
    const bill = ok(await api.post(`${V}/procure/orders/${o.id}/bill`).set(at(B)).send({ billNo: 'BR-5' }), 201).bill;
    // Branch A's buyer: nothing is left to bill (branch B's bill counts), whatever bill number is given.
    const twice = await api.post(`${V}/procure/orders/${o.id}/bill`).set(L).send({ billNo: 'BR-5A' });
    expect(twice.status).toBe(409);
    expect(msg(twice)).toMatch(/Nothing has arrived that is not billed yet/);
    // Paying it would pay branch B's bill: refused, so it is neither paid twice nor held as an advance.
    const pay = await api.post(`${V}/procure/orders/${o.id}/pay`).set(L).send({ amount: total / 100, mode: 'Bank transfer', reference: 'NEFT-BR-5' });
    expect(pay.status).toBe(403);
    expect(await Purchase.countDocuments({ tenantId, orderId: o.id }).setOptions({ allBranches: true })).toBe(1);
    expect(await VendorPayment.countDocuments({ tenantId, orderId: o.id }).setOptions({ allBranches: true })).toBe(0);
    expect((await Purchase.findOne({ tenantId, _id: bill.id }).setOptions({ allBranches: true }).lean()).amountPaid).toBe(0);
  });

  it('a vendor’s bill number is recorded once, whichever branch the Super Admin is viewing', async () => {
    const o1 = await orderOf(at(A));
    const first = ok(await api.post(`${V}/procure/orders/${o1.id}/bill`).set(at(A)).send({ billNo: 'BR-DUP' }), 201).bill;
    const o2 = await orderOf(at(B));
    const again = await api.post(`${V}/procure/orders/${o2.id}/bill`).set(at(B)).send({ billNo: 'BR-DUP' });
    expect(again.status).toBe(409);
    expect(msg(again)).toBe(`Bill number BR-DUP is already on ${first.number}`);
    expect(await Purchase.countDocuments({ tenantId, orderId: o2.id }).setOptions({ allBranches: true })).toBe(0);
  });
});

// ------------------------------------------------------------------------------------------------
// J3
// ------------------------------------------------------------------------------------------------
describe('J3 a shortage at receipt changes stock', () => {
  let org, tenantId, cam, cable, dist, dealer, D, R, clerk, viewer, supervisor, s1, note1;
  const CAM = 299900;
  const CABLE = 33300;
  const newProduct = async (body) => ok(await api.post(`${V}/products`).set(org.auth).send({ gstRate: 18, trackStock: true, openingStock: 50, ...body }), 201);
  const sellToDist = async (lines) => {
    const s = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: dist.id, lines }), 201);
    ok(await api.post(`${V}/partners/transfers/${s.id}/dispatch`).set(org.auth).send({}));
    return s;
  };
  const decide = (n, body) => api.post(`${V}/partners/returns/${n._id || n.id}/decide`).set(org.auth).send(body);
  const stockOf = async (pid, productId) => (await StockBalance.findOne({ tenantId, partnerId: pid, productId }).lean()) || { onHand: 0, incoming: 0, reserved: 0 };
  const unit = (serial) => SerialUnit.findOne({ tenantId, serial }).lean();
  const kinds = async (serial) => (await SerialEvent.find({ tenantId, serial }).sort({ at: 1, _id: 1 }).lean()).map((e) => e.kind);
  const told = (userId, filter) => Notification.countDocuments({ tenantId, userId, ...filter });
  const receive = (id, who, body) => api.post(`${V}/portal/trade/transfers/${id}/receive`).set(who.auth).send(body);
  const shortageOf = (transferId) => ReturnNote.findOne({ tenantId, kind: 'shortage', transferId }).lean();
  const missingRow = async (n) => (await ok(await api.get(`${V}/network-reports/missing`).query(ALL).set(org.auth))).rows.filter((r) => r.id.startsWith(`${n._id}:`));
  const companyStock = async (p) => (await Product.findOne({ tenantId, _id: p.id }).select('stock').lean()).stock;

  beforeAll(async () => {
    org = await newOrg('Shortage org');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    const product = async (body) => ok(await api.post(`${V}/products`).set(org.auth).send({ gstRate: 18, trackStock: true, openingStock: 50, ...body }), 201);
    cam = await product({ name: 'Dome Camera', sku: 'J3-CAM', price: 2999 });
    cable = await product({ name: 'Cable roll', sku: 'J3-CBL', price: 333 });
    const customer = async (name, phone) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
    dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: (await customer('Short Distributor', '9840079001')).id, kind: 'distributor' }), 201);
    dealer = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: (await customer('Short Dealer', '9840079002')).id, kind: 'dealer' }), 201);
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: dealer.id, creditDays: 15 }), 201);
    D = await portalLogin(org, `network/${dist.id}`, 'Person at Short Distributor');
    R = await portalLogin(org, `network/${dealer.id}`, 'Person at Short Dealer');
    clerk = await member(org, 'Billing clerk', ['billing.view', 'billing.edit']);
    viewer = await member(org, 'Billing viewer', ['billing.view']);
    supervisor = await member(org, 'Stores supervisor', ['inventory.view', 'inventory.adjust', 'inventory.approve', 'products.view']);
    // A 5% coupon on the company's sales: the shortage is valued after it, as the sale was.
    ok(await api.put(`${V}/rewards/settings`).set(org.auth).send({ enabled: true }));
    ok(await api.post(`${V}/rewards/coupons`).set(org.auth).send({ code: 'SHORT5', name: 'Five off', kind: 'percent', percent: 5, from: '2026-01-01', to: '2099-12-31' }), 201);
  });

  it('a distributor reports a serial and a quantity short: only what arrived is in its stock, a shortage note goes to the company', async () => {
    s1 = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({
      buyerId: dist.id, couponCode: 'SHORT5',
      lines: [{ productId: cam.id, qty: 3, rate: 2999, serials: ['J3-C1', 'J3-C2', 'J3-C3'] }, { productId: cable.id, qty: 10, rate: 333 }],
    }), 201);
    expect(s1.coupon).toMatchObject({ code: 'SHORT5', discount: Math.round(3 * CAM * 0.05) + Math.round(10 * CABLE * 0.05) });
    ok(await api.post(`${V}/partners/transfers/${s1.id}/dispatch`).set(org.auth).send({}));

    // Refused: nothing arrived; a serial both scanned and reported missing; a serial not on the sale; more than was sent.
    let r = await receive(s1.id, D, { short: [{ productId: cam.id, qty: 3, serials: ['J3-C1', 'J3-C2', 'J3-C3'] }, { productId: cable.id, qty: 10 }] });
    expect(r.status).toBe(400);
    expect(msg(r)).toMatch(/Nothing arrived/);
    r = await receive(s1.id, D, { serials: ['J3-C1', 'J3-C2', 'J3-C3'], short: [{ productId: cam.id, qty: 1, serials: ['J3-C3'] }] });
    expect(r.status).toBe(400);
    expect(msg(r)).toMatch(/Scanned and reported missing: J3-C3/);
    r = await receive(s1.id, D, { short: [{ productId: cam.id, qty: 1, serials: ['J3-C9'] }] });
    expect(r.status).toBe(400);
    expect(msg(r)).toMatch(/J3-C9 was not on/);
    expect((await receive(s1.id, D, { short: [{ productId: cable.id, qty: 11 }] })).status).toBe(400);
    // Nothing happened: still on its way, no note.
    expect((await TradeTransfer.findOne({ tenantId, _id: s1.id }).lean()).state).toBe('dispatched');
    expect(await ReturnNote.countDocuments({ tenantId })).toBe(0);
    expect(await stockOf(dist.id, cam.id)).toMatchObject({ onHand: 0, incoming: 3 });

    // Received with one camera (its serial) and four rolls (no serials) missing.
    const got = ok(await receive(s1.id, D, { serials: ['J3-C1', 'J3-C2'], short: [{ productId: cam.id, qty: 1, serials: ['j3-c3'] }, { productId: cable.id, qty: 4 }], shortReason: 'Box 2 did not come' }));
    expect(got.state).toBe('received');
    expect(await stockOf(dist.id, cam.id)).toMatchObject({ onHand: 2, incoming: 0 });
    expect(await stockOf(dist.id, cable.id)).toMatchObject({ onHand: 6, incoming: 0 });
    const c3 = await unit('J3-C3');
    expect(c3).toMatchObject({ status: 'missing', ownerId: null });
    expect(String(c3.toId)).toBe(dist.id);
    expect(await kinds('J3-C3')).toEqual(['sent', 'missing']);
    expect(await unit('J3-C1')).toMatchObject({ status: 'in_stock' });
    expect(String((await unit('J3-C1')).ownerId)).toBe(dist.id);

    // The note, at the sale's price after its coupon, with GST, in paise.
    const camShort = priced(CAM, 1, 5, 18);
    const cableShort = priced(CABLE, 4, 5, 18);
    note1 = await shortageOf(s1.id);
    expect(note1).toMatchObject({
      kind: 'shortage', state: 'requested', amount: camShort + cableShort, reason: 'Box 2 did not come', sellerId: null,
      lines: [
        { name: 'Dome Camera', qty: 1, rate: CAM, discountPct: 5, gstRate: 18, total: camShort, serials: ['J3-C3'] },
        { name: 'Cable roll', qty: 4, rate: CABLE, discountPct: 5, gstRate: 18, total: cableShort },
      ],
    });
    expect(note1.amount).toBe(485505);
    expect(note1.number).toMatch(/^SH\//);
    expect(String(note1.buyerId)).toBe(dist.id);

    // Staff who edit billing are told; those who only view it are not.
    const notice = { type: 'partner.shortage', title: `Shortage ${note1.number} on ${s1.number} from Short Distributor`, link: '/billing?tab=partners&view=returns' };
    expect(await told(clerk.id, notice)).toBe(1);
    expect(await told(org.user.id, notice)).toBe(1);
    expect(await told(viewer.id, { type: 'partner.shortage' })).toBe(0);
    expect(await AuditLog.countDocuments({ tenantId, action: 'partner.shortage', entityId: note1._id })).toBe(1);

    // On the company's list of shortages (not of returns), and on the sale.
    const list = ok(await api.get(`${V}/partners/returns`).query({ kind: 'shortage' }).set(org.auth));
    expect(list.items).toEqual([expect.objectContaining({ id: String(note1._id), kind: 'shortage', state: 'requested', amount: 485505, transfer: { id: s1.id, number: s1.number } })]);
    expect(ok(await api.get(`${V}/partners/returns`).query({ kind: 'return' }).set(org.auth)).total).toBe(0);
    expect(ok(await api.get(`${V}/partners/transfers/${s1.id}`).set(org.auth)).returns).toEqual([expect.objectContaining({ number: note1.number, kind: 'shortage', state: 'requested' })]);

    // The missing report lists it, waiting for the seller.
    expect(await missingRow(note1)).toEqual([
      expect.objectContaining({ ref: `${note1.number} · ${s1.number}`, source: expect.stringMatching(/^Delivery Shortage org.* → Short Distributor \(DST-001\)$/), name: 'Dome Camera', short: 1, pending: 1, writtenOff: 0, resolved: 0, state: 'Waiting for the seller' }),
      expect.objectContaining({ name: 'Cable roll', short: 4, pending: 4, state: 'Waiting for the seller' }),
    ]);
  });

  it('the company credits it: a credit note against the invoice for the note’s amount, the unit written off, no stock moved', async () => {
    // Only the seller decides: not the distributor, not someone who cannot make a credit note.
    expect((await api.post(`${V}/portal/trade/returns/${note1._id}/decide`).set(D.auth).send({ accept: true })).status).toBe(404);
    expect((await api.post(`${V}/partners/returns/${note1._id}/decide`).set(viewer.auth).send({ accept: true })).status).toBe(403);
    const before = { cam: await companyStock(cam), cable: await companyStock(cable), dist: await stockOf(dist.id, cam.id) };

    const done = ok(await api.post(`${V}/partners/returns/${note1._id}/decide`).set(org.auth).send({ accept: true }));
    expect(done).toMatchObject({ kind: 'shortage', state: 'accepted', hasCreditNote: true, amount: 485505 });
    const cn = await BillingDoc.findOne({ tenantId, type: 'credit_note', againstDocId: s1.invoice.id }).lean();
    expect(cn).toMatchObject({ status: expect.any(String), totals: { grandTotal: 485505 } });
    expect(String((await ReturnNote.findOne({ tenantId, _id: note1._id }).lean()).creditNoteId)).toBe(String(cn._id));
    // The returns list names the credit note, not only that there is one.
    expect(done.creditNoteNumber).toBe(cn.number);
    // None of it arrived, none of it comes back: the company's stock and the distributor's stand.
    expect(await companyStock(cam)).toBe(before.cam);
    expect(await companyStock(cable)).toBe(before.cable);
    expect(await stockOf(dist.id, cam.id)).toMatchObject({ onHand: before.dist.onHand });
    // The unit is written off: no longer on its way to anyone.
    const c3 = await unit('J3-C3');
    expect(c3).toMatchObject({ status: 'missing', ownerId: null, toId: null });
    expect(await kinds('J3-C3')).toEqual(['sent', 'missing', 'written_off']);
    // The distributor is told; deciding again is refused.
    expect(await told(D.id, { type: 'portal.shortage', title: `Shortage ${note1.number} credited` })).toBe(1);
    expect((await api.post(`${V}/partners/returns/${note1._id}/decide`).set(org.auth).send({ accept: true })).status).toBe(409);

    // The distributor's statement with the company: the credit, said to be for the shortage.
    const st = ok(await api.get(`${V}/portal/trade/statement`).set(D.auth));
    const row = st.rows.find((x) => x.kind === 'credit_note');
    expect(row).toMatchObject({ ref: cn.number, credit: 485505, note: `Shortage ${note1.number}: did not arrive on ${s1.number}` });
    expect(st.closing).toBe(s1.total - 485505);
    // An ordinary return's credit note says so too; the credited shortage still counts as gone (6 of 10 rolls left to return).
    expect(msg(await api.post(`${V}/portal/trade/returns`).set(D.auth).send({ transferId: s1.id, reason: 'Wrong length', lines: [{ productId: cable.id, qty: 7 }] }))).toMatch(/at most 6 can be returned/);
    const ret = ok(await api.post(`${V}/portal/trade/returns`).set(D.auth).send({ transferId: s1.id, reason: 'Wrong length', lines: [{ productId: cable.id, qty: 1 }] }), 201);
    ok(await api.post(`${V}/partners/returns/${ret.id}/decide`).set(org.auth).send({ accept: true }));
    const cn2 = await BillingDoc.findOne({ tenantId, _id: (await ReturnNote.findOne({ tenantId, _id: ret.id }).lean()).creditNoteId }).lean();
    const after = ok(await api.get(`${V}/portal/trade/statement`).set(D.auth));
    expect(after.rows.filter((x) => x.kind === 'credit_note').map((x) => [x.ref, x.note, x.credit])).toEqual([
      [cn.number, `Shortage ${note1.number}: did not arrive on ${s1.number}`, 485505], [cn2.number, `Return ${ret.number} against ${s1.number}`, cn2.totals.grandTotal],
    ]);

    // The company’s bills say what each credit note is for; an invoice is for nothing of the kind.
    const bills = ok(await api.get(`${V}/portal/trade/bills`).set(D.auth)).items;
    expect(bills.filter((x) => x.type === 'credit_note').map((x) => [x.number, x.creditFor]).sort()).toEqual([[cn.number, { kind: 'shortage', number: note1.number }], [cn2.number, { kind: 'return', number: ret.number }]].sort());
    expect(bills.filter((x) => x.type === 'invoice').every((x) => x.creditFor === null)).toBe(true);

    // The missing report: written off.
    expect((await missingRow(note1)).map((x) => [x.name, x.writtenOff, x.pending, x.state])).toEqual([['Dome Camera', 1, 0, 'Credited, written off'], ['Cable roll', 4, 0, 'Credited, written off']]);
  });

  it('a dealer reports a shortage on its distributor’s sale; the distributor says it was delivered: the units go into the dealer’s stock, and can still be returned', async () => {
    const s2 = ok(await api.post(`${V}/portal/trade/sales`).set(D.auth).send({ buyerId: dealer.id, lines: [{ productId: cam.id, qty: 2, rate: 3500, serials: ['J3-C1', 'J3-C2'] }, { productId: cable.id, qty: 5, rate: 400 }] }), 201);
    ok(await api.post(`${V}/portal/trade/sales/${s2.id}/dispatch`).set(D.auth).send({}));
    ok(await receive(s2.id, R, { short: [{ productId: cam.id, qty: 1, serials: ['J3-C2'] }, { productId: cable.id, qty: 2 }] }));
    expect(await stockOf(dealer.id, cam.id)).toMatchObject({ onHand: 1, incoming: 0 });
    expect(await stockOf(dealer.id, cable.id)).toMatchObject({ onHand: 3, incoming: 0 });
    expect(await unit('J3-C2')).toMatchObject({ status: 'missing' });
    expect(String((await unit('J3-C2')).toId)).toBe(dealer.id);
    const n2 = await shortageOf(s2.id);
    expect(n2).toMatchObject({ state: 'requested', reason: 'Did not arrive', amount: priced(350000, 1, 0, 18) + priced(40000, 2, 0, 18) });
    expect(String(n2.sellerId)).toBe(dist.id);
    // The distributor is told, not the company's staff.
    expect(await told(D.id, { type: 'partner.shortage', title: `Shortage ${n2.number} on ${s2.number} from Short Dealer`, link: '/portal/selling?tab=returns' })).toBe(1);
    expect(await told(clerk.id, { type: 'partner.shortage' })).toBe(1);

    // The dealer cannot decide; a decline needs the reason.
    expect((await api.post(`${V}/portal/trade/returns/${n2._id}/decide`).set(R.auth).send({ accept: false, note: 'Mine' })).status).toBe(403);
    const bare = await api.post(`${V}/portal/trade/returns/${n2._id}/decide`).set(D.auth).send({ accept: false });
    expect(bare.status).toBe(400);
    expect(msg(bare)).toMatch(/Say why/);
    expect((await ReturnNote.findOne({ tenantId, _id: n2._id }).lean()).state).toBe('requested');

    // Decided long after the shipment came (150 days): it was delivered with it, so it counts from then.
    const came = new Date(Date.now() - 150 * DAY);
    await TradeTransfer.updateOne({ tenantId, _id: s2.id }, { $set: { 'shipment.receivedAt': came } });
    const why = 'Delivered: the courier has the signed proof';
    expect(ok(await api.post(`${V}/portal/trade/returns/${n2._id}/decide`).set(D.auth).send({ accept: false, note: why }))).toMatchObject({ kind: 'shortage', state: 'declined', decidedNote: why });
    // Into the dealer's stock, as at that receipt: its 4-month grace period (Option A) is over, so its
    // warranty runs from the day it ended.
    const c2 = await unit('J3-C2');
    expect(c2).toMatchObject({ status: 'in_stock', toId: null, warranty: { startRule: 'sale_or_grace', graceMonths: 4, startedBy: 'grace' } });
    expect(String(c2.ownerId)).toBe(dealer.id);
    expect(new Date(c2.receivedAt).getTime()).toBe(came.getTime());
    expect(new Date(c2.warranty.graceEndsAt).getTime()).toBeLessThan(Date.now());
    expect(new Date(c2.warranty.startedAt).getTime()).toBe(new Date(c2.warranty.graceEndsAt).getTime());
    expect((await kinds('J3-C2')).slice(-2)).toEqual(['missing', 'received']);
    expect(await kinds('J3-C2')).toContain('warranty_auto');
    expect(await told(R.id, { type: 'portal.warranty', body: { $regex: n2.number } })).toBe(1);
    expect(await stockOf(dealer.id, cam.id)).toMatchObject({ onHand: 2 });
    expect(await stockOf(dealer.id, cable.id)).toMatchObject({ onHand: 5 });
    expect(await told(R.id, { type: 'portal.shortage', title: `Shortage ${n2.number} not accepted`, body: { $regex: why } })).toBe(1);
    expect((await api.post(`${V}/portal/trade/returns/${n2._id}/decide`).set(D.auth).send({ accept: false, note: why })).status).toBe(409);
    expect((await api.post(`${V}/portal/trade/returns/${n2._id}/decide`).set(D.auth).send({ accept: true })).status).toBe(409);
    expect((await missingRow(n2)).map((x) => [x.name, x.resolved, x.pending, x.state])).toEqual([['Dome Camera', 1, 0, 'Said delivered: in stock'], ['Cable roll', 2, 0, 'Said delivered: in stock']]);
    // The sale stands: no credit for a shortage said delivered.
    expect(ok(await api.get(`${V}/portal/trade/transfers/${s2.id}`).set(D.auth)).credited).toBe(0);

    // What was said delivered can still go back the ordinary way: all five rolls and the camera.
    const back = ok(await api.post(`${V}/portal/trade/returns`).set(R.auth).send({ transferId: s2.id, reason: 'Not needed after all', lines: [{ productId: cable.id, qty: 5 }, { productId: cam.id, qty: 1, serials: ['J3-C2'] }] }), 201);
    expect(back).toMatchObject({ kind: 'return', state: 'requested', amount: priced(40000, 5, 0, 18) + priced(350000, 1, 0, 18) });
    ok(await api.post(`${V}/portal/trade/returns/${back.id}/decide`).set(D.auth).send({ accept: true }));
    expect(await stockOf(dealer.id, cable.id)).toMatchObject({ onHand: 0 });
    expect(await stockOf(dealer.id, cam.id)).toMatchObject({ onHand: 1 });
    expect(String((await unit('J3-C2')).ownerId)).toBe(dist.id);
  });

  it('a distributor credits its dealer’s shortage: the sale is credited, no stock moves, and both statements show the shortage', async () => {
    const s3 = ok(await api.post(`${V}/portal/trade/sales`).set(D.auth).send({ buyerId: dealer.id, lines: [{ productId: cable.id, qty: 3, rate: 400 }] }), 201);
    ok(await api.post(`${V}/portal/trade/sales/${s3.id}/dispatch`).set(D.auth).send({}));
    const distCable = (await stockOf(dist.id, cable.id)).onHand;
    ok(await receive(s3.id, R, { short: [{ productId: cable.id, qty: 1 }], shortReason: 'One roll missing from the carton' }));
    expect(await stockOf(dealer.id, cable.id)).toMatchObject({ onHand: 2, incoming: 0 });
    const n3 = await shortageOf(s3.id);
    expect(n3).toMatchObject({ state: 'requested', amount: 47200 });

    ok(await api.post(`${V}/portal/trade/returns/${n3._id}/decide`).set(D.auth).send({ accept: true }));
    expect(ok(await api.get(`${V}/portal/trade/transfers/${s3.id}`).set(D.auth))).toMatchObject({ credited: 47200, balance: s3.total - 47200 });
    expect(await stockOf(dealer.id, cable.id)).toMatchObject({ onHand: 2 });
    expect((await stockOf(dist.id, cable.id)).onHand).toBe(distCable);
    expect(await told(R.id, { type: 'portal.shortage', title: `Shortage ${n3.number} credited` })).toBe(1);

    const shortRow = { kind: 'shortage', ref: `Shortage ${n3.number}`, note: `Did not arrive on ${s3.number}`, credit: 47200, debit: 0 };
    const theirs = ok(await api.get(`${V}/portal/trade/statement`).query({ with: dealer.id }).set(D.auth));
    const mine = ok(await api.get(`${V}/portal/trade/statement`).query({ with: dist.id }).set(R.auth));
    expect(theirs.rows).toEqual(expect.arrayContaining([expect.objectContaining(shortRow)]));
    expect(mine.rows).toEqual(expect.arrayContaining([expect.objectContaining(shortRow)]));
    expect(mine.closing).toBe(theirs.closing);
    // The declined shortage of the earlier sale has no row; its accepted return has one.
    expect(mine.rows.map((x) => x.kind).sort()).toEqual(['return', 'sale', 'sale', 'shortage']);
  });

  it('one product on two lines: a shortage takes the first line first, at each line’s price, and each line’s reward points come back', async () => {
    const cord = await newProduct({ name: 'Patch cord', sku: 'J3-PC', price: 300 });
    // 1 point per ₹100 of the line: 15 on 5 at ₹300, 20 on 5 at ₹400 (waiting until the invoice is paid).
    ok(await api.post(`${V}/rewards/rules`).set(org.auth).send({ name: 'Patch cords by value', scope: 'product', productIds: [cord.id], basis: 'value', points: 1, per: 100, stages: ['distributor'] }), 201);
    const s = await sellToDist([{ productId: cord.id, qty: 5, rate: 300 }, { productId: cord.id, qty: 5, rate: 400 }]);
    const awards = async () => (await RewardAward.find({ tenantId, transferId: s.id }).sort({ line: 1 }).lean()).map((x) => [x.line, x.points, x.back || 0, x.returnedQty || 0, x.live, x.state]);
    const waiting = async () => (await RewardAccount.findOne({ tenantId, partnerId: dist.id }).lean()).waiting;
    expect(await awards()).toEqual([[0, 15, 0, 0, true, 'waiting'], [1, 20, 0, 0, true, 'waiting']]);
    const before = await waiting();

    // Seven did not arrive: all five of the first line, two of the second, each at its price.
    ok(await receive(s.id, D, { short: [{ productId: cord.id, qty: 7 }] }));
    const n = await shortageOf(s.id);
    expect(n.lines).toEqual([
      expect.objectContaining({ line: 0, qty: 5, rate: 30000, total: priced(30000, 5, 0, 18) }),
      expect.objectContaining({ line: 1, qty: 2, rate: 40000, total: priced(40000, 2, 0, 18) }),
    ]);
    ok(await decide(n, { accept: true }));
    // The first line's 15 points all, and 2 of 5 of the second's 20 (8): each award once.
    expect(await awards()).toEqual([[0, 15, 15, 5, false, 'dropped'], [1, 20, 8, 2, true, 'waiting']]);
    expect(await waiting()).toBe(before - 23);

    // The three that came go back the ordinary way: off the second line, and the rest of its points with them.
    const ret = ok(await api.post(`${V}/portal/trade/returns`).set(D.auth).send({ transferId: s.id, reason: 'Not needed', lines: [{ productId: cord.id, qty: 3 }] }), 201);
    expect(ret.lines).toEqual([expect.objectContaining({ qty: 3, rate: 40000, total: priced(40000, 3, 0, 18) })]);
    ok(await decide(ret, { accept: true }));
    expect(await awards()).toEqual([[0, 15, 15, 5, false, 'dropped'], [1, 20, 20, 5, false, 'dropped']]);
    expect(await waiting()).toBe(before - 35);
  });

  it('credits never trip on the invoice’s rounding: the last one takes what is left on it', async () => {
    // ₹423.90 + 18% is ₹500.20 a unit; the invoice for two (₹1,000.40) is rounded down to ₹1,000.
    const box = await newProduct({ name: 'Junction box', sku: 'J3-JB', price: 423.9 });
    const s = await sellToDist([{ productId: box.id, qty: 2, rate: 423.9 }]);
    expect((await BillingDoc.findOne({ tenantId, _id: s.invoice.id }).lean()).totals).toMatchObject({ grandTotal: 100000, roundOff: -40 });
    ok(await receive(s.id, D, { short: [{ productId: box.id, qty: 1 }] }));
    const n = await shortageOf(s.id);
    expect(n.amount).toBe(50020);
    const ret = ok(await api.post(`${V}/portal/trade/returns`).set(D.auth).send({ transferId: s.id, reason: 'Wrong size', lines: [{ productId: box.id, qty: 1 }] }), 201);
    expect(ret.amount).toBe(50020);
    // The return first: its credit note is rounded as the invoice was (₹500), leaving ₹500 to credit.
    ok(await decide(ret, { accept: true }));
    // The shortage's ₹500.20 is 20 paise more than is left: it takes what is left, not a refusal.
    expect(ok(await decide(n, { accept: true }))).toMatchObject({ state: 'accepted', hasCreditNote: true });
    const cns = await BillingDoc.find({ tenantId, type: 'credit_note', againstDocId: s.invoice.id }).sort({ seq: 1 }).lean();
    expect(cns.map((c) => c.totals.grandTotal)).toEqual([50000, 50000]);
    expect((await BillingDoc.findOne({ tenantId, _id: s.invoice.id }).lean()).amountCredited).toBe(100000);
    expect(await told(D.id, { type: 'portal.shortage', title: `Shortage ${n.number} credited`, body: { $regex: '₹500 is credited' } })).toBe(1);
  });

  it('a unit reported short that a stock audit then finds in the company’s warehouse: credited, never said delivered', async () => {
    const bullet = await newProduct({ name: 'Bullet camera', sku: 'J3-BUL', price: 1999, category: 'J3 audited', openingStock: 5 });
    const s = await sellToDist([{ productId: bullet.id, qty: 2, rate: 1999, serials: ['J3-F1', 'J3-F2'] }]);
    ok(await receive(s.id, D, { short: [{ productId: bullet.id, qty: 1, serials: ['J3-F2'] }] }));
    const n = await shortageOf(s.id);

    // The main warehouse is counted: J3-F2 is on its shelf (it never left). Approved by someone who did not count.
    const main = ok(await api.get(`${V}/warehouses`).set(org.auth)).items.find((w) => w.main);
    const a = ok(await api.post(`${V}/warehouses/audits`).set(org.auth).send({ warehouseId: main.id, scope: { kind: 'category', value: 'J3 audited' } }), 201);
    expect(a.lines).toEqual([expect.objectContaining({ productId: bullet.id, expected: 3 })]);
    const counted = ok(await api.patch(`${V}/warehouses/audits/${a.id}/count`).set(org.auth).send({ lines: [{ productId: bullet.id, counted: 4, scanned: ['J3-F2'] }] }));
    expect(counted.lines[0].extraSerials.map((x) => x.serial)).toEqual(['J3-F2']);
    ok(await api.post(`${V}/warehouses/audits/${a.id}/submit`).set(org.auth));
    ok(await api.post(`${V}/warehouses/audits/${a.id}/decide`).set(supervisor.auth).send({ approve: true }));
    // In the company's stock, headed to no one.
    expect(await unit('J3-F2')).toMatchObject({ status: 'in_stock', ownerId: null, toId: null });
    const stock = await companyStock(bullet);
    // Staff see it found on the note still to decide.
    const open = ok(await api.get(`${V}/partners/returns`).query({ kind: 'shortage' }).set(org.auth)).items.find((x) => x.id === String(n._id));
    expect(open).toMatchObject({ state: 'requested', found: ['J3-F2'] });
    // Not sent again until the note is decided (its points on this sale come back first).
    const resend = { buyerId: dist.id, lines: [{ productId: bullet.id, qty: 1, rate: 1999, serials: ['J3-F2'] }] };
    const early = await api.post(`${V}/partners/transfers`).set(org.auth).send(resend);
    expect(early.status).toBe(409);
    expect(msg(early)).toBe(`On shortage ${n.number}, still to be decided: J3-F2. Decide it first`);

    // It cannot be said delivered: refused, with what to do, and the note still waits.
    const no = await decide(n, { accept: false, note: 'It was delivered' });
    expect(no.status).toBe(409);
    expect(msg(no)).toMatch(/Found in the company's stock since it was reported, so not delivered: J3-F2\. Credit the shortage instead/);
    expect((await ReturnNote.findOne({ tenantId, _id: n._id }).lean()).state).toBe('requested');
    // Credited: the credit note; the unit stays in stock, not written off; no stock moves.
    expect(ok(await decide(n, { accept: true }))).toMatchObject({ kind: 'shortage', state: 'accepted', hasCreditNote: true, found: ['J3-F2'] });
    expect(await unit('J3-F2')).toMatchObject({ status: 'in_stock', ownerId: null, toId: null });
    expect(await kinds('J3-F2')).toEqual(['sent', 'missing', 'found']);
    expect(await companyStock(bullet)).toBe(stock);
    // The missing report: found, not written off.
    expect((await missingRow(n)).map((x) => [x.name, x.resolved, x.writtenOff, x.pending, x.state])).toEqual([['Bullet camera', 1, 0, 0, 'Credited, found in the company’s stock']]);
    // Decided: it can be sold again.
    ok(await api.post(`${V}/partners/transfers`).set(org.auth).send(resend), 201);
  });

  it('a shortage said delivered when a stock audit found one of its units: the rest is delivered, the found one credited', async () => {
    const dvr = await newProduct({ name: 'Video recorder', sku: 'J3-DVR', price: 4999, category: 'J3 audited 2', openingStock: 5 });
    const s = await sellToDist([{ productId: dvr.id, qty: 3, rate: 4999, serials: ['J3-G1', 'J3-G2', 'J3-G3'] }]);
    ok(await receive(s.id, D, { short: [{ productId: dvr.id, qty: 2, serials: ['J3-G1', 'J3-G2'] }] }));
    const n = await shortageOf(s.id);
    expect(await stockOf(dist.id, dvr.id)).toMatchObject({ onHand: 1 });
    // The main warehouse is counted: J3-G1 is on its shelf; J3-G2 is not.
    const main = ok(await api.get(`${V}/warehouses`).set(org.auth)).items.find((w) => w.main);
    const a = ok(await api.post(`${V}/warehouses/audits`).set(org.auth).send({ warehouseId: main.id, scope: { kind: 'category', value: 'J3 audited 2' } }), 201);
    ok(await api.patch(`${V}/warehouses/audits/${a.id}/count`).set(org.auth).send({ lines: [{ productId: dvr.id, counted: a.lines[0].expected + 1, scanned: ['J3-G1'] }] }));
    ok(await api.post(`${V}/warehouses/audits/${a.id}/submit`).set(org.auth));
    ok(await api.post(`${V}/warehouses/audits/${a.id}/decide`).set(supervisor.auth).send({ approve: true }));
    const stock = await companyStock(dvr);

    // Said delivered: allowed, since one of the two was not found.
    const why = 'Delivered: the courier has the signed proof';
    expect(ok(await decide(n, { accept: false, note: why }))).toMatchObject({ state: 'declined', found: ['J3-G1'], hasCreditNote: true });
    // J3-G2 is in the distributor's stock; J3-G1 stays in the company's.
    expect(await stockOf(dist.id, dvr.id)).toMatchObject({ onHand: 2 });
    expect(await unit('J3-G2')).toMatchObject({ status: 'in_stock', toId: null });
    expect(String((await unit('J3-G2')).ownerId)).toBe(dist.id);
    expect(await unit('J3-G1')).toMatchObject({ status: 'in_stock', ownerId: null, toId: null });
    expect(await kinds('J3-G1')).toEqual(['sent', 'missing', 'found']);
    expect(await companyStock(dvr)).toBe(stock);
    // J3-G1 is credited to the paisa, against the invoice.
    const value = priced(499900, 1, 0, 18);
    expect(value).toBe(589882);
    const cns = await BillingDoc.find({ tenantId, type: 'credit_note', againstDocId: s.invoice.id }).lean();
    expect(cns.map((c) => c.totals.grandTotal)).toEqual([value]);
    const saved = await ReturnNote.findOne({ tenantId, _id: n._id }).lean();
    expect(saved).toMatchObject({ state: 'declined', foundSerials: ['J3-G1'] });
    expect(String(saved.creditNoteId)).toBe(String(cns[0]._id));
    expect(await told(D.id, { type: 'portal.shortage', title: `Shortage ${n.number} not accepted`, body: { $regex: 'except J3-G1: found in .*5,898\\.82 is credited to you for it' } })).toBe(1);
    // The missing report: said delivered, the one found credited.
    expect((await missingRow(n)).map((x) => [x.resolved, x.writtenOff, x.pending, x.state])).toEqual([[2, 0, 0, 'Said delivered: in stock; 1 found in the company’s stock, credited']]);
    // J3-G1 never came, so it cannot be returned; J3-G2 can.
    const back = (serial) => api.post(`${V}/portal/trade/returns`).set(D.auth).send({ transferId: s.id, reason: 'Not needed', lines: [{ productId: dvr.id, qty: 1, serials: [serial] }] });
    const g1 = await back('J3-G1');
    expect(g1.status).toBe(400);
    expect(msg(g1)).toMatch(/J3-G1 is already on a shortage note/);
    expect(ok(await back('J3-G2'), 201)).toMatchObject({ kind: 'return', amount: value });
  });

  it('the reports count a shortage said delivered by its found units, credited, and only those: the buyer’s movement matches its stock', async () => {
    const BOX = 249900;
    const box = await newProduct({ name: 'Box camera', sku: 'J3-BOX', price: 2499, category: 'J3 audited 5', openingStock: 5 });
    const s = await sellToDist([{ productId: box.id, qty: 3, rate: 2499, serials: ['J3-K1', 'J3-K2', 'J3-K3'] }]);
    ok(await receive(s.id, D, { short: [{ productId: box.id, qty: 2, serials: ['J3-K1', 'J3-K2'] }] }));
    const n = await shortageOf(s.id);
    // A stock audit finds J3-K1 on the company's shelf; J3-K2 is not there.
    const main = ok(await api.get(`${V}/warehouses`).set(org.auth)).items.find((w) => w.main);
    const a = ok(await api.post(`${V}/warehouses/audits`).set(org.auth).send({ warehouseId: main.id, scope: { kind: 'category', value: 'J3 audited 5' } }), 201);
    ok(await api.patch(`${V}/warehouses/audits/${a.id}/count`).set(org.auth).send({ lines: [{ productId: box.id, counted: a.lines[0].expected + 1, scanned: ['J3-K1'] }] }));
    ok(await api.post(`${V}/warehouses/audits/${a.id}/submit`).set(org.auth));
    ok(await api.post(`${V}/warehouses/audits/${a.id}/decide`).set(supervisor.auth).send({ approve: true }));
    // Said delivered: J3-K2 goes into the distributor's stock, J3-K1 is credited.
    expect(ok(await decide(n, { accept: false, note: 'Delivered: signed proof' }))).toMatchObject({ state: 'declined', found: ['J3-K1'], hasCreditNote: true });
    expect(await stockOf(dist.id, box.id)).toMatchObject({ onHand: 2, incoming: 0 });

    const only = { ...ALL, productId: box.id };
    const mine = async (key) => ok(await api.get(`${V}/portal/trade/business-reports/${key}`).query(only).set(D.auth));
    // The distributor's movement: 3 bought, 1 never came (credited), 2 in: what it holds.
    const move = await mine('movement');
    expect(move.rows).toEqual([expect.objectContaining({ name: 'Box camera', bought: 3, returnedOut: 0, shortOut: 1, sold: 0, net: 2, onHand: 2, incoming: 0 })]);
    expect(move.columns.map((c) => c.key)).toContain('shortOut');
    expect(move.cards.find((c) => c.label === 'Units in').value).toBe(2);
    // Its purchases: the found unit is a shortage credited, at the sale's price before GST; the delivered one is not.
    const bought = await mine('purchases');
    expect(bought.rows.filter((r) => r.indent)).toEqual([expect.objectContaining({ name: 'Box camera', qty: 3, value: 3 * BOX, returnedQty: 0, returned: 0, shortQty: 1, short: BOX })]);
    expect(bought.totals).toMatchObject({ qty: 3, shortQty: 1, short: BOX });
    // Its list of returns and shortages says so.
    expect((await mine('returns')).rows.find((r) => r.number === n.number)).toMatchObject({ kind: 'Shortage', qty: 2, state: expect.stringMatching(/^Said delivered; 1 found in .*’s stock, credited$/) });

    // The company's sales to distributors: the same unit, credited; the net is what stands.
    const sales = ok(await api.get(`${V}/network-reports/distributor_sales`).query({ ...only, partnerId: dist.id }).set(org.auth));
    expect(sales.rows.filter((r) => r.indent)).toEqual([expect.objectContaining({ id: box.id, qty: 3, value: 3 * BOX, returnedQty: 0, returned: 0, shortQty: 1, short: BOX, net: 2 * BOX })]);
    expect(sales.columns.map((c) => c.key)).toEqual(expect.arrayContaining(['shortQty', 'short']));
    // Downstream monitoring: one unit short from the company.
    const down = ok(await api.get(`${V}/partners/downstream`).query({ from: '2020-01-01', productId: box.id }).set(org.auth));
    expect(down.distributors.find((d) => d.id === dist.id)).toMatchObject({ fromCompany: expect.objectContaining({ qty: 3 }), returnedToCompany: 0, shortFromCompany: 1 });
  });

  it('a unit written off on a shortage, then counted by stock audits: its buyer no longer sees it missing, nor the audits’ steps', async () => {
    const th = await newProduct({ name: 'Thermal camera', sku: 'J3-TH', price: 2999, category: 'J3 audited 3', openingStock: 5 });
    const s = await sellToDist([{ productId: th.id, qty: 2, rate: 2999, serials: ['J3-H1', 'J3-H2'] }]);
    ok(await receive(s.id, D, { short: [{ productId: th.id, qty: 1, serials: ['J3-H1'] }] }));
    ok(await decide(await shortageOf(s.id), { accept: true }));
    const portal = async () => ok(await api.get(`${V}/portal/trade/serials/J3-H1`).set(D.auth));
    expect((await portal()).status).toBe('missing');
    const main = ok(await api.get(`${V}/warehouses`).set(org.auth)).items.find((w) => w.main);
    const count = async (more, scanned) => {
      const a = ok(await api.post(`${V}/warehouses/audits`).set(org.auth).send({ warehouseId: main.id, scope: { kind: 'category', value: 'J3 audited 3' } }), 201);
      ok(await api.patch(`${V}/warehouses/audits/${a.id}/count`).set(org.auth).send({ lines: [{ productId: th.id, counted: a.lines[0].expected + more, scanned }] }));
      ok(await api.post(`${V}/warehouses/audits/${a.id}/submit`).set(org.auth));
      ok(await api.post(`${V}/warehouses/audits/${a.id}/decide`).set(supervisor.auth).send({ approve: true }));
    };
    // Found on the company's shelf: the company's again.
    await count(1, ['J3-H1']);
    expect(await unit('J3-H1')).toMatchObject({ status: 'in_stock', ownerId: null });
    expect((await portal()).status).toBe('passed_on');
    // Missed by the next count: missing again, but the company's loss, not the shortage's.
    await count(-1, []);
    expect(await unit('J3-H1')).toMatchObject({ status: 'missing', ownerId: null, toId: null });
    const mine = await portal();
    expect(mine.status).toBe('passed_on');
    expect(mine.events.map((e) => e.kind)).toContain('written_off');
    expect(mine.events.map((e) => e.kind)).not.toEqual(expect.arrayContaining(['found']));
    expect(mine.events.map((e) => e.kind)).not.toEqual(expect.arrayContaining(['lost']));
    // Staff see every step.
    expect(await kinds('J3-H1')).toEqual(['sent', 'missing', 'written_off', 'found', 'lost']);
    const staff = ok(await api.get(`${V}/partners/serials/J3-H1`).set(org.auth));
    expect(staff.unit.status).toBe('missing');
    expect(staff.events.map((e) => e.kind)).toEqual(expect.arrayContaining(['written_off', 'found', 'lost']));
  });

  it('returns of one sale are credited rounded together, as its invoice was: four units at ₹500.60 come to the invoice', async () => {
    // ₹424.24 + 18% is ₹500.60 a unit; the invoice for four (₹2,002.41) is rounded to ₹2,002.
    const wp = await newProduct({ name: 'Wall plate', sku: 'J3-WP', price: 424.24 });
    const s = await sellToDist([{ productId: wp.id, qty: 4, rate: 424.24 }]);
    expect((await BillingDoc.findOne({ tenantId, _id: s.invoice.id }).lean()).totals).toMatchObject({ grandTotal: 200200, roundOff: -41 });
    ok(await receive(s.id, D, {}));
    for (let i = 0; i < 4; i += 1) {
      const ret = ok(await api.post(`${V}/portal/trade/returns`).set(D.auth).send({ transferId: s.id, reason: 'Not needed', lines: [{ productId: wp.id, qty: 1 }] }), 201);
      expect(ret.amount).toBe(50060);
      ok(await decide(ret, { accept: true }));
    }
    // Each rounds what all of them are worth so far, less what the ones before credited: never 4 × ₹501.
    const cns = await BillingDoc.find({ tenantId, type: 'credit_note', againstDocId: s.invoice.id }).sort({ seq: 1 }).lean();
    expect(cns.map((c) => [c.totals.grandTotal, c.totals.roundOff])).toEqual([[50100, 40], [50000, -60], [50100, 40], [50000, -60]]);
    expect((await BillingDoc.findOne({ tenantId, _id: s.invoice.id }).lean()).amountCredited).toBe(200200);
  });

  it('a shortage credited to the paisa, then the sale’s last unit returned: the return takes what is left on the invoice', async () => {
    // Three at ₹500.60 come to ₹1,501.81, invoiced as ₹1,502.
    const wp = await newProduct({ name: 'Wall plate, double', sku: 'J3-WP2', price: 424.24 });
    const s = await sellToDist([{ productId: wp.id, qty: 3, rate: 424.24 }]);
    expect((await BillingDoc.findOne({ tenantId, _id: s.invoice.id }).lean()).totals).toMatchObject({ grandTotal: 150200, roundOff: 19 });
    ok(await receive(s.id, D, { short: [{ productId: wp.id, qty: 2 }] }));
    const n = await shortageOf(s.id);
    expect(n.amount).toBe(100121);
    ok(await decide(n, { accept: true }));
    const ret = ok(await api.post(`${V}/portal/trade/returns`).set(D.auth).send({ transferId: s.id, reason: 'Not needed', lines: [{ productId: wp.id, qty: 1 }] }), 201);
    ok(await decide(ret, { accept: true }));
    const cns = await BillingDoc.find({ tenantId, type: 'credit_note', againstDocId: s.invoice.id }).sort({ seq: 1 }).lean();
    expect(cns.map((c) => [c.totals.grandTotal, c.totals.roundOff])).toEqual([[100121, 0], [50079, 19]]);
    expect((await BillingDoc.findOne({ tenantId, _id: s.invoice.id }).lean()).amountCredited).toBe(150200);
    expect(await told(D.id, { type: 'portal.return', title: `Return ${ret.number} accepted`, body: { $regex: '500\\.79 is credited' } })).toBe(1);
  });

  it('a return worth more than is left on the invoice (a credit note by hand took it) is refused, as it always was, never cut by a discount', async () => {
    const poe = await newProduct({ name: 'PoE switch', sku: 'J3-POE', price: 1000 });
    const s = await sellToDist([{ productId: poe.id, qty: 2, rate: 1000 }]);
    const inv = await BillingDoc.findOne({ tenantId, _id: s.invoice.id }).lean();
    expect(inv.totals.grandTotal).toBe(236000);
    // A price correction on the invoice: half of it credited by hand.
    ok(await api.post(`${V}/billing/docs`).set(org.auth).send({
      type: 'credit_note', customerId: String(inv.customerId), againstDocId: s.invoice.id, issue: true, stockMode: 'none',
      items: [{ name: 'Price correction', qty: 1, unitPrice: 1000, gstRate: 18 }],
    }), 201);
    ok(await receive(s.id, D, {}));
    const ret = ok(await api.post(`${V}/portal/trade/returns`).set(D.auth).send({ transferId: s.id, reason: 'Not needed', lines: [{ productId: poe.id, qty: 2 }] }), 201);
    expect(ret.amount).toBe(236000);
    const no = await decide(ret, { accept: true });
    expect(no.status).toBe(400);
    expect(msg(no)).toMatch(/Credit notes cannot exceed the invoice total: ₹1,180 can still be credited/);
    // Nothing moved: the return still waits, the goods are still the distributor's, one credit note only.
    expect((await ReturnNote.findOne({ tenantId, _id: ret.id }).lean()).state).toBe('requested');
    expect(await stockOf(dist.id, poe.id)).toMatchObject({ onHand: 2 });
    expect(await BillingDoc.countDocuments({ tenantId, type: 'credit_note', againstDocId: s.invoice.id })).toBe(1);
  });

  it('a credit note rounded together with its sale’s others keeps its total when it is edited', async () => {
    // Two at ₹500.60 come to ₹1,001.21, invoiced as ₹1,001.
    const wp = await newProduct({ name: 'Wall plate, single', sku: 'J3-WP3', price: 424.24 });
    const s = await sellToDist([{ productId: wp.id, qty: 2, rate: 424.24 }]);
    ok(await receive(s.id, D, {}));
    for (let i = 0; i < 2; i += 1) {
      const ret = ok(await api.post(`${V}/portal/trade/returns`).set(D.auth).send({ transferId: s.id, reason: 'Not needed', lines: [{ productId: wp.id, qty: 1 }] }), 201);
      ok(await decide(ret, { accept: true }));
    }
    const invoice = async () => BillingDoc.findOne({ tenantId, _id: s.invoice.id }).lean();
    const [cn1, cn2] = await BillingDoc.find({ tenantId, type: 'credit_note', againstDocId: s.invoice.id }).sort({ seq: 1 }).lean();
    expect([cn1, cn2].map((c) => [c.totals.grandTotal, c.totals.roundOff])).toEqual([[50100, 40], [50000, -60]]);
    expect(await invoice()).toMatchObject({ amountCredited: 100100, status: 'Paid' });
    // Their notes edited: each keeps its total, so the invoice stays credited in full.
    for (const cn of [cn1, cn2]) {
      ok(await api.patch(`${V}/billing/docs/${cn._id}`).set(org.auth).send({ notes: 'Checked against the goods returned' }));
    }
    const after = await BillingDoc.find({ tenantId, type: 'credit_note', againstDocId: s.invoice.id }).sort({ seq: 1 }).lean();
    expect(after.map((c) => [c.notes, c.totals.grandTotal, c.totals.roundOff])).toEqual([['Checked against the goods returned', 50100, 40], ['Checked against the goods returned', 50000, -60]]);
    expect(await invoice()).toMatchObject({ amountCredited: 100100, status: 'Paid' });
  });

  it('a unit on a shortage still to decide, found by a stock audit and then missed by the next: its buyer sees it missing, and it is credited when the rest is said delivered', async () => {
    const ptz = await newProduct({ name: 'PTZ camera', sku: 'J3-PTZ', price: 3999, category: 'J3 audited 4', openingStock: 5 });
    const s = await sellToDist([{ productId: ptz.id, qty: 3, rate: 3999, serials: ['J3-M1', 'J3-M2', 'J3-M3'] }]);
    ok(await receive(s.id, D, { short: [{ productId: ptz.id, qty: 2, serials: ['J3-M1', 'J3-M2'] }] }));
    const n = await shortageOf(s.id);
    const portal = async () => ok(await api.get(`${V}/portal/trade/serials/J3-M1`).set(D.auth)).status;
    expect(await portal()).toBe('missing');
    const main = ok(await api.get(`${V}/warehouses`).set(org.auth)).items.find((w) => w.main);
    const count = async (more, scanned) => {
      const a = ok(await api.post(`${V}/warehouses/audits`).set(org.auth).send({ warehouseId: main.id, scope: { kind: 'category', value: 'J3 audited 4' } }), 201);
      ok(await api.patch(`${V}/warehouses/audits/${a.id}/count`).set(org.auth).send({ lines: [{ productId: ptz.id, counted: a.lines[0].expected + more, scanned }] }));
      ok(await api.post(`${V}/warehouses/audits/${a.id}/submit`).set(org.auth));
      ok(await api.post(`${V}/warehouses/audits/${a.id}/decide`).set(supervisor.auth).send({ approve: true }));
    };
    // Found on the company's shelf: its note still waits, so to its buyer it is still missing.
    await count(1, ['J3-M1']);
    expect(await unit('J3-M1')).toMatchObject({ status: 'in_stock', ownerId: null, toId: null });
    expect(await portal()).toBe('missing');
    // Missed by the next count: the company's own loss now, but it was never delivered on the sale.
    await count(-1, []);
    expect(await unit('J3-M1')).toMatchObject({ status: 'missing', ownerId: null, toId: null });
    expect(await portal()).toBe('missing');
    const open = ok(await api.get(`${V}/partners/returns`).query({ kind: 'shortage' }).set(org.auth)).items.find((x) => x.id === String(n._id));
    expect(open).toMatchObject({ state: 'requested', found: ['J3-M1'] });
    // Said delivered: J3-M2 goes into the distributor's stock; J3-M1 is credited, not refused.
    expect(ok(await decide(n, { accept: false, note: 'Delivered: signed proof' }))).toMatchObject({ state: 'declined', found: ['J3-M1'], hasCreditNote: true });
    expect(String((await unit('J3-M2')).ownerId)).toBe(dist.id);
    expect(await unit('J3-M1')).toMatchObject({ status: 'missing', ownerId: null });
    expect(await stockOf(dist.id, ptz.id)).toMatchObject({ onHand: 2 });
    // The staff's serial movement names the audits' steps.
    const moves = ok(await api.get(`${V}/network-reports/serial_movement`).query({ ...ALL, serial: 'J3-M1' }).set(org.auth));
    expect(moves.rows.map((r) => r.event)).toEqual(expect.arrayContaining(['Found in a stock audit', 'Not found in a stock audit']));
  });
});

// ------------------------------------------------------------------------------------------------
// J3: one sale's credit notes across branches
// ------------------------------------------------------------------------------------------------
describe('J3 one sale’s credit notes, whichever branch decides', () => {
  let org, tenantId, C, B, dist, D, held, wp;

  beforeAll(async () => {
    org = await newOrg('Branch credit org');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    C = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'Chetpet', code: 'CHT' }), 201).id;
    B = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'Besant Nagar', code: 'BSN' }), 201).id;
    const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Branch Distributor', phone: '9840079101', company: 'Branch Distributor' }), 201);
    dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind: 'distributor' }), 201);
    D = await portalLogin(org, `network/${dist.id}`, 'Person at Branch Distributor');
    const role = ok(await api.post(`${V}/roles`).set(org.auth).send({ name: 'Besant billing', scope: 'branch', permissions: ['billing.view', 'billing.edit', 'billing.create'] }), 201);
    seq += 1;
    const email = `besant${seq}-${Date.now()}@example.com`;
    ok(await api.post(`${V}/users`).set(org.auth).send({ name: 'Besant clerk', email, roleId: role.id, branchId: B, password: 'Passw0rd!' }), 201);
    held = bearer(ok(await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!' })).accessToken);
    wp = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Wall plate', sku: 'BR-WP', price: 424.24, gstRate: 18, trackStock: true, openingStock: 50 }), 201);
  });

  it('a return decided by someone held to a branch is rounded with the sale’s credit notes filed under another', async () => {
    // Four at ₹500.60, sold with "All branches" viewed: the invoice (₹2,002) has no branch.
    const s = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: dist.id, lines: [{ productId: wp.id, qty: 4, rate: 424.24 }] }), 201);
    ok(await api.post(`${V}/partners/transfers/${s.id}/dispatch`).set(org.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${s.id}/receive`).set(D.auth).send({}));
    const ret = async () => ok(await api.post(`${V}/portal/trade/returns`).set(D.auth).send({ transferId: s.id, reason: 'Not needed', lines: [{ productId: wp.id, qty: 1 }] }), 201);
    // The first while the Super Admin views Chetpet: its credit note is Chetpet's.
    const r1 = await ret();
    ok(await api.post(`${V}/partners/returns/${r1.id}/decide`).set({ ...org.auth, 'X-Branch': C }).send({ accept: true }));
    // The second by Besant Nagar's clerk, who does not see Chetpet's records: still rounded with the first.
    const r2 = await ret();
    ok(await api.post(`${V}/partners/returns/${r2.id}/decide`).set(held).send({ accept: true }));
    const cns = await BillingDoc.find({ tenantId, type: 'credit_note', againstDocId: s.invoice.id }).setOptions({ allBranches: true }).sort({ seq: 1 }).lean();
    expect(cns.map((x) => [String(x.branchId), x.totals.grandTotal, x.totals.roundOff])).toEqual([[C, 50100, 40], [B, 50000, -60]]);
  });
});
