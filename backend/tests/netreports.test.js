import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import { SerialUnit, SerialEvent, WarrantyClaim } from '../src/modules/partners/model.js';
import { Warehouse, StoreTransfer, StockAudit } from '../src/modules/stores/model.js';
import { RewardEntry, RewardAccount, RewardOrder, RewardGift, RewardCoupon, RewardCouponUse, RewardTarget } from '../src/modules/rewards/model.js';

/**
 * The reports centre, H4 (docs/CHANNEL_NETWORK_PLAN.md phase H; the brief's 18 and 15.14): the
 * company's twenty network reports, each held to the permission of the page its figures come from,
 * exported as CSV or Excel with reports.export; and a distributor's and a dealer's own reports in
 * its portal, its own records only.
 */
useTestApp();

const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const ALL = { from: '2020-01-01' };
let seq = 0;
async function member(org, name, permissions) {
  const role = ok(await api.post(`${V}/roles`).set(org.auth).send({ name, scope: 'all', permissions }), 201);
  seq += 1;
  const email = `netrep${seq}-${Date.now()}@example.com`;
  ok(await api.post(`${V}/users`).set(org.auth).send({ name, email, roleId: role.id, password: 'Passw0rd!' }), 201);
  const login = ok(await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!' }));
  return { auth: bearer(login.accessToken) };
}
async function tradeLogin(org, partnerId, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/network/${partnerId}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { auth: bearer(acc.accessToken) };
}
const leaf = (rep) => rep.rows.filter((r) => !r.section && !r.bold);
const bold = (rep, name) => rep.rows.find((r) => r.bold && String(r[rep.columns[0].key]).startsWith(name));

describe('Reports centre', () => {
  let org, cam, cable, distA, dealer1, direct, DA, R1;
  const run = async (key, query = {}, who = org) => ok(await api.get(`${V}/network-reports/${key}`).query({ ...ALL, ...query }).set(who.auth));
  const mine = async (who, key, query = {}) => ok(await api.get(`${V}/portal/trade/business-reports/${key}`).query({ ...ALL, ...query }).set(who.auth));

  beforeAll(async () => {
    org = await newOrg('Reports centre org');
    await setOrgPlan(org, 'enterprise');
    const product = async (body) => ok(await api.post(`${V}/products`).set(org.auth).send({ gstRate: 18, trackStock: true, openingStock: 100, ...body }), 201);
    cam = await product({ name: '4MP Dome Camera', sku: 'NR-CAM', price: 3000, purchasePrice: 2000, brand: 'Leo', category: 'Cameras' });
    cable = await product({ name: 'Cable roll', sku: 'NR-CBL', price: 400, purchasePrice: 300, brand: 'Wirex', category: 'Cables' });
    const partner = async (name, phone, kind) => {
      const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
      return ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind }), 201);
    };
    distA = await partner('Parthi Distributor', '9840077001', 'distributor');
    dealer1 = await partner('Mani Dealer', '9840077002', 'dealer');
    direct = await partner('Direct Dealer', '9840077003', 'dealer');
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: distA.id, dealerId: dealer1.id }), 201);
    [DA, R1] = [await tradeLogin(org, distA.id, 'Parthi'), await tradeLogin(org, dealer1.id, 'Mani')];

    // A vendor's bill: 5 cameras at ₹2,000.
    const vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Leo Imports', state: 'Tamil Nadu' }), 201);
    ok(await api.post(`${V}/billing/purchases`).set(org.auth).send({ vendorId: vendor.id, items: [{ productId: cam.id, name: cam.name, qty: 5, unitPrice: 2000, gstRate: 18 }] }), 201);

    // The company: 10 cameras and 5 cables to Parthi (received); 3 cameras to the direct dealer (on the way).
    const sell = async (buyer, lines) => ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: buyer.id, lines }), 201);
    const s1 = await sell(distA, [{ productId: cam.id, qty: 10, rate: 2500 }, { productId: cable.id, qty: 5, rate: 350 }]);
    ok(await api.post(`${V}/partners/transfers/${s1.id}/dispatch`).set(org.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${s1.id}/receive`).set(DA.auth).send({}));
    const s2 = await sell(direct, [{ productId: cam.id, qty: 3, rate: 2700 }]);
    ok(await api.post(`${V}/partners/transfers/${s2.id}/dispatch`).set(org.auth).send({}));

    // Parthi: 4 cameras to Mani (received); Mani returns 1 (accepted) and sells 1 to a customer, part paid.
    const d1 = ok(await api.post(`${V}/portal/trade/sales`).set(DA.auth).send({ buyerId: dealer1.id, lines: [{ productId: cam.id, qty: 4, rate: 2800 }] }), 201);
    ok(await api.post(`${V}/portal/trade/sales/${d1.id}/dispatch`).set(DA.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${d1.id}/receive`).set(R1.auth).send({}));
    const ret = ok(await api.post(`${V}/portal/trade/returns`).set(R1.auth).send({ transferId: d1.id, lines: [{ productId: cam.id, qty: 1 }], reason: 'Not needed' }), 201);
    ok(await api.post(`${V}/portal/trade/returns/${ret.id}/decide`).set(DA.auth).send({ accept: true }));
    ok(await api.post(`${V}/portal/trade/retail`).set(R1.auth).send({ customer: { name: 'Ravi Kumar', phone: '9840099001' }, lines: [{ productId: cam.id, qty: 1, rate: 3200 }], paid: 1000, mode: 'UPI' }), 201);
  });

  it('lists the twenty-one reports and every one of them opens', async () => {
    const list = ok(await api.get(`${V}/network-reports`).set(org.auth));
    expect(list).toHaveLength(21);
    expect(list.map((r) => r.key)).toEqual(expect.arrayContaining(['vendor_purchases', 'distributor_sales', 'serial_movement', 'stock_aging', 'profitability', 'missing', 'loyalty', 'targets']));
    for (const r of list) {
      const rep = await run(r.key);
      expect(rep.key).toBe(r.key);
      expect(Array.isArray(rep.columns) && rep.columns.length > 1).toBe(true);
      expect(Array.isArray(rep.rows)).toBe(true);
    }
    const choices = ok(await api.get(`${V}/network-reports/choices`).set(org.auth));
    expect(choices.partners.map((p) => p.name)).toEqual(expect.arrayContaining(['Parthi Distributor', 'Mani Dealer', 'Direct Dealer']));
    expect(choices.vendors.map((v) => v.name)).toContain('Leo Imports');
    expect(choices.brands).toEqual(expect.arrayContaining(['Leo', 'Wirex']));
  });

  it('sales at each level of the network', async () => {
    const toDist = await run('distributor_sales');
    expect(toDist.totals).toMatchObject({ bills: 1, qty: 15, value: 10 * 250000 + 5 * 35000, transit: 0 });
    expect(bold(toDist, 'Parthi Distributor')).toMatchObject({ qty: 15, bills: 1 });
    expect(leaf(toDist).map((r) => r.name)).toEqual(['4MP Dome Camera', 'Cable roll']);
    expect((await run('distributor_sales', { category: 'cables' })).totals).toMatchObject({ qty: 5, value: 5 * 35000 });
    expect((await api.get(`${V}/network-reports/distributor_sales`).query({ partnerId: direct.id }).set(org.auth)).status).toBe(400);
    expect((await run('distributor_sales', { from: '2020-04-01', to: '2020-04-30' })).rows).toEqual([]);

    expect((await run('dealer_direct')).totals).toMatchObject({ qty: 3, value: 810000, transit: 3 });

    const down = await run('distributor_dealer');
    expect(down.totals).toMatchObject({ bills: 1, qty: 4, value: 4 * 280000, returnedQty: 1, returned: 280000, net: 3 * 280000 });
    expect(leaf(down)).toEqual([expect.objectContaining({ name: 'Mani Dealer (DLR-001)', qty: 4, returnedQty: 1 })]);

    const retail = await run('end_customer');
    expect(retail.totals).toMatchObject({ bills: 1, customers: 1, qty: 1, value: 320000 });
    // A distributor: its dealers' retail bills.
    expect((await run('end_customer', { partnerId: distA.id })).totals.qty).toBe(1);
    expect((await run('end_customer', { partnerId: direct.id })).rows).toEqual([]);

    const bought = await run('vendor_purchases');
    expect(bought.totals).toMatchObject({ bills: 1, qty: 5, value: 5 * 200000 });
    expect(bold(bought, 'Leo Imports')).toMatchObject({ qty: 5 });
  });

  it('stock across the channel, its age, money owed and profit', async () => {
    const inv = await run('channel_inventory', { productId: cam.id });
    const row = inv.rows[0];
    expect(row).toMatchObject({ name: '4MP Dome Camera', incoming: 3 });
    expect(row.total).toBe(row.company + row.distributor + row.dealer + row.incoming);
    // The same figures as each partner's own stock report in its portal.
    const dStock = (await mine(DA, 'stock', { productId: cam.id })).rows[0];
    const rStock = (await mine(R1, 'stock', { productId: cam.id })).rows[0];
    expect([row.distributor, row.dealer]).toEqual([dStock.onHand, rStock.onHand]);
    expect(rStock.onHand).toBe(2); // 4 received, 1 returned, 1 sold
    expect((await run('channel_inventory', { partnerId: dealer1.id })).rows[0]).toMatchObject({ name: '4MP Dome Camera', onHand: 2 });

    const age = await run('stock_aging', { productId: cam.id });
    const a = age.rows[0];
    expect(a.stock).toBe(row.company);
    expect(a.a30 + a.a60 + a.a90 + a.a180 + a.older).toBe(a.stock);
    expect(a.a30).toBe(a.stock);

    const profit = await run('profitability');
    const sales = 10 * 250000 + 5 * 35000 + 3 * 270000;
    const cost = 13 * 200000 + 5 * 30000;
    expect(profit.totals).toMatchObject({ qty: 18, sales, cost, profit: sales - cost });
    expect(profit.rows.map((r) => r.name)).toEqual(['Sales to distributors', 'Parthi Distributor (DST-001)', 'Direct sales to dealers', 'Direct Dealer (DLR-002)']);
    expect(profit.more[0].rows.find((r) => r.name === '4MP Dome Camera')).toMatchObject({ qty: 13, sales: 10 * 250000 + 3 * 270000, cost: 13 * 200000 });

    expect((await run('payables')).rows).toEqual([expect.objectContaining({ name: 'Leo Imports', total: 5 * 200000 * 1.18 })]);
    const owed = await run('receivables');
    const sections = owed.rows.filter((r) => r.section).map((r) => r.name);
    expect(sections).toEqual(['Owed to the company by its partners', 'Owed to distributors by their dealers']);
    expect(owed.rows.find((r) => r.name === 'Parthi Distributor (DST-001)').total).toBe(Math.round((10 * 250000 + 5 * 35000) * 1.18));
    expect(owed.rows.find((r) => r.name === 'Mani Dealer')).toMatchObject({ to: 'Parthi Distributor' });
    const credit = await run('credit', { partnerId: distA.id });
    expect(credit.rows.filter((r) => r.section).map((r) => r.party)).toEqual(['The company’s credit to its partners', 'Distributors’ credit to their dealers']);
  });

  it('reads shortages, damage, warranties, serial numbers and rewards', async () => {
    const tenantId = org.user.tenantId;
    const now = new Date();
    const days = (n) => new Date(now.getTime() + n * 864e5);
    const [north, south] = await Warehouse.create([{ tenantId, name: 'North store', code: 'NR-N' }, { tenantId, name: 'South store', code: 'NR-S' }]);
    await StoreTransfer.create({ tenantId, number: 'ST/NR/0001', fromId: north._id, toId: south._id, state: 'short', receivedAt: now, lines: [{ productId: cam.id, name: cam.name, qty: 5, received: 3, found: 1 }] });
    await StockAudit.create({ tenantId, number: 'SA/NR/0001', warehouseId: north._id, state: 'approved', decidedAt: now, lines: [{ productId: cam.id, name: cam.name, expected: 10, counted: 8 }, { productId: cable.id, name: cable.name, expected: 4, counted: 4 }] });
    const miss = await run('missing');
    expect(miss.rows.map((r) => [r.ref, r.short, r.resolved, r.writtenOff, r.pending, r.state])).toEqual([
      ['ST/NR/0001', 2, 1, 0, 1, 'Pending'], ['SA/NR/0001', 2, 0, 2, 0, 'Written off on approval'],
    ]);
    expect(miss.rows[0].source).toBe('Transfer North store → South store');
    expect((await run('missing', { category: 'cables' })).rows).toEqual([]);

    const [sold, , , broken] = await SerialUnit.create([
      { tenantId, serial: 'NR-S1', productId: cam.id, name: cam.name, status: 'sold', ownerId: dealer1.id, trail: [distA.id, dealer1.id], warranty: { months: 12, startedAt: days(-10), endsAt: days(355) } },
      { tenantId, serial: 'NR-S2', productId: cam.id, name: cam.name, status: 'in_stock', ownerId: distA.id, trail: [distA.id], warranty: { months: 12 } },
      { tenantId, serial: 'NR-S3', productId: cam.id, name: cam.name, status: 'sold', ownerId: dealer1.id, warranty: { months: 1, startedAt: days(-700), endsAt: days(-670) } },
      { tenantId, serial: 'NR-S4', productId: cam.id, name: cam.name, status: 'quarantined', quality: { state: 'damaged', reason: 'Cracked dome', at: now } },
    ]);
    await SerialEvent.create([
      { tenantId, unitId: sold._id, serial: 'NR-S1', at: days(-12), kind: 'sent', partnerId: null, otherId: distA.id, ref: { number: 'INV/NR/1' } },
      { tenantId, unitId: sold._id, serial: 'NR-S1', at: days(-10), kind: 'sold', partnerId: dealer1.id, ref: { number: 'RS/NR/1' } },
      { tenantId, unitId: broken._id, serial: 'NR-S4', at: now, kind: 'quarantined', partnerId: null },
    ]);
    await WarrantyClaim.create({ tenantId, number: 'WC/NR/1', unitId: sold._id, serial: 'NR-S1', name: cam.name, partnerId: dealer1.id, supplierId: distA.id, customer: { name: 'Ravi Kumar' }, problem: 'No video', state: 'raised' });

    const moves = await run('serial_movement', { serial: 'nr-s1' });
    expect(moves.rows.map((r) => [r.event, r.party, r.other, r.ref, r.status])).toEqual([
      ['Sold to a customer', 'Mani Dealer (DLR-001)', '', 'RS/NR/1', 'Sold'], ['Sent', expect.stringMatching(/^Reports centre org/), 'Parthi Distributor (DST-001)', 'INV/NR/1', 'Sold'],
    ]);
    expect((await run('serial_movement', { partnerId: direct.id })).rows).toEqual([]);
    const dmg = await run('damaged');
    expect(dmg.rows.find((r) => !r.section)).toMatchObject({ name: cam.name, qty: 1, held: 1, state: 'Held' });
    const w = await run('warranty');
    expect(w.rows.find((r) => r.name === cam.name)).toMatchObject({ active: 1, expired: 1, waiting: 1, raised: 1, open: 1 });
    expect(w.more[0].rows).toEqual([expect.objectContaining({ number: 'WC/NR/1', by: 'Mani Dealer (DLR-001)', supplier: 'Parthi Distributor (DST-001)', state: 'Raised' })]);
    expect((await run('warranty', { partnerId: direct.id })).more[0].rows).toEqual([]);

    await RewardEntry.create([
      { tenantId, partnerId: distA.id, at: days(-2), kind: 'earned', points: 150, balance: 150 },
      { tenantId, partnerId: distA.id, at: days(-1), kind: 'redeemed', points: -50, balance: 100 },
    ]);
    await RewardAccount.create({ tenantId, partnerId: distA.id, available: 100, earned: 150, redeemed: 50 });
    const gift = await RewardGift.create({ tenantId, name: 'Smart watch', points: 50, stock: 4 });
    await RewardOrder.create({ tenantId, number: 'GR/NR/1', kind: 'redemption', partnerId: distA.id, giftId: gift._id, name: 'Smart watch', qty: 1, pointsEach: 50, points: 50, state: 'delivered', deliveredAt: now });
    const coupon = await RewardCoupon.create({ tenantId, code: 'FEST10', name: 'Festival ten', kind: 'percent', from: '2020-01-01', to: '2099-12-31' });
    await RewardCouponUse.create([
      { tenantId, couponId: coupon._id, code: 'FEST10', partnerId: dealer1.id, sellerId: distA.id, transferId: new mongoose.Types.ObjectId(), number: 'X/1', discount: 5000, state: 'used', at: now },
      { tenantId, couponId: coupon._id, code: 'FEST10', partnerId: dealer1.id, sellerId: distA.id, transferId: new mongoose.Types.ObjectId(), number: 'X/2', discount: 3000, state: 'given_back', at: now },
    ]);
    await RewardTarget.create({ tenantId, partnerId: distA.id, name: 'Cameras this year', basis: 'purchases', measure: 'qty', from: '2020-01-01', to: '2099-12-31', goal: 50, points: 500 });

    expect((await run('loyalty')).rows).toEqual([expect.objectContaining({ name: 'Parthi Distributor (DST-001)', earned: 150, redeemed: -50, change: 100, available: 100 })]);
    const g = await run('gifts');
    expect(g.rows).toEqual([expect.objectContaining({ number: 'GR/NR/1', kind: 'Redeemed for points', state: 'Delivered', qty: 1, points: 50 })]);
    expect(g.more[0].rows).toEqual([expect.objectContaining({ name: 'Smart watch', stock: 4, delivered: 1, waiting: 0 })]);
    const c = await run('coupons');
    expect(c.rows).toEqual([expect.objectContaining({ code: 'FEST10', uses: 1, givenBack: 1, discount: 5000, partners: 1 })]);
    expect(c.more[0].rows).toHaveLength(2);
    const t = await run('targets');
    expect(t.rows).toEqual([expect.objectContaining({ target: 'Cameras this year', goal: '50 units', achieved: '15 units', pct: 30, state: 'Running' })]);
    // The partner sees its own points and gifts.
    const pts = await mine(DA, 'rewards');
    expect(pts.rows.map((r) => r.points)).toEqual([-50, 150]);
    expect(pts.more[0].rows).toEqual([expect.objectContaining({ number: 'GR/NR/1', state: 'Delivered' })]);
    expect((await mine(R1, 'rewards')).rows).toEqual([]);
  });

  it('each report is held to its page’s permission; a file needs reports.export', async () => {
    const seller = await member(org, 'Sales reports', ['reports.view', 'billing.view']);
    const keys = ok(await api.get(`${V}/network-reports`).set(seller.auth)).map((r) => r.key);
    expect(keys).toEqual(expect.arrayContaining(['distributor_sales', 'end_customer', 'credit', 'receivables', 'serial_movement']));
    expect(keys).not.toEqual(expect.arrayContaining(['vendor_purchases']));
    for (const k of ['vendor_purchases', 'payables', 'stock_aging', 'warranty', 'replacements', 'loyalty', 'channel_inventory']) expect(keys).not.toContain(k);
    const no = await api.get(`${V}/network-reports/vendor_purchases`).set(seller.auth);
    expect(no.status).toBe(403);
    expect(no.body.error.message).toMatch(/purchases\.view/);
    expect((await api.get(`${V}/network-reports/distributor_sales`).query({ format: 'csv' }).set(seller.auth)).status).toBe(403);
    expect(ok(await api.get(`${V}/network-reports/choices`).set(seller.auth)).vendors).toEqual([]);
    const nobody = await member(org, 'No reports', ['billing.view']);
    expect((await api.get(`${V}/network-reports`).set(nobody.auth)).status).toBe(403);

    const exporter = await member(org, 'Exports', ['reports.view', 'reports.export', 'billing.view']);
    const csv = await api.get(`${V}/network-reports/distributor_sales`).query({ ...ALL, format: 'csv' }).set(exporter.auth);
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text).toMatch(/Value before GST \(Rs\)/);
    expect(csv.text).toMatch(/Parthi Distributor \(DST-001\),,1,15,2675/);
    expect(csv.text).toMatch(/\r\nTotal,/);
    const xlsx = await api.get(`${V}/network-reports/profitability`).query({ ...ALL, format: 'xlsx' }).set(exporter.auth).buffer(true).parse((res, cb) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(xlsx.status).toBe(200);
    expect(xlsx.headers['content-type']).toMatch(/spreadsheetml/);
    expect(xlsx.body.subarray(0, 2).toString()).toBe('PK');
    // A partner's login is refused on the staff reports; staff on the portal's.
    expect((await api.get(`${V}/network-reports`).set(DA.auth)).status).toBeGreaterThanOrEqual(401);
    expect((await api.get(`${V}/portal/trade/business-reports`).set(org.auth)).status).toBeGreaterThanOrEqual(401);
  });

  it('a distributor’s and a dealer’s own reports in the portal', async () => {
    const list = ok(await api.get(`${V}/portal/trade/business-reports`).set(DA.auth));
    expect(list.reports.map((r) => r.key)).toEqual(['purchases', 'sales', 'stock', 'credit', 'collections', 'movement', 'returns', 'rewards']);
    expect(list.partners).toEqual([expect.objectContaining({ id: 'company', kind: 'company', name: expect.stringMatching(/^Reports centre org/) }), expect.objectContaining({ id: dealer1.id, name: 'Mani Dealer', kind: 'dealer' })]);
    expect(list.products.map((p) => p.name).sort()).toEqual(['4MP Dome Camera', 'Cable roll']);
    const rList = ok(await api.get(`${V}/portal/trade/business-reports`).set(R1.auth));
    expect(rList.reports.find((r) => r.key === 'sales')).toMatchObject({ title: 'Retail sales', filters: ['date', 'product'] });

    const bought = await mine(DA, 'purchases');
    expect(bought.totals).toMatchObject({ bills: 1, qty: 15, value: 10 * 250000 + 5 * 35000 });
    expect(bold(bought, 'Reports centre org')).toMatchObject({ qty: 15 });
    expect((await mine(DA, 'purchases', { partnerId: dealer1.id })).rows).toEqual([]);

    const sold = await mine(DA, 'sales');
    expect(sold.totals).toMatchObject({ qty: 4, value: 4 * 280000, returnedQty: 1, net: 3 * 280000 });
    // Another partner's dealer gives nothing away.
    expect((await mine(DA, 'sales', { partnerId: direct.id })).rows).toEqual([]);

    const move = (await mine(DA, 'movement', { productId: cam.id })).rows[0];
    expect(move).toMatchObject({ bought: 10, sold: 4, returnedIn: 1, net: 7 });
    expect((await mine(R1, 'movement', { productId: cam.id })).rows[0]).toMatchObject({ bought: 4, returnedOut: 1, sold: 1, net: 2, onHand: 2 });

    const dues = await mine(DA, 'collections');
    expect(dues.rows).toEqual([expect.objectContaining({ name: 'Mani Dealer', bills: 1 })]);
    expect(dues.totals.total).toBe(Math.round(4 * 280000 * 1.18) - Math.round(280000 * 1.18));
    const rDues = await mine(R1, 'collections');
    expect(rDues.rows).toEqual([expect.objectContaining({ name: 'Ravi Kumar', bills: 1, owed: 377600 - 100000 })]);

    const rets = await mine(R1, 'returns');
    expect(rets.rows).toEqual([expect.objectContaining({ direction: 'You returned', other: 'Parthi Distributor', qty: 1, state: 'Accepted' })]);
    expect((await mine(DA, 'returns')).rows[0]).toMatchObject({ direction: 'Returned to you', other: 'Mani Dealer' });
    expect((await mine(R1, 'purchases')).rows.map((r) => r.name)).toEqual(['Parthi Distributor', '4MP Dome Camera']);

    const cr = await mine(DA, 'credit');
    expect(cr.rows.filter((r) => r.section).map((r) => r.name)).toEqual(['Credit you get', 'Credit you give your dealers']);
    expect((await mine(R1, 'rewards')).columns.length).toBeGreaterThan(3);

    // Its own file; another's report is not there.
    const f = await api.get(`${V}/portal/trade/business-reports/sales`).query({ ...ALL, format: 'csv' }).set(DA.auth);
    expect(f.status).toBe(200);
    expect(f.text).toMatch(/Mani Dealer/);
    expect((await api.get(`${V}/portal/trade/business-reports/profitability`).set(DA.auth)).status).toBe(404);
  });
});
