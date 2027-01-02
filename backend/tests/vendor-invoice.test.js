import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { AuditLog } from '../src/models/index.js';
import { PurchaseOrder, VendorInvoice } from '../src/modules/procure/models.js';
import { Purchase } from '../src/modules/billing-plus/model.js';
import { matchOf, bankLineDiffers } from '../src/modules/procure/dispatch.js';
import { buildFromDispatch, clockText } from '../src/modules/vendor-invoices/build.js';
import { computeTotals } from '../src/utils/money.js';
import { COMPANY, COMPANY_EXTRA, GSTIN, VENDOR, VENDOR_IDENTITY, VENDOR_SAME_STATE, gstin } from './fixtures/supplier-made-up.js';
import { solidPng } from './png-fixture.js';
import { readPdf } from './pdf-read.js';

useTestApp();

/**
 * The vendor's own tax invoice for a dispatch (modules/vendor-invoices; design B.6): made from the dispatch in the vendor's portal, printed in
 * the supplier format, changed until the company bills it. Made-up company and vendors only (tests/fixtures/supplier-made-up.js): no name,
 * number or bank here belongs to anyone. A request carries rupees, every answer carries integer paise.
 */
const V = '/api/v1';
const bearer = (t) => ({ Authorization: `Bearer ${t}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const msg = (r) => r.body.error?.message || r.body.message || '';
const fieldErrors = (r) => r.body.error?.details?.fieldErrors || {};
const today = () => new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 10);
const binary = (req) => req.buffer(true).parse((res, cb) => { const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => cb(null, Buffer.concat(c))); });
const pdfText = (buf) => readPdf(buf).pages.flatMap((p) => p.texts.map((t) => t.s)).join(' | ');
const BANK_LINE = VENDOR_IDENTITY.invoiceBankLine; // names the account saved for the vendor (…4444)

/** A login of a vendor's portal: the first is the business administrator; `roleKey` hires one more with a built-in role. */
async function inviteLogin(add, password = 'Passw0rd!') {
  const token = new URL(add.devInviteLink).searchParams.get('token');
  return bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token, password })).accessToken);
}
let seq = 0;
const mail = (tag) => `${tag}.${(seq += 1)}.${Date.now()}@example.com`;
async function portalLogin(org, vendorId, name) {
  const add = ok(await api.post(`${V}/partners/vendor/${vendorId}/logins`).set(org.auth).send({ name, email: mail('login') }), 201);
  return { id: add.login.id, auth: await inviteLogin(add) };
}
async function hire(owner, roleKey, name) {
  const roles = ok(await api.get(`${V}/portal/team`).set(owner.auth)).roles;
  const role = roles.find((r) => r.key === roleKey);
  const add = ok(await api.post(`${V}/portal/team`).set(owner.auth).send({ name, email: mail(roleKey), roleId: role.id }), 201);
  return { auth: await inviteLogin(add) };
}

/** The form that GET answers (paise) as the body of a PUT (rupees); `over` changes it. */
const bodyOf = (draft, over = {}) => ({
  number: draft.number, date: draft.date, time: draft.time,
  lines: draft.lines.map((l) => ({ lineId: l.lineId, hsn: l.hsn, box: l.box, unitPrice: l.unitPrice / 100, gstRate: l.gstRate, ...(l.why ? { why: l.why } : {}) })),
  ...over,
});
/** A line of the body, changed. */
const withLine = (draft, index, change, over = {}) => {
  const b = bodyOf(draft, over);
  b.lines = b.lines.map((l, i) => (i === index ? { ...l, ...change } : l));
  return b;
};

describe('the vendor makes its own tax invoice for a dispatch', () => {
  let org, tenantId, vendorK, vendorTN, vendorNone, vendorMixed, k, tn, none, mixed, cam, nvr;
  const orderOf = (vendorId, items, { branchId, ...extra } = {}) => {
    const req = api.post(`${V}/procure/orders`).set(org.auth);
    if (branchId) req.set('X-Branch', branchId); // the order takes the branch being viewed
    return req.send({ vendorId, terms: 'credit', items: items.map((i) => ({ productId: i.p.id, qty: i.qty, unitPrice: i.price, gstRate: i.gst })), ...extra });
  };
  const dispatch = (who, id, body) => api.post(`${V}/portal/vendor/orders/${id}/dispatch`).set(who.auth).send({ carrier: 'Road transport', trackingNo: 'LR-1001', ...body });
  const path = (po, sid) => `${V}/portal/vendor/orders/${po.id}/shipments/${sid}/invoice`;
  /** An accepted order of the vendor, dispatched in full; `items`: [{ p, qty, price (rupees), gst, send? }]. */
  async function shipped(who, vendor, items, extra = {}, dispatchExtra = {}) {
    const po = ok(await orderOf(vendor.id, items, extra), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${po.id}/accept`).set(who.auth));
    const sent = ok(await dispatch(who, po.id, { lines: po.items.map((l, i) => ({ lineId: l.id, qty: items[i].send ?? items[i].qty })), ...dispatchExtra }));
    const shipment = sent.shipments[sent.shipments.length - 1];
    return { po, shipment, url: path(po, shipment.id) };
  }
  const get = async (who, url) => ok(await api.get(url).set(who.auth));
  const put = (who, url, body) => api.put(url).set(who.auth).send(body);
  const CAM_NVR = [{ p: null, qty: 6, price: 1000, gst: 18 }, { p: null, qty: 3, price: 333.33, gst: 12 }];
  const camNvr = () => [{ ...CAM_NVR[0], p: cam }, { ...CAM_NVR[1], p: nvr }];

  beforeAll(async () => {
    org = await newOrg('Vendor invoice');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    ok(await api.patch(`${V}/settings/organization`).set(org.auth).send({ ...COMPANY, ...COMPANY_EXTRA }));
    const vendorBody = (over) => ({ ...VENDOR, ...over });
    vendorK = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send(vendorBody({})), 201);
    vendorTN = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send(VENDOR_SAME_STATE), 201);
    vendorNone = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'No GSTIN Traders', phone: '9000000061', state: 'Karnataka' }), 201);
    // Its free-text state says Tamil Nadu, its GSTIN says Karnataka: the GSTIN decides.
    vendorMixed = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send(vendorBody({ name: 'Mixed Up Traders', company: 'Mixed Up Traders', phone: '9000000062', email: 'billing@mixed-up.example', gstin: gstin('29AABCM9001K1Z'), pan: 'AABCM9001K', state: 'Tamil Nadu', bank: undefined })), 201);
    [k, tn, none, mixed] = await Promise.all([vendorK, vendorTN, vendorNone, vendorMixed].map((v, i) => portalLogin(org, v.id, ['Meera at Acme', 'Tara at Bright', 'Nila at No GSTIN', 'Mani at Mixed Up'][i])));
    ok(await api.patch(`${V}/portal/vendor/invoice-details`).set(k.auth).send({ ...VENDOR_IDENTITY }));
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Dome Camera', hsn: '85258900', price: 2500, purchasePrice: 1000, gstRate: 18, trackStock: true, openingStock: 0 }), 201);
    nvr = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Recorder 8ch', hsn: '85219090', price: 6000, purchasePrice: 333.33, gstRate: 12, trackStock: true, openingStock: 0 }), 201);
    await VendorInvoice.init();
  });

  it('the form of a dispatch is prefilled from the dispatch, the order and the vendor; nothing is saved by looking', async () => {
    const { po, shipment, url } = await shipped(k, vendorK, camNvr());
    const g = await get(k, url);
    expect(g).toMatchObject({ state: 'none', blockers: [] });
    expect(g.invoice).toBeUndefined();
    expect(g.sheet).toBeUndefined();
    expect(g.issuer).toMatchObject({ name: 'Acme Traders Private Limited', gstin: GSTIN.vendor, stateName: 'Karnataka', stateCode: '29', pan: VENDOR.pan, bankLine: BANK_LINE, jurisdiction: VENDOR_IDENTITY.jurisdiction, cin: VENDOR_IDENTITY.cin, udyam: VENDOR_IDENTITY.udyam });
    // The company is shown as "Billed to" and "Shipped to": name, address, state, GSTIN, phone, e-mail; never its PAN, CIN or Udyam number.
    expect(g.billedTo).toMatchObject({ name: COMPANY.legalName, gstin: GSTIN.company, stateName: 'Tamil Nadu', stateCode: '33', email: COMPANY.email });
    expect(g.billedTo.addressLines.join(' ')).toContain('12 Sample Road');
    expect(Object.keys(g.billedTo).sort()).toEqual(['addressLines', 'email', 'gstin', 'name', 'phones', 'stateCode', 'stateName']);
    expect(g.shippedTo).toMatchObject({ name: COMPANY.legalName, gstin: GSTIN.company });
    expect(g.draft).toMatchObject({
      number: expect.stringMatching(/^1\/\d{4}-\d{2}$/), date: today(), time: expect.stringMatching(/^\d\d:\d\d$/), reverseCharge: 'N', roundOff: true,
      orderNo: po.number, orderDate: today(),
      transport: { name: 'Road transport', grRrNo: 'LR-1001', grRrDate: shipment.dispatchedOn, vehicleNo: '', station: '', ewayBillNo: '' },
      eInvoice: { irn: '', ackNo: '', ackDate: '', qrFileId: '' },
      issuerOverride: { bankLine: BANK_LINE, terms: VENDOR_IDENTITY.invoiceTerms, jurisdiction: VENDOR_IDENTITY.jurisdiction },
    });
    expect(g.draft.lines).toMatchObject([
      { lineId: po.items[0].id, name: 'Dome Camera', qty: 6, hsn: '85258900', unitPrice: 100000, gstRate: 18, orderPrice: 100000, orderGstRate: 18, why: '' },
      { lineId: po.items[1].id, name: 'Recorder 8ch', qty: 3, hsn: '85219090', unitPrice: 33333, gstRate: 12, orderPrice: 33333, orderGstRate: 12, why: '' },
    ]);
    expect(await VendorInvoice.countDocuments({ tenantId, orderId: po.id })).toBe(0);
    // The invoice index: one invoice for a dispatch.
    const idx = await VendorInvoice.collection.indexes();
    expect(idx.find((i) => i.name === 'one_invoice_per_dispatch')).toMatchObject({ unique: true, key: { tenantId: 1, shipmentId: 1 } });
  });

  it('makes the invoice: the lines and quantities are the dispatch\'s, inter-state is IGST, and the round-off is the one of the CRM', async () => {
    const { po, shipment, url } = await shipped(k, vendorK, camNvr());
    const { draft } = await get(k, url);
    const res = await put(k, url, bodyOf(draft, { number: 'INV/1' }));
    expect(res.status).toBe(200);
    const made = res.body.data;
    expect(made).toMatchObject({ state: 'made', blockers: [], invoice: { number: 'INV/1', date: today(), amount: 820000, rev: 1, editable: true } });
    const row = await VendorInvoice.findOne({ tenantId, shipmentId: shipment.id }).lean();
    // 6 x 1,000.00 at 18% and 3 x 333.33 at 12%: taxable 6,999.99, IGST 1,200.00 + 1,080.00, rounded up by a paisa to 8,200.00.
    const want = computeTotals([{ qty: 6, unitPrice: 100000, gstRate: 18 }, { qty: 3, unitPrice: 33333, gstRate: 12 }], { interState: true, roundOff: true });
    expect(row.totals).toMatchObject({ taxable: 699999, igst: 120000 + 0, cgst: 0, sgst: 0, roundOff: 1, grandTotal: 820000 });
    expect(row.totals).toMatchObject({ taxable: want.totals.taxable, igst: want.totals.igst, roundOff: want.totals.roundOff, grandTotal: want.totals.grandTotal });
    expect(row.lines.map((l) => [l.desc, l.qty, l.taxable, l.igst, l.cgst, l.sgst, l.total])).toEqual([['Dome Camera', 6, 600000, 108000, 0, 0, 708000], ['Recorder 8ch', 3, 99999, 12000, 0, 0, 111999]]);
    expect(row).toMatchObject({ amount: 820000, interState: true, rev: 1, key: 'INV1', purchaseId: null, placeOfSupply: { state: 'Tamil Nadu', code: '33' }, paymentTerms: 'Credit', byName: 'Meera at Acme', madeByName: 'Meera at Acme' });
    expect(row.issuer).toMatchObject({ gstin: GSTIN.vendor, name: 'Acme Traders Private Limited', bankLine: BANK_LINE });
    expect(row.billedTo).toMatchObject({ name: COMPANY.legalName, gstin: GSTIN.company });
    // The order points at it, as a dispatch with a typed invoice always did.
    const order = await PurchaseOrder.findOne({ tenantId, _id: po.id }).lean();
    expect(String(order.shipments[0].invoiceId)).toBe(String(row._id));
    // The sheet in the answer is the paper: the tax row says IGST, the total is the grand total.
    expect(made.sheet).toMatchObject({ layout: 'supplier', title: 'TAX INVOICE', meta: { number: 'INV/1', placeOfSupply: 'Tamil Nadu (33)', paymentTerms: 'Credit', orderNo: po.number }, totals: { grand: 820000 }, einvoice: null });
    const igstRows = made.sheet.taxRows.filter((t) => /IGST/.test(t.label)).map((t) => [t.label, t.amount]);
    expect(igstRows).toEqual([['Add : IGST @ 12.00 %', 12000], ['Add : IGST @ 18.00 %', 108000]]);
    expect(made.sheet.taxRows.some((t) => /round/i.test(t.label) && t.amount === 1)).toBe(true);
    expect(made.sheet.lines.map((l) => [l.name, l.qty, l.price, l.amount])).toEqual([['Dome Camera', 6, 100000, 600000], ['Recorder 8ch', 3, 33333, 99999]]);
    // The GET after it says the same, with the form from the stored invoice.
    const again = await get(k, url);
    expect(again.state).toBe('made');
    expect(again.draft.number).toBe('INV/1');
    expect(again.issuerStale).toBe(false);
  });

  it('inside the company\'s state the tax is CGST + SGST', async () => {
    const { shipment, url } = await shipped(tn, vendorTN, camNvr());
    const { draft } = await get(tn, url);
    const made = ok(await put(tn, url, bodyOf(draft, { number: 'BR/1' })));
    expect(made.invoice.amount).toBe(820000);
    const row = await VendorInvoice.findOne({ tenantId, shipmentId: shipment.id }).lean();
    expect(row.interState).toBe(false);
    expect(row.totals).toMatchObject({ igst: 0, cgst: 60000, sgst: 60000, grandTotal: 820000 });
    expect(row.lines.map((l) => [l.cgst, l.sgst, l.igst])).toEqual([[54000, 54000, 0], [6000, 6000, 0]]);
    expect(made.sheet.taxRows.map((t) => t.label).join(' ')).toMatch(/CGST/);
    expect(made.sheet.taxRows.map((t) => t.label).join(' ')).toMatch(/SGST/);
    expect(made.sheet.taxRows.map((t) => t.label).join(' ')).not.toMatch(/IGST/);
  });

  it('the type of GST comes from the two GSTINs, not from the free-text state: a vendor that wrote Tamil Nadu but holds a Karnataka GSTIN is inter-state', async () => {
    const { shipment, url } = await shipped(mixed, vendorMixed, [{ p: cam, qty: 2, price: 1000, gst: 18 }]);
    const { draft } = await get(mixed, url);
    ok(await put(mixed, url, bodyOf(draft, { number: 'MX-1' })));
    const row = await VendorInvoice.findOne({ tenantId, shipmentId: shipment.id }).lean();
    expect(row.interState).toBe(true);
    expect(row.totals).toMatchObject({ igst: 36000, cgst: 0, sgst: 0 });
  });

  it('28 and 37 are one state (Andhra Pradesh): a company on one code and a vendor on the other is CGST + SGST', async () => {
    const ap = await newOrg('Andhra company');
    await setOrgPlan(ap, 'enterprise');
    ok(await api.patch(`${V}/settings/organization`).set(ap.auth).send({ ...COMPANY, gstin: GSTIN.apOld, state: 'Andhra Pradesh', legalName: 'Andhra Made Up Works', pan: 'AABCA7001H' }));
    const vendor = ok(await api.post(`${V}/billing/vendors`).set(ap.auth).send({ name: 'Coastal Supplies', phone: '9000000063', gstin: GSTIN.apNew, state: 'Andhra Pradesh' }), 201);
    const who = await portalLogin(ap, vendor.id, 'Person at Coastal');
    const p = ok(await api.post(`${V}/products`).set(ap.auth).send({ name: 'Bullet Camera', hsn: '85258900', price: 2000, purchasePrice: 1000, gstRate: 18, trackStock: true, openingStock: 0 }), 201);
    const po = ok(await api.post(`${V}/procure/orders`).set(ap.auth).send({ vendorId: vendor.id, terms: 'credit', items: [{ productId: p.id, qty: 2, unitPrice: 1000, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${po.id}/accept`).set(who.auth));
    const sent = ok(await dispatch(who, po.id, { lines: [{ lineId: po.items[0].id, qty: 2 }] }));
    const url = path(po, sent.shipments[0].id);
    const { draft } = await get(who, url);
    const made = ok(await put(who, url, bodyOf(draft)));
    const row = await VendorInvoice.findOne({ tenantId: ap.user.tenantId, orderId: po.id }).lean();
    expect(row.interState).toBe(false);
    expect(row.totals).toMatchObject({ cgst: 18000, sgst: 18000, igst: 0 });
    expect(made.sheet.seller).toMatchObject({ stateCode: '37', stateName: 'Andhra Pradesh' });
    expect(made.sheet.meta.placeOfSupply).toBe('Andhra Pradesh (28)');
  });

  it('a vendor without a GSTIN cannot make a tax invoice (the words say whom to ask); it can still upload its own file with the dispatch', async () => {
    const { po, url } = await shipped(none, vendorNone, [{ p: cam, qty: 1, price: 1000, gst: 18 }]);
    const g = await get(none, url);
    expect(g.blockers).toHaveLength(1);
    expect(g.blockers[0]).toMatch(/Ask the company to save your GSTIN/);
    const res = await put(none, url, bodyOf(g.draft, { number: 'NG-1' }));
    expect(res.status).toBe(409);
    expect(msg(res)).toMatch(/Ask the company to save your GSTIN/);
    expect(await VendorInvoice.countDocuments({ tenantId, orderId: po.id })).toBe(0);
    // The file of its own invoice goes with a dispatch as it always did.
    const pdf = ok(await api.post(`${V}/portal/vendor/files`).set(none.auth).attach('file', Buffer.from('%PDF-1.4\n% invoice\n'), { filename: 'NG-1.pdf', contentType: 'application/pdf' }), 201);
    const po2 = ok(await orderOf(vendorNone.id, [{ p: cam, qty: 1, price: 1000, gst: 18 }]), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${po2.id}/accept`).set(none.auth));
    const sent = ok(await dispatch(none, po2.id, { lines: [{ lineId: po2.items[0].id, qty: 1 }], invoiceNo: 'NG-1', invoiceDate: today(), invoiceAmount: 1180, fileIds: [pdf.id] }));
    expect(sent.shipments[0].invoice).toMatchObject({ number: 'NG-1', amount: 118000, made: false });
  });

  it('a price or GST rate that is not the order\'s needs a reason (400 naming the line); with it the invoice is made, and the company sees the reason, not a second amount issue', async () => {
    const { po, shipment, url } = await shipped(k, vendorK, camNvr());
    const { draft } = await get(k, url);
    const dearer = withLine(draft, 1, { unitPrice: 350 }, { number: 'PR-1' });
    const refused = await put(k, url, dearer);
    expect(refused.status).toBe(400);
    expect(msg(refused)).toMatch(/Recorder 8ch/);
    expect(msg(refused)).toMatch(/say why/i);
    expect(Object.keys(fieldErrors(refused))).toEqual([`lines.${po.items[1].id}.why`]);
    expect(await VendorInvoice.countDocuments({ tenantId, orderId: po.id })).toBe(0);
    expect((await put(k, url, withLine(draft, 1, { unitPrice: 350, why: 'ab' }, { number: 'PR-1' }))).status).toBe(400); // two letters are not a reason
    // A GST rate that differs needs it as well.
    expect((await put(k, url, withLine(draft, 0, { gstRate: 28 }, { number: 'PR-1' }))).status).toBe(400);
    // Price 350 (order 333.33) with a reason.
    const made = ok(await put(k, url, withLine(draft, 1, { unitPrice: 350, why: 'Price rise on the new stock' }, { number: 'PR-1' })));
    expect(made.draft.lines[1]).toMatchObject({ unitPrice: 35000, orderPrice: 33333, why: 'Price rise on the new stock' });
    const row = await VendorInvoice.findOne({ tenantId, shipmentId: shipment.id }).lean();
    expect(row.lines[1]).toMatchObject({ unitPrice: 35000, orderPrice: 33333, gstRate: 12, orderGstRate: 12, why: 'Price rise on the new stock' });
    expect(row.lines[0].why).toBe('');
    const staff = ok(await api.get(`${V}/procure/orders/${po.id}`).set(org.auth));
    expect(staff.match.issues).toEqual(['Line "Recorder 8ch" of invoice PR-1: price ₹350, order price ₹333.33 (Price rise on the new stock)']);
    expect(staff.match.issues.join(' ')).not.toMatch(/its dispatch comes to/);
    // The same invoice at the order's prices is no issue at all.
    const plain = await shipped(k, vendorK, camNvr());
    const d2 = await get(k, plain.url);
    ok(await put(k, plain.url, bodyOf(d2.draft, { number: 'PR-2' })));
    expect(ok(await api.get(`${V}/procure/orders/${plain.po.id}`).set(org.auth)).match).toMatchObject({ ok: true, issues: [] });
  });

  it('the invoice against the order: an invoice at the order\'s prices never makes an issue, whatever the lines; one that differs always names its line', () => {
    let state = 20270102;
    const rand = () => { state = (state * 1664525 + 1013904223) % 4294967296; return state / 4294967296; };
    const rates = [0, 5, 12, 18, 28];
    for (let round = 0; round < 300; round += 1) {
      const n = 1 + Math.floor(rand() * 5);
      const ids = Array.from({ length: n }, () => new mongoose.Types.ObjectId());
      const items = ids.map((_id, i) => ({ _id, name: `Item ${i}`, unit: 'Nos', qty: 1 + Math.floor(rand() * 40), unitPrice: 1 + Math.floor(rand() * 2_000_000), gstRate: rates[Math.floor(rand() * rates.length)], received: 0 }));
      const lines = items.map((i) => ({ lineId: i._id, qty: 1 + Math.floor(rand() * i.qty) }));
      const shipment = { _id: new mongoose.Types.ObjectId(), lines };
      const order = { items, shipments: [shipment] };
      const interState = rand() < 0.5;
      const given = items.map((i) => ({ lineId: i._id, unitPrice: i.unitPrice, gstRate: i.gstRate }));
      const built = buildFromDispatch(order, shipment, given, { interState, roundOff: round % 3 !== 0 });
      const inv = { number: 'T/1', shipmentId: shipment._id, amount: built.totals.grandTotal, lines: built.lines, purchaseId: null };
      const m = matchOf(order, { billed: new Map(), invoices: [inv], bills: [] });
      expect(m.issues, `round ${round}`).toEqual([]);
      // One line at another price, with a reason: one issue for that line, and no amount issue.
      const at = Math.floor(rand() * n);
      const moved = buildFromDispatch(order, shipment, given.map((g, i) => (i === at ? { ...g, unitPrice: g.unitPrice + 1 + Math.floor(rand() * 5000), why: 'Price rise' } : g)), { interState, roundOff: true });
      const m2 = matchOf(order, { billed: new Map(), invoices: [{ ...inv, amount: moved.totals.grandTotal, lines: moved.lines }], bills: [] });
      expect(m2.issues, `round ${round}`).toHaveLength(1);
      expect(m2.issues[0]).toContain(`Line "Item ${at}" of invoice T/1`);
      expect(m2.issues[0]).toContain('(Price rise)');
    }
  });

  it('a stale rev is a 409; a made invoice is changed with the rev it opened; the GST type, totals and lines are worked out again', async () => {
    const { shipment, url } = await shipped(k, vendorK, camNvr());
    const { draft } = await get(k, url);
    const first = ok(await put(k, url, bodyOf(draft, { number: 'RV-1' })));
    expect(first.invoice.rev).toBe(1);
    // Once the invoice is made, a save without the rev, or with an old one, is refused.
    const noRev = await put(k, url, bodyOf(first.draft, { number: 'RV-1' }));
    expect(noRev.status).toBe(409);
    expect(msg(noRev)).toMatch(/open it again/i);
    expect((await put(k, url, bodyOf(first.draft, { rev: 0 }))).status).toBe(409);
    // Changed on the screen: transport, the box, a new price with its reason.
    const edit = bodyOf(first.draft, { rev: 1, transport: { vehicleNo: 'KA01AB1234', station: 'Sample City', ewayBillNo: '123456789012' } });
    edit.lines[0].box = '3 boxes';
    edit.lines[0].unitPrice = 1050;
    edit.lines[0].why = 'New season rates';
    const second = ok(await put(k, url, edit));
    expect(second.invoice).toMatchObject({ rev: 2, number: 'RV-1' });
    expect(second.invoice.amount).toBeGreaterThan(820000);
    const row = await VendorInvoice.findOne({ tenantId, shipmentId: shipment.id }).lean();
    expect(row).toMatchObject({ rev: 2, transport: { vehicleNo: 'KA01AB1234', station: 'Sample City', ewayBillNo: '123456789012', name: 'Road transport', grRrNo: 'LR-1001' } });
    expect(row.lines[0]).toMatchObject({ box: '3 boxes', unitPrice: 105000, taxable: 630000, igst: 113400, why: 'New season rates' });
    // The one who still holds rev 1 is told to open it again, and nothing is overwritten.
    const late = await put(k, url, bodyOf(first.draft, { rev: 1, number: 'RV-1', date: today() }));
    expect(late.status).toBe(409);
    expect(msg(late)).toMatch(/changed after you opened it/);
    expect((await VendorInvoice.findOne({ tenantId, shipmentId: shipment.id }).lean()).rev).toBe(2);
    expect(await VendorInvoice.countDocuments({ tenantId, shipmentId: shipment.id })).toBe(1);
    // Two edits at the same moment: one wins.
    const [x, y] = await Promise.all([put(k, url, bodyOf(second.draft, { rev: 2, transport: { station: 'North' } })), put(k, url, bodyOf(second.draft, { rev: 2, transport: { station: 'South' } }))]);
    expect([x.status, y.status].sort()).toEqual([200, 409]);
    expect((await VendorInvoice.findOne({ tenantId, shipmentId: shipment.id }).lean()).rev).toBe(3);
  });

  it('two makers of the same invoice at once leave one invoice; the other is told to open the page again', async () => {
    const { po, shipment, url } = await shipped(k, vendorK, [{ p: cam, qty: 2, price: 1000, gst: 18 }]);
    const { draft } = await get(k, url);
    const [a, b] = await Promise.all([put(k, url, bodyOf(draft, { number: 'CC-1' })), put(k, url, bodyOf(draft, { number: 'CC-2' }))]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(await VendorInvoice.countDocuments({ tenantId, shipmentId: shipment.id })).toBe(1);
    const lost = a.status === 409 ? a : b;
    expect(msg(lost)).toMatch(/open the page again|changed a moment ago|open it again/);
    // The order points at the one that was kept.
    const kept = await VendorInvoice.findOne({ tenantId, shipmentId: shipment.id }).lean();
    expect(String((await PurchaseOrder.findOne({ tenantId, _id: po.id }).lean()).shipments[0].invoiceId)).toBe(String(kept._id));
    // Both with the same number, for two dispatches of one order: the number is taken, in the plain words.
    const { url: u2 } = await shipped(k, vendorK, [{ p: cam, qty: 1, price: 1000, gst: 18 }]);
    const d2 = (await get(k, u2)).draft;
    const same = await Promise.all([put(k, u2, bodyOf(d2, { number: 'CC-9' })), put(k, u2, bodyOf(d2, { number: 'CC-9' }))]);
    expect(same.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('an invoice number is used once by a vendor (any spelling of it), in plain words; another vendor has its own numbers', async () => {
    const one = await shipped(k, vendorK, [{ p: cam, qty: 1, price: 1000, gst: 18 }]);
    ok(await put(k, one.url, bodyOf((await get(k, one.url)).draft, { number: 'DUP/26-27/1' })));
    const two = await shipped(k, vendorK, [{ p: cam, qty: 1, price: 1000, gst: 18 }]);
    const d2 = (await get(k, two.url)).draft;
    expect(d2.number).not.toBe('DUP/26-27/1');
    for (const number of ['DUP/26-27/1', 'dup 26-27 1', 'Dup/26-27/1']) {
      const r = await put(k, two.url, bodyOf(d2, { number }));
      expect(r.status, number).toBe(409);
      expect(msg(r)).toBe('You already used this invoice number');
      expect(fieldErrors(r)).toHaveProperty('number');
    }
    // A number of a typed invoice with a dispatch counts too.
    await shipped(k, vendorK, [{ p: cam, qty: 1, price: 1000, gst: 18 }], {}, { invoiceNo: 'TYPED-5', invoiceDate: today(), invoiceAmount: 1180 });
    expect((await put(k, two.url, bodyOf(d2, { number: 'TYPED-5' }))).status).toBe(409);
    // Another vendor's numbers are its own.
    const other = await shipped(tn, vendorTN, [{ p: cam, qty: 1, price: 1000, gst: 18 }]);
    expect((await put(tn, other.url, bodyOf((await get(tn, other.url)).draft, { number: 'DUP/26-27/1' }))).status).toBe(200);
    // The screen suggests the next number of the vendor's own series.
    const next = await shipped(k, vendorK, [{ p: cam, qty: 1, price: 1000, gst: 18 }]);
    ok(await put(k, next.url, bodyOf((await get(k, next.url)).draft, { number: '41/2026-27' })));
    const after = await shipped(k, vendorK, [{ p: cam, qty: 1, price: 1000, gst: 18 }]);
    expect((await get(k, after.url)).draft.number).toMatch(/^42\/\d{4}-\d{2}$/);
    // The number is 1 to 32 characters of letters, digits and / - . and spaces.
    for (const number of ['', 'x'.repeat(33), 'NO#1', '///']) expect((await put(k, two.url, bodyOf(d2, { number }))).status, number).toBe(422);
  });

  it('the date is not in the future; the time is HH:MM; the reverse-charge flag is Y or N', async () => {
    const { url } = await shipped(k, vendorK, [{ p: cam, qty: 1, price: 1000, gst: 18 }]);
    const { draft } = await get(k, url);
    const future = await put(k, url, bodyOf(draft, { number: 'FD-1', date: '2099-01-01' }));
    expect(future.status).toBe(400);
    expect(fieldErrors(future)).toHaveProperty('date');
    expect((await put(k, url, bodyOf(draft, { number: 'FD-1', time: '25:99' }))).status).toBe(422);
    expect((await put(k, url, bodyOf(draft, { number: 'FD-1', reverseCharge: 'maybe' }))).status).toBe(422);
    const okRes = ok(await put(k, url, bodyOf(draft, { number: 'FD-1', date: '2027-01-01', time: '16:49', reverseCharge: 'Y' })));
    expect(okRes.sheet.meta).toMatchObject({ date: '01-01-2027', time: '04:49 PM', reverseCharge: 'Y' });
    expect(clockText('16:49')).toBe('04:49 PM');
    expect(clockText('00:05')).toBe('12:05 AM');
    expect(clockText('12:00')).toBe('12:00 PM');
    expect(clockText('nonsense')).toBe('');
  });

  it('the amount and the quantities are the dispatch\'s: a typed amount or quantity is refused, every line of the dispatch must be there once, and a line that is not on it is refused', async () => {
    const { po, url } = await shipped(k, vendorK, camNvr().map((i, n) => ({ ...i, send: n === 0 ? 4 : 3 })));
    const { draft } = await get(k, url);
    expect(draft.lines.map((l) => l.qty)).toEqual([4, 3]); // only what was dispatched
    const typedAmount = await put(k, url, bodyOf(draft, { number: 'AM-1', amount: 999 }));
    expect(typedAmount.status).toBe(400);
    expect(msg(typedAmount)).toMatch(/worked out/);
    const typedQty = withLine(draft, 0, { qty: 5 }, { number: 'AM-1' });
    const q = await put(k, url, typedQty);
    expect(q.status).toBe(400);
    expect(msg(q)).toMatch(/quantities/);
    const missing = bodyOf(draft, { number: 'AM-1' });
    missing.lines = missing.lines.slice(0, 1);
    const m = await put(k, url, missing);
    expect(m.status).toBe(400);
    expect(msg(m)).toMatch(/Recorder 8ch/);
    const twice = bodyOf(draft, { number: 'AM-1' });
    twice.lines = [twice.lines[0], twice.lines[0], twice.lines[1]];
    expect((await put(k, url, twice)).status).toBe(400);
    const extra = bodyOf(draft, { number: 'AM-1' });
    extra.lines = [...extra.lines, { lineId: new mongoose.Types.ObjectId().toString(), unitPrice: 1, gstRate: 18 }];
    expect((await put(k, url, extra)).status).toBe(400);
    expect((await put(k, url, { ...bodyOf(draft, { number: 'AM-1' }), lines: [] })).status).toBe(422);
    expect(await VendorInvoice.countDocuments({ tenantId, orderId: po.id })).toBe(0);
    const made = ok(await put(k, url, bodyOf(draft, { number: 'AM-1' })));
    expect(made.invoice.amount).toBe(computeTotals([{ qty: 4, unitPrice: 100000, gstRate: 18 }, { qty: 3, unitPrice: 33333, gstRate: 12 }], { interState: true, roundOff: true }).totals.grandTotal);
    // More than two decimals in a price is refused, not rounded.
    const { url: u2 } = await shipped(k, vendorK, [{ p: cam, qty: 1, price: 1000, gst: 18 }]);
    const d2 = (await get(k, u2)).draft;
    expect((await put(k, u2, withLine(d2, 0, { unitPrice: 999.999 }, { number: 'AM-2' }))).status).toBe(422);
    expect((await put(k, u2, withLine(d2, 0, { gstRate: 40 }, { number: 'AM-2' }))).status).toBe(422);
    expect((await put(k, u2, withLine(d2, 0, { hsn: '12' }, { number: 'AM-2' }))).status).toBe(422);
    expect((await put(k, u2, withLine(d2, 0, { hsn: '8525' }, { number: 'AM-2' }))).status).toBe(200);
  });

  it('IRN, Ack. no. and Ack. date go together or not at all; the e-way bill number has 12 digits; with them the sheet shows the e-invoice block', async () => {
    const { url } = await shipped(k, vendorK, [{ p: cam, qty: 1, price: 1000, gst: 18 }]);
    const { draft } = await get(k, url);
    const irn = 'ab12'.repeat(16);
    const lone = await put(k, url, bodyOf(draft, { number: 'EI-1', eInvoice: { irn } }));
    expect(lone.status).toBe(422);
    expect((await put(k, url, bodyOf(draft, { number: 'EI-1', eInvoice: { irn: 'xyz', ackNo: '1', ackDate: today() } }))).status).toBe(422);
    expect((await put(k, url, bodyOf(draft, { number: 'EI-1', transport: { ewayBillNo: '12345' } }))).status).toBe(422);
    const made = ok(await put(k, url, bodyOf(draft, { number: 'EI-1', eInvoice: { irn, ackNo: '112233445566', ackDate: today() }, transport: { ewayBillNo: '123456789012' } })));
    expect(made.sheet.einvoice).toMatchObject({ irn, ackNo: '112233445566' });
    expect(made.sheet.meta.eWayBillNo).toBe('123456789012');
    // Taking them away again is a save with empty strings.
    const cleared = ok(await put(k, url, bodyOf(made.draft, { rev: 1, eInvoice: { irn: '', ackNo: '', ackDate: '' } })));
    expect(cleared.sheet.einvoice).toBeNull();
    // Nothing is printed that was not typed: no IRN on an invoice that has none.
    const { url: u2 } = await shipped(k, vendorK, [{ p: cam, qty: 1, price: 1000, gst: 18 }]);
    const plain = ok(await put(k, u2, bodyOf((await get(k, u2)).draft, { number: 'EI-2' })));
    expect(plain.sheet.einvoice).toBeNull();
    const pdf = await binary(api.get(`${u2}/pdf`).set(k.auth));
    expect(pdfText(pdf.body)).not.toMatch(/IRN|Ack/);
  });

  describe('the e-invoice QR picture', () => {
    let plain, png, big, wide, webp, pdfFile, foreign;
    const upload = (who, buf, name, type) => api.post(`${V}/portal/vendor/files`).set(who.auth).attach('file', buf, { filename: name, contentType: type });
    beforeAll(async () => {
      png = ok(await upload(k, solidPng(40, 40, [10, 10, 10]), 'qr.png', 'image/png'), 201);
      big = ok(await upload(k, Buffer.concat([solidPng(40, 40), Buffer.alloc(5 * 1024 * 1024)]), 'big.png', 'image/png'), 201); // a 5 MB picture
      wide = ok(await upload(k, solidPng(6000, 1), 'wide.png', 'image/png'), 201); // 6000 px on a side
      pdfFile = ok(await upload(k, Buffer.from('%PDF-1.4\n% not a picture\n'), 'qr.pdf', 'application/pdf'), 201);
      const webpRes = await upload(k, Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x1a, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(24)]), 'qr.webp', 'image/webp');
      webp = ok(webpRes, 201);
      foreign = ok(await upload(tn, solidPng(40, 40), 'theirs.png', 'image/png'), 201);
    });

    it('a PDF, a WebP, a 5 MB picture and a 6000 px picture are refused; a small PNG is accepted, printed on the paper and opened by the company\'s buyers', async () => {
      plain = await shipped(k, vendorK, [{ p: cam, qty: 1, price: 1000, gst: 18 }]);
      const { draft } = await get(k, plain.url);
      const withQr = (id) => bodyOf(draft, { number: 'QR-1', eInvoice: { qrFileId: id } });
      for (const [what, file] of [['a PDF', pdfFile], ['a 5 MB picture', big], ['a 6000 px picture', wide], ['a WebP', webp]]) {
        const r = await put(k, plain.url, withQr(file.id));
        expect(r.status, what).toBe(400);
        expect(msg(r), what).toMatch(/QR|picture|PNG|JPEG/i);
      }
      expect(await VendorInvoice.countDocuments({ tenantId, orderId: plain.po.id })).toBe(0);
      const made = ok(await put(k, plain.url, withQr(png.id)));
      expect(made.draft.eInvoice.qrFileId).toBe(png.id);
      // The paper carries the picture as a data URL for the screen; the PDF draws it.
      expect(JSON.stringify(made.sheet)).toMatch(/data:image\/png;base64,/);
      const pdf = await binary(api.get(`${plain.url}/pdf`).set(k.auth));
      expect(readPdf(pdf.body).pages.some((p) => p.images.length > 0)).toBe(true);
      // Linked to the order: the company's buyers may open it, and it is the vendor's own upload.
      expect((await api.get(`${V}/files/${png.id}`).set(org.auth)).status).toBe(200);
    });

    it('another vendor\'s picture is a 404, and a picture that is not an invoice upload is refused', async () => {
      const { draft } = await get(k, plain.url);
      const theirs = await put(k, plain.url, bodyOf(draft, { rev: 1, eInvoice: { qrFileId: foreign.id } }));
      expect(theirs.status).toBe(404);
      const none = await put(k, plain.url, bodyOf(draft, { rev: 1, eInvoice: { qrFileId: new mongoose.Types.ObjectId().toString() } }));
      expect(none.status).toBe(404);
      expect((await put(k, plain.url, bodyOf(draft, { rev: 1, eInvoice: { qrFileId: 'not-an-id' } }))).status).toBe(422);
      expect((await VendorInvoice.findOne({ tenantId, orderId: plain.po.id }).lean()).rev).toBe(1);
    });
  });

  it('another vendor\'s shipment, order and invoice are a 404 on every route; a shipment that is not on the order is a 404', async () => {
    const mine = await shipped(k, vendorK, [{ p: cam, qty: 1, price: 1000, gst: 18 }]);
    const { draft } = await get(k, mine.url);
    ok(await put(k, mine.url, bodyOf(draft, { number: 'FN-1' })));
    for (const call of [
      () => api.get(mine.url).set(tn.auth),
      () => api.put(mine.url).set(tn.auth).send(bodyOf(draft, { number: 'FN-2' })),
      () => api.get(`${mine.url}/pdf`).set(tn.auth),
    ]) expect((await call()).status).toBe(404);
    // A shipment of another order of the same vendor.
    const second = await shipped(k, vendorK, [{ p: cam, qty: 1, price: 1000, gst: 18 }]);
    const crossed = path(mine.po, second.shipment.id);
    expect((await api.get(crossed).set(k.auth)).status).toBe(404);
    expect((await put(k, crossed, bodyOf(draft, { number: 'FN-3' }))).status).toBe(404);
    expect((await api.get(`${crossed}/pdf`).set(k.auth)).status).toBe(404);
    expect((await api.get(path(mine.po, new mongoose.Types.ObjectId().toString())).set(k.auth)).status).toBe(404);
    expect((await api.get(`${V}/portal/vendor/orders/${new mongoose.Types.ObjectId()}/shipments/${mine.shipment.id}/invoice`).set(k.auth)).status).toBe(404);
    expect((await api.get(`${V}/portal/vendor/orders/not-an-id/shipments/${mine.shipment.id}/invoice`).set(k.auth)).status).toBeGreaterThanOrEqual(400);
    expect(await VendorInvoice.countDocuments({ tenantId, vendorId: vendorTN.id, number: 'FN-2' })).toBe(0);
  });

  it('an order with no dispatch lines lists the blocker and refuses the invoice; a declined or cancelled order cannot be invoiced', async () => {
    const po = ok(await orderOf(vendorK.id, [{ p: cam, qty: 2, price: 1000, gst: 18 }]), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${po.id}/accept`).set(k.auth));
    const sent = ok(await dispatch(k, po.id, { invoiceNo: 'NL-1', invoiceDate: today(), invoiceAmount: 1000 })); // a dispatch with no item lines
    const sid = sent.shipments[0].id;
    const url = path(po, sid);
    const g = await get(k, url);
    expect(g.state).toBe('file');
    expect(g.blockers).toEqual(['This dispatch has no item lines']);
    expect(g.draft.lines).toEqual([]);
    const r = await put(k, url, { number: 'NL-2', date: today(), lines: [{ lineId: po.items[0].id, unitPrice: 1000, gstRate: 18 }] });
    expect(r.status).toBe(409);
    expect(msg(r)).toBe('This dispatch has no item lines');
    // A cancelled order: the blocker says so.
    const c = await shipped(k, vendorK, [{ p: cam, qty: 1, price: 1000, gst: 18 }]);
    ok(await api.post(`${V}/procure/orders/${c.po.id}/cancel`).set(org.auth));
    const cg = await get(k, c.url);
    expect(cg.blockers.join(' ')).toMatch(/cancelled/);
    expect((await put(k, c.url, bodyOf(cg.draft, { number: 'NL-3' }))).status).toBe(409);
  });

  it('the company\'s bill made from a portal invoice takes the invoice\'s GST type (the GSTIN\'s), not the state the vendor typed', async () => {
    const { po, url } = await shipped(mixed, vendorMixed, [{ p: cam, qty: 2, price: 1000, gst: 18 }]);
    const { draft } = await get(mixed, url);
    ok(await put(mixed, url, bodyOf(draft, { number: 'BL-1' })));
    ok(await api.post(`${V}/procure/orders/${po.id}/receive`).set(org.auth).send({ items: [{ lineId: po.items[0].id, qty: 2 }] }));
    const billed = ok(await api.post(`${V}/procure/orders/${po.id}/bill`).set(org.auth).send({ billNo: 'BL-1' }), 201);
    const purchase = await Purchase.findOne({ tenantId, _id: billed.bill.id }).lean();
    // Both the vendor's free-text state and the company's are Tamil Nadu: a bill built from the names would be CGST + SGST.
    expect(purchase.totals).toMatchObject({ igst: 36000, cgst: 0, sgst: 0 });
    // A bill with another number (no portal invoice behind it) is built as it always was.
    const other = await shipped(mixed, vendorMixed, [{ p: cam, qty: 1, price: 1000, gst: 18 }]);
    ok(await api.post(`${V}/procure/orders/${other.po.id}/receive`).set(org.auth).send({ items: [{ lineId: other.po.items[0].id, qty: 1 }] }));
    const plainBill = ok(await api.post(`${V}/procure/orders/${other.po.id}/bill`).set(org.auth).send({ billNo: 'NO-INVOICE-1' }), 201);
    const p2 = await Purchase.findOne({ tenantId, _id: plainBill.bill.id }).lean();
    expect(p2.totals.igst + p2.totals.cgst + p2.totals.sgst).toBe(18000);
  });

  it('after the company bills it the invoice is read-only for the vendor, its number stays, and the order view says so', async () => {
    const { po, shipment, url } = await shipped(k, vendorK, [{ p: cam, qty: 2, price: 1000, gst: 18 }]);
    const { draft } = await get(k, url);
    const made = ok(await put(k, url, bodyOf(draft, { number: 'AB-1' })));
    ok(await api.post(`${V}/procure/orders/${po.id}/receive`).set(org.auth).send({ items: [{ lineId: po.items[0].id, qty: 2 }] }));
    ok(await api.post(`${V}/procure/orders/${po.id}/bill`).set(org.auth).send({ billNo: 'AB-1' }), 201);
    const after = await get(k, url);
    expect(after.blockers).toEqual(['The company has already billed this invoice']);
    expect(after.invoice).toMatchObject({ number: 'AB-1', editable: false });
    const r = await put(k, url, bodyOf(made.draft, { rev: 1, transport: { station: 'Late change' } }));
    expect(r.status).toBe(409);
    expect(msg(r)).toBe('The company has already billed this invoice');
    expect((await VendorInvoice.findOne({ tenantId, shipmentId: shipment.id }).lean()).transport.station).toBe('');
    // Its printout is still there.
    expect((await api.get(`${url}/pdf`).set(k.auth)).status).toBe(200);
    // The order view of both sides: made, billed, no longer editable.
    const vendorSide = ok(await api.get(`${V}/portal/vendor/orders/${po.id}`).set(k.auth));
    expect(vendorSide.shipments[0].invoice).toMatchObject({ number: 'AB-1', made: true, billed: true, editable: false, rev: 1 });
    const staffSide = ok(await api.get(`${V}/procure/orders/${po.id}`).set(org.auth));
    expect(staffSide.shipments[0].invoice).toMatchObject({ number: 'AB-1', made: true, billed: true, editable: false });
  });

  it('the order view of the vendor and of the company shows made, number, amount, editable and rev', async () => {
    const { po, url } = await shipped(k, vendorK, [{ p: cam, qty: 2, price: 1000, gst: 18 }]);
    let view = ok(await api.get(`${V}/portal/vendor/orders/${po.id}`).set(k.auth));
    expect(view.shipments[0].invoice).toBeNull();
    ok(await put(k, url, bodyOf((await get(k, url)).draft, { number: 'OV-1' })));
    view = ok(await api.get(`${V}/portal/vendor/orders/${po.id}`).set(k.auth));
    expect(view.shipments[0].invoice).toMatchObject({ number: 'OV-1', amount: 236000, made: true, editable: true, rev: 1, billed: false, files: [] });
    const staff = ok(await api.get(`${V}/procure/orders/${po.id}`).set(org.auth));
    expect(staff.shipments[0].invoice).toMatchObject({ number: 'OV-1', amount: 236000, made: true, editable: true, rev: 1 });
    expect(staff.openInvoices).toMatchObject([{ number: 'OV-1', amount: 236000 }]);
  });

  it('an invoice uploaded as a file still works as it did: state file, its PDF route is a 404, and making it keeps the row and the file', async () => {
    const pdf = ok(await api.post(`${V}/portal/vendor/files`).set(k.auth).attach('file', Buffer.from('%PDF-1.4\n% invoice\n'), { filename: 'OLD-7.pdf', contentType: 'application/pdf' }), 201);
    const po = ok(await orderOf(vendorK.id, [{ p: cam, qty: 2, price: 1000, gst: 18 }]), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${po.id}/accept`).set(k.auth));
    const sent = ok(await dispatch(k, po.id, { lines: [{ lineId: po.items[0].id, qty: 2 }], invoiceNo: 'OLD-7', invoiceDate: today(), invoiceAmount: 2360, fileIds: [pdf.id] }));
    const shipment = sent.shipments[0];
    const url = path(po, shipment.id);
    const before = await VendorInvoice.findOne({ tenantId, shipmentId: shipment.id }).lean();
    expect(before.lines).toBeUndefined();
    const g = await get(k, url);
    expect(g).toMatchObject({ state: 'file', blockers: [], invoice: { number: 'OLD-7', amount: 236000, rev: 0, editable: true } });
    expect(g.sheet).toBeUndefined();
    expect(g.draft.number).toBe('OLD-7');
    const noPdf = await api.get(`${url}/pdf`).set(k.auth);
    expect(noPdf.status).toBe(404);
    expect(msg(noPdf)).toMatch(/open its file/);
    expect((await api.get(`${V}/procure/orders/${po.id}/shipments/${shipment.id}/invoice/pdf`).set(org.auth)).status).toBe(404);
    const made = ok(await put(k, url, bodyOf(g.draft)));
    expect(made).toMatchObject({ state: 'made', invoice: { number: 'OLD-7', rev: 1, amount: 236000 } });
    const after = await VendorInvoice.findOne({ tenantId, shipmentId: shipment.id }).lean();
    expect(String(after._id)).toBe(String(before._id)); // the same row, upgraded in place
    expect(after.fileIds.map(String)).toEqual([pdf.id]);
    expect(await VendorInvoice.countDocuments({ tenantId, shipmentId: shipment.id })).toBe(1);
    expect((await api.get(`${url}/pdf`).set(k.auth)).status).toBe(200);
    // The company's bill by its number is linked to the row as before.
    expect((await api.get(`${V}/files/${pdf.id}`).set(org.auth)).status).toBe(200);
  });

  it('who may do what in the vendor\'s portal: a salesperson makes it, an accountant only looks, a role without orders sees nothing, the company\'s staff and other logins are refused', async () => {
    const { po, url } = await shipped(k, vendorK, [{ p: cam, qty: 1, price: 1000, gst: 18 }]);
    const { draft } = await get(k, url);
    const sales = await hire(k, 'sales', 'Sal at Acme');
    const accountant = await hire(k, 'accountant', 'Acc at Acme');
    const roleRes = ok(await api.post(`${V}/portal/team/roles`).set(k.auth).send({ name: 'Messages only', permissions: ['messages.view'] }), 201);
    const add = ok(await api.post(`${V}/portal/team`).set(k.auth).send({ name: 'Mo at Acme', email: mail('mo'), roleId: roleRes.id }), 201);
    const noOrders = { auth: await inviteLogin(add) };
    expect((await api.get(url).set(accountant.auth)).status).toBe(200);
    expect((await put(accountant, url, bodyOf(draft, { number: 'PM-1' }))).status).toBe(403);
    expect((await api.get(`${url}/pdf`).set(accountant.auth)).status).toBe(404); // allowed to ask; nothing is made yet
    expect((await api.get(url).set(noOrders.auth)).status).toBe(403);
    expect((await put(noOrders, url, bodyOf(draft, { number: 'PM-1' }))).status).toBe(403);
    expect((await api.get(`${url}/pdf`).set(noOrders.auth)).status).toBe(403);
    expect(await VendorInvoice.countDocuments({ tenantId, orderId: po.id })).toBe(0);
    expect((await put(sales, url, bodyOf(draft, { number: 'PM-1' }))).status).toBe(200);
    expect((await api.get(`${url}/pdf`).set(accountant.auth)).status).toBe(200);
    expect((await api.get(`${url}/pdf`).set(noOrders.auth)).status).toBe(403);
    // The company's own staff are not the vendor: its routes are refused to them, and to no login at all.
    expect((await api.get(url).set(org.auth)).status).toBe(403);
    expect((await put({ auth: org.auth }, url, bodyOf(draft, { number: 'PM-2', rev: 1 }))).status).toBe(403);
    expect((await api.get(url)).status).toBe(401);
    expect((await api.put(url).send({})).status).toBe(401);
  });

  it('the audit says who made and who changed it, and the company\'s buyers are told (a changed bank line in so many words)', async () => {
    const { po, url } = await shipped(k, vendorK, [{ p: cam, qty: 2, price: 1000, gst: 18 }]);
    const { draft } = await get(k, url);
    const made = ok(await put(k, url, bodyOf(draft, { number: 'AU-1' })));
    const row = await AuditLog.findOne({ tenantId, action: 'portal.invoice.make', entityId: po.id }).lean();
    expect(row).toBeTruthy();
    expect(row.summary).toMatch(/made invoice AU-1 \(₹2,360\)/);
    const notes = ok(await api.get(`${V}/notifications`).set(org.auth)).items;
    const note = notes.find((n) => /made invoice AU-1/.test(n.title));
    expect(note).toMatchObject({ type: 'purchase.order' });
    expect(note.body).toMatch(/₹2,360/);
    expect(note.link).toContain(`po=${po.id}`);
    // A changed bank line: the notice of the change says so, and the order view flags it while the number does not end in the saved last four digits.
    expect(ok(await api.get(`${V}/procure/orders/${po.id}`).set(org.auth)).shipments[0].invoice.bankLineDiffers).toBe(false);
    const edited = ok(await put(k, url, bodyOf(made.draft, { rev: 1, issuerOverride: { bankLine: 'Made Up Bank, A/C NO. 000099998888, IFSC MADE0000009' } })));
    expect(edited.invoice.rev).toBe(2);
    expect(await AuditLog.countDocuments({ tenantId, action: 'portal.invoice.edit', entityId: po.id })).toBe(1);
    const after = ok(await api.get(`${V}/notifications`).set(org.auth)).items.find((n) => /changed invoice AU-1/.test(n.title));
    expect(after.body).toMatch(/bank line on the invoice was changed/);
    expect(ok(await api.get(`${V}/procure/orders/${po.id}`).set(org.auth)).shipments[0].invoice.bankLineDiffers).toBe(true);
    // The typed line never replaces the bank saved for the vendor.
    const vendorNow = ok(await api.get(`${V}/billing/vendors/${vendorK.id}`).set(org.auth));
    expect(JSON.stringify(vendorNow)).not.toMatch(/000099998888/);
    expect(bankLineDiffers(BANK_LINE, '4444')).toBe(false);
    expect(bankLineDiffers('Made Up Bank, A/C NO. 0000 3333 4444', '4444')).toBe(false);
    expect(bankLineDiffers('Made Up Bank, A/C NO. 000099998888', '4444')).toBe(true);
    expect(bankLineDiffers('Made Up Bank, A/C NO. 000099998888', '')).toBe(true);
    expect(bankLineDiffers('Pay by cheque only', '4444')).toBe(false);
    expect(bankLineDiffers('', '4444')).toBe(false);
  });

  it('the vendor\'s GSTIN or state changed since the invoice was made: a change of it is a 409 until the vendor asks for its current details', async () => {
    const { shipment, url } = await shipped(tn, vendorTN, [{ p: cam, qty: 2, price: 1000, gst: 18 }]);
    const { draft } = await get(tn, url);
    const made = ok(await put(tn, url, bodyOf(draft, { number: 'ST-1' })));
    expect(made.issuerStale).toBe(false);
    // The company changes the vendor's state, and its GSTIN to one of Karnataka.
    const fresh = gstin('29AABCV2003C1Z');
    ok(await api.patch(`${V}/billing/vendors/${vendorTN.id}`).set(org.auth).send({ gstin: fresh, state: 'Karnataka' }));
    const g = await get(tn, url);
    expect(g.issuerStale).toBe(true);
    expect(g.issuer.gstin).toBe(VENDOR_SAME_STATE.gstin); // the invoice still shows what it was made with
    const stale = await put(tn, url, bodyOf(g.draft, { rev: 1 }));
    expect(stale.status).toBe(409);
    expect(msg(stale)).toMatch(/GSTIN or state changed/);
    const renewed = ok(await put(tn, url, bodyOf(g.draft, { rev: 1, refreshIssuer: true })));
    expect(renewed.issuer.gstin).toBe(fresh);
    expect(renewed.issuerStale).toBe(false);
    const row = await VendorInvoice.findOne({ tenantId, shipmentId: shipment.id }).lean();
    expect(row).toMatchObject({ interState: true, rev: 2 }); // Karnataka to Tamil Nadu: IGST now
    expect(row.totals).toMatchObject({ igst: 36000, cgst: 0 });
  });

  it('the order\'s branch, when it has an address, is the ship-to', async () => {
    const branch = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'Warehouse East', code: 'WHE', address: '9 Depot Road\nSample Port', phone: '9000000071' }), 201);
    const { url } = await shipped(k, vendorK, [{ p: cam, qty: 1, price: 1000, gst: 18 }], { branchId: branch.id });
    const g = await get(k, url);
    expect(g.billedTo.name).toBe(COMPANY.legalName);
    expect(g.shippedTo.name).toBe(COMPANY.legalName);
    expect(g.shippedTo.addressLines).toEqual(['Warehouse East', '9 Depot Road', 'Sample Port']);
    expect(g.shippedTo.phones).toEqual(['9000000071']);
    expect(g.billedTo.addressLines).not.toContain('Warehouse East');
    const made = ok(await put(k, url, bodyOf(g.draft, { number: 'BR-9' })));
    expect(made.shippedTo.addressLines[0]).toBe('Warehouse East');
    expect(made.sheet.shippedTo.addressLines[0]).toBe('Warehouse East');
  });

  it('the PDF: the vendor prints it inline or downloads it, with a private no-store reply and a plain file name; the text is the paper', async () => {
    const { po, shipment, url } = await shipped(k, vendorK, camNvr());
    const { draft } = await get(k, url);
    ok(await put(k, url, bodyOf(draft, { number: 'PF/1', transport: { vehicleNo: 'KA01AB1234' } })));
    const inline = await binary(api.get(`${url}/pdf`).set(k.auth));
    expect(inline.status).toBe(200);
    expect(inline.headers['content-type']).toMatch(/application\/pdf/);
    expect(inline.headers['content-disposition']).toBe('inline; filename="PF-1.pdf"');
    expect(inline.headers['cache-control']).toBe('private, no-store');
    expect(inline.body.subarray(0, 5).toString()).toBe('%PDF-');
    const text = pdfText(inline.body);
    for (const s of ['TAX INVOICE', 'Acme Traders Private Limited', 'PF/1', 'Made Up Industries Pvt Ltd', GSTIN.vendor, GSTIN.company, 'Dome Camera', 'Recorder 8ch', 'KA01AB1234', 'Tamil Nadu (33)', '8,200.00', po.number]) expect(text, s).toContain(s);
    expect(text).toMatch(/IGST/);
    expect(text).not.toMatch(/CGST|SGST/);
    const down = await binary(api.get(`${url}/pdf?download=1`).set(k.auth));
    expect(down.headers['content-disposition']).toBe('attachment; filename="PF-1.pdf"');
    expect((await api.get(`${url}/pdf?download=yes`).set(k.auth)).status).toBe(422);
    // The company's buyers print the same paper from the order; a login without purchasing may not.
    const staff = await binary(api.get(`${V}/procure/orders/${po.id}/shipments/${shipment.id}/invoice/pdf`).set(org.auth));
    expect(staff.status).toBe(200);
    expect(pdfText(staff.body)).toBe(text);
    expect(staff.headers['cache-control']).toBe('private, no-store');
    const technician = await addMember(org, 'technician');
    expect((await api.get(`${V}/procure/orders/${po.id}/shipments/${shipment.id}/invoice/pdf`).set(technician.auth)).status).toBe(403);
    expect((await api.get(`${V}/procure/orders/${po.id}/shipments/${new mongoose.Types.ObjectId()}/invoice/pdf`).set(org.auth)).status).toBe(404);
    // An order with no invoice for the dispatch: nothing to print.
    const bare = await shipped(k, vendorK, [{ p: cam, qty: 1, price: 1000, gst: 18 }]);
    expect((await api.get(`${bare.url}/pdf`).set(k.auth)).status).toBe(404);
    expect((await api.get(`${V}/procure/orders/${bare.po.id}/shipments/${bare.shipment.id}/invoice/pdf`).set(org.auth)).status).toBe(404);
  });

  it('the vendor\'s own bank line, terms and jurisdiction print on the paper, and a typed override for one invoice does not change the vendor\'s profile', async () => {
    const { url } = await shipped(k, vendorK, [{ p: cam, qty: 1, price: 1000, gst: 18 }]);
    const { draft } = await get(k, url);
    const made = ok(await put(k, url, bodyOf(draft, { number: 'TM-1', issuerOverride: { jurisdiction: 'Sample Court' } })));
    expect(made.sheet).toMatchObject({ bankLine: BANK_LINE, jurisdiction: 'Sample Court' });
    expect(made.sheet.terms.join(' ')).toContain('Goods once sold will not be taken back.');
    const details = ok(await api.get(`${V}/portal/vendor/invoice-details`).set(k.auth));
    expect(details.jurisdiction).toBe(VENDOR_IDENTITY.jurisdiction);
    const pdf = await binary(api.get(`${url}/pdf`).set(k.auth));
    const text = pdfText(pdf.body);
    expect(text).toContain('Sample Court');
    expect(text).toContain('A/C NO. 000033334444');
  });
});
