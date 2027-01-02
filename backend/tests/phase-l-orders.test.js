import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import { Purchase } from '../src/modules/billing-plus/model.js';
import { PurchaseOrder, VendorClaim } from '../src/modules/procure/models.js';
import { AuditLog, Notification } from '../src/models/index.js';
import { refreshOrderStatus, refreshShortOrders, statusOf } from '../src/modules/procure/service.js';
import { notComingOf } from '../src/modules/procure/payments.js';
import { dayText, rupees } from '../src/modules/procure/words.js';
import { runWithTenant } from '../src/utils/tenantContext.js';

/**
 * Phase L2, purchase-order items, end to end through the API:
 *  1. an order's status is worked out from its lines, its bills and the goods closed as not coming; two
 *     changes at the same moment (a bill recorded while another is cancelled, a shortage closed while a
 *     bill is cancelled, goods received while the order is cancelled) never leave the older answer standing:
 *     the status carries a revision that every change counts and the write checks;
 *  2. an order received and closed short with no bill owes what actually came, as its bill would be, not
 *     its whole total: the same on the order sheet and list, the journey, the vendor's portal, payments
 *     against it and the credit it uses.
 */
useTestApp();

const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const msg = (r) => r.body.error?.message || '';
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const unit = 23600; // ₹200 + 18% GST, in paise
const r2 = (n) => Math.round(n * 100) / 100;

let seq = 0;
/** A vendor with credit days (so it is a credit account), and a portal login for it. */
async function newVendor(org, name) {
  seq += 1;
  const vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name, phone: `98400${String(70000 + seq)}`, creditDays: 30 }), 201);
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${seq}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/vendor/${vendor.id}/logins`).set(org.auth).send({ name: `Person at ${name}`, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { vendor, auth: bearer(acc.accessToken) };
}

// ------------------------------------------------------------------------------------------------
// 1. The status, worked out once however many changes come at the same moment
// ------------------------------------------------------------------------------------------------
describe('L2 an order’s status stays right when changes come at the same moment', () => {
  let org, tenantId, vendor, vl, cable;
  const call = (fn) => runWithTenant(tenantId, fn);
  const fresh = (id) => PurchaseOrder.findOne({ tenantId, _id: id }).setOptions({ allBranches: true }).lean();
  /** What the records say it should be: worked out from the order, its bills and its shortages closed as not coming. */
  const truth = async (id) => {
    const [po, bills, claims] = await Promise.all([
      fresh(id),
      Purchase.find({ tenantId, orderId: id, status: { $ne: 'Cancelled' } }).setOptions({ allBranches: true }).lean(),
      VendorClaim.find({ tenantId, orderId: id, kind: 'shortage', state: 'settled', settledBy: 'short' }).setOptions({ allBranches: true }).lean(),
    ]);
    const billed = new Map();
    for (const b of bills) for (const l of b.orderLines || []) billed.set(String(l.lineId), r2((billed.get(String(l.lineId)) || 0) + l.qty));
    return statusOf(po, billed, notComingOf(claims));
  };
  const plain = async (qty) => ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, items: [{ productId: cable.id, qty, unitPrice: 200, gstRate: 18 }] }), 201);
  const receive = (o, qty, extra = {}) => api.post(`${V}/procure/orders/${o.id}/receive`).set(org.auth).send({ items: [{ lineId: o.items[0].id, qty }], ...extra });
  const billIt = (o, billNo) => api.post(`${V}/procure/orders/${o.id}/bill`).set(org.auth).send({ billNo });
  const cancelBill = (b) => api.post(`${V}/billing/purchases/${b.id}/cancel`).set(org.auth);
  /** Dispatched in full by the vendor, so a shortage can be claimed by quantity at a receipt. */
  const dispatched = async (qty) => {
    const o = await plain(qty);
    ok(await api.post(`${V}/portal/vendor/orders/${o.id}/accept`).set(vl.auth));
    const sh = ok(await api.post(`${V}/portal/vendor/orders/${o.id}/dispatch`).set(vl.auth).send({ carrier: 'Courier', lines: [{ lineId: o.items[0].id, qty }] })).shipments[0];
    return { o, sh };
  };

  /**
   * Holds the order's status write to `status` between its read and its write (the first time it comes):
   * `reached` is when it is held, `release` lets it go on. For checking that an older answer is dropped.
   */
  const hold = (status) => {
    const orig = PurchaseOrder.collection.updateOne.bind(PurchaseOrder.collection);
    let reached;
    let release;
    const at = new Promise((r) => { reached = r; });
    const gate = new Promise((r) => { release = r; });
    let armed = true;
    const spy = vi.spyOn(PurchaseOrder.collection, 'updateOne').mockImplementation(async (filter, update, ...rest) => {
      if (armed && update?.$set?.status === status) {
        armed = false;
        reached();
        await gate;
      }
      return orig(filter, update, ...rest);
    });
    return { at, release, restore: () => spy.mockRestore() };
  };
  /** Someone else changes the order between every read of its status and the write of it. */
  const interfere = () => {
    const orig = PurchaseOrder.collection.updateOne.bind(PurchaseOrder.collection);
    let writes = 0;
    const spy = vi.spyOn(PurchaseOrder.collection, 'updateOne').mockImplementation(async (filter, update, ...rest) => {
      if (update?.$set?.status) {
        writes += 1;
        await orig({ _id: filter._id }, { $inc: { statusRev: 1 } });
      }
      return orig(filter, update, ...rest);
    });
    return { writes: () => writes, restore: () => spy.mockRestore() };
  };
  afterEach(() => vi.restoreAllMocks());

  beforeAll(async () => {
    org = await newOrg('Status race org');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    ({ vendor, auth: vl } = await newVendor(org, 'Race Vendor'));
    vl = { auth: vl };
    cable = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Cat6 roll', price: 500, purchasePrice: 200, gstRate: 18, trackStock: true, openingStock: 0 }), 201);
  });

  it('counts every change to what the status is worked out from, and keeps the count off the order’s own reply', async () => {
    const o = await plain(10);
    expect(o).not.toHaveProperty('statusRev');
    const rev = async () => (await fresh(o.id)).statusRev || 0;
    const r0 = await rev();
    ok(await receive(o, 4));
    const r1 = await rev();
    expect(r1).toBeGreaterThan(r0);
    const b0 = ok(await billIt(o, 'R-1'), 201).bill;
    const r2_ = await rev();
    expect(r2_).toBeGreaterThan(r1);
    ok(await cancelBill(b0));
    expect(await rev()).toBeGreaterThan(r2_);
    expect(ok(await api.get(`${V}/procure/orders/${o.id}`).set(org.auth))).not.toHaveProperty('statusRev');
    expect(ok(await api.get(`${V}/procure/orders`).set(org.auth)).find((x) => x.id === o.id)).not.toHaveProperty('statusRev');
    // Cancelling an order counts too.
    const idle = await plain(3);
    const before = (await fresh(idle.id)).statusRev || 0;
    ok(await api.post(`${V}/procure/orders/${idle.id}/cancel`).set(org.auth));
    expect((await fresh(idle.id)).statusRev).toBeGreaterThan(before);
  });

  it('an older answer is dropped: a bill held between its read and its write, while the order’s other bill is cancelled, is worked out again', async () => {
    // Four of ten received and billed (B0), then the other six received: received, not billed in full.
    const o = await plain(10);
    ok(await receive(o, 4));
    const b0 = ok(await billIt(o, 'G-1'), 201).bill;
    ok(await receive(o, 6));
    expect((await fresh(o.id)).status).toBe('received');
    const h = hold('billed');
    try {
      // B1 bills the six and reads B0 and itself as the whole order billed: it is held just before writing "billed".
      const recording = billIt(o, 'G-2').then((r) => r);
      await h.at;
      // B0 is cancelled meanwhile: only the six are billed, so the order stays received. Its own answer is "no change".
      expect((await cancelBill(b0)).status).toBe(200);
      expect((await fresh(o.id)).status).toBe('received');
      h.release();
      const made = await recording;
      expect(made.status).toBe(201);
      expect(made.body.data.bill.grandTotal).toBe(6 * unit);
      // Written as "billed" from the older read, it would have stuck: B0 is cancelled.
      expect((await fresh(o.id)).status).toBe('received');
      expect(made.body.data.order.status).toBe('received');
      expect(await truth(o.id)).toBe('received');
      expect(ok(await api.get(`${V}/procure/orders/${o.id}`).set(org.auth)).status).toBe('received');
    } finally {
      h.release();
      h.restore();
    }
  });

  it('a bill recorded while another is cancelled, again and again: the status is always what the records say', async () => {
    let billedAll = 0;
    let received = 0;
    for (let n = 0; n < 12; n += 1) {
      const o = await plain(10);
      ok(await receive(o, 4));
      const b0 = ok(await billIt(o, `S-${n}-0`), 201).bill;
      ok(await receive(o, 6));
      const [made, gone] = await Promise.all([billIt(o, `S-${n}-1`), cancelBill(b0)]);
      expect([made.status, gone.status]).toEqual([201, 200]);
      const want = await truth(o.id);
      expect((await fresh(o.id)).status).toBe(want);
      if (want === 'billed') billedAll += 1; else received += 1;
    }
    // Both ways it can fall out were checked against the records, not assumed.
    expect(billedAll + received).toBe(12);
  });

  it('a shortage closed while the order’s bill is cancelled, again and again: the status is always what the records say', async () => {
    for (let n = 0; n < 8; n += 1) {
      const { o, sh } = await dispatched(10);
      const g = ok(await receive(o, 9, { shipmentId: sh.id })).receipts[0];
      const b0 = ok(await billIt(o, `C-${n}-0`), 201).bill;
      // One more is still to come, so the order is partly received, billed in part.
      expect((await fresh(o.id)).status).toBe('partly_received');
      const claim = ok(await api.post(`${V}/procure/claims`).set(org.auth).send({ receiptId: g.id, kind: 'shortage', lines: [{ lineId: o.items[0].id, qty: 1 }] }), 201);
      const [closed, gone] = await Promise.all([
        api.post(`${V}/procure/claims/${claim.id}/short`).set(org.auth).send({ note: 'The vendor has no more' }),
        cancelBill(b0),
      ]);
      expect([closed.status, gone.status]).toEqual([200, 200]);
      // The rest is not coming and the bill is gone: received, not billed.
      expect(await truth(o.id)).toBe('received');
      expect((await fresh(o.id)).status).toBe('received');
    }
  });

  it('an order is not cancelled over goods that arrive while it is being cancelled (held between its check and its write)', async () => {
    const o = await plain(5);
    const h = hold('cancelled');
    try {
      const cancelling = api.post(`${V}/procure/orders/${o.id}/cancel`).set(org.auth).then((r) => r);
      await h.at; // nothing had arrived when it was checked
      ok(await receive(o, 5));
      h.release();
      const gone = await cancelling;
      expect(gone.status).toBe(409);
      expect(msg(gone)).toMatch(/Goods have arrived/);
      expect(await fresh(o.id)).toMatchObject({ status: 'received', items: [expect.objectContaining({ received: 5 })] });
    } finally {
      h.release();
      h.restore();
    }
  });

  it('goods received while the order is cancelled, again and again: never cancelled with goods on it', async () => {
    let cancelled = 0;
    let received = 0;
    for (let n = 0; n < 10; n += 1) {
      const o = await plain(5);
      const [gone, came] = await Promise.all([api.post(`${V}/procure/orders/${o.id}/cancel`).set(org.auth), receive(o, 5)]);
      const now = await fresh(o.id);
      const got = now.items[0].received;
      if (now.status === 'cancelled') {
        cancelled += 1;
        expect(got).toBe(0);
        expect(gone.status).toBe(200);
        expect(came.status).toBe(409);
      } else {
        received += 1;
        expect(now.status).toBe('received');
        expect(got).toBe(5);
        expect(gone.status).toBe(409);
        expect(msg(gone)).toMatch(/Goods have arrived/);
        expect(came.status).toBe(200);
      }
    }
    expect(cancelled + received).toBe(10);
  });

  it('gives up loudly, not with a status that may be wrong, when the order keeps changing under it', async () => {
    const o = await plain(10);
    ok(await receive(o, 10));
    ok(await billIt(o, 'F-1'), 201);
    expect((await fresh(o.id)).status).toBe('billed');
    // As if it were left wrong: worked out again it is billed.
    await PurchaseOrder.updateOne({ tenantId, _id: o.id }, { $set: { status: 'received' } }).setOptions({ allBranches: true });
    const busy = interfere();
    try {
      const err = await call(() => refreshOrderStatus({ tenantId }, o.id, null, { bump: false })).then(() => null, (e) => e);
      expect(err).toMatchObject({ status: 409, code: 'ORDER_BUSY' });
      expect(err.message).toMatch(/being changed by someone else/);
      expect(busy.writes()).toBe(15); // bounded
    } finally {
      busy.restore();
    }
    // Left as it was, not half-written, and flagged for the job; worked out again when it is quiet.
    expect(await fresh(o.id)).toMatchObject({ status: 'received', statusStaleAt: expect.any(Date) });
    expect((await call(() => refreshOrderStatus({ tenantId }, o.id))).status).toBe('billed');
    expect((await fresh(o.id)).status).toBe('billed');
    // The job looks at it, finds it right, and takes the flag off.
    expect(await call(() => refreshShortOrders({ tenantId }))).toEqual({ fixed: 0 });
    expect(await fresh(o.id)).not.toHaveProperty('statusStaleAt');
    expect(await fresh(o.id)).toMatchObject({ status: 'billed' });
  });

  it('a bill recorded while the order is too busy to settle: the bill and the advance on it stand, and the job puts the status right', async () => {
    // Paid ahead in full on an advance order, received in full, then billed.
    const o = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, terms: 'advance', items: [{ productId: cable.id, qty: 10, unitPrice: 200, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/procure/orders/${o.id}/pay`).set(org.auth).send({ amount: (10 * unit) / 100, mode: 'Bank transfer', reference: 'BUSY-ADV-1' }), 201);
    ok(await receive(o, 10));
    const busy = interfere();
    let made;
    try {
      made = await billIt(o, 'BUSY-1');
    } finally {
      busy.restore();
    }
    // Not "a failed bill": it is made, linked to the order, and the advance has gone onto it.
    expect(made.status).toBe(201);
    expect(busy.writes()).toBe(15);
    const bill = await Purchase.findOne({ tenantId, _id: made.body.data.bill.id }).setOptions({ allBranches: true }).lean();
    expect(bill).toMatchObject({ status: 'Paid', amountPaid: 10 * unit, orderId: expect.anything() });
    expect((await fresh(o.id)).billIds.map(String)).toEqual([made.body.data.bill.id]);
    // Billing again finds nothing left to bill: the first try was not a failure to be repeated.
    expect(msg(await billIt(o, 'BUSY-1B'))).toBe('Nothing has arrived that is not billed yet');
    // The status could not be settled: left as it was, flagged.
    expect(await fresh(o.id)).toMatchObject({ status: 'received', statusStaleAt: expect.any(Date) });
    expect(await truth(o.id)).toBe('billed');
    // The job works it out again and takes the flag off.
    expect(await call(() => refreshShortOrders({ tenantId }))).toEqual({ fixed: 1 });
    expect(await fresh(o.id)).toMatchObject({ status: 'billed' });
    expect(await fresh(o.id)).not.toHaveProperty('statusStaleAt');
    expect(ok(await api.get(`${V}/procure/orders/${o.id}`).set(org.auth))).not.toHaveProperty('statusStaleAt');
  });

  it('a bill cancelled or deleted while the order is too busy to settle: the cancel goes through with its audit line, and the job puts a billed order right', async () => {
    for (const how of ['cancel', 'delete']) {
      const o = await plain(6);
      ok(await receive(o, 6));
      const b = ok(await billIt(o, `BUSY-${how}`), 201).bill;
      expect((await fresh(o.id)).status).toBe('billed');
      const busy = interfere();
      let gone;
      try {
        gone = how === 'cancel' ? await cancelBill(b) : await api.delete(`${V}/billing/purchases/${b.id}`).set(org.auth);
      } finally {
        busy.restore();
      }
      expect(gone.status, how).toBeLessThan(300);
      expect(busy.writes()).toBe(15);
      // The audit line was written after the order's status, so it shows the status step did not stop it.
      expect(await AuditLog.countDocuments({ tenantId, entityId: b.id, action: how === 'cancel' ? 'purchase.cancel' : 'purchase.delete' }), how).toBe(1);
      // A billed order whose bill is gone is received: left as it was, flagged (nothing but the flag finds it).
      expect(await fresh(o.id)).toMatchObject({ status: 'billed', statusStaleAt: expect.any(Date) });
      expect(await truth(o.id)).toBe('received');
      expect(await call(() => refreshShortOrders({ tenantId }))).toEqual({ fixed: 1 });
      expect(await fresh(o.id)).toMatchObject({ status: 'received' });
      expect(await fresh(o.id)).not.toHaveProperty('statusStaleAt');
    }
  });

  it('a shortage closed as not coming while the order is too busy to settle: it is settled, audited and told to the vendor, and the job puts the order right', async () => {
    const { o, sh } = await dispatched(10);
    const g = ok(await receive(o, 9, { shipmentId: sh.id })).receipts[0];
    const claim = ok(await api.post(`${V}/procure/claims`).set(org.auth).send({ receiptId: g.id, kind: 'shortage', lines: [{ lineId: o.items[0].id, qty: 1 }] }), 201);
    const busy = interfere();
    let closed;
    try {
      closed = await api.post(`${V}/procure/claims/${claim.id}/short`).set(org.auth).send({ note: 'The vendor has no more' });
    } finally {
      busy.restore();
    }
    expect(closed.status).toBe(200);
    expect(closed.body.data.state).toBe('settled');
    expect(busy.writes()).toBe(15);
    // Its audit line and its notice to the vendor, which come after the status step, were not skipped.
    expect(await AuditLog.countDocuments({ tenantId, entityId: claim.id, action: 'purchase.claim.short' })).toBe(1);
    expect(await Notification.countDocuments({ tenantId, type: 'portal.claim', title: `${claim.number} closed: not coming` })).toBeGreaterThan(0);
    // Left partly received, flagged; the job finds it (a settled shortage with nothing else to come) and puts it right.
    expect(await fresh(o.id)).toMatchObject({ status: 'partly_received', statusStaleAt: expect.any(Date) });
    expect(await call(() => refreshShortOrders({ tenantId }))).toEqual({ fixed: 1 });
    expect(await fresh(o.id)).toMatchObject({ status: 'received' });
    expect(await fresh(o.id)).not.toHaveProperty('statusStaleAt');
  });

  it('the job leaves a flag that was put on again while it looked, and a cancelled order, alone', async () => {
    const o = await plain(3);
    await PurchaseOrder.updateOne({ tenantId, _id: o.id }, { $set: { statusStaleAt: new Date(Date.now() - 1000) } }).setOptions({ allBranches: true });
    // The flag is renewed between the job's read of it and its clearing (a stand-in for another give-up meanwhile).
    const orig = PurchaseOrder.collection.updateOne.bind(PurchaseOrder.collection);
    const renewed = new Date();
    const spy = vi.spyOn(PurchaseOrder.collection, 'updateOne').mockImplementation(async (filter, update, ...rest) => {
      if (update?.$unset?.statusStaleAt) await orig({ _id: filter._id }, { $set: { statusStaleAt: renewed } });
      return orig(filter, update, ...rest);
    });
    try {
      await call(() => refreshShortOrders({ tenantId }));
    } finally {
      spy.mockRestore();
    }
    expect((await fresh(o.id)).statusStaleAt).toEqual(renewed);
    expect(await call(() => refreshShortOrders({ tenantId }))).toEqual({ fixed: 0 });
    expect(await fresh(o.id)).not.toHaveProperty('statusStaleAt');
    // A cancelled order is never touched, flagged or not.
    ok(await api.post(`${V}/procure/orders/${o.id}/cancel`).set(org.auth));
    await PurchaseOrder.updateOne({ tenantId, _id: o.id }, { $set: { statusStaleAt: new Date() } }).setOptions({ allBranches: true });
    expect(await call(() => refreshShortOrders({ tenantId }))).toEqual({ fixed: 0 });
    expect(await fresh(o.id)).toMatchObject({ status: 'cancelled', statusStaleAt: expect.any(Date) });
  });

  it('works for an order made before it had a revision', async () => {
    const o = await plain(4);
    ok(await receive(o, 4));
    await PurchaseOrder.collection.updateOne({ _id: new mongoose.Types.ObjectId(o.id) }, { $unset: { statusRev: 1 }, $set: { status: 'open' } });
    expect((await PurchaseOrder.collection.findOne({ _id: new mongoose.Types.ObjectId(o.id) })).statusRev).toBeUndefined();
    expect((await call(() => refreshOrderStatus({ tenantId }, o.id, null, { bump: false }))).status).toBe('received');
    expect((await fresh(o.id)).status).toBe('received');
    // And billing it counts from nothing.
    await PurchaseOrder.collection.updateOne({ _id: new mongoose.Types.ObjectId(o.id) }, { $unset: { statusRev: 1 } });
    ok(await billIt(o, 'OLD-1'), 201);
    expect(await fresh(o.id)).toMatchObject({ status: 'billed', statusRev: expect.any(Number) });
    expect((await fresh(o.id)).statusRev).toBeGreaterThan(0);
  });
});

// ------------------------------------------------------------------------------------------------
// 2. What an order owes once the rest is closed as not coming
// ------------------------------------------------------------------------------------------------
describe('L2 an order closed short owes what came, however it is read', () => {
  let org, tenantId, cable, plate;
  const sheetOf = async (id) => ok(await api.get(`${V}/procure/orders/${id}`).set(org.auth));
  const shape = (m) => ({ total: m.total, billed: m.billed, paid: m.paid, advance: m.advance, balance: m.balance, unbilled: m.unbilled, notComing: m.notComing, toRecover: m.toRecover, state: m.state });
  /** The money on the order as every reader of it says it: the sheet, the list, the journey, the vendor's portal sheet and list. */
  const everywhere = async (id, who) => ({
    sheet: shape((await sheetOf(id)).money),
    list: shape(ok(await api.get(`${V}/procure/orders`).set(org.auth)).find((x) => x.id === id).money),
    journey: shape(ok(await api.get(`${V}/procure/orders/${id}/journey`).set(org.auth)).money),
    portal: shape(ok(await api.get(`${V}/portal/vendor/orders/${id}`).set(who.auth)).money),
    portalList: shape(ok(await api.get(`${V}/portal/vendor/orders`).set(who.auth)).items.find((x) => x.id === id).money),
  });
  /** Every reader agrees, and says this. */
  const agree = async (id, who, want) => {
    const all = await everywhere(id, who);
    for (const [reader, got] of Object.entries(all)) expect(got, reader).toMatchObject(want);
    expect(new Set(Object.values(all).map((x) => JSON.stringify(x))).size).toBe(1);
    return all.sheet;
  };
  const committed = async (vendor) => ok(await api.get(`${V}/procure/vendors/${vendor.id}/credit`).set(org.auth)).committed;
  const accountCommitted = async (vendor) => ok(await api.get(`${V}/finance/credit-accounts`).query({ kind: 'vendor', q: vendor.name }).set(org.auth)).items.find((x) => x.vendorId === vendor.id).committed;
  /** An order of `qty`, accepted and dispatched in full by the vendor, then received in part. */
  const order = async (v, { qty = 10, got = 9, product = cable, price = 200, terms } = {}) => {
    const o = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: v.vendor.id, ...(terms ? { terms } : {}), items: [{ productId: product.id, qty, unitPrice: price, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${o.id}/accept`).set(v.auth));
    const sh = ok(await api.post(`${V}/portal/vendor/orders/${o.id}/dispatch`).set(v.auth).send({ carrier: 'Courier', lines: [{ lineId: o.items[0].id, qty }] })).shipments[0];
    const receive = async (n) => ok(await api.post(`${V}/procure/orders/${o.id}/receive`).set(org.auth).send({ shipmentId: sh.id, items: [{ lineId: o.items[0].id, qty: n }] })).receipts.at(-1);
    return { o, sh, receive, g: got ? await receive(got) : null };
  };
  const claim = async (o, g, qty = 1) => ok(await api.post(`${V}/procure/claims`).set(org.auth).send({ receiptId: g.id, kind: 'shortage', lines: [{ lineId: o.items[0].id, qty }] }), 201);
  const close = async (c) => ok(await api.post(`${V}/procure/claims/${c.id}/short`).set(org.auth).send({ note: 'The vendor has no more' }));
  const bill = async (o, billNo) => ok(await api.post(`${V}/procure/orders/${o.id}/bill`).set(org.auth).send({ billNo }), 201).bill;
  const pay = (o, rupees, reference) => api.post(`${V}/procure/orders/${o.id}/pay`).set(org.auth).send({ amount: rupees, mode: 'Bank transfer', reference });

  beforeAll(async () => {
    org = await newOrg('Owed org');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    cable = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Cat6 roll', price: 500, purchasePrice: 200, gstRate: 18, trackStock: true, openingStock: 0 }), 201);
    plate = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Wall plate', price: 600, purchasePrice: 424.24, gstRate: 18, trackStock: true, openingStock: 0 }), 201);
  });

  it('no bill: nine of ten came and the tenth is closed as not coming: nine are owed, the same for the sheet, list, journey, vendor’s portal, payments and credit', async () => {
    const v = await newVendor(org, 'Short Vendor');
    expect(await committed(v.vendor)).toBe(0);
    const { o, g } = await order(v);
    expect(o.totals.grandTotal).toBe(10 * unit);
    // Waiting for the tenth, even with a claim open for it: the whole order is owed, as before.
    const c = await claim(o, g);
    await agree(o.id, v, { total: 10 * unit, billed: 0, balance: 10 * unit, unbilled: 10 * unit, notComing: 0, state: 'not_due' });
    expect(await committed(v.vendor)).toBe(10 * unit);
    expect(await accountCommitted(v.vendor)).toBe(10 * unit);

    // Closed as not coming: nothing else to come, nothing billed. What came is owed, not the whole order.
    await close(c);
    const m = await agree(o.id, v, { total: 10 * unit, billed: 0, paid: 0, advance: 0, balance: 9 * unit, unbilled: 9 * unit, notComing: unit, state: 'not_due' });
    expect(m.balance).toBe(9 * unit);
    expect((await sheetOf(o.id)).status).toBe('received');
    // The vendor's own order list reads it as received (nothing more is to come), not "part".
    expect(ok(await api.get(`${V}/portal/vendor/orders`).set(v.auth)).items.find((x) => x.id === o.id).received).toBe('all');
    // The journey: received and done, the money the same, nothing to recover.
    const j = ok(await api.get(`${V}/procure/orders/${o.id}/journey`).set(org.auth));
    expect(j.stages.find((s) => s.key === 'received')).toMatchObject({ state: 'done', note: '9 of 10, 1 not coming' });
    expect(j.toRecover).toBe(0);
    // Credit used: only what has come and is not billed.
    expect(await committed(v.vendor)).toBe(9 * unit);
    expect(await accountCommitted(v.vendor)).toBe(9 * unit);

    // Payments: not more than is owed (the tenth is not owed), and what is paid is held for the bill.
    const over = await pay(o, (9 * unit + 1) / 100, 'NEFT-OVER');
    expect(over.status).toBe(400);
    expect(msg(over)).toBe('Only ₹2,124 is still owed on ' + o.number);
    ok(await pay(o, (9 * unit) / 100, 'NEFT-ALL'), 201);
    await agree(o.id, v, { paid: 9 * unit, advance: 9 * unit, balance: 0, unbilled: 9 * unit, state: 'paid' });
    expect(msg(await pay(o, 1, 'NEFT-MORE'))).toBe('Nothing is owed on ' + o.number);

    // Billed: the bill is what was owed to the paisa, the advance pays it, and the order is billed.
    const b = await bill(o, 'SV-1');
    expect(b.grandTotal).toBe(9 * unit);
    const after = await agree(o.id, v, { billed: 9 * unit, paid: 9 * unit, advance: 0, balance: 0, unbilled: 0, notComing: unit, state: 'paid' });
    expect(after.balance).toBe(0);
    expect((await sheetOf(o.id)).status).toBe('billed');
    expect(await committed(v.vendor)).toBe(0);
  });

  it('is worked out as the bill would be: the order’s prices, GST and the rupee rounding, so the bill made later is exactly it', async () => {
    const v = await newVendor(org, 'Rounding Vendor');
    // ₹424.24 + 18% is ₹500.60 a unit; ten are ₹5,006.03 on the order, nine come to ₹4,505 on a bill (rounded to the rupee).
    const { o, g } = await order(v, { product: plate, price: 424.24 });
    expect(o.totals.grandTotal).toBe(500603);
    await close(await claim(o, g));
    const m = await agree(o.id, v, { total: 500603, billed: 0, balance: 450500, unbilled: 450500, notComing: 50060 });
    expect(m.balance).toBe(450500);
    const b = await bill(o, 'RV-1');
    expect(b.grandTotal).toBe(450500);
    await agree(o.id, v, { billed: 450500, balance: 450500, unbilled: 0 });
  });

  it('part billed: it owes its bill and what has come since, not the order; and what is left to bill is exactly that', async () => {
    const v = await newVendor(org, 'Partly Vendor');
    // Ten sent; five come and are billed; four more come; the tenth is closed as not coming.
    const { o, receive } = await order(v, { got: 0 });
    const g1 = await receive(5);
    const b0 = await bill(o, 'PV-1');
    expect(b0.grandTotal).toBe(5 * unit);
    const g2 = await receive(4);
    expect(g1.id).not.toBe(g2.id);
    // Still waiting for the tenth: the whole order is owed.
    await agree(o.id, v, { billed: 5 * unit, balance: 10 * unit, unbilled: 5 * unit, notComing: 0 });
    await close(await claim(o, g2));
    expect((await sheetOf(o.id)).status).toBe('received');
    // Five billed and four to bill: nine, not ten.
    await agree(o.id, v, { total: 10 * unit, billed: 5 * unit, paid: 0, balance: 9 * unit, unbilled: 4 * unit, notComing: unit });
    expect(await committed(v.vendor)).toBe(4 * unit);
    const b1 = await bill(o, 'PV-2');
    expect(b1.grandTotal).toBe(4 * unit);
    await agree(o.id, v, { billed: 9 * unit, balance: 9 * unit, unbilled: 0 });
    expect((await sheetOf(o.id)).status).toBe('billed');
  });

  it('some goods closed as not coming and the rest still to come: the closed part is not owed, on every reader, until the rest comes', async () => {
    const v = await newVendor(org, 'Open Short Vendor');
    // Ten sent; five came; two of the rest are closed as not coming with the vendor; three are still to come.
    const { o, g, receive } = await order(v, { got: 5 });
    await close(await claim(o, g, 2));
    expect((await sheetOf(o.id)).status).toBe('partly_received');
    // The sheet says "not coming, so it is not owed", and so does what is owed: eight, not ten.
    const m = await agree(o.id, v, { total: 10 * unit, billed: 0, paid: 0, advance: 0, balance: 8 * unit, unbilled: 8 * unit, notComing: 2 * unit, state: 'not_due' });
    expect(m.balance).toBe(8 * unit);
    expect(await committed(v.vendor)).toBe(8 * unit);
    expect(await accountCommitted(v.vendor)).toBe(8 * unit);
    const j = ok(await api.get(`${V}/procure/orders/${o.id}/journey`).set(org.auth));
    expect(j.toRecover).toBe(0);
    // Payments: not the closed two.
    const over = await pay(o, (8 * unit + 1) / 100, 'NEFT-OPEN-OVER');
    expect(over.status).toBe(400);
    expect(msg(over)).toBe('Only ₹1,888 is still owed on ' + o.number);
    ok(await pay(o, (8 * unit) / 100, 'NEFT-OPEN-ALL'), 201);
    await agree(o.id, v, { paid: 8 * unit, advance: 8 * unit, balance: 0, unbilled: 8 * unit, notComing: 2 * unit, state: 'paid' });
    // The other three come: nothing more is owed, and it is received.
    await receive(3);
    expect((await sheetOf(o.id)).status).toBe('received');
    await agree(o.id, v, { paid: 8 * unit, balance: 0, unbilled: 8 * unit, notComing: 2 * unit, state: 'paid' });
    // Billed: the bill is exactly what was owed.
    const b = await bill(o, 'OS-1');
    expect(b.grandTotal).toBe(8 * unit);
    await agree(o.id, v, { billed: 8 * unit, paid: 8 * unit, advance: 0, balance: 0, unbilled: 0, state: 'paid' });
    expect(await committed(v.vendor)).toBe(0);
  });

  it('one line closed as not coming and another line not arrived: the closed goods are not owed, part billed or not', async () => {
    const v = await newVendor(org, 'Two Lines Vendor');
    const o = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({
      vendorId: v.vendor.id, items: [{ productId: cable.id, qty: 10, unitPrice: 200, gstRate: 18 }, { productId: plate.id, qty: 4, unitPrice: 200, gstRate: 18 }],
    }), 201);
    expect(o.totals.grandTotal).toBe(14 * unit);
    ok(await api.post(`${V}/portal/vendor/orders/${o.id}/accept`).set(v.auth));
    const sh = ok(await api.post(`${V}/portal/vendor/orders/${o.id}/dispatch`).set(v.auth).send({
      carrier: 'Courier', lines: [{ lineId: o.items[0].id, qty: 10 }, { lineId: o.items[1].id, qty: 4 }],
    })).shipments[0];
    const g = ok(await api.post(`${V}/procure/orders/${o.id}/receive`).set(org.auth).send({ shipmentId: sh.id, items: [{ lineId: o.items[0].id, qty: 9 }] })).receipts.at(-1);
    await close(await claim(o, g, 1));
    // The plates have not come: still partly received, and the tenth cable is not owed.
    expect((await sheetOf(o.id)).status).toBe('partly_received');
    await agree(o.id, v, { total: 14 * unit, billed: 0, balance: 13 * unit, unbilled: 13 * unit, notComing: unit });
    expect(await committed(v.vendor)).toBe(13 * unit);
    // Part billed (the nine cables): the same, and what is left to bill is what is left to come.
    const b = await bill(o, 'TL-1');
    expect(b.grandTotal).toBe(9 * unit);
    await agree(o.id, v, { billed: 9 * unit, balance: 13 * unit, unbilled: 4 * unit, notComing: unit });
    expect(await committed(v.vendor)).toBe(4 * unit);
    const over = await pay(o, (13 * unit + 1) / 100, 'NEFT-TL-OVER');
    expect(over.status).toBe(400);
    expect(msg(over)).toBe('Only ₹3,068 is still owed on ' + o.number);
  });

  it('paid ahead in full: the tenth’s share is to recover once it is closed as not coming, with or without a bill', async () => {
    const v = await newVendor(org, 'Advance Vendor');
    const o = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: v.vendor.id, terms: 'advance', items: [{ productId: cable.id, qty: 10, unitPrice: 200, gstRate: 18 }] }), 201);
    ok(await pay(o, (10 * unit) / 100, 'ADV-L2'), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${o.id}/accept`).set(v.auth));
    const sh = ok(await api.post(`${V}/portal/vendor/orders/${o.id}/dispatch`).set(v.auth).send({ carrier: 'Courier', lines: [{ lineId: o.items[0].id, qty: 10 }] })).shipments[0];
    const g = ok(await api.post(`${V}/procure/orders/${o.id}/receive`).set(org.auth).send({ shipmentId: sh.id, items: [{ lineId: o.items[0].id, qty: 9 }] })).receipts[0];
    await close(await claim(o, g));
    // No bill yet: nine are owed, ten are paid.
    await agree(o.id, v, { paid: 10 * unit, advance: 10 * unit, balance: -unit, unbilled: 9 * unit, toRecover: unit, state: 'paid' });
    const j = ok(await api.get(`${V}/procure/orders/${o.id}/journey`).set(org.auth));
    expect(j.toRecover).toBe(unit);
    expect(j.stages.find((s) => s.key === 'paid')).toMatchObject({ state: 'done', note: '₹236 paid ahead, to recover from the vendor' });
    expect(msg(await pay(o, 1, 'ADV-MORE'))).toBe('Nothing is owed on ' + o.number);
    // Billed: the same.
    await bill(o, 'AV-1');
    await agree(o.id, v, { billed: 9 * unit, paid: 10 * unit, advance: unit, balance: -unit, unbilled: 0, toRecover: unit });
    expect(ok(await api.get(`${V}/procure/orders/${o.id}/journey`).set(org.auth)).toRecover).toBe(unit);
  });

  it('nothing received and everything closed as not coming: nothing is owed, nothing can be paid, no credit is used', async () => {
    const v = await newVendor(org, 'Nothing Vendor');
    const o = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: v.vendor.id, items: [{ productId: cable.id, qty: 10, unitPrice: 200, gstRate: 18 }] }), 201);
    expect(await committed(v.vendor)).toBe(10 * unit);
    // No way of closing goods as not coming without a receipt exists, so as a claim read from an older
    // record would be: the whole order closed as not coming, none of it received.
    await VendorClaim.create({
      tenantId, number: `VC/L2/${Date.now()}`, seq: 900000 + Math.floor(Math.random() * 90000), kind: 'shortage', vendorId: v.vendor.id, orderId: o.id, receiptId: new mongoose.Types.ObjectId(),
      lines: [{ lineId: o.items[0].id, name: 'Cat6 roll', qty: 10, unitPrice: 20000, gstRate: 18, replaced: 0 }], state: 'settled', settledBy: 'short',
    });
    await agree(o.id, v, { total: 10 * unit, billed: 0, paid: 0, balance: 0, unbilled: 0, notComing: 10 * unit, state: 'none' });
    expect(msg(await pay(o, 1, 'NOTHING'))).toBe('Nothing is owed on ' + o.number);
    expect(await committed(v.vendor)).toBe(0);
    expect(await accountCommitted(v.vendor)).toBe(0);
  });

  it('keeps the rules for an order still waiting for goods, a received one with nothing closed, a cancelled one and a billed one', async () => {
    const v = await newVendor(org, 'Plain Vendor');
    // Received in full, nothing billed: the whole order is owed (unchanged), whatever its rounding.
    const full = await order(v, { got: 10 });
    await agree(full.o.id, v, { total: 10 * unit, billed: 0, balance: 10 * unit, unbilled: 10 * unit, notComing: 0 });
    // Billed: its bill.
    await bill(full.o, 'PL-1');
    await agree(full.o.id, v, { billed: 10 * unit, balance: 10 * unit, unbilled: 0 });
    // Waiting: nothing arrived.
    const waiting = await order(v, { got: 0 });
    await agree(waiting.o.id, v, { billed: 0, balance: 10 * unit, unbilled: 10 * unit, notComing: 0 });
    // Cancelled, with an advance on it: the advance is to recover, nothing is owed.
    const gone = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: v.vendor.id, terms: 'advance', items: [{ productId: cable.id, qty: 2, unitPrice: 200, gstRate: 18 }] }), 201);
    ok(await pay(gone, 100, 'ADV-GONE'), 201);
    ok(await api.post(`${V}/procure/orders/${gone.id}/cancel`).set(org.auth));
    expect((await sheetOf(gone.id)).money).toMatchObject({ billed: 0, paid: 10000, balance: -10000, notComing: 0 });
  });

  it('an advance that will never pay a bill is to recover for every reader (the sheet, the list, the journey, the vendor’s portal); one held for a bill still to come is not', async () => {
    const v = await newVendor(org, 'Recover Vendor');
    const adv = (qty) => api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: v.vendor.id, terms: 'advance', items: [{ productId: cable.id, qty, unitPrice: 200, gstRate: 18 }] });
    // Waiting for goods, paid in full ahead: held for the bill that will come, nothing to recover.
    const waiting = ok(await adv(2), 201);
    ok(await pay(waiting, (2 * unit) / 100, 'REC-HELD'), 201);
    await agree(waiting.id, v, { paid: 2 * unit, advance: 2 * unit, balance: 0, toRecover: 0, state: 'paid' });
    // Cancelled with a part paid ahead: nothing will be billed, so all of it is to recover. Its state stays "paid" (the money tests pin it); the readers say "to recover".
    const gone = ok(await adv(2), 201);
    ok(await pay(gone, unit / 100, 'REC-GONE'), 201);
    await agree(gone.id, v, { paid: unit, advance: unit, balance: unit, toRecover: 0, state: 'due' });
    ok(await api.post(`${V}/procure/orders/${gone.id}/cancel`).set(org.auth));
    const m = await agree(gone.id, v, { paid: unit, advance: unit, balance: -unit, toRecover: unit, state: 'paid' });
    expect(m.toRecover).toBe(unit);
    const j = ok(await api.get(`${V}/procure/orders/${gone.id}/journey`).set(org.auth));
    expect(j.toRecover).toBe(m.toRecover);
    // Received in full and paid exactly (no bill yet): owed what was paid, nothing to recover.
    const full = ok(await adv(3), 201);
    ok(await pay(full, (3 * unit) / 100, 'REC-FULL'), 201);
    ok(await api.post(`${V}/procure/orders/${full.id}/receive`).set(org.auth).send({ items: [{ lineId: full.items[0].id, qty: 3 }] }));
    await agree(full.id, v, { paid: 3 * unit, balance: 0, toRecover: 0, state: 'paid' });
  });

  it('goods closed as not coming are not on the way and not to come, on the sheet and in what the receive form is told', async () => {
    const v = await newVendor(org, 'Closed Vendor');
    const { o, g, receive } = await order(v, { got: 5 });
    // Before anything is closed: the five not yet received are on the way and to come.
    let s = await sheetOf(o.id);
    expect(s.match.lines[0]).toMatchObject({ dispatched: 10, received: 5, inTransit: 5 });
    expect(s.items[0]).toMatchObject({ received: 5, notComing: 0, toCome: 5 });
    // Two of the five closed as not coming with the vendor: three can still come.
    await close(await claim(o, g, 2));
    s = await sheetOf(o.id);
    expect(s.match.lines[0]).toMatchObject({ dispatched: 10, received: 5, inTransit: 3 });
    expect(s.items[0]).toMatchObject({ received: 5, notComing: 2, toCome: 3 });
    // The other three arrive: nothing is on the way, nothing to come; the two stay closed (received at most what the order says is still accepted).
    await receive(3);
    s = await sheetOf(o.id);
    expect(s.status).toBe('received');
    expect(s.match.lines[0]).toMatchObject({ received: 8, inTransit: 0 });
    expect(s.items[0]).toMatchObject({ received: 8, notComing: 2, toCome: 0 });
    // Nine of ten came and the tenth is closed: a received order has nothing on the way at all.
    const nine = await order(v, { got: 9 });
    await close(await claim(nine.o, nine.g, 1));
    const n = await sheetOf(nine.o.id);
    expect(n.status).toBe('received');
    expect(n.match.lines[0]).toMatchObject({ dispatched: 10, received: 9, inTransit: 0 });
    expect(n.items[0]).toMatchObject({ notComing: 1, toCome: 0 });
    // Receiving what was closed but did turn up is still allowed (the form stays), and it is no longer counted as closed.
    ok(await api.post(`${V}/procure/orders/${nine.o.id}/receive`).set(org.auth).send({ items: [{ lineId: nine.o.items[0].id, qty: 1 }] }));
    expect((await sheetOf(nine.o.id)).items[0]).toMatchObject({ received: 10, notComing: 0, toCome: 0 });
  });

  it('the journey writes an amount as the sheet does and a day as "5 Jan 2026"', async () => {
    const v = await newVendor(org, 'Words Vendor');
    // ₹424.24 + 18% is ₹500.60 a unit; ten are ₹5,006.03 on the order.
    const o = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: v.vendor.id, items: [{ productId: plate.id, qty: 10, unitPrice: 424.24, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${o.id}/accept`).set(v.auth));
    const sh = ok(await api.post(`${V}/portal/vendor/orders/${o.id}/dispatch`).set(v.auth).send({ carrier: 'Courier', dispatchedOn: '2026-01-05', expectedOn: '2026-01-09', lines: [{ lineId: o.items[0].id, qty: 10 }] })).shipments[0];
    const g = ok(await api.post(`${V}/procure/orders/${o.id}/receive`).set(org.auth).send({ shipmentId: sh.id, items: [{ lineId: o.items[0].id, qty: 9 }] })).receipts[0];
    await claim(o, g, 1);
    const j = ok(await api.get(`${V}/procure/orders/${o.id}/journey`).set(org.auth));
    const detail = (kind) => j.events.find((e) => e.kind === kind).detail;
    expect(detail('order')).toMatch(/ · ₹5,006\.03 with GST · on credit, \d+ days$/);
    expect(detail('dispatch')).toContain('10 items · sent 5 Jan 2026 · expected 9 Jan 2026');
    expect(detail('claim')).toContain('1 item · ₹500.60');
    expect(JSON.stringify(j.events)).not.toMatch(/₹\d[\d,]*\.\d(?!\d)/);
  });
});

describe('procure words', () => {
  it('writes whole rupees without decimals and the rest with two', () => {
    expect(rupees(23600)).toBe('₹236');
    expect(rupees(50060)).toBe('₹500.60');
    expect(rupees(50006)).toBe('₹500.06');
    expect(rupees(100000000)).toBe('₹10,00,000');
    expect(rupees(0)).toBe('₹0');
    expect(rupees(undefined)).toBe('₹0');
  });
  it('writes a day as the sheets do', () => {
    expect(dayText('2026-12-31')).toBe('31 Dec 2026');
    expect(dayText('2027-01-05')).toBe('5 Jan 2027');
    expect(dayText(null)).toBe('');
  });
});
