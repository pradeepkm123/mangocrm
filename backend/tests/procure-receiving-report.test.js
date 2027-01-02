import http from 'node:http';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Notification, Product } from '../src/models/index.js';
import mongoose from 'mongoose';
import { DispatchSerial, GoodsReceipt, PurchaseOrder, VendorClaim } from '../src/modules/procure/models.js';
import { SerialEvent, SerialUnit } from '../src/modules/partners/model.js';

/**
 * Receiving a big delivery and reporting what is wrong with it at once (docs/VENDOR_SCM_PLAN.md phase 4b):
 * a 1000-serial dispatch received in two sittings, compared with the vendor's list (correct, wrong, missing),
 * read a page at a time, inspected with "pass the rest", and one press of "Report to vendor now" that raises
 * the claims, records the damaged and wrong units as sent back and tells the vendor, once, whoever presses.
 */
useTestApp();

const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const msg = (r) => r.body.error?.message || r.body.message || '';
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body).slice(0, 500)}`);
  return r.body.data;
};

async function login(org, path, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/${path}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { id: add.login.id, auth: bearer(acc.accessToken) };
}
/**
 * A supertest-like caller over fetch for the replies of hundreds of kilobytes: the server answers them in a second or two, but
 * supertest's own client can lose a reply that big on a busy Windows machine (read ECONNRESET, after the server has finished).
 */
const fetchApi = (server) => {
  const make = (method) => (path) => {
    const headers = {};
    let payload;
    const run = async () => {
      const r = await fetch(`http://127.0.0.1:${server.address().port}${path}`, { method, headers: { ...(payload ? { 'content-type': 'application/json' } : {}), ...headers }, body: payload ? JSON.stringify(payload) : undefined });
      const text = await r.text();
      return { status: r.status, body: text ? JSON.parse(text) : {}, req: { method, path } };
    };
    const q = { set(h) { Object.assign(headers, h); return q; }, send(b) { payload = b; return q; }, then: (res, rej) => run().then(res, rej) };
    return q;
  };
  return { get: make('GET'), post: make('POST') };
};
const serials = (prefix, n, from = 0) => Array.from({ length: n }, (_, k) => `${prefix}${String(from + k).padStart(5, '0')}`);

describe('receiving 1000 serial numbers in sittings, and "Report to vendor now"', () => {
  let org, tenantId, vendor, a, cam, cable, sales, po, camLine, cableLine, shipment, r1, r2;
  const stockOf = async (p) => (await Product.findOne({ tenantId, _id: p.id }).select('stock').lean()).stock;
  const unit = (serial) => SerialUnit.findOne({ tenantId, serial }).lean();
  const receive = (id, body, who = org) => api.post(`${V}/procure/orders/${id}/receive`).set(who.auth).send(body);
  const inspect = (id, body, who = org) => api.post(`${V}/procure/receipts/${id}/inspect`).set(who.auth).send(body);
  const units = async (id, query = '') => ok(await api.get(`${V}/procure/receipts/${id}/units${query}`).set(org.auth));
  const report = (id, body = {}, who = org) => api.post(`${V}/procure/receipts/${id}/report`).set(who.auth).send(body);
  const LISTED = serials('RC', 1000);

  beforeAll(async () => {
    org = await newOrg('Receiving report');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Big Vendor', phone: '9840077001', creditDays: 30 }), 201);
    a = await login(org, `vendor/${vendor.id}`, 'Person at the big vendor');
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Bulk Camera', price: 2500, purchasePrice: 100, gstRate: 18, trackStock: true, openingStock: 0 }), 201);
    cable = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Bulk cable', price: 500, purchasePrice: 20, gstRate: 18, trackStock: true, openingStock: 0 }), 201);
    sales = await addMember(org, 'sales_executive');
    await Promise.all([DispatchSerial.init(), SerialUnit.init()]);
    po = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({
      vendorId: vendor.id, terms: 'advance',
      items: [{ productId: cam.id, qty: 1000, unitPrice: 100, gstRate: 18 }, { productId: cable.id, qty: 10, unitPrice: 20, gstRate: 18 }],
    }), 201);
    [camLine, cableLine] = po.items;
    ok(await api.post(`${V}/portal/vendor/orders/${po.id}/accept`).set(a.auth));
    shipment = ok(await api.post(`${V}/portal/vendor/orders/${po.id}/dispatch`).set(a.auth).send({
      carrier: 'Road transport', lines: [{ lineId: camLine.id, qty: 1000, serials: LISTED }, { lineId: cableLine.id, qty: 10 }],
    })).shipments[0];
  });

  it('a first sitting (400 of 1000) does not count the rest missing; the second counts what never came, and what is wrong', async () => {
    const t0 = performance.now();
    const first = ok(await receive(po.id, { inspection: true, partial: true, shipmentId: shipment.id, items: [{ lineId: camLine.id, qty: 400, serials: LISTED.slice(0, 400) }] }));
    r1 = first.receipts[0].id;
    expect(first.receipts[0]).toMatchObject({ missing: 0, unexpected: 0, state: 'inspecting', items: [{ qty: 400 }] });
    expect(await DispatchSerial.countDocuments({ tenantId, orderId: po.id, status: 'expected' })).toBe(600);
    expect(await DispatchSerial.countDocuments({ tenantId, orderId: po.id, status: 'missing' })).toBe(0);
    // While more is still to be scanned, the 600 not scanned yet are not offered to the report as missing.
    expect(ok(await api.get(`${V}/procure/receipts/${r1}/report`).set(org.auth))).toMatchObject({ canReport: false, scanning: true, totals: { missing: 0, damaged: 0, wrong: 0 } });
    expect((await report(r1)).status).toBe(409);

    // Second sitting: 590 of the list, and two serials the vendor never listed. 10 of the list never came (RC00990..RC00999).
    const wrong = ['ZZ-WRONG-1', 'ZZ-WRONG-2'];
    const second = ok(await receive(po.id, {
      inspection: true, shipmentId: shipment.id,
      items: [{ lineId: camLine.id, qty: 592, serials: [...LISTED.slice(400, 990), ...wrong] }, { lineId: cableLine.id, qty: 10 }],
    }));
    r2 = second.receipts[1].id;
    expect(second.receipts[1]).toMatchObject({ missing: 10, unexpected: 2 });
    expect(await DispatchSerial.countDocuments({ tenantId, orderId: po.id, status: 'missing' })).toBe(10);
    expect(await DispatchSerial.countDocuments({ tenantId, orderId: po.id, status: 'received' })).toBe(990);
    // Two sittings and 992 serial numbers: quick even here.
    expect(performance.now() - t0).toBeLessThan(15000);
    expect(await stockOf(cam)).toBe(0); // nothing in stock until it passes
  });

  it('reads the receipt a page at a time, by what became of each unit', async () => {
    const all = await units(r2);
    expect(all).toMatchObject({ total: 592, page: 1, limit: 50, counts: { all: 592, waiting: 592, passed: 0, damaged: 0, wrong: 2, missing: 10 } });
    expect(all.items).toHaveLength(50);
    expect(all.items[0]).toMatchObject({ serial: 'RC00400', name: 'Bulk Camera', result: 'pending', notListed: false });
    const second = await units(r2, '?page=2&limit=100');
    expect(second.items[0].serial).toBe('RC00500');
    const wrong = await units(r2, '?filter=wrong');
    expect(wrong.items.map((x) => x.serial)).toEqual(['ZZ-WRONG-1', 'ZZ-WRONG-2']);
    expect(wrong.items.every((x) => x.notListed)).toBe(true);
    const missing = await units(r2, '?filter=missing');
    expect(missing).toMatchObject({ total: 10, items: expect.arrayContaining([expect.objectContaining({ serial: 'RC00990', name: 'Bulk Camera', status: 'missing' })]) });
    expect((await units(r2, '?q=rc0099&filter=all')).total).toBe(0); // none of the 990s arrived
    const some = await units(r2, '?q=rc00450');
    expect(some.items.map((x) => x.serial)).toEqual(['RC00450']);
    // The receipt's own reply is not 592 units: a page of each line and the whole tally.
    const whole = ok(await api.get(`${V}/procure/receipts/${r2}`).set(org.auth));
    expect(whole.items[0].units.length).toBeLessThanOrEqual(100);
    expect(whole.items[0].serialCount).toBe(592);
    expect(whole.check).toMatchObject({ serials: 592, correct: 590, wrong: 2, missing: 10, waiting: 592, waitingWrong: 2, passed: 0, damaged: 0 });
    expect((await api.get(`${V}/procure/receipts/${r2}/units`).set(sales.auth)).status).toBe(200); // seeing stock is enough to read it
  });

  it('passes the first sitting with one press (pass the rest), and marks some of the second damaged', async () => {
    expect((await inspect(r1, { passRest: true }, sales)).status).toBe(403);
    const done = ok(await inspect(r1, { passRest: true }));
    expect(done).toMatchObject({ state: 'done', passed: 400, damaged: 0, pending: 0 });
    expect(await stockOf(cam)).toBe(400);
    const bad = ['RC00400', 'RC00401', 'RC00402'];
    const step = ok(await inspect(r2, { units: bad.map((serial) => ({ serial, result: 'damaged', reason: 'Cracked dome' })), passRest: false, note: 'Pallet 1' }));
    expect(step).toMatchObject({ state: 'inspecting', passed: 0, damaged: 3 });
    expect((await units(r2)).counts).toMatchObject({ damaged: 3, waiting: 589 });
    // Everything else waiting passes, except the two serials nobody listed: they stay waiting for the report to reject them.
    const rest = ok(await inspect(r2, { passRest: true }));
    expect(rest).toMatchObject({ passed: 587 + 10, damaged: 3, pending: 2, state: 'inspecting' });
    expect(await unit('ZZ-WRONG-1')).toMatchObject({ status: 'inspection' });
    expect(await stockOf(cam)).toBe(400 + 587);
    expect(await stockOf(cable)).toBe(10);
  });

  it('the preview shows what one press will report, with the serials, reasons and counts', async () => {
    const p = ok(await api.get(`${V}/procure/receipts/${r2}/report`).set(org.auth));
    expect(p).toMatchObject({ canReport: true, orderNumber: po.number, vendor: 'Big Vendor', totals: { damaged: 3, missing: 10, wrong: 2 }, reported: [] });
    expect(p.damaged[0]).toMatchObject({ name: 'Bulk Camera', count: 3, reasons: [{ reason: 'Cracked dome', count: 3 }] });
    expect(p.wrong).toMatchObject({ count: 2, serials: ['ZZ-WRONG-1', 'ZZ-WRONG-2'] });
    expect(p.missing[0]).toMatchObject({ name: 'Bulk Camera', count: 10, serials: expect.arrayContaining(['RC00990']) });
    // The first sitting names the same dispatch: what the vendor never sent is missing from its side too.
    expect((await api.get(`${V}/procure/receipts/${r1}/report`).set(org.auth)).body.data).toMatchObject({ canReport: true, totals: { damaged: 0, wrong: 0, missing: 10 } });
  });

  it('one press raises the claims, sends the units back, and tells the vendor once; pressing twice, or at once, claims nothing twice', async () => {
    expect((await report(r2, {}, sales)).status).toBe(403);
    // Two presses at the same moment: one report, one refusal.
    const both = await Promise.all([report(r2, { carrier: 'Own van' }), report(r2, { carrier: 'Own van' })]);
    expect(both.map((x) => x.status).sort()).toEqual([201, 409]);
    const r = both.find((x) => x.status === 201).body.data;
    const refused = both.find((x) => x.status === 409);
    expect(msg(refused)).toMatch(/reported already|being made right now/);
    expect(r).toMatchObject({ receipt: expect.stringMatching(/^GRN/), order: po.number, sentBack: 5, damaged: 5, missing: 10, wrong: 2, told: 1 });
    expect(r.claims.map((c) => c.kind).sort()).toEqual(['damage', 'shortage']);
    expect(await VendorClaim.countDocuments({ tenantId, receiptId: r2 })).toBe(2);

    // The damaged and the wrong units are recorded as sent back to the vendor: out of quarantine, out of stock, never sent on.
    for (const s of ['RC00400', 'RC00402', 'ZZ-WRONG-1', 'ZZ-WRONG-2']) expect(await unit(s)).toMatchObject({ status: 'vendor_returned' });
    expect((await SerialEvent.find({ tenantId, serial: 'ZZ-WRONG-1' }).sort({ at: 1, _id: 1 }).lean()).map((e) => e.kind)).toEqual(['purchased', 'quarantined', 'vendor_claim', 'returned_to_vendor']);
    expect(await unit('RC00500')).toMatchObject({ status: 'in_stock' });
    expect(await stockOf(cam)).toBe(400 + 587); // the stock only ever counted what passed
    // The missing serials are missing on the receipt and freed on the vendor's list.
    expect(await DispatchSerial.countDocuments({ tenantId, orderId: po.id, status: 'missing', live: false })).toBe(10);
    expect((await GoodsReceipt.findOne({ tenantId, _id: r2 }).lean()).missing).toHaveLength(10);

    // The claims: one of each kind, together, with the serials, the reasons and the value.
    const dmg = ok(await api.get(`${V}/procure/claims/${r.claims.find((c) => c.kind === 'damage').id}`).set(org.auth));
    expect(dmg).toMatchObject({ kind: 'damage', state: 'open', returnedAt: expect.any(String), returnInfo: { carrier: 'Own van' }, receiptNumber: expect.any(String), orderNumber: po.number });
    expect(dmg.lines[0]).toMatchObject({ name: 'Bulk Camera', qty: 5, returned: 5 });
    expect(dmg.lines[0].serials.sort()).toEqual(['RC00400', 'RC00401', 'RC00402', 'ZZ-WRONG-1', 'ZZ-WRONG-2']);
    expect(dmg.lines[0].reason).toMatch(/Cracked dome; Serial number is not on your dispatch list/);
    expect(dmg.together).toHaveLength(1);
    expect(dmg.together[0].kind).toBe('shortage');
    expect(dmg.amount).toBe(Math.round(5 * 10000 * 1.18));
    const sht = ok(await api.get(`${V}/procure/claims/${r.claims.find((c) => c.kind === 'shortage').id}`).set(org.auth));
    expect(sht).toMatchObject({ kind: 'shortage', state: 'open' });
    expect(sht.lines[0]).toMatchObject({ qty: 10, reason: 'Listed on your dispatch and did not arrive' });
    expect(sht.lines[0].serials).toHaveLength(10);

    // The vendor sees both, at once, in its own Claims page, with the same details, and was told once.
    const theirs = ok(await api.get(`${V}/portal/vendor/claims?state=active`).set(a.auth));
    expect(theirs.items.map((c) => c.number).sort()).toEqual(r.claims.map((c) => c.number).sort());
    const mine = ok(await api.get(`${V}/portal/vendor/claims/${dmg.id}`).set(a.auth));
    expect(mine.lines[0].serials).toHaveLength(5);
    expect(mine.lines[0].reason).toMatch(/Cracked dome/);
    expect(mine.together[0].number).toBe(sht.number);
    expect(mine.createdByName).toBe('');
    const told = await Notification.find({ tenantId, userId: a.id, type: 'portal.claim' }).lean();
    expect(told).toHaveLength(1);
    expect(told[0].title).toMatch(/5 damaged or wrong, 10 did not arrive/);
    expect(told[0].body).toMatch(/ZZ-WRONG-1|RC00400/);
    expect(told[0].body).not.toMatch(/email/i);

    // The first sitting's receipt has nothing left to report either: the missing serials are claimed once for the order.
    expect((await api.get(`${V}/procure/receipts/${r1}/report`).set(org.auth)).body.data.canReport).toBe(false);
    // Pressed again later: nothing is claimed twice.
    const again = await report(r2);
    expect(again.status).toBe(409);
    expect(msg(again)).toMatch(/reported already/);
    expect(await VendorClaim.countDocuments({ tenantId, receiptId: r2 })).toBe(2);
    // The old way of raising a claim by hand cannot claim what the report claimed either.
    const byHand = await api.post(`${V}/procure/claims`).set(org.auth).send({ receiptId: r2, kind: 'shortage', lines: [{ lineId: camLine.id, serials: ['RC00990'] }] });
    expect(byHand.status).toBe(409);
  });

  it('the courier for the goods sent back can be added afterwards, once; a missing serial that arrives later closes its line', async () => {
    const claims = await VendorClaim.find({ tenantId, receiptId: r2 }).sort({ seq: 1 }).lean();
    const dmg = claims.find((c) => c.kind === 'damage');
    const sht = claims.find((c) => c.kind === 'shortage');
    // The damage report named a carrier already: a second answer is refused. A report without one takes it later.
    expect((await api.post(`${V}/procure/claims/${dmg._id}/return`).set(org.auth).send({ carrier: 'Other' })).status).toBe(409);

    const late = ok(await receive(po.id, { items: [{ lineId: camLine.id, qty: 3, serials: ['RC00990', 'rc00991', 'RC00992'] }] }));
    expect(late.items.find((i) => i.id === camLine.id).received).toBe(400 + 592 + 3);
    const after = ok(await api.get(`${V}/procure/claims/${sht._id}`).set(org.auth));
    expect(after).toMatchObject({ state: 'open' });
    expect(after.lines[0].replaced).toBe(3);
    expect((await GoodsReceipt.findOne({ tenantId, _id: r2 }).lean()).missing).toHaveLength(7);
    // The order has room for 5 more (the 2 wrong serials were counted as received): the last of the missing is closed as not coming.
    ok(await receive(po.id, { items: [{ lineId: camLine.id, qty: 5, serials: serials('RC', 5, 993) }] }));
    expect(ok(await api.get(`${V}/procure/claims/${sht._id}`).set(org.auth)).lines[0].replaced).toBe(8);
    const closed = ok(await api.post(`${V}/procure/claims/${sht._id}/short`).set(org.auth).send({ note: 'The vendor will not send the last two' }));
    expect(closed).toMatchObject({ state: 'settled', settledBy: 'short' });
  });
});

describe('a report without a courier, with only damage, and with a dispatch chosen late', () => {
  let org, vendor, a, cam;
  const receive = (id, body) => api.post(`${V}/procure/orders/${id}/receive`).set(org.auth).send(body);
  const report = (id, body = {}) => api.post(`${V}/procure/receipts/${id}/report`).set(org.auth).send(body);

  beforeAll(async () => {
    org = await newOrg('Report small');
    await setOrgPlan(org, 'enterprise');
    vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Small Vendor', phone: '9840077002' }), 201);
    a = await login(org, `vendor/${vendor.id}`, 'Person at the small vendor');
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Small Camera', price: 2500, purchasePrice: 100, gstRate: 18, trackStock: true, openingStock: 0 }), 201);
  });

  it('names the dispatch at the report when the receipt did not, and closes a claim as the goods come; the courier is added later', async () => {
    const po = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, terms: 'advance', items: [{ productId: cam.id, qty: 6, unitPrice: 100, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${po.id}/accept`).set(a.auth));
    const sh = ok(await api.post(`${V}/portal/vendor/orders/${po.id}/dispatch`).set(a.auth).send({ carrier: 'Road', lines: [{ lineId: po.items[0].id, qty: 6, serials: ['SM-1', 'SM-2', 'SM-3', 'SM-4', 'SM-5', 'SM-6'] }] })).shipments[0];
    // Received without naming the dispatch: what was not scanned is not known to be missing.
    const v = ok(await receive(po.id, { inspection: true, items: [{ lineId: po.items[0].id, qty: 4, serials: ['SM-1', 'SM-2', 'SM-3', 'SM-4'] }] }));
    const grn = v.receipts[0].id;
    expect(v.receipts[0].missing).toBe(0);
    expect((await api.post(`${V}/procure/receipts/${grn}/inspect`).set(org.auth).send({ passRest: true, units: [{ serial: 'SM-2', result: 'damaged', reason: 'Wet' }] })).status).toBe(200);
    const p = ok(await api.get(`${V}/procure/receipts/${grn}/report`).set(org.auth));
    expect(p).toMatchObject({ canReport: true, totals: { damaged: 1, missing: 0 } });
    expect(p.dispatches).toMatchObject([{ id: sh.id, listed: 6, notReceived: 2 }]);
    expect((await report(grn, { shipmentId: '000000000000000000000001' })).status).toBe(400);
    const r = ok(await report(grn, { shipmentId: sh.id, note: 'Please collect them' }), 201);
    expect(r).toMatchObject({ damaged: 1, missing: 2, sentBack: 1 });
    const dmg = ok(await api.get(`${V}/procure/claims/${r.claims.find((c) => c.kind === 'damage').id}`).set(org.auth));
    expect(dmg.returnInfo).toMatchObject({ carrier: '' });
    expect(dmg.note).toMatch(/Please collect them/);
    // The courier is added afterwards, once.
    const named = ok(await api.post(`${V}/procure/claims/${dmg.id}/return`).set(org.auth).send({ carrier: 'Blue Dart', trackingNo: 'BD123' }));
    expect(named.returnInfo).toMatchObject({ carrier: 'Blue Dart', trackingNo: 'BD123' });
    expect(named.history.map((h) => h.action)).toContain('courier added');
    expect((await api.post(`${V}/procure/claims/${dmg.id}/return`).set(org.auth).send({ carrier: 'Again' })).status).toBe(409);
    const theirs = ok(await api.get(`${V}/portal/vendor/claims/${dmg.id}`).set(a.auth));
    expect(theirs.returnInfo).toMatchObject({ carrier: 'Blue Dart' });
    // Nothing left to report.
    expect((await report(grn)).status).toBe(409);
  });

  it('a serial reported missing that comes after all settles its claim', async () => {
    const po = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, terms: 'advance', items: [{ productId: cam.id, qty: 3, unitPrice: 100, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${po.id}/accept`).set(a.auth));
    const sh = ok(await api.post(`${V}/portal/vendor/orders/${po.id}/dispatch`).set(a.auth).send({ carrier: 'Road', lines: [{ lineId: po.items[0].id, qty: 3, serials: ['LT-1', 'LT-2', 'LT-3'] }] })).shipments[0];
    const v = ok(await receive(po.id, { shipmentId: sh.id, items: [{ lineId: po.items[0].id, qty: 1, serials: ['LT-1'] }] }));
    const r = ok(await report(v.receipts[0].id), 201);
    expect(r).toMatchObject({ missing: 2, damaged: 0, sentBack: 0 });
    expect(r.claims).toHaveLength(1);
    const one = ok(await receive(po.id, { items: [{ lineId: po.items[0].id, qty: 1, serials: ['LT-2'] }] }));
    expect(ok(await api.get(`${V}/procure/claims/${r.claims[0].id}`).set(org.auth))).toMatchObject({ state: 'open', lines: [{ replaced: 1 }] });
    ok(await receive(po.id, { items: [{ lineId: po.items[0].id, qty: 1, serials: ['lt-3'] }] }));
    expect(ok(await api.get(`${V}/procure/claims/${r.claims[0].id}`).set(org.auth))).toMatchObject({ state: 'settled', settledBy: 'replacement' });
    expect(one.items[0].received).toBe(2);
  });
});

describe('5000 serial numbers stay quick', () => {
  let org, tenantId, vendor, products, server, big;
  const sizes = [1667, 1667, 1666];

  // One long-lived server, called with fetch (see fetchApi).
  beforeAll(async () => {
    const { app } = await import('./helpers.js');
    server = http.createServer(app).listen(0);
    big = fetchApi(server);
    org = await newOrg('Receiving 5000');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    vendor = ok(await big.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Huge Vendor', phone: '9840077003' }), 201);
    products = [];
    for (const n of ['A', 'B', 'C']) products.push(ok(await big.post(`${V}/products`).set(org.auth).send({ name: `Huge ${n}`, price: 2500, purchasePrice: 10, gstRate: 18, trackStock: true, openingStock: 0 }), 201));
  });

  afterAll(() => new Promise((done) => server.close(done)));

  it('receives, reads, inspects and reports 5000 units inside a few seconds', async () => {
    const po = ok(await big.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, terms: 'advance', items: products.map((p, i) => ({ productId: p.id, qty: sizes[i], unitPrice: 10, gstRate: 18 })) }), 201);
    const lists = sizes.map((n, i) => serials(`H${i}-`, n));
    // The vendor's dispatch of 5000 serials is the vendor side's own test (procure-vendor-dispatch): it is written straight into the
    // database here, so this test is about receiving.
    const sh = { id: String(new mongoose.Types.ObjectId()) };
    await PurchaseOrder.updateOne({ tenantId, _id: po.id }, { $push: { shipments: { _id: sh.id, carrier: 'Road', at: new Date(), byName: 'Vendor', lines: po.items.map((it, i) => ({ lineId: it.id, qty: sizes[i], serialCount: sizes[i] })) } }, $set: { vendorState: 'dispatched' } });
    await DispatchSerial.insertMany(po.items.flatMap((it, i) => lists[i].map((serial) => ({ tenantId, serial, vendorId: vendor.id, orderId: po.id, shipmentId: sh.id, lineId: it.id, productId: products[i].id, name: it.name }))), { ordered: true });
    const time = async (fn, what = '') => { const s = performance.now(); try { return [await fn(), performance.now() - s]; } catch (e) { e.message = `${what}: ${e.message}`; throw e; } };
    // All of it arrives except the last 5 of each line.
    const [rec, tReceive] = await time(async () => ok(await big.post(`${V}/procure/orders/${po.id}/receive`).set(org.auth).send({
      inspection: true, shipmentId: sh.id, items: po.items.map((it, i) => ({ lineId: it.id, qty: sizes[i] - 5, serials: lists[i].slice(0, -5) })),
    })), 'receive');
    const grn = rec.receipts[0].id;
    expect(rec.receipts[0]).toMatchObject({ missing: 15 });
    const [page, tPage] = await time(async () => ok(await big.get(`${V}/procure/receipts/${grn}/units?filter=waiting&limit=100`).set(org.auth)), 'units page');
    expect(page).toMatchObject({ total: 4985, counts: { waiting: 4985 } });
    const [, tDetail] = await time(async () => ok(await big.get(`${V}/procure/receipts/${grn}`).set(org.auth)), 'receipt');
    const [, tInspect] = await time(async () => ok(await big.post(`${V}/procure/receipts/${grn}/inspect`).set(org.auth).send({
      passRest: true, units: lists.flatMap((l) => l.slice(0, 3).map((serial) => ({ serial, result: 'damaged', reason: 'Dented' }))),
    })), 'inspect');
    const [rep, tReport] = await time(async () => ok(await big.post(`${V}/procure/receipts/${grn}/report`).set(org.auth).send({}), 201), 'report');
    expect(rep).toMatchObject({ damaged: 9, missing: 15 });
    expect(await SerialUnit.countDocuments({ tenantId, status: 'vendor_returned' })).toBe(9);
    expect(await SerialUnit.countDocuments({ tenantId, status: 'in_stock' })).toBe(4985 - 9);
    if (process.env.VRECV_TIMINGS) (await import('node:fs')).appendFileSync(process.env.VRECV_TIMINGS, `5000 serials (ms): receive ${Math.round(tReceive)}, page ${Math.round(tPage)}, receipt ${Math.round(tDetail)}, inspect ${Math.round(tInspect)}, report ${Math.round(tReport)}\n`);
    // A generous ceiling for a busy machine; on a quiet one each of these is well under two seconds.
    for (const [name, ms] of Object.entries({ tReceive, tPage, tDetail, tInspect, tReport })) expect(ms, name).toBeLessThan(9000);
  }, 120_000);
});
