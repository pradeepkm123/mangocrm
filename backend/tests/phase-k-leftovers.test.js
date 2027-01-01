import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import { ReturnNote, SerialUnit } from '../src/modules/partners/model.js';
import { dayOf } from '../src/modules/rewards/engine.js';

/**
 * Phase K3 (docs/CHANNEL_NETWORK_PLAN.md, the Phase J leftovers), through the API:
 *  1. returns and shortages to decide are counted apart, on the Super Admin dashboard and on a
 *     distributor's portal overview;
 *  2. a purchases target takes off the units found and credited on a shortage said delivered;
 *  3. the portal's Returns and shortages report counts their credit in its accepted or credited amount;
 *  4. to its buyer, a unit found in the company's stock and credited on its shortage reads credited,
 *     not passed on, and the returns list gives the units found apart from what came into its stock.
 */
useTestApp();

const V = '/api/v1';
const ALL = { from: '2020-01-01' };
const TODAY = dayOf();
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
/** A line's value as the sale priced it: the units at its rate, less its coupon discount, plus GST (paise). */
const priced = (rate, qty, pct, gst) => {
  const gross = Math.round(qty * rate);
  const taxable = gross - Math.round((gross * pct) / 100);
  return taxable + Math.round((taxable * gst) / 100);
};

let seq = 0;
const mail = (who) => `${who.toLowerCase().replace(/\W+/g, '.')}.k3.${(seq += 1)}.${Date.now()}@example.com`;
const accept = async (link) => bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token: new URL(link).searchParams.get('token'), password: 'Passw0rd!' })).accessToken);
/** A member with a role of exactly these permissions, signed in. */
async function member(org, name, permissions) {
  const role = ok(await api.post(`${V}/roles`).set(org.auth).send({ name, scope: 'all', permissions }), 201);
  const email = mail(name);
  ok(await api.post(`${V}/users`).set(org.auth).send({ name, email, roleId: role.id, password: 'Passw0rd!' }), 201);
  return { auth: bearer(ok(await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!' })).accessToken) };
}
/** A distributor's or dealer's portal login, signed in through its invitation. */
async function portalLogin(org, partnerId, name) {
  const add = ok(await api.post(`${V}/partners/network/${partnerId}/logins`).set(org.auth).send({ name, email: mail(name) }), 201);
  return { auth: await accept(add.devInviteLink) };
}

describe('K3 the Phase J leftovers', () => {
  let org, tenantId, cable, box, box2, dist, dealer, D, R, supervisor;
  const BOX = 150000; // ₹1,500 a unit, 18% GST, no coupon
  const sellToDist = async (lines) => {
    const s = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: dist.id, lines }), 201);
    ok(await api.post(`${V}/partners/transfers/${s.id}/dispatch`).set(org.auth).send({}));
    return s;
  };
  const distSells = async (lines) => {
    const s = ok(await api.post(`${V}/portal/trade/sales`).set(D.auth).send({ buyerId: dealer.id, lines }), 201);
    ok(await api.post(`${V}/portal/trade/sales/${s.id}/dispatch`).set(D.auth).send({}));
    return s;
  };
  const receive = (id, who, body = {}) => api.post(`${V}/portal/trade/transfers/${id}/receive`).set(who.auth).send(body);
  const shortageOf = (transferId) => ReturnNote.findOne({ tenantId, kind: 'shortage', transferId }).lean();
  const decide = (n, body) => api.post(`${V}/partners/returns/${n._id || n.id}/decide`).set(org.auth).send(body);
  const unit = (serial) => SerialUnit.findOne({ tenantId, serial }).lean();
  const statusFor = async (who, serial) => ok(await api.get(`${V}/portal/trade/serials/${serial}`).set(who.auth)).status;
  /** A stock audit of the main warehouse, by category, that finds `serials` on its shelf. */
  const audit = async (category, productId, serials) => {
    const main = ok(await api.get(`${V}/warehouses`).set(org.auth)).items.find((w) => w.main);
    const a = ok(await api.post(`${V}/warehouses/audits`).set(org.auth).send({ warehouseId: main.id, scope: { kind: 'category', value: category } }), 201);
    ok(await api.patch(`${V}/warehouses/audits/${a.id}/count`).set(org.auth).send({ lines: [{ productId, counted: a.lines[0].expected + serials.length, scanned: serials }] }));
    ok(await api.post(`${V}/warehouses/audits/${a.id}/submit`).set(org.auth));
    ok(await api.post(`${V}/warehouses/audits/${a.id}/decide`).set(supervisor.auth).send({ approve: true }));
  };

  beforeAll(async () => {
    org = await newOrg('Leftovers org');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    const product = async (body) => ok(await api.post(`${V}/products`).set(org.auth).send({ gstRate: 18, trackStock: true, openingStock: 20, ...body }), 201);
    cable = await product({ name: 'Cable roll', sku: 'K3-CBL', price: 400, openingStock: 50 });
    box = await product({ name: 'Box camera', sku: 'K3-BOX', price: 1500, category: 'K3 audited' });
    box2 = await product({ name: 'Turret camera', sku: 'K3-TUR', price: 1500, category: 'K3 audited 2' });
    const customer = async (name, phone) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
    dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: (await customer('Leftover Distributor', '9840095001')).id, kind: 'distributor' }), 201);
    dealer = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: (await customer('Leftover Dealer', '9840095002')).id, kind: 'dealer' }), 201);
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: dealer.id, creditDays: 15 }), 201);
    D = await portalLogin(org, dist.id, 'Person at Leftover Distributor');
    R = await portalLogin(org, dealer.id, 'Person at Leftover Dealer');
    supervisor = await member(org, 'Stores supervisor', ['inventory.view', 'inventory.adjust', 'inventory.approve', 'products.view']);
  });

  it('1: returns and shortages to decide are counted apart, on the dashboard and on a distributor’s overview, each opening its own list', async () => {
    // To the company: a shortage the distributor reported at a receipt, and a return it asked for.
    const s1 = await sellToDist([{ productId: cable.id, qty: 10, rate: 400 }]);
    ok(await receive(s1.id, D, { short: [{ productId: cable.id, qty: 1 }] }));
    const s2 = await sellToDist([{ productId: cable.id, qty: 2, rate: 400 }]);
    ok(await receive(s2.id, D));
    ok(await api.post(`${V}/portal/trade/returns`).set(D.auth).send({ transferId: s2.id, reason: 'Not needed', lines: [{ productId: cable.id, qty: 1 }] }), 201);

    const dash = ok(await api.get(`${V}/partners/dashboard`).set(org.auth));
    expect(dash.sales.waiting).toMatchObject({ returns: 1, shortages: 1 });
    // The company's list, by kind, as the dashboard's two lines open it.
    const list = async (kind) => ok(await api.get(`${V}/partners/returns`).query({ kind, state: 'requested' }).set(org.auth));
    expect((await list('shortage')).items.map((x) => x.kind)).toEqual(['shortage']);
    expect((await list('return')).items.map((x) => x.kind)).toEqual(['return']);

    // To the distributor: its dealer reports a shortage on one of its sales, and asks to return from another.
    const d1 = await distSells([{ productId: cable.id, qty: 3, rate: 450 }]);
    ok(await receive(d1.id, R, { short: [{ productId: cable.id, qty: 1 }] }));
    const d2 = await distSells([{ productId: cable.id, qty: 2, rate: 450 }]);
    ok(await receive(d2.id, R));
    ok(await api.post(`${V}/portal/trade/returns`).set(R.auth).send({ transferId: d2.id, reason: 'Not needed', lines: [{ productId: cable.id, qty: 1 }] }), 201);

    expect(ok(await api.get(`${V}/portal/trade/summary`).set(D.auth))).toMatchObject({ returnsToMe: 1, shortagesToMe: 1 });
    // A dealer decides none.
    expect(ok(await api.get(`${V}/portal/trade/summary`).set(R.auth))).toMatchObject({ returnsToMe: 0, shortagesToMe: 0 });
    // The distributor's list, by kind, as its overview's two tiles open it.
    const mine = async (kind) => ok(await api.get(`${V}/portal/trade/returns`).query({ side: 'to_me', kind }).set(D.auth)).items.map((x) => [x.kind, x.state]);
    expect(await mine('shortage')).toEqual([['shortage', 'requested']]);
    expect(await mine('return')).toEqual([['return', 'requested']]);

    // Someone on the distributor's team who may not see its selling sees neither count.
    const roles = ok(await api.get(`${V}/portal/team`).set(D.auth)).roles;
    const add = ok(await api.post(`${V}/portal/team`).set(D.auth).send({ name: 'Leftover technician', email: mail('Leftover technician'), roleId: roles.find((r) => r.key === 'technician').id }), 201);
    const tech = await accept(add.devInviteLink);
    expect(ok(await api.get(`${V}/portal/trade/summary`).set(tech))).toMatchObject({ returnsToMe: null, shortagesToMe: null });
  });

  describe('a shortage said delivered when a stock audit found one of its units', () => {
    let saleA, noteA, saleB, noteB, target, valueTarget;

    beforeAll(async () => {
      // Targets on what the distributor buys of the box camera today, by units and by value before GST.
      const add = async (body) => ok(await api.post(`${V}/rewards/targets`).set(org.auth).send({ partnerIds: [dist.id], basis: 'purchases', scope: 'product', productIds: [box.id], from: TODAY, to: TODAY, points: 100, ...body }), 201).items[0];
      target = await add({ name: 'Box cameras bought', measure: 'qty', goal: 50 });
      valueTarget = await add({ name: 'Box camera value', measure: 'value', goal: 100000 });

      // Sale A: three units; two reported short; a stock audit finds K3-A1 on the company's shelf.
      saleA = await sellToDist([{ productId: box.id, qty: 3, rate: 1500, serials: ['K3-A1', 'K3-A2', 'K3-A3'] }]);
      ok(await receive(saleA.id, D, { short: [{ productId: box.id, qty: 2, serials: ['K3-A1', 'K3-A2'] }] }));
      noteA = await shortageOf(saleA.id);
      await audit('K3 audited', box.id, ['K3-A1']);
      expect(await unit('K3-A1')).toMatchObject({ status: 'in_stock', ownerId: null, toId: null });
      // Said delivered: K3-A2 goes into the distributor's stock; K3-A1 never left, so it is credited.
      expect(ok(await decide(noteA, { accept: false, note: 'Delivered: signed proof' }))).toMatchObject({ state: 'declined', found: ['K3-A1'], hasCreditNote: true });

      // Sale B: one unit of two short, credited in full (written off).
      saleB = await sellToDist([{ productId: box.id, qty: 2, rate: 1500, serials: ['K3-B1', 'K3-B2'] }]);
      ok(await receive(saleB.id, D, { short: [{ productId: box.id, qty: 1, serials: ['K3-B1'] }] }));
      noteB = await shortageOf(saleB.id);
      expect(ok(await decide(noteB, { accept: true }))).toMatchObject({ state: 'accepted', found: [] });
    });

    it('2: a purchases target takes off the units found and credited, with the shortage credited in full', async () => {
      const targets = ok(await api.get(`${V}/rewards/targets`).query({ state: 'all', limit: 100 }).set(org.auth)).items;
      // Bought 3 + 2; off: K3-B1 (credited) and K3-A1 (found, credited). K3-A2 was delivered: it counts.
      expect(targets.find((x) => x.id === target.id)).toMatchObject({ state: 'active', achieved: 3, left: 47 });
      expect(targets.find((x) => x.id === valueTarget.id)).toMatchObject({ achieved: 3 * BOX });
      // The distributor's own view says the same.
      const mine = ok(await api.get(`${V}/portal/rewards/targets`).set(D.auth)).items;
      expect(mine.find((x) => x.id === target.id)).toMatchObject({ achieved: 3 });
    });

    it('3: the portal’s Returns and shortages report counts the found unit’s credit in its accepted or credited amount', async () => {
      const report = ok(await api.get(`${V}/portal/trade/business-reports/returns`).query({ ...ALL, productId: box.id }).set(D.auth));
      const card = (label) => report.cards.find((c) => c.label === label)?.value;
      const one = priced(BOX, 1, 0, 18);
      // K3-B1's shortage, credited, and K3-A1, found and credited on the shortage said delivered.
      expect(card('Accepted or credited amount')).toBe(2 * one);
      // Notes credited in full: K3-B1's only (the other was said delivered).
      expect(card('Accepted or credited')).toBe(1);
      expect(report.notes).toMatch(/includes, on a shortage said delivered, the units found in the seller’s stock first/);
      expect(report.rows.find((r) => r.number === noteA.number)).toMatchObject({ state: expect.stringMatching(/^Said delivered; 1 found in .*’s stock, credited$/) });
      // Without the product filter, the same credit (the cable shortage and return still wait).
      const all = ok(await api.get(`${V}/portal/trade/business-reports/returns`).query(ALL).set(D.auth));
      expect(all.cards.find((c) => c.label === 'Accepted or credited amount').value).toBe(2 * one);
    });

    it('4: to the buyer a unit found and credited reads credited, not passed on; its returns list gives the units found apart', async () => {
      expect(await statusFor(D, 'K3-A1')).toBe('credited');
      expect(await statusFor(D, 'K3-A2')).toBe('in_your_stock');
      // Credited and written off, no audit since: still did not arrive, as before.
      expect(await statusFor(D, 'K3-B1')).toBe('missing');
      // The note says which units were found (credited); the rest came into its stock.
      const list = ok(await api.get(`${V}/portal/trade/returns`).query({ side: 'mine', kind: 'shortage' }).set(D.auth)).items;
      expect(list.find((x) => x.id === String(noteA._id))).toMatchObject({ state: 'declined', found: ['K3-A1'], lines: [expect.objectContaining({ qty: 2, serials: ['K3-A1', 'K3-A2'] })] });

      // A shortage credited whose unit a stock audit had found first: credited too.
      const saleC = await sellToDist([{ productId: box2.id, qty: 2, rate: 1500, serials: ['K3-C1', 'K3-C2'] }]);
      ok(await receive(saleC.id, D, { short: [{ productId: box2.id, qty: 1, serials: ['K3-C1'] }] }));
      const noteC = await shortageOf(saleC.id);
      await audit('K3 audited 2', box2.id, ['K3-C1']);
      // While the note waits, it is still missing to its buyer.
      expect(await statusFor(D, 'K3-C1')).toBe('missing');
      expect(ok(await decide(noteC, { accept: true }))).toMatchObject({ state: 'accepted', found: ['K3-C1'] });
      expect(await statusFor(D, 'K3-C1')).toBe('credited');

      // Once the company sends it to someone else, it is not the buyer's matter: passed on.
      const resold = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: dealer.id, payment: 'full', lines: [{ productId: box2.id, qty: 1, rate: 1500, serials: ['K3-C1'] }] }), 201); // a dealer pays in full unless the company approved its credit
      ok(await api.post(`${V}/partners/transfers/${resold.id}/dispatch`).set(org.auth).send({}));
      expect(String((await unit('K3-C1')).toId)).toBe(dealer.id);
      expect(await statusFor(D, 'K3-C1')).toBe('passed_on');
      expect(await statusFor(R, 'K3-C1')).toBe('coming_to_you');
      // A unit the distributor received and sold on is passed on, as before.
      const sale = await distSells([{ productId: box.id, qty: 1, rate: 1800, serials: ['K3-A2'] }]);
      ok(await receive(sale.id, R));
      expect(await statusFor(D, 'K3-A2')).toBe('passed_on');
    });
  });
});
