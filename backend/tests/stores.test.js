import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import { Product } from '../src/models/index.js';
import { SerialUnit } from '../src/modules/partners/model.js';

/**
 * Warehouses, H3 (docs/CHANNEL_NETWORK_PLAN.md phase H; the brief's 5.1 and 5.5–5.7): warehouses
 * with bins; the stock split over them (the main one holds the rest); transfers asked for,
 * approved and dispatched by a supervisor, received short, found or written off; what a sale takes
 * beyond the main warehouse comes off the others; audits counted, submitted and approved by a
 * supervisor who did not count, as stock adjustments; serial numbers followed through all of it.
 */
useTestApp();

const V = '/api/v1';
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const refused = (r, status, text) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  if (text) expect(r.body.error.message).toMatch(text);
};
let seq = 0;
async function member(org, name, permissions) {
  const role = ok(await api.post(`${V}/roles`).set(org.auth).send({ name, scope: 'all', permissions }), 201);
  seq += 1;
  const email = `stores${seq}-${Date.now()}@example.com`;
  ok(await api.post(`${V}/users`).set(org.auth).send({ name, email, roleId: role.id, password: 'Passw0rd!' }), 201);
  const login = ok(await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!' }));
  return { auth: { Authorization: `Bearer ${login.accessToken}` } };
}

describe('Warehouses', () => {
  let org, keeper, boss, cam, cable, main, chn;
  const overview = async (q = {}) => ok(await api.get(`${V}/warehouses/overview`).query(q).set(org.auth));
  const row = (o, productId) => o.items.find((i) => i.productId === productId);
  const stockOf = async (id) => (await Product.findOne({ tenantId: org.user.tenantId, _id: id }).lean()).stock;
  const transfer = (who, body) => api.post(`${V}/warehouses/transfers`).set(who.auth).send(body);
  const act = (who, id, step, body = {}) => api.post(`${V}/warehouses/transfers/${id}/${step}`).set(who.auth).send(body);

  beforeAll(async () => {
    org = await newOrg('Stores org');
    await setOrgPlan(org, 'enterprise');
    const product = async (body) => ok(await api.post(`${V}/products`).set(org.auth).send({ gstRate: 18, trackStock: true, ...body }), 201);
    cam = await product({ name: '4MP Dome Camera', sku: 'WH-CAM', price: 3000, purchasePrice: 2000, brand: 'Leo', category: 'Cameras', openingStock: 20 });
    cable = await product({ name: 'Cable roll', sku: 'WH-CBL', price: 400, purchasePrice: 250, brand: 'Wirex', category: 'Cables', openingStock: 50 });
    keeper = await member(org, 'Storekeeper', ['inventory.view', 'inventory.adjust', 'products.view']);
    boss = await member(org, 'Stores supervisor', ['inventory.view', 'inventory.adjust', 'inventory.approve', 'products.view', 'reports.export']);
  });

  it('sets up warehouses: the main one holds all the stock until something moves', async () => {
    const first = ok(await api.get(`${V}/warehouses`).set(keeper.auth));
    expect(first.items).toHaveLength(1);
    main = first.items[0];
    expect(main).toMatchObject({ name: 'Main warehouse', code: 'MAIN', main: true, status: 'active', qty: 70, value: 20 * 200000 + 50 * 25000, products: 2 });

    refused(await api.post(`${V}/warehouses`).set(keeper.auth).send({ name: 'Chennai Store', code: 'CHN' }), 403, /inventory.approve/);
    chn = ok(await api.post(`${V}/warehouses`).set(boss.auth).send({ name: 'Chennai Store', code: 'chn', city: 'Chennai', capacity: 500, bins: [{ rack: 'R1', shelf: 'S1', bin: 'B1' }, { code: 'r2-s1' }] }), 201);
    expect(chn).toMatchObject({ code: 'CHN', main: false, capacity: 500, bins: [{ code: 'R1-S1-B1' }, { code: 'R2-S1' }], stock: [] });
    refused(await api.post(`${V}/warehouses`).set(boss.auth).send({ name: 'Again', code: 'CHN' }), 409, /already used/);
    refused(await api.post(`${V}/warehouses`).set(boss.auth).send({ name: 'Twice', code: 'TW', bins: [{ code: 'A1' }, { code: 'a1' }] }), 400, /twice/);
    refused(await api.patch(`${V}/warehouses/${main.id}`).set(boss.auth).send({ status: 'inactive' }), 409, /main warehouse/);
    // A product's bin in a warehouse: only one of its bins.
    refused(await api.post(`${V}/warehouses/${chn.id}/bins`).set(keeper.auth).send({ productId: cam.id, bin: 'Z9' }), 400, /no bin Z9/);
    ok(await api.post(`${V}/warehouses/${chn.id}/bins`).set(keeper.auth).send({ productId: cam.id, bin: 'r1-s1-b1' }));
  });

  it('moves stock between warehouses: asked, approved and dispatched, received short, written off', async () => {
    refused(await transfer(keeper, { fromId: main.id, toId: main.id, lines: [{ productId: cam.id, qty: 1 }] }), 400, /two different/);
    refused(await transfer(keeper, { fromId: main.id, toId: chn.id, lines: [{ productId: cam.id, qty: 30 }] }), 409, /holds 20/);
    const t = ok(await transfer(keeper, { fromId: main.id, toId: chn.id, lines: [{ productId: cam.id, qty: 8 }, { productId: cable.id, qty: 20 }], note: 'Opening the Chennai store' }), 201);
    expect(t).toMatchObject({ state: 'requested', from: { name: 'Main warehouse' }, to: { name: 'Chennai Store' }, units: 28 });
    expect(t.number).toMatch(/^ST\/\d{4}-\d{2}\/0001$/);
    // Asked for is not moved: the main warehouse still holds it all.
    expect(row(await overview(), cam.id)).toMatchObject({ warehouses: [20, 0], total: 20, transit: 0 });

    refused(await act(keeper, t.id, 'dispatch'), 403, /inventory.approve/);
    expect(ok(await act(boss, t.id, 'dispatch', { vehicle: 'TN01AB1234' }))).toMatchObject({ state: 'dispatched', vehicle: 'TN01AB1234' });
    refused(await act(boss, t.id, 'dispatch'), 409, /already dispatched/);
    let o = await overview();
    expect(row(o, cam.id)).toMatchObject({ warehouses: [12, 0], total: 12, transit: 8 });
    expect(o.statuses.find((s) => s.key === 'in_transit').qty).toBe(28);
    expect(await stockOf(cam.id)).toBe(20); // a transfer is no sale

    const got = ok(await act(keeper, t.id, 'receive', { lines: [{ productId: cam.id, received: 7 }], note: 'One box open' }));
    expect(got).toMatchObject({ state: 'short', receivedByName: 'Storekeeper', lines: [{ received: 7, short: 1 }, { received: 20, short: 0 }] });
    o = await overview();
    expect(row(o, cam.id)).toMatchObject({ warehouses: [12, 7], total: 19, missing: 1 });
    expect(row(o, cable.id)).toMatchObject({ warehouses: [30, 20], total: 50 });
    expect(o.statuses.find((s) => s.key === 'missing').qty).toBe(1);

    refused(await act(keeper, t.id, 'shortage', { productId: cam.id, action: 'write_off', qty: 1, reason: 'Broken' }), 403, /inventory.approve/);
    refused(await act(boss, t.id, 'shortage', { productId: cam.id, action: 'write_off', qty: 2, reason: 'Broken' }), 400, /1 short/);
    refused(await act(boss, t.id, 'shortage', { productId: cam.id, action: 'write_off', qty: 1 }), 400, /why/);
    const closed = ok(await act(boss, t.id, 'shortage', { productId: cam.id, action: 'write_off', qty: 1, reason: 'Broken in transit' }));
    expect(closed.state).toBe('closed');
    expect(await stockOf(cam.id)).toBe(19);
    expect(row(await overview(), cam.id)).toMatchObject({ warehouses: [12, 7], total: 19, missing: 0 });
    const log = ok(await api.get(`${V}/billing/inventory/${cam.id}/log`).set(org.auth));
    expect(JSON.stringify(log)).toMatch(/Written off on transfer ST\//);
  });

  it('takes from the other warehouses what a sale needs beyond the main one', async () => {
    ok(await api.post(`${V}/billing/inventory/adjust`).set(org.auth).send({ productId: cam.id, mode: 'remove', qty: 15, reason: 'Sold at the counter' }));
    expect(await stockOf(cam.id)).toBe(4);
    expect(row(await overview(), cam.id)).toMatchObject({ warehouses: [0, 4], total: 4 });
    const c = ok(await api.get(`${V}/warehouses/${chn.id}`).set(keeper.auth));
    expect(c.stock.find((s) => s.productId === cam.id)).toMatchObject({ qty: 4, bin: 'R1-S1-B1', value: 4 * 200000 });
    expect(c.moves[0]).toMatchObject({ kind: 'drawn', qty: -3, name: '4MP Dome Camera' });
    const list = ok(await api.get(`${V}/warehouses`).set(keeper.auth));
    expect(list.items.find((w) => w.id === chn.id)).toMatchObject({ qty: 24, utilisation: 4.8, openTransfers: 0 });
  });

  it('counts a warehouse: a supervisor who did not count approves, and the differences are stock adjustments', async () => {
    const start = (who, body) => api.post(`${V}/warehouses/audits`).set(who.auth).send(body);
    const a = ok(await start(keeper, { warehouseId: chn.id }), 201);
    expect(a).toMatchObject({ state: 'counting', warehouse: { name: 'Chennai Store' }, totals: { products: 2, expected: 24, counted: 0 } });
    expect(a.lines.map((l) => [l.name, l.expected])).toEqual([['4MP Dome Camera', 4], ['Cable roll', 20]]);
    refused(await start(keeper, { warehouseId: chn.id }), 409, /already being counted/);
    const count = (who, lines) => api.patch(`${V}/warehouses/audits/${a.id}/count`).set(who.auth).send({ lines });
    ok(await count(keeper, [{ productId: cam.id, counted: 5 }]));
    refused(await api.post(`${V}/warehouses/audits/${a.id}/submit`).set(keeper.auth), 400, /Count every product/);
    const counted = ok(await count(boss, [{ productId: cable.id, counted: 18, note: 'Two rolls cut' }]));
    expect(counted.totals).toMatchObject({ counted: 2, excess: 1, shortage: 2, value: 200000 - 2 * 25000 });
    ok(await api.post(`${V}/warehouses/audits/${a.id}/submit`).set(keeper.auth));
    refused(await count(keeper, [{ productId: cam.id, counted: 6 }]), 409, /counting is over/);

    // The supervisor counted a line: someone else decides. The storekeeper may not approve at all.
    refused(await api.post(`${V}/warehouses/audits/${a.id}/decide`).set(boss.auth).send({ approve: true }), 403, /did not count/);
    refused(await api.post(`${V}/warehouses/audits/${a.id}/decide`).set(keeper.auth).send({ approve: true }), 403, /inventory.approve/);
    const done = ok(await api.post(`${V}/warehouses/audits/${a.id}/decide`).set(org.auth).send({ approve: true, note: 'Checked' }));
    expect(done).toMatchObject({ state: 'approved', result: { excess: 1, shortage: 2, stockChange: -1, value: 150000 } });
    expect([await stockOf(cam.id), await stockOf(cable.id)]).toEqual([5, 48]);
    const o = await overview();
    expect(row(o, cam.id)).toMatchObject({ warehouses: [0, 5] });
    expect(row(o, cable.id)).toMatchObject({ warehouses: [30, 18] });

    // The report: CSV and Excel, with reports.export.
    refused(await api.get(`${V}/warehouses/audits/${a.id}/export`).set(keeper.auth), 403, /reports.export/);
    const csv = await api.get(`${V}/warehouses/audits/${a.id}/export`).set(boss.auth);
    expect(csv.status).toBe(200);
    expect(csv.text).toMatch(/Product,Brand,Category,Expected,Counted,Difference/);
    expect(csv.text).toMatch(/Cable roll,Wirex,Cables,20,18,-2/);
    const xlsx = await api.get(`${V}/warehouses/audits/${a.id}/export`).query({ format: 'xlsx' }).set(boss.auth).buffer(true);
    expect(xlsx.headers['content-type']).toMatch(/spreadsheetml/);
    // A warehouse still holding stock cannot be made inactive.
    refused(await api.patch(`${V}/warehouses/${chn.id}`).set(boss.auth).send({ status: 'inactive' }), 409, /still holds stock/);
  });

  it('follows serial numbers: moved, found short, put in a bin, reconciled on an audit', async () => {
    const tenantId = org.user.tenantId;
    ok(await api.post(`${V}/billing/inventory/adjust`).set(org.auth).send({ productId: cam.id, mode: 'add', qty: 3, reason: 'Received' }));
    await SerialUnit.create(['CAM-S1', 'CAM-S2', 'CAM-S3'].map((serial) => ({ tenantId, serial, productId: cam.id, name: '4MP Dome Camera', ownerId: null, status: 'in_stock' })));
    refused(await transfer(keeper, { fromId: main.id, toId: chn.id, lines: [{ productId: cam.id, qty: 2, serials: ['CAM-S1'] }] }), 400, /2 to move but 1 serial/);
    refused(await transfer(keeper, { fromId: main.id, toId: chn.id, lines: [{ productId: cam.id, qty: 2, serials: ['CAM-S1', 'CAM-X9'] }] }), 409, /CAM-X9/);
    const t = ok(await transfer(keeper, { fromId: main.id, toId: chn.id, lines: [{ productId: cam.id, qty: 2, serials: ['cam-s1', 'CAM-S2'] }] }), 201);
    ok(await act(boss, t.id, 'dispatch'));
    expect((await SerialUnit.findOne({ tenantId, serial: 'CAM-S1' }).lean()).status).toBe('in_transit');
    // A unit on the way between warehouses cannot be sold.
    const r = ok(await act(keeper, t.id, 'receive', { lines: [{ productId: cam.id, serials: ['CAM-S1'] }] }));
    expect(r).toMatchObject({ state: 'short', lines: [{ received: 1, short: 1, missingSerials: ['CAM-S2'] }] });
    expect((await SerialUnit.findOne({ tenantId, serial: 'CAM-S2' }).lean()).status).toBe('missing');
    refused(await act(keeper, t.id, 'shortage', { productId: cam.id, action: 'found', serials: ['CAM-S3'] }), 400, /Not short/);
    expect(ok(await act(keeper, t.id, 'shortage', { productId: cam.id, action: 'found', serials: ['CAM-S2'] })).state).toBe('closed');
    const s2 = await SerialUnit.findOne({ tenantId, serial: 'CAM-S2' }).lean();
    expect([s2.status, String(s2.warehouseId)]).toEqual(['in_stock', chn.id]);
    ok(await api.post(`${V}/warehouses/${chn.id}/bins`).set(keeper.auth).send({ productId: cam.id, bin: 'R2-S1', serials: ['CAM-S1'] }));
    expect((await SerialUnit.findOne({ tenantId, serial: 'CAM-S1' }).lean()).bin).toBe('R2-S1');
    refused(await api.post(`${V}/warehouses/${chn.id}/bins`).set(keeper.auth).send({ productId: cam.id, bin: 'R2-S1', serials: ['CAM-S3'] }), 400, /CAM-S3/);
    expect(row(await overview(), cam.id)).toMatchObject({ warehouses: [1, 7], total: 8 });

    // An audit of the cameras in Chennai: S1 scanned, S2 not; S3 (in the main warehouse) found here.
    const a = ok(await api.post(`${V}/warehouses/audits`).set(keeper.auth).send({ warehouseId: chn.id, scope: { kind: 'category', value: 'cameras' } }), 201);
    expect(a.lines).toEqual([expect.objectContaining({ name: '4MP Dome Camera', expected: 7, expectedSerials: ['CAM-S1', 'CAM-S2'] })]);
    refused(await api.patch(`${V}/warehouses/audits/${a.id}/count`).set(keeper.auth).send({ lines: [{ productId: cable.id, counted: 1 }] }), 400, /not of the category/);
    const c = ok(await api.patch(`${V}/warehouses/audits/${a.id}/count`).set(keeper.auth).send({ lines: [{ productId: cam.id, counted: 7, scanned: ['CAM-S1', 'cam-s3'] }] }));
    expect(c.lines[0]).toMatchObject({ diff: 0, missingSerials: ['CAM-S2'], extraSerials: [{ serial: 'CAM-S3', where: 'In Main warehouse\'s stock', otherProduct: false }] });
    ok(await api.post(`${V}/warehouses/audits/${a.id}/submit`).set(keeper.auth));
    const done = ok(await api.post(`${V}/warehouses/audits/${a.id}/decide`).set(boss.auth).send({ approve: true }));
    // The count matches, but S2 is gone and S3 came from the main warehouse (it was in the stock
    // already): the stock falls by one, and the main warehouse gave S3 to Chennai.
    expect(done.result).toMatchObject({ excess: 0, shortage: 0, stockChange: -1, missingSerials: ['CAM-S2'], movedSerials: ['CAM-S3'] });
    expect(await stockOf(cam.id)).toBe(7);
    expect(row(await overview(), cam.id)).toMatchObject({ warehouses: [0, 7], total: 7 });
    const units = await SerialUnit.find({ tenantId, serial: { $in: ['CAM-S2', 'CAM-S3'] } }).sort({ serial: 1 }).lean();
    expect(units.map((u) => [u.serial, u.status, String(u.warehouseId)])).toEqual([['CAM-S2', 'missing', chn.id], ['CAM-S3', 'in_stock', chn.id]]);
  });

  it('is for those who see stock; partners and other roles are refused', async () => {
    const sales = await member(org, 'Counter sales', ['billing.view', 'customers.view']);
    refused(await api.get(`${V}/warehouses`).set(sales.auth), 403, /inventory.view/);
    refused(await api.get(`${V}/warehouses/overview`).set(sales.auth), 403);
    const other = await newOrg('Other stores org');
    await setOrgPlan(other, 'enterprise');
    refused(await api.get(`${V}/warehouses/${chn.id}`).set(other.auth), 404);
    expect(ok(await api.get(`${V}/warehouses/transfers`).query({ warehouseId: chn.id }).set(other.auth)).items).toEqual([]);
    expect(ok(await api.get(`${V}/warehouses`).set(other.auth)).items.map((w) => w.code)).toEqual(['MAIN']);
  });
});
