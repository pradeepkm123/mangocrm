import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { eventsSaved } from '../src/jobs/events.js';
import { BusinessEvent, Product, StockMove } from '../src/models/index.js';
import { Purchase } from '../src/modules/billing-plus/model.js';
import { PurchaseOrder, PurchaseRequest } from '../src/modules/procure/models.js';
import { ApprovalRequest } from '../src/modules/assist/models.js';

useTestApp();

const V = '/api/v1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function settled(tenantId) {
  await eventsSaved();
  for (let i = 0; i < 80; i++) {
    if (!(await BusinessEvent.exists({ tenantId, status: 'pending', nextAt: { $lte: new Date() } }))) return;
    await sleep(50);
  }
}

describe('buying: request → order → goods receipt → vendor bill', () => {
  let org, tenantId, tech, finance, vendor, cam, cable;
  beforeAll(async () => {
    org = await newOrg('Buying');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    tech = await addMember(org, 'technician');
    finance = await addMember(org, 'finance');
    vendor = (await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Cable Depot', phone: '9840075555' })).body.data;
    cam = (await api.post(`${V}/products`).set(org.auth).send({ name: 'Dome Camera', price: 2500, purchasePrice: 1500, gstRate: 18, trackStock: true, openingStock: 2, lowStockAt: 4 })).body.data;
    cable = (await api.post(`${V}/products`).set(org.auth).send({ name: 'CAT6 Cable', unit: 'Box', price: 4000, gstRate: 18, trackStock: true, openingStock: 0 })).body.data;
  });

  it('each document links to the one before and after it; stock and payables match the documents', async () => {
    // Asking needs a reason to approve, and the person who asked does not approve it.
    const pr = await api.post(`${V}/procure/requests`).set(finance.auth).send({ items: [{ productId: cam.id, qty: 10 }, { productId: cable.id, qty: 2, note: 'For the new site' }], reason: 'Stock for the school job' });
    expect(pr.status).toBe(201);
    expect(pr.body.data).toMatchObject({ number: expect.stringMatching(/^PR\/\d{4}-\d{2}\/0001$/), status: 'pending', requestedByName: expect.any(String) });
    const prId = pr.body.data.id;
    expect((await api.post(`${V}/procure/requests/${prId}/decide`).set(finance.auth).send({ approve: true })).status).toBe(403);
    expect((await api.post(`${V}/procure/requests/${prId}/decide`).set(tech.auth).send({ approve: true })).status).toBe(403);
    // Ordering needs it approved first.
    const early = await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, requestIds: [prId], items: [{ productId: cam.id, qty: 10, unitPrice: 1400 }] });
    expect(early.status).toBe(409);
    expect((await api.post(`${V}/procure/requests/${prId}/decide`).set(org.auth).send({ approve: true })).body.data.status).toBe('approved');

    const po = await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, requestIds: [prId], expectedAt: '2027-01-05', items: [{ productId: cam.id, qty: 10, unitPrice: 1400, gstRate: 18 }, { productId: cable.id, qty: 2, unitPrice: 3000, gstRate: 18 }] });
    expect(po.status).toBe(201);
    const order = po.body.data;
    expect(order).toMatchObject({ number: expect.stringMatching(/^PO\//), status: 'open', totals: { taxable: 2000000, tax: 360000, grandTotal: 2360000 }, requests: [{ id: prId, status: 'ordered' }] });
    expect((await PurchaseRequest.findOne({ tenantId, _id: prId }).lean()).orderId.toString()).toBe(order.id);
    const [camLine, cableLine] = order.items;

    // Goods arrive in two lots; never more than ordered.
    expect((await api.post(`${V}/procure/orders/${order.id}/receive`).set(org.auth).send({ items: [{ lineId: camLine.id, qty: 11 }] })).status).toBe(400);
    const first = await api.post(`${V}/procure/orders/${order.id}/receive`).set(org.auth).send({ items: [{ lineId: camLine.id, qty: 6 }], challanNo: 'DC-77' });
    expect(first.body.data).toMatchObject({ status: 'partly_received', receipts: [{ number: expect.stringMatching(/^GRN\//), challanNo: 'DC-77' }] });
    expect((await Product.findOne({ tenantId, _id: cam.id }).lean()).stock).toBe(8);
    // An order with goods in cannot be cancelled.
    expect((await api.post(`${V}/procure/orders/${order.id}/cancel`).set(org.auth)).status).toBe(409);

    // The bill so far: what arrived, at the order's price; no stock of its own.
    const b1 = await api.post(`${V}/procure/orders/${order.id}/bill`).set(org.auth).send({ billNo: 'CD/1001' });
    expect(b1.status).toBe(201);
    expect(b1.body.data.bill.grandTotal).toBe(Math.round(6 * 140000 * 1.18));
    expect((await Product.findOne({ tenantId, _id: cam.id }).lean()).stock).toBe(8);
    expect((await api.post(`${V}/procure/orders/${order.id}/bill`).set(org.auth).send({})).status).toBe(409);

    const second = await api.post(`${V}/procure/orders/${order.id}/receive`).set(org.auth).send({ items: [{ lineId: camLine.id, qty: 4 }, { lineId: cableLine.id, qty: 2 }] });
    expect(second.body.data.status).toBe('received');
    const b2 = await api.post(`${V}/procure/orders/${order.id}/bill`).set(org.auth).send({ billNo: 'CD/1002' });
    expect(b2.body.data.order).toMatchObject({ status: 'billed', bills: [expect.objectContaining({ number: expect.stringMatching(/^PUR\//) }), expect.objectContaining({})] });

    // Stock: opening + what the receipts brought in, one move per product per receipt.
    expect((await Product.findOne({ tenantId, _id: cam.id }).lean()).stock).toBe(12);
    expect((await Product.findOne({ tenantId, _id: cable.id }).lean()).stock).toBe(2);
    const moves = await StockMove.find({ tenantId, 'ref.kind': 'GoodsReceipt' }).lean();
    expect(moves.reduce((a, m) => a + m.qty, 0)).toBe(12);
    expect(await StockMove.countDocuments({ tenantId, 'ref.kind': 'Purchase' })).toBe(0);
    // Payable: the two bills add up to the whole order.
    const bills = await Purchase.find({ tenantId, orderId: order.id }).lean();
    expect(bills.reduce((a, b) => a + b.totals.grandTotal, 0)).toBe(Math.round(10 * 140000 * 1.18) + Math.round(2 * 300000 * 1.18));
    const vendors = (await api.get(`${V}/billing/vendors`).set(org.auth)).body.data;
    expect(vendors.find((v) => v.id === vendor.id).balance).toBe(bills.reduce((a, b) => a + b.totals.grandTotal, 0));
    // The bill's own page shows it is for the order.
    expect((await api.get(`${V}/billing/purchases/${bills[0]._id}`).set(org.auth)).body.data.orderId).toBe(order.id);
  });

  it('at the same moment: a request is decided once, ordered once, and the goods billed once', async () => {
    const ask = async () => (await api.post(`${V}/procure/requests`).set(finance.auth).send({ items: [{ productId: cam.id, qty: 2 }] })).body.data;
    // Two approvers at once: one decision stands.
    const pr = await ask();
    const decide = await Promise.all([true, false].map((approve) => api.post(`${V}/procure/requests/${pr.id}/decide`).set(org.auth).send({ approve, note: 'At once' })));
    expect(decide.map((r) => r.status).sort()).toEqual([200, 409]);
    const stood = decide.find((r) => r.status === 200).body.data.status;
    expect((await PurchaseRequest.findOne({ tenantId, _id: pr.id }).lean()).status).toBe(stood);

    // Two orders for one approved request at once: one order is made.
    const pr2 = await ask();
    await api.post(`${V}/procure/requests/${pr2.id}/decide`).set(org.auth).send({ approve: true });
    const body = { vendorId: vendor.id, requestIds: [pr2.id], items: [{ productId: cam.id, qty: 2, unitPrice: 1400, gstRate: 18 }] };
    const orders = await Promise.all([1, 2].map(() => api.post(`${V}/procure/orders`).set(org.auth).send(body)));
    expect(orders.map((r) => r.status).sort()).toEqual([201, 409]);
    const order = orders.find((r) => r.status === 201).body.data;
    expect((await PurchaseOrder.find({ tenantId, requestIds: pr2.id }).lean()).map((o) => String(o._id))).toEqual([order.id]);

    // The goods arrive; two "record the bill" clicks at once make one bill.
    await api.post(`${V}/procure/orders/${order.id}/receive`).set(org.auth).send({ items: [{ lineId: order.items[0].id, qty: 2 }] });
    const bills = await Promise.all([1, 2].map((n) => api.post(`${V}/procure/orders/${order.id}/bill`).set(org.auth).send({ billNo: `RACE/${n}` })));
    expect(bills.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await Purchase.countDocuments({ tenantId, orderId: order.id })).toBe(1);
  });

  it('a request that was not approved needs a reason; another company sees none of it', async () => {
    const pr = (await api.post(`${V}/procure/requests`).set(finance.auth).send({ items: [{ name: 'Ladder (8 ft)', qty: 1 }] })).body.data;
    expect((await api.post(`${V}/procure/requests/${pr.id}/decide`).set(org.auth).send({ approve: false })).status).toBe(400);
    expect((await api.post(`${V}/procure/requests/${pr.id}/decide`).set(org.auth).send({ approve: false, note: 'We have one at the office' })).body.data.status).toBe('rejected');
    const other = await newOrg('Elsewhere');
    await setOrgPlan(other, 'enterprise');
    expect((await api.get(`${V}/procure/requests`).set(other.auth)).body.data).toEqual([]);
    expect((await api.get(`${V}/procure/orders`).set(other.auth)).body.data).toEqual([]);
    expect((await api.post(`${V}/procure/requests/${pr.id}/decide`).set(other.auth).send({ approve: true })).status).toBe(404);
    // A technician without buying rights sees only their own requests and cannot order.
    expect((await api.post(`${V}/procure/orders`).set(tech.auth).send({ vendorId: vendor.id, items: [{ name: 'x', qty: 1, unitPrice: 1 }] })).status).toBe(403);
  });

  it('the reorder list shows what is low and what is already on order', async () => {
    const low = (await api.post(`${V}/products`).set(org.auth).send({ name: 'Power Adapter', price: 300, gstRate: 18, trackStock: true, openingStock: 1, lowStockAt: 5, reorderQty: 20, vendorId: vendor.id })).body.data;
    let list = (await api.get(`${V}/procure/reorder`).set(org.auth)).body.data;
    expect(list.find((r) => r.productId === low.id)).toMatchObject({ stock: 1, onOrder: 0, suggest: 20, vendorName: 'Cable Depot' });
    await api.post(`${V}/procure/requests`).set(org.auth).send({ items: [{ productId: low.id, qty: 15 }] });
    list = (await api.get(`${V}/procure/reorder`).set(org.auth)).body.data;
    expect(list.find((r) => r.productId === low.id)).toMatchObject({ onOrder: 15, suggest: 5, onOrderIn: [expect.stringMatching(/^PR\//)] });
    // A product's usual vendor is one of this company's vendors; it can be cleared.
    const other = await newOrg('Other vendors');
    const theirs = (await api.post(`${V}/billing/vendors`).set(other.auth).send({ name: 'Far Away Traders', phone: '9840075556' })).body.data;
    expect((await api.patch(`${V}/products/${low.id}`).set(org.auth).send({ vendorId: theirs.id })).status).toBe(400);
    expect((await api.post(`${V}/products`).set(org.auth).send({ name: 'Bracket', price: 50, gstRate: 18, vendorId: theirs.id })).status).toBe(400);
    const cleared = await api.patch(`${V}/products/${low.id}`).set(org.auth).send({ vendorId: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.vendorId ?? null).toBeNull();
  });
});

describe('buying: the Low stock rule plans the purchase request', () => {
  it('proposes a request for what is not on order; approved, the request waits for a buyer', async () => {
    const org = await newOrg('Reorder');
    await setOrgPlan(org, 'enterprise');
    const tenantId = org.user.tenantId;
    const cust = (await api.post(`${V}/customers`).set(org.auth).send({ name: 'Reorder Buyer', phone: '9840076666' })).body.data;
    const nvr = (await api.post(`${V}/products`).set(org.auth).send({ name: 'NVR 8 channel', price: 9000, gstRate: 18, trackStock: true, openingStock: 5, lowStockAt: 3, reorderQty: 6 })).body.data;
    expect((await api.put(`${V}/rules/low_stock`).set(org.auth).send({ on: true })).status).toBe(200);
    expect((await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: cust.id, items: [{ productId: nvr.id, name: nvr.name, qty: 3, unitPrice: 9000, gstRate: 18 }] })).status).toBe(201);
    await settled(tenantId);
    const ask = await ApprovalRequest.findOne({ tenantId, skill: 'purchase.request', status: 'pending' }).lean();
    expect(ask.args).toEqual({ items: [{ productId: nvr.id, qty: 6, why: '2 left, low-stock level 3' }] });
    const ok = await api.post(`${V}/assist/approvals/${ask._id}/approve`).set(org.auth).send({});
    expect(ok.status).toBe(200);
    const pr = await PurchaseRequest.findOne({ tenantId }).lean();
    expect(pr).toMatchObject({ source: 'rule', status: 'pending', items: [expect.objectContaining({ name: 'NVR 8 channel', qty: 6 })] });
    // The regular check finds it on order and plans nothing more.
    const r = await api.post(`${V}/rules/low_stock/check`).set(org.auth);
    expect(r.body.data.result.proposed || 0).toBe(0);
    expect(await ApprovalRequest.countDocuments({ tenantId, skill: 'purchase.request' })).toBe(1);
  });
});
