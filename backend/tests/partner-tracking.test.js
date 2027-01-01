import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import { Notification } from '../src/models/index.js';

/**
 * The courier's steps on a shipment between two sides of the network (modules/partners/track.js): the company to a
 * distributor (300 units to Ben), a distributor to its dealer. Only the two sides and the company's staff see or enter
 * them; a person's name is shown to their own side only.
 */
useTestApp();

const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
async function tradeLogin(org, partnerId, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/network/${partnerId}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { id: add.login.id, auth: bearer(acc.accessToken) };
}

describe('courier steps on a shipment', () => {
  let org, cam, ben, other, dealerB, dealerO, BEN, OTHER, DEALER, DEALER_O, sale;
  const track = (who, id, body) => api.post(`${V}/portal/trade/transfers/${id}/track`).set(who.auth).send(body);
  const staffTrack = (id, body) => api.post(`${V}/partners/transfers/${id}/track`).set(org.auth).send(body);
  const seen = (who, id) => api.get(`${V}/portal/trade/transfers/${id}`).set(who.auth);

  beforeAll(async () => {
    org = await newOrg('Courier steps');
    await setOrgPlan(org, 'enterprise');
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Camera', sku: 'CAM', price: 2000, gstRate: 18, trackStock: true, openingStock: 1000 }), 201);
    const customer = async (name, phone) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
    const partner = async (name, phone, kind) => ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: (await customer(name, phone)).id, kind }), 201);
    ben = await partner('Ben Distributors', '9840070001', 'distributor');
    other = await partner('Other Distributors', '9840070002', 'distributor');
    dealerB = await partner('Ben Dealer', '9840070003', 'dealer');
    dealerO = await partner('Other Dealer', '9840070004', 'dealer');
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: ben.id, dealerId: dealerB.id, creditDays: 15 }), 201);
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: other.id, dealerId: dealerO.id, creditDays: 15 }), 201);
    BEN = await tradeLogin(org, ben.id, 'Person at Ben');
    OTHER = await tradeLogin(org, other.id, 'Person at Other');
    DEALER = await tradeLogin(org, dealerB.id, 'Person at Ben Dealer');
    DEALER_O = await tradeLogin(org, dealerO.id, 'Person at Other Dealer');
  });

  it('the company sends 300 units to Ben; nothing can be recorded before the dispatch', async () => {
    sale = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: ben.id, lines: [{ productId: cam.id, qty: 300 }] }), 201);
    expect(sale).toMatchObject({ state: 'packed', items: 300, shipment: { tracking: null } });
    expect((await staffTrack(sale.id, { status: 'picked_up' })).status).toBe(409);
    expect((await track(BEN, sale.id, { status: 'picked_up' })).status).toBe(409);
  });

  it('the dispatch starts the trail, with a link to the courier’s own page', async () => {
    const soon = new Date(Date.now() + 3 * 864e5).toISOString();
    const sent = ok(await api.post(`${V}/partners/transfers/${sale.id}/dispatch`).set(org.auth).send({ courier: 'Blue Dart', docket: 'BD 4411', expectedAt: soon }));
    const t = sent.shipment.tracking;
    expect(t).toMatchObject({ status: 'dispatched', statusLabel: 'Dispatched', late: false, updatedBy: 'seller' });
    expect(t.trail.map((x) => x.status)).toEqual(['dispatched']);
    expect(t.track).toMatchObject({ courier: 'Blue Dart', url: expect.stringContaining('bluedart.com') });
    expect(t.next.map((x) => x.key)).toEqual(['picked_up', 'in_transit', 'out_for_delivery', 'delivered']);
    // Ben sees the same, and the docket.
    const mine = ok(await seen(BEN, sale.id));
    expect(mine.shipment).toMatchObject({ courier: 'Blue Dart', docket: 'BD 4411', tracking: { status: 'dispatched' } });
  });

  it('no other distributor or dealer sees the tracking details, or can enter a step', async () => {
    for (const who of [OTHER, DEALER, DEALER_O]) {
      expect((await seen(who, sale.id)).status).toBe(404);
      expect((await track(who, sale.id, { status: 'picked_up' })).status).toBe(404);
    }
    expect(ok(await api.get(`${V}/portal/trade/purchases`).set(OTHER.auth)).total).toBe(0);
  });

  it('the company enters a step and Ben is told; Ben enters one and the company is told; names stay on their own side', async () => {
    const one = ok(await staffTrack(sale.id, { status: 'picked_up', note: 'Collected from the warehouse' }));
    expect(one.shipment.tracking).toMatchObject({ status: 'picked_up', updatedBy: 'seller' });
    expect(await Notification.exists({ tenantId: org.user.tenantId, userId: BEN.id, type: 'portal.courier' })).toBeTruthy();
    // Ben reads the step, but not who at the company entered it.
    const benSees = ok(await seen(BEN, sale.id)).shipment.tracking;
    expect(benSees.trail.map((x) => x.status)).toEqual(['dispatched', 'picked_up']);
    expect(benSees.trail[1]).toMatchObject({ label: 'Picked up by the courier', by: 'seller', byName: '', note: 'Collected from the warehouse' });

    const two = ok(await track(BEN, sale.id, { status: 'in_transit', note: 'Rang the courier' }));
    expect(two.shipment.tracking).toMatchObject({ status: 'in_transit', updatedBy: 'buyer' });
    expect(two.shipment.tracking.trail[2].byName).toBe('Person at Ben'); // Ben's own name is shown to Ben ...
    const staffSees = ok(await api.get(`${V}/partners/transfers/${sale.id}`).set(org.auth)).shipment.tracking;
    expect(staffSees.trail[2]).toMatchObject({ by: 'buyer', byName: expect.stringContaining('Ben') }); // ... and to the company's staff
    expect(await Notification.exists({ tenantId: org.user.tenantId, userId: org.user.id, type: 'partner.courier' })).toBeTruthy();
  });

  it('a step never goes back, a step said twice needs a note, and the receipt is not entered by hand', async () => {
    expect((await staffTrack(sale.id, { status: 'picked_up' })).status).toBe(409);
    expect((await staffTrack(sale.id, { status: 'in_transit' })).status).toBe(409);
    ok(await staffTrack(sale.id, { status: 'in_transit', note: 'Reached the Chennai hub' }));
    expect((await staffTrack(sale.id, { status: 'received' })).status).toBe(422);
    expect((await staffTrack(sale.id, { status: 'arrived' })).status).toBe(422);
    const out = ok(await track(BEN, sale.id, { status: 'out_for_delivery' }));
    expect(out.shipment.tracking.next.map((x) => x.key)).toEqual(['delivered']);
  });

  it('Ben receives it: the trail ends with Received, and nothing more can be entered', async () => {
    const got = ok(await api.post(`${V}/portal/trade/transfers/${sale.id}/receive`).set(BEN.auth).send({}));
    expect(got).toMatchObject({ state: 'received', shipment: { tracking: { status: 'received', statusLabel: 'Received by the buyer', next: [] } } });
    expect(got.shipment.tracking.trail.map((x) => x.status)).toEqual(['dispatched', 'picked_up', 'in_transit', 'in_transit', 'out_for_delivery', 'received']);
    expect((await track(BEN, sale.id, { status: 'delivered' })).status).toBe(409);
    expect((await staffTrack(sale.id, { status: 'delivered' })).status).toBe(409);
  });

  it('a distributor ships to its own dealer: the two sides track it, no other distributor or dealer does, and staff only watch', async () => {
    const sold = ok(await api.post(`${V}/portal/trade/sales`).set(BEN.auth).send({ buyerId: dealerB.id, lines: [{ productId: cam.id, qty: 40, rate: 2500 }] }), 201);
    const sent = ok(await api.post(`${V}/portal/trade/sales/${sold.id}/dispatch`).set(BEN.auth).send({ courier: 'Local Express', docket: 'LE-9' }));
    expect(sent.shipment.tracking).toMatchObject({ status: 'dispatched', track: null });
    // Either side enters steps.
    expect(ok(await track(BEN, sold.id, { status: 'picked_up' })).shipment.tracking).toMatchObject({ status: 'picked_up', updatedBy: 'seller' });
    const byDealer = ok(await track(DEALER, sold.id, { status: 'out_for_delivery' }));
    expect(byDealer.shipment.tracking).toMatchObject({ status: 'out_for_delivery', updatedBy: 'buyer' });
    expect(await Notification.exists({ tenantId: org.user.tenantId, userId: BEN.id, type: 'portal.courier' })).toBeTruthy();
    // Another distributor and another dealer see nothing of it.
    for (const who of [OTHER, DEALER_O]) {
      expect((await seen(who, sold.id)).status).toBe(404);
      expect((await track(who, sold.id, { status: 'delivered' })).status).toBe(404);
    }
    // The company's staff can read it, but do not enter steps on a partner's sale.
    const staffView = ok(await api.get(`${V}/partners/transfers?seller=${ben.id}`).set(org.auth));
    expect(staffView.items.find((x) => x.id === sold.id).shipment.tracking).toMatchObject({ status: 'out_for_delivery', next: [] });
    expect((await staffTrack(sold.id, { status: 'delivered' })).status).toBe(404);
    // The dealer's receipt closes it.
    const done = ok(await api.post(`${V}/portal/trade/transfers/${sold.id}/receive`).set(DEALER.auth).send({}));
    expect(done.shipment.tracking).toMatchObject({ status: 'received', next: [] });
  });
});
