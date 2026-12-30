import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Notification, Product } from '../src/models/index.js';
import { Purchase, VendorPayment } from '../src/modules/billing-plus/model.js';
import { DispatchSerial, GoodsReceipt, VendorClaim } from '../src/modules/procure/models.js';
import { SerialEvent, SerialUnit } from '../src/modules/partners/model.js';

/**
 * Shortage and damage claims to vendors (docs/VENDOR_SCM_PLAN.md phase 5; CHANNEL_NETWORK_PLAN phase
 * E2): raised from a goods receipt, answered by the vendor in its portal, settled by a replacement, a
 * debit note (damage) or as not coming (a shortage, never billed); damaged goods sent back.
 */
useTestApp();

const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const msg = (r) => r.body.error?.message || r.body.message || '';
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
const withGst = (paise, qty, rate = 18) => { const base = Math.round(qty * paise); return base + Math.round((base * rate) / 100); };

async function login(org, path, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/${path}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { id: add.login.id, auth: bearer(acc.accessToken) };
}

describe('claims to vendors: shortage and damage, answered by the vendor, settled by replacement, debit note or not coming', () => {
  let org, tenantId, vendor, a, other, b, cam, cable, finance, sales, technician, dist;
  const order = async (items) => {
    const po = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, terms: 'credit', items }), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${po.id}/accept`).set(a.auth));
    return po;
  };
  const dispatch = (id, lines) => api.post(`${V}/portal/vendor/orders/${id}/dispatch`).set(a.auth).send({ carrier: 'Road transport', lines });
  const receive = (id, body) => api.post(`${V}/procure/orders/${id}/receive`).set(org.auth).send(body);
  const inspect = (id, body) => api.post(`${V}/procure/receipts/${id}/inspect`).set(org.auth).send(body);
  const raise = (body, who = org) => api.post(`${V}/procure/claims`).set(who.auth).send(body);
  const act = (id, what, body = {}, who = org) => api.post(`${V}/procure/claims/${id}/${what}`).set(who.auth).send(body);
  const claim = async (id) => ok(await api.get(`${V}/procure/claims/${id}`).set(org.auth));
  const stockOf = async (p) => (await Product.findOne({ tenantId, _id: p.id }).select('stock').lean()).stock;
  const unit = (serial) => SerialUnit.findOne({ tenantId, serial }).lean();
  const kinds = async (serial) => (await SerialEvent.find({ tenantId, serial }).sort({ at: 1, _id: 1 }).lean()).map((e) => e.kind);

  beforeAll(async () => {
    org = await newOrg('Claims');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Claim Vendor', phone: '9840076001', creditDays: 30 }), 201);
    a = await login(org, `vendor/${vendor.id}`, 'Person at the claim vendor');
    other = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Other Vendor', phone: '9840076002' }), 201);
    b = await login(org, `vendor/${other.id}`, 'Person at the other vendor');
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Bullet Camera', price: 2500, purchasePrice: 1000, gstRate: 18, trackStock: true, openingStock: 0 }), 201);
    cable = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Coax roll', price: 500, purchasePrice: 200, gstRate: 18, trackStock: true, openingStock: 0 }), 201);
    finance = await addMember(org, 'finance');
    sales = await addMember(org, 'sales_executive');
    technician = await addMember(org, 'technician');
    const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Distributor East', phone: '9840076003', company: 'Distributor East' }), 201);
    dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind: 'distributor' }), 201);
    await Promise.all([DispatchSerial.init(), SerialUnit.init(), VendorClaim.init()]);
  });

  it('a shortage: missing serials and a short quantity claimed once, acknowledged, replaced, and the last serial arriving late settles it', async () => {
    const po = await order([{ productId: cam.id, qty: 4, unitPrice: 1000, gstRate: 18 }, { productId: cable.id, qty: 10, unitPrice: 200, gstRate: 18 }]);
    const [camLine, cableLine] = po.items;
    const shipment = ok(await dispatch(po.id, [{ lineId: camLine.id, qty: 4, serials: ['S-1', 'S-2', 'S-3', 'S-4'] }, { lineId: cableLine.id, qty: 10 }])).shipments[0];
    const v = ok(await receive(po.id, { shipmentId: shipment.id, items: [{ lineId: camLine.id, qty: 2, serials: ['S-1', 'S-2'] }, { lineId: cableLine.id, qty: 7 }] }));
    const grnId = v.receipts[0].id;
    expect(v.receipts[0].missing).toBe(2);

    // Checked: only what is missing, not more than the dispatch said, by whoever edits purchases.
    expect(msg(await raise({ receiptId: grnId, kind: 'shortage', lines: [{ lineId: camLine.id, serials: ['S-1'] }] }))).toMatch(/Not missing on GRN.*S-1/);
    expect(msg(await raise({ receiptId: grnId, kind: 'shortage', lines: [{ lineId: cableLine.id, qty: 4 }] }))).toMatch(/up to 3/);
    expect(msg(await raise({ receiptId: grnId, kind: 'shortage', lines: [{ lineId: cableLine.id }] }))).toMatch(/enter the quantity/);
    expect((await raise({ receiptId: grnId, kind: 'damage', lines: [{ lineId: cableLine.id, qty: 1 }] })).status).toBe(400); // not inspected
    expect((await raise({ receiptId: grnId, kind: 'shortage', lines: [{ lineId: cableLine.id, qty: 1 }] }, sales)).status).toBe(403);
    expect((await api.get(`${V}/procure/claims`).set(technician.auth)).status).toBe(403);

    const c = ok(await raise({ receiptId: grnId, kind: 'shortage', lines: [{ lineId: camLine.id, serials: ['s-3', ' S-4 '] }, { lineId: cableLine.id, qty: 3 }], note: 'Two cameras and three rolls short' }), 201);
    const camPrice = camLine.unitPrice;
    const cablePrice = cableLine.unitPrice;
    expect(c).toMatchObject({
      kind: 'shortage', state: 'open', orderNumber: po.number, vendor: 'Claim Vendor', amount: withGst(camPrice, 2) + withGst(cablePrice, 3),
      lines: [{ name: 'Bullet Camera', qty: 2, serials: ['S-3', 'S-4'], replaced: 0 }, { name: 'Coax roll', qty: 3, serials: [], replaced: 0 }],
      history: [{ by: 'company', action: 'raised', note: 'Two cameras and three rolls short' }],
    });
    expect(c.number).toMatch(/^VC\//);
    // Claimed once.
    expect(msg(await raise({ receiptId: grnId, kind: 'shortage', lines: [{ lineId: camLine.id, serials: ['S-3'] }] }))).toMatch(/Claimed already: S-3/);
    expect(msg(await raise({ receiptId: grnId, kind: 'shortage', lines: [{ lineId: cableLine.id, qty: 1 }] }))).toMatch(/nothing left/);
    expect(ok(await api.get(`${V}/procure/claims?state=active`).set(org.auth))).toMatchObject({ total: 1, active: 1, items: [{ id: c.id, units: 5, receiptNumber: v.receipts[0].number }] });
    // The receipt shows its claims and what the vendor's dispatch said of each line.
    expect(ok(await api.get(`${V}/procure/receipts/${grnId}`).set(org.auth))).toMatchObject({
      claimId: null, claims: [{ id: c.id, kind: 'shortage', state: 'open', lines: [{ serials: ['S-3', 'S-4'] }, { qty: 3 }] }],
      dispatch: [{ lineId: camLine.id, name: 'Bullet Camera', qty: 4, serialCount: 4 }, { lineId: cableLine.id, name: 'Coax roll', qty: 10, serialCount: 0 }],
      missingByLine: [{ lineId: camLine.id, name: 'Bullet Camera', serials: expect.arrayContaining(['S-3', 'S-4']) }],
    });

    // The vendor sees it in its portal; another vendor does not.
    expect(await Notification.countDocuments({ tenantId, userId: a.id, type: 'portal.claim' })).toBe(1);
    const mine = ok(await api.get(`${V}/portal/vendor/claims`).set(a.auth));
    expect(mine).toMatchObject({ total: 1, waiting: 1, items: [{ id: c.id, state: 'open' }] });
    expect(mine.items[0].vendor).toBe('');
    expect(ok(await api.get(`${V}/portal/vendor/claims`).set(b.auth)).total).toBe(0);
    expect((await api.get(`${V}/portal/vendor/claims/${c.id}`).set(b.auth)).status).toBe(404);
    expect((await api.post(`${V}/portal/vendor/claims/${c.id}/answer`).set(b.auth).send({ answer: 'acknowledged' })).status).toBe(404);
    expect((await api.get(`${V}/procure/claims`).set(a.auth)).status).toBe(403); // a portal login is not staff
    const seen = ok(await api.get(`${V}/portal/vendor/claims/${c.id}`).set(a.auth));
    expect(seen).toMatchObject({ number: c.number, lines: [{ serials: ['S-3', 'S-4'] }, { qty: 3 }] });
    expect(seen.vendor).toBeUndefined();
    expect(seen.createdByName).toBe('');
    expect(seen.history).toMatchObject([{ by: 'company', byName: '', action: 'raised' }]);

    // A dispute needs a reason; it may then acknowledge it. Staff are told.
    expect((await api.post(`${V}/portal/vendor/claims/${c.id}/answer`).set(a.auth).send({ answer: 'disputed' })).status).toBe(422);
    expect(ok(await api.post(`${V}/portal/vendor/claims/${c.id}/answer`).set(a.auth).send({ answer: 'disputed', note: 'We packed four' }))).toMatchObject({ state: 'disputed', answer: 'disputed', vendorNote: 'We packed four' });
    expect(ok(await api.post(`${V}/portal/vendor/claims/${c.id}/answer`).set(a.auth).send({ answer: 'acknowledged', note: 'Found them in our store' }))).toMatchObject({ state: 'acknowledged' });
    expect(await Notification.countDocuments({ tenantId, userId: org.user.id, type: 'vendor.claim' })).toBe(2);

    // Goods that did not come were never billed: no debit note for a shortage.
    expect(msg(await act(c.id, 'debit-note'))).toMatch(/never billed/);

    // The replacement: one camera and the three rolls, received against the claim (they count on the order).
    const stock = await stockOf(cam);
    expect((await act(c.id, 'replacement', { items: [{ lineId: cableLine.id, qty: 4 }] })).status).toBe(400); // only 3 to come
    let r = ok(await act(c.id, 'replacement', { items: [{ lineId: camLine.id, qty: 1, serials: ['S-3'] }, { lineId: cableLine.id, qty: 3 }], challanNo: 'R-1' }));
    expect(r).toMatchObject({ state: 'acknowledged', lines: [{ replaced: 1 }, { replaced: 3 }], replacements: [{ number: expect.stringMatching(/^GRN\//) }] });
    expect(await stockOf(cam)).toBe(stock + 1);
    const rep = await GoodsReceipt.findOne({ tenantId, _id: r.replacements[0].id }).lean();
    expect(String(rep.claimId)).toBe(c.id);
    expect((await GoodsReceipt.findOne({ tenantId, _id: grnId }).lean()).missing).toEqual(['S-4']);

    // S-4 turns up on an ordinary receipt: the claim is settled by it.
    ok(await receive(po.id, { items: [{ lineId: camLine.id, qty: 1, serials: ['S-4'] }] }));
    r = await claim(c.id);
    expect(r).toMatchObject({ state: 'settled', settledBy: 'replacement', answer: 'acknowledged', lines: [{ replaced: 2 }, { replaced: 3 }] });
    expect(r.replacements).toHaveLength(2);
    expect(r.history.map((h) => h.action)).toEqual(['raised', 'disputed', 'acknowledged', 'replacement received', 'settled: the goods came']);
    expect((await act(c.id, 'cancel', { note: 'Too late' })).status).toBe(409);
    expect((await api.post(`${V}/portal/vendor/claims/${c.id}/answer`).set(a.auth).send({ answer: 'disputed', note: 'Changed our mind' })).status).toBe(409);
    const order2 = ok(await api.get(`${V}/procure/orders/${po.id}`).set(org.auth));
    expect(order2.items.map((i) => i.received)).toEqual([4, 10]);
  });

  it('a shortage closed as not coming is never billed; a claim cancelled can be raised again; two claims at once claim once', async () => {
    const po = await order([{ productId: cable.id, qty: 5, unitPrice: 200, gstRate: 18 }]);
    const line = po.items[0];
    const shipment = ok(await dispatch(po.id, [{ lineId: line.id, qty: 5 }])).shipments[0];
    const grnId = ok(await receive(po.id, { shipmentId: shipment.id, items: [{ lineId: line.id, qty: 4 }] })).receipts[0].id;

    // Raised and withdrawn; then raised again (twice at once: once).
    const first = ok(await raise({ receiptId: grnId, kind: 'shortage', lines: [{ lineId: line.id, qty: 1 }] }), 201);
    expect((await act(first.id, 'cancel', { note: 'x' })).status).toBe(422); // a reason, three letters at least
    expect(ok(await act(first.id, 'cancel', { note: 'Counted again: one roll was behind the door' }))).toMatchObject({ state: 'cancelled' });
    expect(await Notification.countDocuments({ tenantId, userId: a.id, type: 'portal.claim', title: `${first.number} withdrawn` })).toBe(1);
    const both = await Promise.all([1, 2].map(() => raise({ receiptId: grnId, kind: 'shortage', lines: [{ lineId: line.id, qty: 1 }] })));
    expect(both.map((x) => x.status).sort()).toEqual([201, 400]);
    const c = both.find((x) => x.status === 201).body.data;

    // Not coming: settled, and the bill is for the four that came.
    expect((await act(c.id, 'short', { note: 'ok' })).status).toBe(422);
    expect(ok(await act(c.id, 'short', { note: 'Vendor out of stock: not sending it' }))).toMatchObject({ state: 'settled', settledBy: 'short' });
    expect((await act(c.id, 'replacement', { items: [{ lineId: line.id, qty: 1 }] })).status).toBe(409);
    ok(await api.post(`${V}/procure/orders/${po.id}/bill`).set(org.auth).send({ billNo: 'CV-77' }), 201);
    const bill = await Purchase.findOne({ tenantId, orderId: po.id }).lean();
    expect(bill.totals.grandTotal).toBe(withGst(line.unitPrice, 4));
  });

  it('damage: units in quarantine claimed with the photos, a debit note waiting for approval settles it, goods sent back never go out, a replacement comes in free', async () => {
    const po = await order([{ productId: cam.id, qty: 3, unitPrice: 1000, gstRate: 18 }, { productId: cable.id, qty: 10, unitPrice: 200, gstRate: 18 }]);
    const [camLine, cableLine] = po.items;
    const shipment = ok(await dispatch(po.id, [{ lineId: camLine.id, qty: 3, serials: ['D-1', 'D-2', 'D-3'] }, { lineId: cableLine.id, qty: 10 }])).shipments[0];
    const grnId = ok(await receive(po.id, { inspection: true, shipmentId: shipment.id, items: [{ lineId: camLine.id, qty: 3, serials: ['D-1', 'D-2', 'D-3'] }, { lineId: cableLine.id, qty: 10 }] })).receipts[0].id;
    const photo = ok(await api.post(`${V}/files`).set(org.auth).field('purpose', 'grn.photo').attach('file', PNG, { filename: 'cracked.png', contentType: 'image/png' }), 201);
    ok(await inspect(grnId, {
      units: [{ serial: 'D-1', result: 'passed' }, { serial: 'D-2', result: 'damaged', reason: 'Cracked lens' }, { serial: 'D-3', result: 'damaged', reason: 'Dead on arrival' }],
      lines: [{ lineId: cableLine.id, passed: 9, damaged: 1, reason: 'Crushed' }], fileIds: [photo.id],
    }));
    const camStock = await stockOf(cam);

    // Checked: only units in quarantine, not more than was damaged.
    expect(msg(await raise({ receiptId: grnId, kind: 'damage', lines: [{ lineId: camLine.id, serials: ['D-1'] }] }))).toMatch(/Not in quarantine: D-1/);
    expect(msg(await raise({ receiptId: grnId, kind: 'damage', lines: [{ lineId: cableLine.id, qty: 2 }] }))).toMatch(/up to 1/);
    expect(msg(await raise({ receiptId: grnId, kind: 'damage', lines: [{ lineId: camLine.id, qty: 1 }] }))).toMatch(/claim the units in quarantine/);
    expect(msg(await raise({ receiptId: grnId, kind: 'shortage', lines: [{ lineId: camLine.id, serials: ['D-2'] }] }))).toMatch(/Not missing/);

    const c1 = ok(await raise({ receiptId: grnId, kind: 'damage', lines: [{ lineId: camLine.id, serials: ['D-2'] }, { lineId: cableLine.id, qty: 1 }] }), 201);
    expect(c1).toMatchObject({ kind: 'damage', amount: withGst(camLine.unitPrice, 1) + withGst(cableLine.unitPrice, 1), files: [{ name: 'cracked.png' }] });
    expect(c1.files[0].url).toMatch(/\/files\/.+\/raw\?/);
    expect(await kinds('D-2')).toEqual(['purchased', 'quarantined', 'vendor_claim']);
    // The vendor sees the inspection's photos of its goods.
    expect(ok(await api.get(`${V}/portal/vendor/claims/${c1.id}`).set(a.auth)).files).toMatchObject([{ name: 'cracked.png', url: expect.any(String) }]);
    const c2 = ok(await raise({ receiptId: grnId, kind: 'damage', lines: [{ lineId: camLine.id, serials: ['D-3'] }] }), 201);

    // The order is billed for all that arrived (damaged goods were received).
    ok(await api.post(`${V}/procure/orders/${po.id}/bill`).set(org.auth).send({ billNo: 'CV-88' }), 201);
    const bill = await Purchase.findOne({ tenantId, orderId: po.id }).lean();
    expect(bill.totals.grandTotal).toBe(withGst(camLine.unitPrice, 3) + withGst(cableLine.unitPrice, 10));

    // Finance records the debit note: it waits for the Super Admin, and the claim with it.
    let r = ok(await act(c1.id, 'debit-note', { reason: 'Lens cracked and a roll crushed' }, finance));
    expect(r).toMatchObject({ state: 'open', debitNote: { status: 'pending', amount: c1.amount } });
    expect(ok(await api.get(`${V}/procure/claims?state=active`).set(org.auth)).items.find((x) => x.id === c1.id).waitingNote).toBe(true);
    expect(msg(await act(c1.id, 'debit-note', {}, finance))).toMatch(/already/);
    expect(msg(await act(c1.id, 'replacement', { items: [{ lineId: camLine.id, qty: 1, serials: ['N-1'] }] }))).toMatch(/debit note is settling/);
    expect(msg(await act(c1.id, 'cancel', { note: 'Changed our mind' }))).toMatch(/Cancel the debit note/);
    expect((await Purchase.findOne({ tenantId, _id: bill._id }).lean()).amountPaid).toBe(0);

    // Approved: the claim is settled and the note comes off the bill.
    ok(await api.post(`${V}/procure/vendor-notes/${r.debitNote.id}/approve`).set(org.auth));
    r = await claim(c1.id);
    expect(r).toMatchObject({ state: 'settled', settledBy: 'debit_note', debitNote: { status: 'approved' } });
    expect((await Purchase.findOne({ tenantId, _id: bill._id }).lean()).amountPaid).toBe(c1.amount);
    // The note cancelled: the claim is open again; recorded again by the Super Admin, approved at once.
    ok(await api.post(`${V}/procure/vendor-notes/${r.debitNote.id}/cancel`).set(org.auth).send({ note: 'Wrong amount' }));
    expect(await claim(c1.id)).toMatchObject({ state: 'open', settledBy: null, debitNote: null });
    r = ok(await act(c1.id, 'debit-note', { amount: 1000, reason: 'Agreed with the vendor' }));
    expect(r).toMatchObject({ state: 'settled', settledBy: 'debit_note', debitNote: { status: 'approved', amount: 100000 } });
    expect(await VendorPayment.countDocuments({ tenantId, noteId: r.debitNote.id, deletedAt: null })).toBe(1);

    // The damaged goods go back to the vendor: never sent to a partner after that.
    r = ok(await act(c1.id, 'return', { carrier: 'Blue Dart', trackingNo: 'BD-123' }));
    expect(r).toMatchObject({ returnInfo: { carrier: 'Blue Dart', trackingNo: 'BD-123' }, lines: [{ returned: 1 }, { returned: 1 }] });
    expect((await unit('D-2')).status).toBe('vendor_returned');
    expect(await kinds('D-2')).toEqual(['purchased', 'quarantined', 'vendor_claim', 'returned_to_vendor']);
    expect((await act(c1.id, 'return', { carrier: 'Blue Dart' })).status).toBe(409);
    const out = await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: dist.id, lines: [{ productId: cam.id, qty: 1, serials: ['D-2'] }] });
    expect(out.status).toBe(409);
    expect(msg(out)).toMatch(/Sent back to the vendor: D-2/);

    // D-3 sent back and repaired: it comes back as the replacement, free, and through inspection.
    ok(await act(c2.id, 'return', { carrier: 'Road transport' }));
    expect(msg(await act(c2.id, 'cancel', { note: 'Changed our mind' }))).toMatch(/sent back to the vendor/);
    r = ok(await act(c2.id, 'replacement', { inspection: true, items: [{ lineId: camLine.id, qty: 1, serials: ['d-3'] }] }));
    expect(r).toMatchObject({ state: 'settled', settledBy: 'replacement', lines: [{ replaced: 1 }], replacements: [{ inspection: true, state: 'inspecting' }] });
    expect(await unit('D-3')).toMatchObject({ status: 'inspection', quality: { state: 'pending' } });
    expect(String((await unit('D-3')).receiptId)).toBe(r.replacements[0].id);
    const o = ok(await api.get(`${V}/procure/orders/${po.id}`).set(org.auth));
    expect(o.items[0].received).toBe(3); // free: not counted on the order again
    expect(o.status).toBe('billed'); // and nothing more to bill
    ok(await inspect(r.replacements[0].id, { units: [{ serial: 'D-3', result: 'passed' }] }));
    expect(await stockOf(cam)).toBe(camStock + 1);
    expect(await kinds('D-3')).toEqual(['purchased', 'quarantined', 'vendor_claim', 'returned_to_vendor', 'purchased', 'inspected']);
    expect((await act(c2.id, 'replacement', { items: [{ lineId: camLine.id, qty: 1, serials: ['N-2'] }] })).status).toBe(409);
  });
});
