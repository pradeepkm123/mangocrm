import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Product } from '../src/models/index.js';
import { DispatchSerial, GoodsReceipt } from '../src/modules/procure/models.js';
import { SerialEvent, SerialUnit } from '../src/modules/partners/model.js';

/**
 * Goods receipt with inspection (docs/VENDOR_SCM_PLAN.md phase 4; CHANNEL_NETWORK_PLAN phase E1):
 * serials scanned at the receipt against the vendor's dispatch list, nothing in stock until it
 * passes, damaged units in quarantine, and only units the company holds and passed can be sent.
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

async function login(org, path, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/${path}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { id: add.login.id, auth: bearer(acc.accessToken) };
}

describe('goods receipt with inspection: serials against the vendor list, stock only for what passes, quarantine', () => {
  let org, tenantId, vendor, a, cam, cable, dist, D, sales, technician;
  const order = async (items) => {
    const po = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, terms: 'credit', items }), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${po.id}/accept`).set(a.auth));
    return po;
  };
  const dispatch = (id, lines) => api.post(`${V}/portal/vendor/orders/${id}/dispatch`).set(a.auth).send({ carrier: 'Road transport', lines });
  const receive = (id, body, who = org) => api.post(`${V}/procure/orders/${id}/receive`).set(who.auth).send(body);
  const inspect = (id, body, who = org) => api.post(`${V}/procure/receipts/${id}/inspect`).set(who.auth).send(body);
  const stockOf = async (p) => (await Product.findOne({ tenantId, _id: p.id }).select('stock').lean()).stock;
  const unit = (serial) => SerialUnit.findOne({ tenantId, serial }).lean();
  const send = (serials) => api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: dist.id, lines: [{ productId: cam.id, qty: serials.length, serials }] });

  beforeAll(async () => {
    org = await newOrg('Inspection');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Camera Vendor', phone: '9840075001', creditDays: 30 }), 201);
    a = await login(org, `vendor/${vendor.id}`, 'Person at the vendor');
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Dome Camera', price: 2500, purchasePrice: 1000, gstRate: 18, trackStock: true, openingStock: 0, brand: 'Brand K' }), 201);
    cable = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Cable roll', price: 500, purchasePrice: 200, gstRate: 18, trackStock: true, openingStock: 0 }), 201);
    const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Distributor North', phone: '9840075002', company: 'Distributor North' }), 201);
    dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind: 'distributor' }), 201);
    D = await login(org, `network/${dist.id}`, 'Distributor person');
    sales = await addMember(org, 'sales_executive');
    technician = await addMember(org, 'technician');
    await Promise.all([DispatchSerial.init(), SerialUnit.init()]);
  });

  it('scanned against the dispatch, inspected in steps, passed into stock, damaged into quarantine; only passed units are sent', async () => {
    const po = await order([{ productId: cam.id, qty: 5, unitPrice: 1000, gstRate: 18 }, { productId: cable.id, qty: 10, unitPrice: 200, gstRate: 18 }]);
    const [camLine, cableLine] = po.items;
    const shipment = ok(await dispatch(po.id, [{ lineId: camLine.id, qty: 4, serials: ['K-1', 'K-2', 'K-3', 'K-4'] }])).shipments[0];
    const other = await order([{ productId: cam.id, qty: 1, unitPrice: 1000, gstRate: 18 }]);
    ok(await dispatch(other.id, [{ lineId: other.items[0].id, qty: 1, serials: ['K-9'] }]));
    await SerialUnit.create({ tenantId, serial: 'REG-9', name: 'Dome Camera', status: 'returned' });

    // Checked before anything is saved.
    expect((await receive(po.id, { items: [{ lineId: camLine.id, qty: 3, serials: ['K-1', 'K-2'] }] })).status).toBe(400);
    const twice = await receive(po.id, { items: [{ lineId: camLine.id, qty: 2, serials: ['K-1', ' k-1 '] }] });
    expect(twice.status).toBe(400);
    expect(msg(twice)).toMatch(/Scanned twice: K-1/);
    const held = await receive(po.id, { items: [{ lineId: camLine.id, qty: 1, serials: ['reg-9'] }] });
    expect(held.status).toBe(409);
    expect(msg(held)).toMatch(/serial register: REG-9/);
    const elsewhere = await receive(po.id, { items: [{ lineId: camLine.id, qty: 1, serials: ['K-9'] }] });
    expect(elsewhere.status).toBe(409);
    expect(msg(elsewhere)).toContain(other.number);
    expect((await receive(po.id, { items: [{ lineId: cableLine.id, qty: 1, serials: ['K-1'] }] })).status).toBe(400); // listed for the camera
    expect((await receive(po.id, { items: [{ lineId: camLine.id, qty: 1 }], shipmentId: other.id })).status).toBe(400); // not this order's dispatch
    expect(await GoodsReceipt.countDocuments({ tenantId, orderId: po.id })).toBe(0);

    // Received for inspection with the vendor's dispatch: K-4 did not come, X-5 came unlisted.
    const after = ok(await receive(po.id, {
      inspection: true, shipmentId: shipment.id, challanNo: 'DC-11',
      items: [{ lineId: camLine.id, qty: 4, serials: ['k-1', 'K-2', ' k-3 ', 'X-5'], batch: 'B-7' }, { lineId: cableLine.id, qty: 10 }],
    }));
    expect(after.items.find((i) => i.id === camLine.id).received).toBe(4);
    expect(after.receipts).toMatchObject([{ inspection: true, state: 'inspecting', missing: 1, unexpected: 1, items: [{ name: 'Dome Camera', qty: 4, batch: 'B-7', passed: 0, damaged: 0 }, { qty: 10, passed: 0 }] }]);
    const grnId = after.receipts[0].id;
    expect(await stockOf(cam)).toBe(0); // nothing in stock until it passes
    expect(await stockOf(cable)).toBe(0);
    expect(await DispatchSerial.findOne({ tenantId, serial: 'K-4' }).lean()).toMatchObject({ status: 'missing', live: false });
    expect(await DispatchSerial.countDocuments({ tenantId, orderId: po.id, status: 'received', receiptId: grnId })).toBe(3);
    expect(await unit('K-3')).toMatchObject({ status: 'inspection', ownerId: null, batch: 'B-7', brand: 'Brand K', quality: { state: 'pending' } });
    expect(String((await unit('X-5')).vendorId)).toBe(vendor.id);
    const list = ok(await api.get(`${V}/procure/receipts?state=inspecting`).set(org.auth));
    expect(list).toMatchObject({ total: 1, waiting: 1, items: [{ id: grnId, orderNumber: po.number, vendor: 'Camera Vendor', qty: 14, pending: 14, items: [{ serialCount: 4 }, { serialCount: 0 }] }] });
    const full = ok(await api.get(`${V}/procure/receipts/${grnId}`).set(sales.auth)); // seeing stock is enough to read it
    expect(full).toMatchObject({ missingSerials: ['K-4'], unexpectedSerials: ['X-5'], shipmentId: shipment.id, challanNo: 'DC-11' });

    // Waiting for inspection: not sent.
    const early = await send(['K-1']);
    expect(early.status).toBe(409);
    expect(msg(early)).toMatch(/Waiting for inspection: K-1/);

    // Who may inspect, and what is refused.
    expect((await inspect(grnId, { units: [{ serial: 'K-1', result: 'passed' }] }, sales)).status).toBe(403);
    expect((await api.get(`${V}/procure/receipts`).set(technician.auth)).status).toBe(403);
    const photo = ok(await api.post(`${V}/files`).set(org.auth).field('purpose', 'grn.photo').attach('file', PNG, { filename: 'crack.png', contentType: 'image/png' }), 201);
    const pdf = ok(await api.post(`${V}/files`).set(org.auth).field('purpose', 'grn.photo').attach('file', Buffer.from('%PDF-1.4\n'), { filename: 'x.pdf', contentType: 'application/pdf' }), 201);
    expect(msg(await inspect(grnId, { units: [{ serial: 'K-2', result: 'damaged', reason: 'Cracked' }], fileIds: [pdf.id] }))).toMatch(/photos/);
    expect((await inspect(grnId, { units: [{ serial: 'K-2', result: 'damaged' }] })).status).toBe(400); // no reason
    expect(msg(await inspect(grnId, { units: [{ serial: 'K-4', result: 'passed' }] }))).toMatch(/Not on GRN/);
    expect((await inspect(grnId, { lines: [{ lineId: camLine.id, passed: 1 }] })).status).toBe(400); // serial lines go unit by unit
    expect((await inspect(grnId, { lines: [{ lineId: cableLine.id, passed: 11 }] })).status).toBe(400);

    // First step: one camera passed, one damaged with a photo, 8 cable rolls passed.
    let r = ok(await inspect(grnId, { units: [{ serial: 'K-1', result: 'passed' }, { serial: 'k-2', result: 'damaged', reason: 'Cracked dome' }], lines: [{ lineId: cableLine.id, passed: 8 }], fileIds: [photo.id], note: 'First pallet' }));
    expect(r).toMatchObject({ state: 'inspecting', passed: 9, damaged: 1, pending: 4 });
    expect(await stockOf(cam)).toBe(1);
    expect(await stockOf(cable)).toBe(8);
    expect((await inspect(grnId, { units: [{ serial: 'K-1', result: 'passed' }] })).status).toBe(409); // decided already
    expect(msg(await inspect(grnId, { lines: [{ lineId: cableLine.id, passed: 3 }] }))).toMatch(/only 2 left/);

    // The rest: the receipt is done.
    r = ok(await inspect(grnId, { units: [{ serial: 'K-3', result: 'passed' }, { serial: 'X-5', result: 'passed' }], lines: [{ lineId: cableLine.id, passed: 1, damaged: 1, reason: 'Cut through' }] }));
    expect(r).toMatchObject({ state: 'done', passed: 12, damaged: 2, pending: 0, inspectedByName: expect.any(String) });
    expect(r.inspections).toMatchObject([{ passed: 9, damaged: 1, note: 'First pallet' }, { passed: 3, damaged: 1 }]);
    expect(await stockOf(cam)).toBe(3);
    expect(await stockOf(cable)).toBe(9);
    expect((await inspect(grnId, { lines: [{ lineId: cableLine.id, passed: 1 }] })).status).toBe(409);
    const camItem = r.items.find((i) => i.lineId === camLine.id);
    expect(camItem).toMatchObject({ passed: 3, damaged: 1 });
    expect(camItem.units.find((u) => u.serial === 'K-2')).toMatchObject({ status: 'quarantined', result: 'damaged', reason: 'Cracked dome', files: [{ name: 'crack.png' }] });
    expect(camItem.units.find((u) => u.serial === 'K-2').files[0].url).toMatch(/\/files\/.+\/raw\?/);
    expect(r.items.find((i) => i.lineId === cableLine.id)).toMatchObject({ passed: 9, damaged: 1, reason: 'Cut through' });
    const k2 = await unit('K-2');
    expect((await SerialEvent.find({ tenantId, unitId: k2._id }).sort({ at: 1, _id: 1 }).lean()).map((e) => e.kind)).toEqual(['purchased', 'quarantined']);

    // Only passed units the company holds go out; the history before that stays the company's.
    const bad = await send(['K-2']);
    expect(bad.status).toBe(409);
    expect(msg(bad)).toMatch(/Failed inspection and in quarantine: K-2/);
    const sale = ok(await send(['K-1']), 201);
    ok(await api.post(`${V}/partners/transfers/${sale.id}/dispatch`).set(org.auth).send({}));
    expect(await unit('K-1')).toMatchObject({ status: 'in_transit', ownerId: null, quality: { state: 'passed' } });
    expect(String((await unit('K-1')).vendorId)).toBe(vendor.id);
    const mine = ok(await api.get(`${V}/portal/trade/serials/K-1`).set(D.auth));
    expect(mine.events.map((e) => e.kind)).toEqual(['sent']);
    const staff = ok(await api.get(`${V}/partners/serials/K-1`).set(org.auth));
    // Staff also see the vendor's steps before it arrived (phase 7: worked out from the order, never sent to partners).
    expect(staff.events.map((e) => e.kind)).toEqual(['ordered', 'vendor_confirmed', 'vendor_listed', 'purchased', 'inspected', 'sent']);
    expect((await send(['K-1'])).status).toBe(409); // out with the distributor now
  });

  it('a plain receipt with serials goes into stock at once; a serial counted missing arrives later; two inspections at once decide once', async () => {
    const po = await order([{ productId: cam.id, qty: 3, unitPrice: 1000, gstRate: 18 }]);
    const line = po.items[0];
    const shipment = ok(await dispatch(po.id, [{ lineId: line.id, qty: 3, serials: ['L-1', 'L-2', 'L-3'] }])).shipments[0];
    const before = await stockOf(cam);

    // Two of the three came: into stock at once, L-3 missing.
    let v = ok(await receive(po.id, { shipmentId: shipment.id, items: [{ lineId: line.id, qty: 2, serials: ['L-1', 'L-2'] }] }));
    expect(v.receipts).toMatchObject([{ inspection: false, state: 'done', missing: 1, items: [{ passed: null }] }]);
    expect(await stockOf(cam)).toBe(before + 2);
    expect(await unit('L-1')).toMatchObject({ status: 'in_stock', ownerId: null });
    expect((await unit('L-1')).quality?.state).toBeUndefined();
    expect((await DispatchSerial.findOne({ tenantId, serial: 'L-3' }).lean()).status).toBe('missing');

    // L-3 turns up: received after all, and no longer missing on the first receipt.
    v = ok(await receive(po.id, { items: [{ lineId: line.id, qty: 1, serials: ['L-3'] }] }));
    expect(v.receipts.map((x) => x.missing)).toEqual([0, 0]);
    expect(v.receipts[1].unexpected).toBe(0);
    expect(await DispatchSerial.findOne({ tenantId, serial: 'L-3' }).lean()).toMatchObject({ status: 'received', live: true });
    expect(await stockOf(cam)).toBe(before + 3);

    // An order the vendor listed no serials on: what is scanned is not "unexpected".
    const plain = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, terms: 'credit', items: [{ productId: cam.id, qty: 2, unitPrice: 1000, gstRate: 18 }] }), 201);
    v = ok(await receive(plain.id, { inspection: true, items: [{ lineId: plain.items[0].id, qty: 2, serials: ['P-1', 'P-2'] }] }));
    expect(v.receipts[0]).toMatchObject({ unexpected: 0, missing: 0, state: 'inspecting' });
    const grnId = v.receipts[0].id;

    // The same unit decided twice at the same moment: once.
    const both = await Promise.all([
      inspect(grnId, { units: [{ serial: 'P-1', result: 'passed' }] }),
      inspect(grnId, { units: [{ serial: 'P-1', result: 'damaged', reason: 'Scratched' }] }),
    ]);
    expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
    expect((await unit('P-1')).status).toMatch(/^(in_stock|quarantined)$/);
    const stock = await stockOf(cam);
    expect(stock).toBe(before + 3 + ((await unit('P-1')).status === 'in_stock' ? 1 : 0));
  });
});
