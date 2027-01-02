import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import { DispatchSerial, VendorInvoice } from '../src/modules/procure/models.js';

/**
 * The vendor's sale to the company at the owner's size: a dispatch of 1,000 units (and the most one dispatch may carry, 5,000)
 * with every serial number listed, and the invoice. It must be correct (each serial once, one per unit, the invoice saved) and
 * fast, and the order must still open with all the serials.
 */
useTestApp();

const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const today = () => new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 10);

async function portalLogin(org, vendorId, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = await api.post(`${V}/partners/vendor/${vendorId}/logins`).set(org.auth).send({ name, email });
  if (add.status !== 201) throw new Error(`add login ${add.status} ${JSON.stringify(add.body)}`);
  const token = new URL(add.body.data.devInviteLink).searchParams.get('token');
  const acc = await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' });
  return { auth: bearer(acc.body.data.accessToken) };
}
const serials = (prefix, n) => Array.from({ length: n }, (_, i) => `${prefix}-${String(i + 1).padStart(5, '0')}`);

describe('a dispatch of 1,000 (and 5,000) units with their serial numbers', () => {
  let org, vendor, cam, who;

  beforeAll(async () => {
    org = await newOrg('Dispatch scale');
    await setOrgPlan(org, 'enterprise');
    vendor = (await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'RamCO Dealer Pvt Ltd', phone: '9840075001', creditDays: 30 })).body.data;
    cam = (await api.post(`${V}/products`).set(org.auth).send({ name: 'Dome Camera', price: 2500, purchasePrice: 1000, gstRate: 18, trackStock: true, openingStock: 0 })).body.data;
    who = await portalLogin(org, vendor.id, 'Ram at RamCO');
    await Promise.all([DispatchSerial.init(), VendorInvoice.init()]);
  });

  const accepted = async (qty, terms = 'credit') => {
    const po = (await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, terms, items: [{ productId: cam.id, qty, unitPrice: 200, gstRate: 18 }] })).body.data;
    expect((await api.post(`${V}/portal/vendor/orders/${po.id}/accept`).set(who.auth)).status).toBe(200);
    return po;
  };

  it('1,000 serials and the invoice go in with one dispatch, and both sides can open the order', async () => {
    const po = await accepted(1000);
    const list = serials('RC', 1000);
    const t0 = Date.now();
    const r = await api.post(`${V}/portal/vendor/orders/${po.id}/dispatch`).set(who.auth).send({
      carrier: 'Blue Dart', trackingNo: 'BD-5551', invoiceNo: 'RC/26-27/0001', invoiceDate: today(), invoiceAmount: 236000,
      lines: [{ lineId: po.items[0].id, qty: 1000, serials: list }],
    });
    const took = Date.now() - t0;
    expect(r.status).toBe(200);
    expect(took).toBeLessThan(20_000);
    expect(await DispatchSerial.countDocuments({ tenantId: org.user.tenantId, orderId: po.id, status: 'expected', live: true })).toBe(1000);
    expect(r.body.data.shipments[0].lines[0].serials).toHaveLength(1000);
    expect(r.body.data.shipments[0].invoice).toMatchObject({ number: 'RC/26-27/0001', amount: 23600000 });
    // Staff open the same order with all of them, quickly.
    const t1 = Date.now();
    const staff = await api.get(`${V}/procure/orders/${po.id}`).set(org.auth);
    expect(staff.status).toBe(200);
    expect(staff.body.data.shipments[0].lines[0].serials).toHaveLength(1000);
    expect(Date.now() - t1).toBeLessThan(10_000);
  }, 60_000);

  it('2,000 serials a line (the most) go in, twice over; 2,001 is refused before anything is saved', async () => {
    const po = await accepted(5001, 'advance');
    const line = po.items[0].id;
    const tooMany = await api.post(`${V}/portal/vendor/orders/${po.id}/dispatch`).set(who.auth).send({ carrier: 'Blue Dart', lines: [{ lineId: line, qty: 2001, serials: serials('TM', 2001) }] });
    expect(tooMany.status).toBe(422); // 2,000 serials a line at most
    const list = [...serials('FA', 2000), ...serials('FB', 2000)];
    const a = await api.post(`${V}/portal/vendor/orders/${po.id}/dispatch`).set(who.auth).send({ carrier: 'Blue Dart', lines: [{ lineId: line, qty: 2000, serials: list.slice(0, 2000) }] });
    expect(a.status).toBe(200);
    const b = await api.post(`${V}/portal/vendor/orders/${po.id}/dispatch`).set(who.auth).send({ carrier: 'Blue Dart', lines: [{ lineId: line, qty: 2000, serials: list.slice(2000) }] });
    expect(b.status).toBe(200);
    expect(await DispatchSerial.countDocuments({ tenantId: org.user.tenantId, orderId: po.id, live: true })).toBe(4000);
    // The same serial on a later dispatch is refused, with the serial named.
    const again = await api.post(`${V}/portal/vendor/orders/${po.id}/dispatch`).set(who.auth).send({ carrier: 'Blue Dart', lines: [{ lineId: line, qty: 2, serials: ['FA-00007', 'NEW-1'] }] });
    expect(again.status).toBe(409);
    expect(again.body.error.message).toMatch(/FA-00007/);
    expect(await DispatchSerial.countDocuments({ tenantId: org.user.tenantId, orderId: po.id, serial: 'NEW-1' })).toBe(0);
  }, 120_000);
});
