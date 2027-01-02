import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { PurchaseOrder } from '../src/modules/procure/models.js';
import { Notification } from '../src/models/index.js';
import { trackingLink, COURIER_PAGES, STEPS } from '../src/modules/procure/courier.js';

/**
 * The courier on the vendor's dispatch: the steps the vendor updates (picked up, in transit, out for delivery, delivered), what the
 * company records (after ringing the courier, and that the goods reached the warehouse), a trail that is never edited, a notice to
 * the other side on each change, a plain link to the courier's own page, and who may see it all: that vendor and the company's
 * buyers, nobody else. Nothing is read from a courier.
 */
useTestApp();

const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const msg = (r) => r.body.error?.message || '';

async function login(org, path, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/${path}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { id: add.login.id, auth: bearer(acc.accessToken) };
}

describe('the courier on a dispatch', () => {
  let org, tenantId, vendor, other, a, b, cam, distributor, dist, technician, sales;
  const order = async (who = a, vendorId = vendor.id, qty = 4) => {
    const po = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId, terms: 'advance', items: [{ productId: cam.id, qty, unitPrice: 100, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${po.id}/accept`).set(who.auth));
    return po;
  };
  const dispatch = async (po, body = {}, who = a) => {
    const o = ok(await api.post(`${V}/portal/vendor/orders/${po.id}/dispatch`).set(who.auth).send({ carrier: 'Blue Dart', trackingNo: 'BD 4455 1', ...body }));
    return o.shipments.at(-1);
  };
  const step = (who, po, s, status, note) => api.post(`${V}/portal/vendor/orders/${po.id}/shipments/${s.id}/status`).set(who.auth).send({ status, note });
  const staffStep = (who, po, s, status, note) => api.post(`${V}/procure/orders/${po.id}/shipments/${s.id}/status`).set(who.auth).send({ status, note });
  const staffView = async (po) => ok(await api.get(`${V}/procure/orders/${po.id}`).set(org.auth));
  const vendorView = async (who, po) => ok(await api.get(`${V}/portal/vendor/orders/${po.id}`).set(who.auth));

  beforeAll(async () => {
    org = await newOrg('Courier');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'RamCO Dealer Pvt Ltd', phone: '9840078001' }), 201);
    other = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Second Vendor', phone: '9840078002' }), 201);
    a = await login(org, `vendor/${vendor.id}`, 'Ram at RamCO');
    b = await login(org, `vendor/${other.id}`, 'Person at the second vendor');
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Dome Camera', price: 2500, purchasePrice: 100, gstRate: 18, trackStock: true, openingStock: 0 }), 201);
    const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Zenith Distribution', phone: '9840078003', company: 'Zenith Distribution' }), 201);
    distributor = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind: 'distributor' }), 201);
    dist = await login(org, `network/${distributor.id}`, 'Person at the distributor');
    technician = await addMember(org, 'technician');
    sales = await addMember(org, 'sales_executive');
  });

  it('a dispatch starts at Dispatched; the vendor moves it forward, each step is in the trail and tells the buyers', async () => {
    const po = await order();
    const s = await dispatch(po, { expectedOn: '2099-01-01' });
    expect(s).toMatchObject({ status: 'dispatched', statusLabel: 'Dispatched', updatedBy: 'vendor', late: false });
    expect(s.trail).toHaveLength(1);
    expect(s.next.map((x) => x.key)).toEqual(['picked_up', 'in_transit', 'out_for_delivery', 'delivered']); // the vendor cannot record the company's own receipt
    expect(s.track).toMatchObject({ courier: 'Blue Dart', url: expect.stringMatching(/^https:\/\/www\.bluedart\.com\//), withNumber: false });

    const r = ok(await step(a, po, s, 'picked_up', 'Picked up at 5 pm'));
    expect(r.shipments[0]).toMatchObject({ status: 'picked_up', statusLabel: 'Picked up by the courier', updatedBy: 'vendor' });
    expect(r.shipments[0].trail.map((t) => t.status)).toEqual(['dispatched', 'picked_up']);
    expect(r.shipments[0].trail[1]).toMatchObject({ by: 'vendor', note: 'Picked up at 5 pm', byName: 'Ram at RamCO' });
    ok(await step(a, po, s, 'out_for_delivery')); // steps may be skipped, never undone
    expect((await step(a, po, s, 'in_transit')).status).toBe(409);
    expect(msg(await step(a, po, s, 'in_transit'))).toMatch(/cannot go back/);
    expect(msg(await step(a, po, s, 'out_for_delivery'))).toMatch(/add a note/); // the same step again says nothing new
    ok(await step(a, po, s, 'out_for_delivery', 'Delayed by rain, out again tomorrow')); // ...unless it says something
    ok(await step(a, po, s, 'delivered'));

    // The company's buyers see the same, as the vendor's word and with its time.
    const seen = (await staffView(po)).shipments[0];
    expect(seen).toMatchObject({ status: 'delivered', updatedBy: 'vendor' });
    expect(seen.trail.map((t) => t.status)).toEqual(['dispatched', 'picked_up', 'out_for_delivery', 'out_for_delivery', 'delivered']);
    expect(seen.trail.every((t) => t.at)).toBe(true);
    // One notice per step to each person who may see purchasing, none to anyone else.
    const notes = await Notification.find({ tenantId, type: 'purchase.courier' }).lean();
    expect(notes.length).toBe(4 * (await Notification.distinct('userId', { tenantId, type: 'purchase.courier' })).length);
    expect(notes.some((n) => String(n.userId) === technician.id)).toBe(false);
    expect(notes[0].body).toMatch(/not read from the courier/);
    expect(notes[0].link).toContain(po.id);
  });

  it('the company records a step and its receipt; the vendor is told, is not told who, and can no longer move it', async () => {
    const po = await order();
    const s = await dispatch(po);
    // A step the company records is marked as the company's, and the vendor may still move on from it.
    const viaPhone = ok(await staffStep(org, po, s, 'in_transit', 'Rang the courier: at the Chennai hub'));
    expect(viaPhone.shipments[0]).toMatchObject({ status: 'in_transit', updatedBy: 'company' });
    const v = (await vendorView(a, po)).shipments[0];
    expect(v.trail.find((t) => t.status === 'in_transit')).toMatchObject({ by: 'company', byName: '', note: 'Rang the courier: at the Chennai hub' });
    expect(JSON.stringify(v)).not.toContain(org.user.name);
    expect(await Notification.countDocuments({ tenantId, userId: a.id, type: 'portal.courier' })).toBe(1);
    expect(v.next.map((x) => x.key)).toEqual(['out_for_delivery', 'delivered']);

    ok(await step(a, po, s, 'delivered'));
    const got = ok(await staffStep(org, po, s, 'received', 'At the warehouse gate'));
    expect(got.shipments[0]).toMatchObject({ status: 'received', statusLabel: 'Received by the company', next: [] });
    expect(await Notification.countDocuments({ tenantId, userId: a.id, type: 'portal.courier' })).toBe(2);
    // After the company's receipt the vendor can change nothing.
    expect((await step(a, po, s, 'delivered', 'changed my mind')).status).toBe(409);
    expect(msg(await step(a, po, s, 'delivered', 'changed my mind'))).toMatch(/received this dispatch|cannot go back/);
    expect((await vendorView(a, po)).shipments[0].next).toEqual([]);
  });

  it('the vendor cannot record the company\'s own step; nobody else can touch or see the dispatch', async () => {
    const po = await order();
    const s = await dispatch(po);
    expect((await step(a, po, s, 'received')).status).toBe(403);
    // Another vendor, a distributor, and a login with no purchasing rights: not found or refused, never the dispatch.
    expect((await step(b, po, s, 'picked_up')).status).toBe(404);
    expect((await api.get(`${V}/portal/vendor/orders/${po.id}`).set(b.auth)).status).toBe(404);
    expect((await step(dist, po, s, 'picked_up')).status).toBe(403);
    expect((await api.get(`${V}/portal/vendor/orders/${po.id}`).set(dist.auth)).status).toBe(403);
    for (const who of [technician, dist, a, b]) expect((await staffStep(who, po, s, 'received')).status).toBe(403);
    expect((await api.get(`${V}/procure/orders/${po.id}`).set(technician.auth)).status).toBe(403);
    expect((await api.get(`${V}/procure/orders/${po.id}/journey`).set(technician.auth)).status).toBe(403);
    // A bad step or a dispatch that is not on the order.
    expect((await step(a, po, s, 'teleported')).status).toBe(422);
    expect((await api.post(`${V}/portal/vendor/orders/${po.id}/shipments/${po.id}/status`).set(a.auth).send({ status: 'picked_up' })).status).toBe(404);
    // Sales staff may read purchasing? Only with purchases.view: the same rule as the order itself.
    
    expect((await staffStep(sales, po, s, 'received')).status).toBe(403); // recording needs purchases.edit, purchases.create or inventory.adjust
  });

  it('two people record the same step at once: one wins, and a dispatch made before steps existed starts at Dispatched', async () => {
    const po = await order();
    const s = await dispatch(po);
    const both = await Promise.all([step(a, po, s, 'picked_up'), staffStep(org, po, s, 'picked_up')]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await staffView(po)).shipments[0].trail.filter((t) => t.status === 'picked_up')).toHaveLength(1);

    const old = await order();
    const os = await dispatch(old);
    await PurchaseOrder.collection.updateOne({ _id: new (await import('mongoose')).default.Types.ObjectId(old.id) }, { $unset: { 'shipments.0.status': '', 'shipments.0.trail': '' } });
    const v = (await vendorView(a, old)).shipments[0];
    expect(v).toMatchObject({ status: 'dispatched', trail: [expect.objectContaining({ status: 'dispatched' })] });
    ok(await step(a, old, os, 'in_transit'));
    expect((await vendorView(a, old)).shipments[0].status).toBe('in_transit');
  });

  it('goods received against the dispatch record that the company received it', async () => {
    const po = await order(a, vendor.id, 2);
    const s = await dispatch(po);
    const r = ok(await api.post(`${V}/procure/orders/${po.id}/receive`).set(org.auth).send({ shipmentId: s.id, items: [{ lineId: po.items[0].id, qty: 2 }] }));
    expect(r.shipments[0]).toMatchObject({ status: 'received', updatedBy: 'company' });
    expect(r.shipments[0].trail.at(-1).note).toMatch(/^Goods receipt GRN/);
    expect((await vendorView(a, po)).shipments[0]).toMatchObject({ status: 'received' });
    expect(await Notification.countDocuments({ tenantId, userId: a.id, type: 'portal.courier', body: /received your dispatch/ })).toBe(1);
  });

  it('a late dispatch is marked late until it is delivered', async () => {
    const po = await order();
    const s = await dispatch(po, { dispatchedOn: '2026-12-01', expectedOn: '2026-12-10' });
    expect(s.late).toBe(true);
    ok(await step(a, po, s, 'delivered'));
    expect((await vendorView(a, po)).shipments[0].late).toBe(false);
  });

  it('the courier\'s tracking link: its own public page for a courier we know, none otherwise, and the number only where the page takes it', () => {
    expect(trackingLink('FedEx Express', '7777 8888 9999')).toEqual({ courier: 'FedEx', label: "Open FedEx's tracking page", url: 'https://www.fedex.com/fedextrack/?trknbr=777788889999', withNumber: true });
    expect(trackingLink('Blue Dart', 'ABC')).toMatchObject({ courier: 'Blue Dart', withNumber: false, url: 'https://www.bluedart.com/tracking' });
    expect(trackingLink('dtdc', '')).toMatchObject({ courier: 'DTDC', withNumber: false });
    expect(trackingLink('FedEx', '')).toMatchObject({ withNumber: false, url: 'https://www.fedex.com/fedextrack/' }); // no number: the page itself
    expect(trackingLink('Sharma Road Lines', 'LR-5')).toBeNull();
    expect(trackingLink('', '')).toBeNull();
    // A hostile number cannot change where the link goes.
    expect(trackingLink('UPS', '1Z&x=https://evil.example/ ')).toMatchObject({ url: expect.stringMatching(/^https:\/\/www\.ups\.com\/track\?loc=en_IN&tracknum=1Z%26x%3Dhttps%3A%2F%2Fevil\.example%2F$/) });
    for (const c of COURIER_PAGES) expect(new URL(c.page).protocol).toBe('https:');
    expect(STEPS.map((x) => x.key)).toEqual(['dispatched', 'picked_up', 'in_transit', 'out_for_delivery', 'delivered', 'received']);
  });
});
