import { describe, it, expect, beforeAll, vi } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import { PurchaseOrder, VendorInvoice } from '../src/modules/procure/models.js';
import { findDuplicateDispatchInvoices } from '../src/modules/vendor-invoices/duplicates.js';
import { MAX_INVOICE_PAISE } from '../src/modules/vendor-invoices/build.js';
import { logger } from '../src/utils/logger.js';
import { COMPANY, COMPANY_EXTRA, VENDOR, VENDOR_IDENTITY } from './fixtures/supplier-made-up.js';

useTestApp();

/**
 * What the independent review of the vendor's own invoice found (each test failed before its fix): the unique index of a dispatch is said in
 * the log when duplicates stop it being built, the rule still holds without it, a number that was not typed is not read as 0, an absurd total is
 * refused in words, and the company's check of the typed bank line is not shown to the vendor. Made-up data only.
 */
const V = '/api/v1';
const bearer = (t) => ({ Authorization: `Bearer ${t}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body).slice(0, 400)}`);
  return r.body.data;
};
const msg = (r) => r.body.error?.message || r.body.message || '';
let seq = 0;
const mail = (tag) => `${tag}.${(seq += 1)}.${Date.now()}@example.com`;
async function portalLogin(org, vendorId, name) {
  const add = ok(await api.post(`${V}/partners/vendor/${vendorId}/logins`).set(org.auth).send({ name, email: mail('login') }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  return { auth: bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' })).accessToken) };
}
const bodyOf = (draft, over = {}) => ({
  number: draft.number, date: draft.date, time: draft.time,
  lines: draft.lines.map((l) => ({ lineId: l.lineId, hsn: l.hsn, box: l.box, unitPrice: l.unitPrice / 100, gstRate: l.gstRate, ...(l.why ? { why: l.why } : {}) })),
  ...over,
});

describe('the review of the vendor\'s invoice', () => {
  let org, tenantId, vendor, k, product;
  const path = (po, sid) => `${V}/portal/vendor/orders/${po.id}/shipments/${sid}/invoice`;
  /** An accepted order of the vendor (paid in advance: the vendor's credit limit does not bind it), dispatched in full. */
  async function shipped(qty, price) {
    const po = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, terms: 'advance', items: [{ productId: product.id, qty, unitPrice: price, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${po.id}/accept`).set(k.auth));
    const sent = ok(await api.post(`${V}/portal/vendor/orders/${po.id}/dispatch`).set(k.auth).send({ carrier: 'Road transport', trackingNo: 'LR-1', lines: [{ lineId: po.items[0].id, qty }] }));
    const shipment = sent.shipments[0];
    return { po, shipment, url: path(po, shipment.id) };
  }
  const draftOf = async (url) => ok(await api.get(url).set(k.auth)).draft;

  beforeAll(async () => {
    org = await newOrg('Invoice review');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    ok(await api.patch(`${V}/settings/organization`).set(org.auth).send({ ...COMPANY, ...COMPANY_EXTRA }));
    vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ ...VENDOR }), 201);
    k = await portalLogin(org, vendor.id, 'Meera at Acme');
    ok(await api.patch(`${V}/portal/vendor/invoice-details`).set(k.auth).send({ ...VENDOR_IDENTITY }));
    product = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Screw', hsn: '73181500', price: 5, purchasePrice: 1, gstRate: 18, trackStock: true, openingStock: 0 }), 201);
  }, 300_000);

  it('a price or GST % that was not typed (null, empty, true, a list) is refused, not read as 0', async () => {
    const { po, url } = await shipped(2, 1000);
    const d = await draftOf(url);
    const b = bodyOf(d, { number: 'NUM-1' });
    for (const bad of [null, '', '  ', true, [], undefined]) {
      for (const key of ['unitPrice', 'gstRate']) {
        const body = { ...b, lines: [{ ...b.lines[0], [key]: bad, why: 'a reason that would excuse a change' }] };
        if (bad === undefined) delete body.lines[0][key];
        const r = await api.put(url).set(k.auth).send(body);
        expect(r.status, `${key}=${JSON.stringify(bad)} → ${r.status} ${msg(r)}`).toBe(422);
      }
    }
    expect(await VendorInvoice.countDocuments({ tenantId, orderId: po.id })).toBe(0);
    // Zero typed as zero is still a number (with its reason), and the price as typed still works.
    const zero = await api.put(url).set(k.auth).send({ ...b, lines: [{ ...b.lines[0], gstRate: 0, why: 'Exempt goods' }] });
    expect(zero.status).toBe(200);
  }, 300_000);

  it('an absurd total is refused in words and nothing is saved, so the page still opens', async () => {
    const { po, url } = await shipped(1_000_000, 1);
    const d = await draftOf(url);
    const b = bodyOf(d, { number: 'BIG-1' });
    b.lines[0].unitPrice = 999_999_999.99;
    b.lines[0].why = 'A slip of the finger';
    const r = await api.put(url).set(k.auth).send(b);
    expect(r.status).toBe(400);
    expect(msg(r)).toMatch(/more than ₹10,000 crore: check the prices you typed/);
    expect(await VendorInvoice.countDocuments({ tenantId, orderId: po.id })).toBe(0);
    expect((await api.get(url).set(k.auth)).status).toBe(200);
    // Just under the limit is made, and its total is exact to the paisa.
    b.lines[0].unitPrice = 80_000; // 1,000,000 x ₹80,000 = ₹8,000 crore, with 18% GST ₹9,440 crore: under the limit
    const under = await api.put(url).set(k.auth).send(b);
    expect(under.status, msg(under)).toBe(200);
    expect(under.body.data.invoice.amount).toBeLessThanOrEqual(MAX_INVOICE_PAISE);
    expect(under.body.data.sheet.totals.grand).toBe(under.body.data.invoice.amount);
  }, 300_000);

  it('the company\'s check of the typed bank line is shown to the company\'s staff, not to the vendor', async () => {
    const { po, url } = await shipped(2, 1000);
    ok(await api.put(url).set(k.auth).send(bodyOf(await draftOf(url), { number: 'BANK-1' })));
    const vendorView = ok(await api.get(`${V}/portal/vendor/orders/${po.id}`).set(k.auth));
    expect(vendorView.shipments[0].invoice).toMatchObject({ made: true, number: 'BANK-1' });
    expect(Object.keys(vendorView.shipments[0].invoice)).not.toContain('bankLineDiffers');
    const staffView = ok(await api.get(`${V}/procure/orders/${po.id}`).set(org.auth));
    expect(typeof staffView.shipments[0].invoice.bankLineDiffers).toBe('boolean');
  }, 300_000);

  it('without the database\'s index, two makers of one dispatch still leave one invoice; the index that cannot be built is said in the log with the dispatches', async () => {
    const { po, shipment, url } = await shipped(2, 1000);
    const d = await draftOf(url);
    await VendorInvoice.collection.dropIndex('one_invoice_per_dispatch');
    const errors = vi.spyOn(logger, 'error').mockImplementation(() => {});
    const dupId = new mongoose.Types.ObjectId();
    try {
      const made = await Promise.all(Array.from({ length: 6 }, (_, i) => api.put(url).set(k.auth).send(bodyOf(d, { number: `NI-${i}` }))));
      const codes = made.map((r) => r.status).sort();
      expect(codes.filter((c) => c === 200)).toHaveLength(1);
      expect(codes.every((c) => c === 200 || c === 409)).toBe(true);
      expect(await VendorInvoice.countDocuments({ tenantId, shipmentId: shipment.id })).toBe(1);
      expect(await findDuplicateDispatchInvoices()).toEqual([]);

      // A second row for the same dispatch (what the old data may hold): found, and said when the index cannot be built.
      const first = await VendorInvoice.findOne({ tenantId, shipmentId: shipment.id }).lean();
      const { _id, ...rest } = first;
      await VendorInvoice.collection.insertOne({ ...rest, _id: dupId, number: 'NI-DUP', key: 'NIDUP' });
      const found = await findDuplicateDispatchInvoices();
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({ tenantId: String(tenantId), shipmentId: String(shipment.id) });
      expect([...found[0].numbers].sort()).toEqual([first.number, 'NI-DUP'].sort());
      await VendorInvoice.createIndexes().catch(() => {});
      await vi.waitFor(() => expect(errors.mock.calls.some(([o]) => o?.duplicates?.length === 1)).toBe(true), { timeout: 15_000 });
      const [fields, words] = errors.mock.calls.find(([o]) => o?.duplicates?.length === 1);
      expect(words).toMatch(/one invoice for one dispatch/);
      expect(fields.duplicates[0].shipmentId).toBe(String(shipment.id));
      expect((await VendorInvoice.collection.indexes()).some((i) => i.name === 'one_invoice_per_dispatch')).toBe(false);
    } finally {
      await VendorInvoice.collection.deleteOne({ _id: dupId }); // the native collection does not cast the string ids of the API
      await VendorInvoice.createIndexes().catch(() => {});
      errors.mockRestore();
    }
    expect((await VendorInvoice.collection.indexes()).some((i) => i.name === 'one_invoice_per_dispatch')).toBe(true);
    expect(String((await PurchaseOrder.findOne({ tenantId, _id: po.id }).lean()).shipments[0].invoiceId)).toBe(String((await VendorInvoice.findOne({ tenantId, shipmentId: shipment.id }).lean())._id));
  }, 300_000);
});
