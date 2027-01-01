import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import { Notification } from '../src/models/index.js';
import { StockAlert, StockBalance } from '../src/modules/partners/model.js';
import { levelOf, productLevel, remindStockLevels } from '../src/modules/partners/stock-levels.js';

/**
 * What each side can see of the next one down the chain (partners/stock-levels.js, partners/dealer-sales.js):
 *  - the company sees a distributor's balance and available stock, and is told when one of its products runs low or out;
 *  - a distributor sees the stock of each of its dealers and the bills they make to their customers, and is told when a dealer
 *    runs low or out; no other distributor sees either;
 *  - a vendor sees the company's stock of the products it supplies, and is told when one runs low or out.
 */
useTestApp();

const V = '/api/v1';
const DAY = 864e5;
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
async function login(org, path, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = ok(await api.post(path).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { id: add.login.id, auth: bearer(acc.accessToken) };
}
const tradeLogin = (org, partnerId, name) => login(org, `${V}/partners/network/${partnerId}/logins`, name);
const vendorLogin = (org, vendorId, name) => login(org, `${V}/partners/vendor/${vendorId}/logins`, name);

describe('the levels: out, low and ok', () => {
  it('a holder is out when it has none free of a product it held, low at its own level or a fifth of its peak', () => {
    expect(levelOf({ onHand: 600, peak: 600 })).toMatchObject({ state: 'ok', available: 600, lowAt: 120 });
    expect(levelOf({ onHand: 120, peak: 600 })).toMatchObject({ state: 'low', available: 120 });
    expect(levelOf({ onHand: 0, peak: 600 })).toMatchObject({ state: 'out' });
    // Held units are not free to sell.
    expect(levelOf({ onHand: 100, reserved: 100, peak: 100 })).toMatchObject({ state: 'out', available: 0 });
    // The holder's own level wins over the default.
    expect(levelOf({ onHand: 30, peak: 600, lowAt: 20 })).toMatchObject({ state: 'ok', lowAt: 20 });
    expect(levelOf({ onHand: 20, peak: 600, lowAt: 20 })).toMatchObject({ state: 'low' });
    // Never held any (only on its way): nothing to run out of. A holder of very little has no default low level, only "out".
    expect(levelOf({ onHand: 0, incoming: 40, peak: 0 })).toMatchObject({ state: 'ok' });
    expect(levelOf({ onHand: 0, peak: 0, lowAt: 10 })).toMatchObject({ state: 'ok' });
    expect(levelOf({ onHand: 2, peak: 4 })).toMatchObject({ state: 'ok', lowAt: 0 });
    expect(levelOf({ onHand: 0, peak: 4 })).toMatchObject({ state: 'out' });
  });
  it('the company’s own stock is low at the level it set, out at nothing', () => {
    expect(productLevel({ stock: 400, lowStockAt: 100 })).toMatchObject({ state: 'ok' });
    expect(productLevel({ stock: 100, lowStockAt: 100 })).toMatchObject({ state: 'low' });
    expect(productLevel({ stock: 0, lowStockAt: 100 })).toMatchObject({ state: 'out' });
    expect(productLevel({ stock: 3, lowStockAt: 0 })).toMatchObject({ state: 'ok' });
  });
});

describe('a distributor sees its dealers’ stock and customer bills; the company is told when a distributor runs out', () => {
  let org, tenantId, cam, ben, other, tom, raj, zed, joe, BEN, OTHER, TOM, RAJ, ZED, JOE;
  const customers = {};
  const told = (userId, type, title) => Notification.countDocuments({ tenantId, userId, type, ...(title ? { title } : {}) });
  const run = (now) => remindStockLevels({ tenantId, ...(now ? { now } : {}) });
  const retail = (who, qty, name = 'Asha Kumar') => api.post(`${V}/portal/trade/retail`).set(who.auth).send({ customer: { name, phone: '9840055555', address: '4 Lake Road' }, lines: [{ productId: cam.id, qty, rate: 3000 }] });
  // Company → partner: pack, dispatch, and the partner receives it.
  async function supply(buyer, who, qty) {
    const sale = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: buyer.id, payment: 'full', lines: [{ productId: cam.id, qty }] }), 201);
    ok(await api.post(`${V}/partners/transfers/${sale.id}/dispatch`).set(org.auth).send({ courier: 'Blue Dart', docket: `BD-${qty}` }));
    ok(await api.post(`${V}/portal/trade/transfers/${sale.id}/receive`).set(who.auth).send({}));
  }
  // Distributor → dealer, the same way.
  async function resell(from, to, who, qty) {
    const sale = ok(await api.post(`${V}/portal/trade/sales`).set(from.auth).send({ buyerId: to.id, lines: [{ productId: cam.id, qty, rate: 2500 }] }), 201);
    ok(await api.post(`${V}/portal/trade/sales/${sale.id}/dispatch`).set(from.auth).send({ courier: 'Local Express', docket: `LE-${qty}` }));
    ok(await api.post(`${V}/portal/trade/transfers/${sale.id}/receive`).set(who.auth).send({}));
  }
  const networkRow = async (p) => ok(await api.get(`${V}/partners/network`).set(org.auth)).items.find((x) => x.id === p.id);

  beforeAll(async () => {
    org = await newOrg('Dealer view');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Dome Camera', sku: 'DV-CAM', price: 2000, gstRate: 18, trackStock: true, openingStock: 5000 }), 201);
    const partner = async (name, phone, kind) => {
      const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
      const p = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind }), 201);
      customers[p.id] = c.id;
      return p;
    };
    ben = await partner('Ben Distributors', '9840091001', 'distributor');
    other = await partner('Other Distributors', '9840091002', 'distributor');
    tom = await partner('Tom Dealer', '9840091003', 'dealer');
    raj = await partner('Raj Dealer', '9840091004', 'dealer'); // the company supplies it itself
    zed = await partner('Zed Dealer', '9840091005', 'dealer');
    joe = await partner('Joe Dealer', '9840091006', 'dealer');
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: ben.id, dealerId: tom.id, creditDays: 30 }), 201);
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: other.id, dealerId: zed.id, creditDays: 30 }), 201);
    [BEN, OTHER, TOM, RAJ, ZED, JOE] = [await tradeLogin(org, ben.id, 'Person at Ben'), await tradeLogin(org, other.id, 'Person at Other'), await tradeLogin(org, tom.id, 'Person at Tom'),
      await tradeLogin(org, raj.id, 'Person at Raj'), await tradeLogin(org, zed.id, 'Person at Zed'), await tradeLogin(org, joe.id, 'Person at Joe')];
  });

  it('the company sends 600 to Ben: the company sees his balance and available stock, and the low level in force', async () => {
    await supply(ben, BEN, 600);
    const stock = ok(await api.get(`${V}/partners/downstream/stock/${ben.id}`).set(org.auth));
    expect(stock.items[0]).toMatchObject({ name: 'Dome Camera', onHand: 600, reserved: 0, available: 600, lowAt: 120, level: 'ok' });
    expect(stock.totals).toMatchObject({ products: 1, balance: 600, available: 600, low: 0, out: 0 });
    expect((await networkRow(ben)).stock).toMatchObject({ onHand: 600, available: 600, products: 1, low: 0, out: 0 });
  });

  it('Ben sells 300 to Tom: Ben sees Tom’s balance and available stock; another distributor, and Tom himself, cannot use this', async () => {
    await resell(BEN, tom, TOM, 300);
    const s = ok(await api.get(`${V}/portal/trade/dealers/${tom.id}/stock`).set(BEN.auth));
    expect(s.dealer).toMatchObject({ id: tom.id, name: 'Tom Dealer' });
    expect(s.items).toEqual([expect.objectContaining({ name: 'Dome Camera', onHand: 300, reserved: 0, available: 300, lowAt: 60, level: 'ok' })]);
    expect(s.totals).toMatchObject({ products: 1, balance: 300, available: 300, low: 0, out: 0 });
    // The Dealers list carries the same figures.
    const row = ok(await api.get(`${V}/portal/trade/dealers`).set(BEN.auth)).items.find((d) => d.dealer.id === tom.id);
    expect(row.stock).toMatchObject({ products: 1, balance: 300, available: 300, low: 0, out: 0 });
    // Ben's own stock is 300 now, and the company sees it.
    expect(ok(await api.get(`${V}/partners/downstream/stock/${ben.id}`).set(org.auth)).items[0]).toMatchObject({ onHand: 300, available: 300 });
    // Not another distributor's dealer, not a dealer's, not the company's partner record of a distributor.
    expect((await api.get(`${V}/portal/trade/dealers/${tom.id}/stock`).set(OTHER.auth)).status).toBe(404);
    expect((await api.get(`${V}/portal/trade/dealers/${zed.id}/stock`).set(BEN.auth)).status).toBe(404);
    expect((await api.get(`${V}/portal/trade/dealers/${tom.id}/stock`).set(TOM.auth)).status).toBe(403);
    expect((await api.get(`${V}/portal/trade/dealers/${ben.id}/stock`).set(BEN.auth)).status).toBe(404);
  });

  it('a dealer bills an end customer: its distributor and the company see the invoice; nobody else does', async () => {
    await supply(raj, RAJ, 10);
    const bill = ok(await retail(TOM, 2, 'Asha Kumar'), 201);
    const rajBill = ok(await retail(RAJ, 1, 'Ravi Shankar'), 201);

    const list = ok(await api.get(`${V}/portal/trade/dealer-retail`).set(BEN.auth));
    expect(list.items.map((b) => b.id)).toEqual([bill.id]);
    expect(list.items[0]).toMatchObject({ number: bill.number, dealer: { id: tom.id, name: 'Tom Dealer' }, customer: { name: 'Asha Kumar', phone: '9840055555' }, items: 2, total: 708000 }); // 2 × ₹3,000 + 18% GST
    expect(list.summary).toMatchObject({ bills: 1, amount: list.items[0].total });
    const one = ok(await api.get(`${V}/portal/trade/dealer-retail/${bill.id}`).set(BEN.auth));
    expect(one).toMatchObject({ number: bill.number, customer: { address: '4 Lake Road' }, lines: [expect.objectContaining({ name: 'Dome Camera', qty: 2 })] });
    expect(ok(await api.get(`${V}/portal/trade/dealer-retail`).query({ dealerId: tom.id, q: 'asha' }).set(BEN.auth)).total).toBe(1);
    expect(ok(await api.get(`${V}/portal/trade/dealer-retail`).query({ q: 'nobody' }).set(BEN.auth)).total).toBe(0);

    // Another distributor sees none of Ben's dealers' bills, and a dealer the company supplies itself has no distributor to see it.
    expect(ok(await api.get(`${V}/portal/trade/dealer-retail`).set(OTHER.auth)).items).toEqual([]);
    expect((await api.get(`${V}/portal/trade/dealer-retail/${bill.id}`).set(OTHER.auth)).status).toBe(404);
    expect((await api.get(`${V}/portal/trade/dealer-retail/${rajBill.id}`).set(BEN.auth)).status).toBe(404);
    expect((await api.get(`${V}/portal/trade/dealer-retail/${rajBill.id}`).set(OTHER.auth)).status).toBe(404);
    expect((await api.get(`${V}/portal/trade/dealer-retail`).query({ dealerId: zed.id }).set(BEN.auth)).status).toBe(404);
    // A dealer reads its own at /retail, and never this distributor's view.
    expect((await api.get(`${V}/portal/trade/dealer-retail`).set(TOM.auth)).status).toBe(403);
    // The company reads them all.
    const staff = ok(await api.get(`${V}/partners/downstream/retail`).query({ dealerId: tom.id }).set(org.auth));
    expect(staff.items.map((b) => b.number)).toContain(bill.number);
  });

  it('Tom runs low: Ben is told (not the company: Tom has a distributor), and Tom; once, then again when it is out', async () => {
    ok(await retail(TOM, 238), 201); // 300 - 2 - 238 = 60: at a fifth of his peak
    expect((await run()).sent).toBeGreaterThan(0);
    expect(await told(BEN.id, 'portal.dealer_stock', 'Tom Dealer: Dome Camera is running low')).toBe(1);
    expect(await told(TOM.id, 'portal.stock_level', 'Low stock: Dome Camera')).toBe(1);
    expect(await Notification.countDocuments({ tenantId, type: 'partner.stock_level', title: /Tom Dealer/ })).toBe(0);
    const body = (await Notification.findOne({ tenantId, userId: BEN.id, type: 'portal.dealer_stock' }).lean()).body;
    expect(body).toMatch(/Running low: Dome Camera \(60 left\)/);
    // Ben sees it flagged.
    expect(ok(await api.get(`${V}/portal/trade/dealers/${tom.id}/stock`).set(BEN.auth)).items[0]).toMatchObject({ onHand: 60, level: 'low' });
    expect(ok(await api.get(`${V}/portal/trade/dealers`).set(BEN.auth)).items.find((d) => d.dealer.id === tom.id).stock).toMatchObject({ low: 1, out: 0 });

    // Running again tells nobody twice; out is worse, so it is told.
    await run();
    expect(await told(BEN.id, 'portal.dealer_stock')).toBe(1);
    ok(await retail(TOM, 60), 201);
    await run();
    expect(await told(BEN.id, 'portal.dealer_stock', 'Tom Dealer: Dome Camera is out of stock')).toBe(1);
    expect(await told(TOM.id, 'portal.stock_level', 'Out of stock: Dome Camera')).toBe(1);
    await run();
    expect(await told(BEN.id, 'portal.dealer_stock')).toBe(2);
    expect(ok(await api.get(`${V}/portal/trade/dealers/${tom.id}/stock`).set(BEN.auth)).items[0]).toMatchObject({ onHand: 0, available: 0, level: 'out' });
  });

  it('still out a week later: told again; restocked: forgotten, so running low again is told as new', async () => {
    await run(new Date(Date.now() + 8 * DAY));
    expect(await told(BEN.id, 'portal.dealer_stock')).toBe(3);
    await resell(BEN, tom, TOM, 100); // Ben has 300 - 100 left
    await run();
    expect(await StockAlert.countDocuments({ tenantId, key: new RegExp(`^partner:${tom.id}:`) })).toBe(0);
    ok(await retail(TOM, 90), 201); // 10 of 100: under a fifth of his peak
    await run();
    expect(await told(BEN.id, 'portal.dealer_stock')).toBe(4);
  });

  it('a dealer the company supplies itself runs out: the company’s staff are told, and Raj; no distributor is', async () => {
    ok(await retail(RAJ, 9, 'Second Customer'), 201); // 10 - 1 - 9 = 0
    await run();
    expect(await told(org.user.id, 'partner.stock_level', 'Raj Dealer: Dome Camera is out of stock')).toBe(1);
    expect(await told(RAJ.id, 'portal.stock_level', 'Out of stock: Dome Camera')).toBe(1);
    expect(await told(BEN.id, 'portal.dealer_stock', /Raj/)).toBe(0);
    expect(await told(OTHER.id, 'portal.dealer_stock')).toBe(0);
  });

  it('Ben runs out: the company is told, and Ben', async () => {
    await resell(BEN, tom, TOM, 200); // 200 left after 100: all of it
    await run();
    expect(await told(org.user.id, 'partner.stock_level', 'Ben Distributors: Dome Camera is out of stock')).toBe(1);
    expect(await told(BEN.id, 'portal.stock_level', 'Out of stock: Dome Camera')).toBe(1);
    expect(ok(await api.get(`${V}/partners/downstream/stock/${ben.id}`).set(org.auth)).items[0]).toMatchObject({ onHand: 0, available: 0, level: 'out' });
    expect((await networkRow(ben)).stock).toMatchObject({ onHand: 0, available: 0, out: 1 });
  });

  it('stock only on its way is not "out": nothing is said until it has held some', async () => {
    const sale = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: joe.id, payment: 'full', lines: [{ productId: cam.id, qty: 5 }] }), 201);
    ok(await api.post(`${V}/partners/transfers/${sale.id}/dispatch`).set(org.auth).send({ courier: 'Blue Dart', docket: 'BD-5' }));
    const row = await StockBalance.findOne({ tenantId, partnerId: joe.id }).lean();
    expect([row.incoming, row.onHand || 0, row.peak || 0]).toEqual([5, 0, 0]);
    await run();
    expect(await told(JOE.id, 'portal.stock_level')).toBe(0);
    expect(await Notification.countDocuments({ tenantId, title: /Joe Dealer/ })).toBe(0);
  });

  it('when a dealer moves to another distributor, each sees only the bills from the days it supplied it', async () => {
    // Zed (Other's dealer) gets stock from Other, bills a customer, is moved to Ben, and bills another.
    await supply(other, OTHER, 50);
    await resell(OTHER, zed, ZED, 10);
    const first = ok(await retail(ZED, 1, 'Before The Move'), 201);
    ok(await api.post(`${V}/partners/network/${zed.id}/reassign`).set(org.auth).send({ distributorId: ben.id, reason: 'Closer to Ben' }));
    const second = ok(await retail(ZED, 1, 'After The Move'), 201);
    const ids = async (who) => ok(await api.get(`${V}/portal/trade/dealer-retail`).query({ dealerId: zed.id }).set(who.auth)).items.map((b) => b.id);
    expect(await ids(OTHER)).toEqual([first.id]);
    expect(await ids(BEN)).toEqual([second.id]);
    // And the stock: only the distributor that supplies it now.
    expect((await api.get(`${V}/portal/trade/dealers/${zed.id}/stock`).set(OTHER.auth)).status).toBe(404);
    expect(ok(await api.get(`${V}/portal/trade/dealers/${zed.id}/stock`).set(BEN.auth)).items[0]).toMatchObject({ onHand: 8 });
  });
});

describe('a vendor sees the company’s stock of what it supplies, and is told when it runs low or out', () => {
  let org, tenantId, cam, dvr, vendor, other, V1, V2, ben, BEN;
  const told = (userId, title) => Notification.countDocuments({ tenantId, userId, type: 'portal.stock_level', ...(title ? { title } : {}) });
  const run = (now) => remindStockLevels({ tenantId, ...(now ? { now } : {}) });
  const view = async (who = V1, query = {}) => ok(await api.get(`${V}/portal/vendor/stock`).query(query).set(who.auth));
  const camRow = async (who = V1) => (await view(who)).items.find((x) => x.name === 'Bullet Camera');
  async function supply(qty) {
    const o = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, terms: 'on_delivery', items: [{ productId: cam.id, qty, unitPrice: 1000, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/procure/orders/${o.id}/receive`).set(org.auth).send({ items: [{ lineId: o.items[0].id, qty }] }));
    return o;
  }
  async function sendToBen(qty, dispatch = true) {
    const sale = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: ben.id, payment: 'full', lines: [{ productId: cam.id, qty }] }), 201);
    if (dispatch) ok(await api.post(`${V}/partners/transfers/${sale.id}/dispatch`).set(org.auth).send({ courier: 'Blue Dart', docket: `BD-${qty}` }));
    return sale;
  }

  beforeAll(async () => {
    org = await newOrg('Vendor stock');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Bullet Camera', sku: 'VS-CAM', price: 2500, purchasePrice: 1000, gstRate: 18, trackStock: true, openingStock: 0, lowStockAt: 100 }), 201);
    dvr = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'DVR 8 channel', sku: 'VS-DVR', price: 9000, purchasePrice: 5000, gstRate: 18, trackStock: true, openingStock: 0, lowStockAt: 5 }), 201);
    vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Camera Maker', phone: '9840092001', creditDays: 30 }), 201);
    other = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'DVR Maker', phone: '9840092002', creditDays: 30 }), 201);
    V1 = await vendorLogin(org, vendor.id, 'Person at Camera Maker');
    V2 = await vendorLogin(org, other.id, 'Person at DVR Maker');
    const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Ben Distributors', phone: '9840092003', company: 'Ben Distributors' }), 201);
    ben = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind: 'distributor' }), 201);
    BEN = await tradeLogin(org, ben.id, 'Person at Ben');
  });

  it('the vendor sold 1000: it sees the company’s balance and available stock of them', async () => {
    const o = await supply(1000);
    const row = await camRow();
    expect(row).toMatchObject({ supplied: 1000, balance: 1000, available: 1000, held: 0, onOrder: 0, lowAt: 100, level: 'ok', unit: expect.any(String) });
    expect((await view()).totals).toMatchObject({ products: 1, out: 0, low: 0, balance: 1000, available: 1000 });
    // Only its own products: the other vendor's, and nothing of costs or prices.
    expect((await view()).items.map((x) => x.name)).toEqual(['Bullet Camera']);
    expect(JSON.stringify(await view())).not.toMatch(/purchasePrice|unitPrice|price"/);
    expect(o.number).toBeTruthy();
    // What is still to come shows as on order.
    const more = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, terms: 'on_delivery', items: [{ productId: cam.id, qty: 250, unitPrice: 1000, gstRate: 18 }] }), 201);
    expect((await camRow()).onOrder).toBe(250);
    ok(await api.post(`${V}/procure/orders/${more.id}/receive`).set(org.auth).send({ items: [{ lineId: more.items[0].id, qty: 250 }] }));
    expect(await camRow()).toMatchObject({ supplied: 1250, balance: 1250, onOrder: 0 });
    // The company sends 250 on to Ben, so that the numbers below are as in the story: 1000 left.
    await sendToBen(250);
    expect(await camRow()).toMatchObject({ balance: 1000, available: 1000, held: 0 });
  });

  it('units invoiced to a distributor and not yet dispatched are still in the warehouse: balance, but not available', async () => {
    const sale = await sendToBen(600, false);
    expect(await camRow()).toMatchObject({ balance: 1000, held: 600, available: 400 });
    ok(await api.post(`${V}/partners/transfers/${sale.id}/dispatch`).set(org.auth).send({ courier: 'Blue Dart', docket: 'BD-600' }));
    expect(await camRow()).toMatchObject({ balance: 400, held: 0, available: 400, level: 'ok' });
  });

  it('another vendor, a distributor and the company’s staff see nothing of it', async () => {
    const theirs = await view(V2);
    expect(theirs.items).toEqual([]); // it supplies nothing yet
    expect((await api.get(`${V}/portal/vendor/stock`).set(BEN.auth)).status).toBe(403);
    expect((await api.get(`${V}/portal/vendor/stock`).set(org.auth)).status).toBe(403);
    expect((await api.get(`${V}/portal/vendor/stock`)).status).toBe(401);
  });

  it('it runs low: the vendor is told once; out: told again; a week later: again', async () => {
    await sendToBen(310); // 90 left, under the level of 100
    expect(await camRow()).toMatchObject({ balance: 90, available: 90, level: 'low' });
    expect((await view(V1, { level: 'low' })).items.map((x) => x.name)).toEqual(['Bullet Camera']);
    expect((await view(V1, { level: 'ok' })).items).toEqual([]);
    await run();
    expect(await told(V1.id)).toBe(1);
    const low = await Notification.findOne({ tenantId, userId: V1.id, type: 'portal.stock_level' }).lean();
    expect(low).toMatchObject({ title: expect.stringMatching(/'s stock: Bullet Camera is running low$/), link: '/portal/stock' });
    expect(low.body).toMatch(/Running low: Bullet Camera \(90 left\)/);
    await run();
    expect(await told(V1.id)).toBe(1);

    await sendToBen(90);
    expect(await camRow()).toMatchObject({ balance: 0, available: 0, level: 'out' });
    await run();
    expect(await told(V1.id, /is out of stock/)).toBe(1);
    await run();
    expect(await told(V1.id)).toBe(2);
    await run(new Date(Date.now() + 8 * DAY));
    expect(await told(V1.id)).toBe(3);
    // The other vendor supplies none of it: never told.
    expect(await told(V2.id)).toBe(0);
  });

  it('restocked: forgotten; running low again is told as new', async () => {
    await supply(500);
    await run();
    expect(await StockAlert.countDocuments({ tenantId, key: `company:${cam.id}` })).toBe(0);
    expect(await told(V1.id)).toBe(3);
    await sendToBen(450); // 50 left
    await run();
    expect(await told(V1.id)).toBe(4);
  });

  it('a product never received from a vendor is not its to be told of', async () => {
    // The DVR maker has supplied nothing yet: the company has none, and it is told nothing.
    await run();
    expect(await told(V2.id)).toBe(0);
    const o = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: other.id, terms: 'on_delivery', items: [{ productId: dvr.id, qty: 20, unitPrice: 5000, gstRate: 18 }] }), 201);
    expect((await view(V2)).items).toEqual([expect.objectContaining({ name: 'DVR 8 channel', supplied: 0, balance: 0, onOrder: 20, level: 'out' })]);
    await run();
    expect(await told(V2.id)).toBe(0); // on order, not yet supplied: nothing to run out of
    ok(await api.post(`${V}/procure/orders/${o.id}/receive`).set(org.auth).send({ items: [{ lineId: o.items[0].id, qty: 20 }] }));
    expect(await told(V1.id)).toBe(4);
  });
});
