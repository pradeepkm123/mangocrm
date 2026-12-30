import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { BillingDoc } from '../src/models/index.js';
import { TradeTransfer } from '../src/modules/partners/model.js';

/**
 * Partner prices, H1 (docs/CHANNEL_NETWORK_PLAN.md phase H; the brief's 6.3): the company's price
 * lists for distributors, for dealers and for single partners, with quantity slabs and campaigns; the
 * lowest price that applies wins and the sale says which list; a distributor keeps its own dealer
 * prices; a dealer sees only its own suppliers' prices for itself.
 */
useTestApp();

const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const refused = (r, status, text) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  if (text) expect(r.body.error.message).toMatch(text);
};
async function tradeLogin(org, partnerId, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/network/${partnerId}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { auth: bearer(acc.accessToken) };
}
const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

describe('Partner prices', () => {
  let org, cam, cable, dvr, distA, distB, dealer1, dealer2, direct, DA, DB, R1, R2, RD, sales;
  const make = (body, who = org) => api.post(`${V}/pricing/lists`).set(who.auth).send(body);
  const portalMake = (who, body) => api.post(`${V}/portal/pricing/lists`).set(who.auth).send(body);
  const quote = async (buyerId, lines, extra = {}, who = org) => ok(await api.post(`${V}/pricing/quote`).set(who.auth).send({ buyerId, lines, ...extra })).lines;
  const catalog = async (who) => ok(await api.get(`${V}/portal/trade/catalog`).query({ limit: 100 }).set(who.auth)).items;
  const offer = (items, productId, from) => items.find((i) => i.id === productId).prices.find((p) => p.from === from);

  beforeAll(async () => {
    org = await newOrg('Pricing org');
    await setOrgPlan(org, 'enterprise');
    const product = async (body) => ok(await api.post(`${V}/products`).set(org.auth).send({ gstRate: 18, trackStock: true, openingStock: 100, ...body }), 201);
    cam = await product({ name: '4MP Dome Camera', sku: 'PR-CAM', price: 3000, brand: 'Leo', category: 'Cameras' });
    cable = await product({ name: 'Cable roll', sku: 'PR-CBL', price: 400, brand: 'Wirex', category: 'Cables' });
    dvr = await product({ name: '8CH Recorder', sku: 'PR-DVR', price: 8000, brand: 'Leo', category: 'Recorders' });
    const partner = async (name, phone, kind) => {
      const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
      return ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind }), 201);
    };
    distA = await partner('Parthi Distributor', '9840087001', 'distributor');
    distB = await partner('Bala Distributor', '9840087002', 'distributor');
    dealer1 = await partner('Mani Dealer', '9840087003', 'dealer');
    dealer2 = await partner('Kumar Dealer', '9840087004', 'dealer');
    direct = await partner('Direct Dealer', '9840087005', 'dealer');
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: distA.id, dealerId: dealer1.id }), 201);
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: distB.id, dealerId: dealer2.id }), 201);
    [DA, DB, R1, R2, RD] = [await tradeLogin(org, distA.id, 'Parthi'), await tradeLogin(org, distB.id, 'Bala'), await tradeLogin(org, dealer1.id, 'Mani'), await tradeLogin(org, dealer2.id, 'Kumar'), await tradeLogin(org, direct.id, 'Direct')];
    sales = await addMember(org, 'sales_executive');
  });

  it('the company’s lists: for distributors, for dealers and for one partner, with slabs and campaigns; the lowest price wins', async () => {
    // Refused: a list for one partner without the partner, a campaign without its days, a price for a
    // brand, a product twice.
    refused(await make({ name: 'No one', audience: 'partner', lines: [] }), 422, /partner/i);
    refused(await make({ name: 'Undated', audience: 'distributors', kind: 'campaign', lines: [] }), 422, /first and a last day/);
    refused(await make({ name: 'Bad', audience: 'distributors', lines: [{ target: 'brand', brand: 'Leo', price: 100 }] }), 422);
    refused(await make({ name: 'Twice', audience: 'distributors', lines: [{ target: 'product', productId: cam.id, price: 1 }, { target: 'product', productId: cam.id, price: 2 }] }), 400, /twice/);
    refused(await make({ name: 'Sales', audience: 'distributors', lines: [] }, sales), 403, /pricing.manage/);

    const std = ok(await make({
      name: 'Distributor prices', audience: 'distributors',
      lines: [
        { target: 'product', productId: cam.id, price: 2500, slabs: [{ minQty: 10, price: 2300 }] },
        { target: 'brand', brand: 'leo', discountPct: 10 },
        { target: 'category', category: 'Cables', discountPct: 5, slabs: [{ minQty: 50, discountPct: 8 }] },
      ],
    }), 201);
    expect(std).toMatchObject({ owner: null, audience: 'distributors', kind: 'standard', state: 'on', lineCount: 3 });
    expect(std.lines[0]).toMatchObject({ name: '4MP Dome Camera', price: 250000, slabs: [{ minQty: 10, price: 230000 }] });
    ok(await make({ name: 'Parthi special', audience: 'partner', partnerId: distA.id, lines: [{ target: 'product', productId: cam.id, price: 2450 }] }), 201);
    const pongal = ok(await make({ name: 'Pongal offer', audience: 'distributors', kind: 'campaign', from: day(-1), to: day(5), lines: [{ target: 'product', productId: cam.id, discountPct: 20 }] }), 201);
    expect(pongal.state).toBe('on');
    const ended = ok(await make({ name: 'Diwali offer', audience: 'distributors', kind: 'campaign', from: day(-30), to: day(-2), lines: [{ target: 'product', productId: cam.id, price: 1000 }] }), 201);
    const later = ok(await make({ name: 'Holi offer', audience: 'distributors', kind: 'campaign', from: day(20), to: day(25), lines: [{ target: 'product', productId: cam.id, price: 1100 }] }), 201);
    const off = ok(await make({ name: 'Old prices', audience: 'distributors', active: false, lines: [{ target: 'product', productId: cam.id, price: 900 }] }), 201);
    expect([ended.state, later.state, off.state]).toEqual(['ended', 'scheduled', 'off']);

    // Parthi, one camera: the campaign's ₹2,400 beats its own ₹2,450 and the standard ₹2,500; ten:
    // the standard slab's ₹2,300. The Leo recorder takes the brand's 10%; cables their category's.
    const a = await quote(distA.id, [{ productId: cam.id, qty: 1 }, { productId: cam.id, qty: 10 }, { productId: dvr.id, qty: 1 }, { productId: cable.id, qty: 60 }]);
    expect(a.map((l) => [l.price, l.list?.name])).toEqual([[240000, 'Pongal offer'], [230000, 'Distributor prices'], [720000, 'Distributor prices'], [36800, 'Distributor prices']]);
    expect(a[0]).toMatchObject({ listPrice: 300000, list: { kind: 'campaign', to: day(5) } });
    // Bala has no list of its own; a dealer buying from the company has none at all.
    expect((await quote(distB.id, [{ productId: cam.id }]))[0]).toMatchObject({ price: 240000 });
    expect((await quote(direct.id, [{ productId: cam.id }]))[0]).toMatchObject({ price: null, list: null, listPrice: 300000 });
    // Sales staff do not see the lists, but their sale form is given the prices.
    refused(await api.get(`${V}/pricing/lists`).set(sales.auth), 403, /pricing.view/);
    expect((await quote(distA.id, [{ productId: cam.id }], {}, sales))[0].price).toBe(240000);

    // A sale with no price typed takes the list's, and says which list; a typed price is kept.
    const sale = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: distA.id, lines: [{ productId: cam.id, qty: 10 }, { productId: cable.id, qty: 2, rate: 350 }] }), 201);
    const t = await TradeTransfer.findOne({ tenantId: org.user.tenantId, _id: sale.id }).lean();
    expect(t.lines.map((l) => [l.rate, l.priceList?.name || null])).toEqual([[230000, 'Distributor prices'], [35000, null]]);
    const inv = await BillingDoc.findOne({ tenantId: org.user.tenantId, _id: t.invoiceId }).lean();
    expect(inv.items.map((i) => i.unitPrice)).toEqual([230000, 35000]);
    const shown = ok(await api.get(`${V}/partners/transfers/${sale.id}`).set(org.auth));
    expect(shown.lines[0].priceList).toBe('Distributor prices');
    // The sale form sends the price it was quoted: the line still says which list it is; another price is the seller's own.
    const again = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: distA.id, lines: [{ productId: cam.id, qty: 1, rate: 2400 }, { productId: dvr.id, qty: 1, rate: 7000 }] }), 201);
    expect((await TradeTransfer.findOne({ tenantId: org.user.tenantId, _id: again.id }).lean()).lines.map((l) => l.priceList?.name || null)).toEqual(['Pongal offer', null]);
    ok(await api.post(`${V}/partners/transfers/${again.id}/cancel`).set(org.auth).send({}));
    ok(await api.post(`${V}/partners/transfers/${sale.id}/dispatch`).set(org.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${sale.id}/receive`).set(DA.auth).send({}));

    // The list of lists, by state.
    const ends = ok(await api.get(`${V}/pricing/lists`).query({ state: 'ended' }).set(org.auth));
    expect(ends.items.map((l) => l.name)).toEqual(['Diwali offer']);
    expect(ok(await api.get(`${V}/pricing/lists`).query({ owner: 'company' }).set(org.auth)).total).toBe(6);
    // A change is checked like a new list; deleting a list leaves the sales made with it alone.
    refused(await api.patch(`${V}/pricing/lists/${off.id}`).set(org.auth).send({ kind: 'campaign' }), 422);
    ok(await api.patch(`${V}/pricing/lists/${off.id}`).set(org.auth).send({ name: 'Old prices (2025)' }));
    ok(await api.delete(`${V}/pricing/lists/${off.id}`).set(org.auth));
    refused(await api.get(`${V}/pricing/lists/${off.id}`).set(org.auth), 404);
  });

  it('a distributor keeps its own dealer prices; a dealer sees only its own suppliers’ prices for itself', async () => {
    // The company's price to dealers that buy from it.
    ok(await make({ name: 'Dealer prices', audience: 'dealers', lines: [{ target: 'product', productId: cam.id, price: 2900 }] }), 201);

    // Parthi's own: for all its dealers, and one for Mani; not for another's dealer, nor for distributors.
    refused(await portalMake(DA, { name: 'Kumar', audience: 'partner', partnerId: dealer2.id, lines: [] }), 400, /not one of yours/);
    refused(await portalMake(DA, { name: 'Up', audience: 'distributors', lines: [] }), 400, /for its dealers/);
    refused(await portalMake(R1, { name: 'Mine', audience: 'dealers', lines: [] }), 403);
    const all = ok(await portalMake(DA, { name: 'Parthi dealer prices', audience: 'dealers', lines: [{ target: 'product', productId: cam.id, price: 2800, slabs: [{ minQty: 5, price: 2700 }] }] }), 201);
    expect(all.owner).toMatchObject({ id: distA.id, name: 'Parthi Distributor' });
    ok(await portalMake(DA, { name: 'Mani', audience: 'partner', partnerId: dealer1.id, lines: [{ target: 'product', productId: cable.id, price: 380 }] }), 201);
    // Bala's, cheaper, for its own dealers.
    const bala = ok(await portalMake(DB, { name: 'Bala dealer prices', audience: 'dealers', lines: [{ target: 'product', productId: cam.id, price: 2000 }] }), 201);

    // Each distributor sees and changes only its own lists.
    expect(ok(await api.get(`${V}/portal/pricing/lists`).set(DA.auth)).items.map((l) => l.name).sort()).toEqual(['Mani', 'Parthi dealer prices']);
    refused(await api.get(`${V}/portal/pricing/lists/${bala.id}`).set(DA.auth), 404);
    refused(await api.patch(`${V}/portal/pricing/lists/${bala.id}`).set(DA.auth).send({ name: 'Mine now' }), 404);
    refused(await api.delete(`${V}/portal/pricing/lists/${bala.id}`).set(DA.auth), 404);
    refused(await api.get(`${V}/portal/pricing/lists`).set(R1.auth), 403);
    // Staff see the distributors' lists and leave them to them.
    const net = ok(await api.get(`${V}/pricing/lists`).query({ owner: 'network' }).set(org.auth));
    expect(net.items.map((l) => l.name).sort()).toEqual(['Bala dealer prices', 'Mani', 'Parthi dealer prices']);
    refused(await api.patch(`${V}/pricing/lists/${bala.id}`).set(org.auth).send({ name: 'Ours' }), 403, /its portal/);
    expect((await quote(dealer1.id, [{ productId: cam.id, qty: 5 }], { sellerId: distA.id }))[0]).toMatchObject({ price: 270000, list: { name: 'Parthi dealer prices' } });
    refused(await api.post(`${V}/pricing/quote`).set(org.auth).send({ sellerId: distA.id, buyerId: dealer2.id, lines: [{ productId: cam.id }] }), 400);

    // Mani sees the company's price to it and Parthi's, with the slab; never Bala's ₹2,000.
    const m = await catalog(R1);
    expect(offer(m, cam.id, 'company')).toMatchObject({ price: 290000, list: 'Dealer prices' });
    expect(offer(m, cam.id, 'distributor')).toMatchObject({ supplier: 'Parthi Distributor', price: 280000, list: 'Parthi dealer prices', tiers: [{ minQty: 5, price: 270000 }] });
    expect(offer(m, cable.id, 'distributor')).toMatchObject({ price: 38000, list: 'Mani' });
    expect(JSON.stringify(m)).not.toMatch(/Bala|200000/);
    // Kumar sees Bala's, not Parthi's nor the one for Mani.
    const k = await catalog(R2);
    expect(offer(k, cam.id, 'distributor')).toMatchObject({ supplier: 'Bala Distributor', price: 200000 });
    expect(offer(k, cable.id, 'distributor')).toBeUndefined();
    expect(JSON.stringify(k)).not.toMatch(/Parthi|Mani/);
    // A dealer with no distributor: the company's price only. A distributor: the company's to it.
    const d = await catalog(RD);
    expect(d.find((i) => i.id === cam.id).prices).toEqual([expect.objectContaining({ from: 'company', price: 290000 })]);
    expect(offer(await catalog(DA), cam.id, 'company')).toMatchObject({ price: 240000, list: 'Pongal offer', tiers: [{ minQty: 10, price: 230000 }] });
    expect(JSON.stringify(await catalog(DB))).not.toMatch(/Parthi special/);

    // Parthi's sale to Mani with no price typed takes its own list; to Kumar it cannot even ask.
    refused(await api.post(`${V}/portal/pricing/quote`).set(DA.auth).send({ buyerId: dealer2.id, lines: [{ productId: cam.id }] }), 400, /not one of/);
    expect(ok(await api.post(`${V}/portal/pricing/quote`).set(DA.auth).send({ buyerId: dealer1.id, lines: [{ productId: cam.id, qty: 5 }] })).lines[0].price).toBe(270000);
    const s = ok(await api.post(`${V}/portal/trade/sales`).set(DA.auth).send({ buyerId: dealer1.id, lines: [{ productId: cam.id, qty: 5 }] }), 201);
    const t = await TradeTransfer.findOne({ tenantId: org.user.tenantId, _id: s.id }).lean();
    expect(t.lines[0]).toMatchObject({ rate: 270000, priceList: { name: 'Parthi dealer prices' } });
    // Without a list for the product the distributor still types its price.
    refused(await api.post(`${V}/portal/trade/sales`).set(DA.auth).send({ buyerId: dealer1.id, lines: [{ productId: dvr.id, qty: 1 }] }), 400, /enter a price/);
  });
});
