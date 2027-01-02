import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { BillingDoc } from '../src/models/index.js';
import { computeTotals } from '../src/utils/money.js';
import { pdfFileName, sendPdf } from '../src/utils/pdf-reply.js';
import { SheetMismatch, assembleSheet, dmy, timeText } from '../src/modules/billing-plus/invoice-sheet.js';
import { sheetFromBillingDoc } from '../src/modules/billing-plus/invoice-sheet-doc.js';
import { forBrowser, forPdf, forPortal } from '../src/modules/billing-plus/invoice-sheet-images.js';
import { addressLines, customerIdentity, interStateOf, panOf, phonesOf, stateInfo, tenantIdentity, vendorIdentity } from '../src/modules/billing-plus/identity.js';
import { runWithTenant, tenantStore } from '../src/utils/tenantContext.js';
import { getBillingSettings } from '../src/modules/billing-plus/settings.js';
import { madeUpSheet } from './fixtures/supplier-sheet.js';
import { CUSTOMERS, CUSTOMER_SHIP_TO, COMPANY, COMPANY_BANK, COMPANY_EXTRA, DISPATCH, GSTIN, PAN, VENDOR, VENDOR_IDENTITY, line } from './fixtures/supplier-made-up.js';

// The supplier-format invoice sheet (design B.2, B.4, B.5, B.7): the books check, the printed identities, the company's own
// documents as a sheet, the pictures for the three readers, and the route. Made-up company, vendor and customers only.

useTestApp();

const V1 = '/api/v1';
const as = (who) => ({
  get: (p) => api.get(V1 + p).set(who.auth),
  post: (p, b = {}) => api.post(V1 + p).set(who.auth).send(b),
  patch: (p, b) => api.patch(V1 + p).set(who.auth).send(b),
  put: (p, b) => api.put(V1 + p).set(who.auth).send(b),
});
const sum = (rows, pick) => rows.reduce((t, r) => t + pick(r), 0);

// A 1 x 1 PNG (a made-up picture for the signature).
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

const SELLER = { name: 'Made Up Industries Pvt Ltd', addressLines: ['12 Sample Road'], stateName: 'Tamil Nadu', stateCode: '33', gstin: GSTIN.company };
const BUYER = { name: 'Anand Retail Stores', addressLines: ['7 Bazaar Street'], stateName: 'Tamil Nadu', stateCode: '33', gstin: GSTIN.local };

/** The input of assembleSheet as a source would make it: every figure from computeTotals. */
function inputOf(items, { interState = false, extraDiscount = 0, charges = 0, chargeLabel = 'Freight', roundOff = true, kind = 'invoice', bos = false, seller = SELLER, billedTo = BUYER, meta = {} } = {}) {
  const c = computeTotals(items, { interState, extraDiscount, charges, roundOff });
  const lineDiscount = sum(c.lines, (l) => l.discount);
  return {
    kind, bos, interState, seller, billedTo,
    meta: { number: 'INV/2026-27/0001', date: '15-11-2026', ...meta },
    lines: c.lines.map((l) => ({ name: l.name, hsn: l.hsn, box: l.box, qty: l.qty, unit: l.unit, price: l.unitPrice, discountPct: l.discountPct, amount: l.taxable, gstRate: l.gstRate, cgst: l.cgst, sgst: l.sgst, igst: l.igst })),
    subtotal: c.totals.taxable - c.totals.charges,
    charges: c.charges.amount ? [{ label: chargeLabel, amount: c.charges.amount, cgst: c.charges.cgst, sgst: c.charges.sgst, igst: c.charges.igst }] : [],
    extraDiscount: c.totals.discount - lineDiscount,
    roundOff: c.totals.roundOff,
    grand: c.totals.grandTotal,
    computed: c,
  };
}
const two = [
  { name: 'Router', hsn: '85176200', qty: 3, unit: 'Nos', unitPrice: 100000, gstRate: 18 },
  { name: 'Patch cable', hsn: '85444200', qty: 2, unit: 'Nos', unitPrice: 25000, gstRate: 5 },
];
const build = (o) => { const { computed: _x, ...input } = inputOf(...o); return assembleSheet(input); };
const labels = (s) => s.taxRows.map((r) => `${r.label}=${r.amount}`);

describe('assembleSheet: rows, HSN summary, words and the books check', () => {
  it('intra-state: CGST and SGST rows per rate in ascending order, the tax of each line, the HSN summary in columns CGST and SGST', () => {
    const s = build([two]);
    expect(s.layout).toBe('supplier');
    expect(s.title).toBe('TAX INVOICE');
    expect(s.copyLabel).toBe('Original Copy');
    expect(s.meta.numberLabel).toBe('Invoice No.');
    expect(s.subtotal).toBe(350000);
    expect(labels(s)).toEqual(['Add : CGST @ 2.50 %=1250', 'Add : SGST @ 2.50 %=1250', 'Add : CGST @ 9.00 %=27000', 'Add : SGST @ 9.00 %=27000']);
    expect(s.taxRows.every((r) => r.kind === 'tax' && r.op === 'add')).toBe(true);
    expect(s.taxRows.map((r) => r.rate)).toEqual([2.5, 2.5, 9, 9]);
    expect(s.totals.grand).toBe(406500);
    expect(s.hsn.mode).toBe('cgst_sgst');
    expect(s.hsn.rows).toEqual([
      { hsn: '85176200', rate: 18, taxable: 300000, igst: 0, cgst: 27000, sgst: 27000, totalTax: 54000 },
      { hsn: '85444200', rate: 5, taxable: 50000, igst: 0, cgst: 1250, sgst: 1250, totalTax: 2500 },
    ]);
    expect(s.hsn.total).toEqual({ taxable: 350000, igst: 0, cgst: 28250, sgst: 28250, totalTax: 56500 });
    expect(s.totals.qtyTotal).toBe(5);
    expect(s.totals.qtyUnit).toBe('Nos');
    expect(s.itcNote).toMatch(/^\( Input Tax Credit is available/);
  });

  it('inter-state: one IGST row per rate, the HSN summary in columns IGST', () => {
    const s = build([two, { interState: true }]);
    expect(labels(s)).toEqual(['Add : IGST @ 5.00 %=2500', 'Add : IGST @ 18.00 %=54000']);
    expect(s.hsn.mode).toBe('igst');
    expect(s.hsn.total).toMatchObject({ taxable: 350000, igst: 56500, cgst: 0, sgst: 0, totalTax: 56500 });
    expect(s.totals.grand).toBe(406500);
  });

  it('an extra discount and an other charge: "Add : <charge>" before the tax rows, the charge tax in the highest-rate row, "Less : Discount" after them, the grand total is the one computeTotals gives', () => {
    const expected = computeTotals(two, { interState: false, extraDiscount: 10000, charges: 5055 });
    const s = build([two, { extraDiscount: 10000, charges: 5055 }]);
    expect(labels(s)).toEqual([
      'Add : Freight=5055',
      'Add : CGST @ 2.50 %=1250', 'Add : SGST @ 2.50 %=1250',
      'Add : CGST @ 9.00 %=27455', 'Add : SGST @ 9.00 %=27455', // 27000 on the router + 455 on the freight (18 %, the highest rate)
      'Less : Discount=10000',
      'Add : Rounded Off (+)=35',
    ]);
    expect(s.taxRows.map((r) => `${r.kind}/${r.op}`)).toEqual(['charge/add', 'tax/add', 'tax/add', 'tax/add', 'tax/add', 'discount/less', 'roundoff/add']);
    expect(s.subtotal).toBe(350000); // the lines only: the charge is not in it
    expect(s.totals.grand).toBe(402500);
    expect(s.totals.grand).toBe(expected.totals.grandTotal);
    // the freight is a row of the HSN summary, named after the charge, at the highest line rate
    expect(s.hsn.rows.at(-1)).toEqual({ hsn: 'Freight', rate: 18, taxable: 5055, igst: 0, cgst: 455, sgst: 455, totalTax: 910 });
    expect(s.hsn.total.taxable).toBe(355055);
    // the identity the design states: grand = subtotal + adds - lesses
    const add = sum(s.taxRows.filter((r) => r.op === 'add'), (r) => r.amount);
    const less = sum(s.taxRows.filter((r) => r.op === 'less'), (r) => r.amount);
    expect(s.subtotal + add - less).toBe(s.totals.grand);
  });

  it('a rate such as 0.25 % prints the half for CGST and SGST with the decimals it needs', () => {
    const s = build([[{ name: 'Item', hsn: '7102', qty: 1, unit: 'Nos', unitPrice: 1000000, gstRate: 0.25 }]]);
    expect(labels(s)).toEqual(['Add : CGST @ 0.125 %=1250', 'Add : SGST @ 0.125 %=1250']);
    expect(s.hsn.rows[0]).toMatchObject({ rate: 0.25, cgst: 1250, sgst: 1250, totalTax: 2500 });
  });

  it('a round-off that lowers the total is "Less : Rounded Off (-)"', () => {
    const s = build([[{ name: 'Item', hsn: '1234', qty: 1, unit: 'Nos', unitPrice: 100040, gstRate: 0 }]]);
    expect(labels(s)).toEqual(['Less : Rounded Off (-)=40']);
    expect(s.taxRows[0]).toMatchObject({ kind: 'roundoff', op: 'less' });
    expect(s.totals.grand).toBe(100000);
  });

  it('a bill of supply has no tax rows, no HSN summary, no ITC sentence and no reverse-charge letter; the charge and discount rows still work', () => {
    const s = build([[{ name: 'Rice', qty: 10, unit: 'Kg', unitPrice: 5000, gstRate: 0 }], { bos: true, charges: 2500, extraDiscount: 1000, meta: { reverseCharge: 'N' } }]);
    expect(s.title).toBe('BILL OF SUPPLY');
    expect(s.hsn).toBeNull();
    expect(s.itcNote).toBeNull();
    expect(s.meta.reverseCharge).toBe('');
    expect(s.taxRows.some((r) => r.kind === 'tax')).toBe(false);
    expect(labels(s)).toEqual(['Add : Freight=2500', 'Less : Discount=1000']);
    expect(s.totals.grand).toBe(51500);
    // tax on a bill of supply is refused
    const { computed: _x, ...bad } = inputOf([{ name: 'Rice', qty: 1, unitPrice: 10000, gstRate: 18 }], { bos: true });
    expect(() => assembleSheet(bad)).toThrow(SheetMismatch);
  });

  it('the words: a whole rupee total says Rupees ... Only, a total with paise says Rupees ... and ... Paise Only', () => {
    const whole = build([[{ name: 'Item', hsn: '1', qty: 1, unit: 'Nos', unitPrice: 1234000, gstRate: 0 }]]);
    expect(whole.totals.words).toBe('Rupees Twelve Thousand Three Hundred Forty Only');
    const paise = build([[{ name: 'Item', hsn: '1', qty: 1, unit: 'Nos', unitPrice: 1234040, gstRate: 0 }], { roundOff: false }]);
    expect(paise.totals.grand).toBe(1234040);
    expect(paise.totals.words).toBe('Rupees Twelve Thousand Three Hundred Forty and Forty Paise Only');
  });

  it('throws SheetMismatch when a line, a tax or a total is tampered with by one paisa', () => {
    const make = () => { const { computed: _x, ...input } = inputOf(two, { extraDiscount: 10000, charges: 5055 }); return input; };
    expect(() => assembleSheet(make())).not.toThrow();
    const a = make(); a.lines[0].amount += 1;
    expect(() => assembleSheet(a)).toThrow(SheetMismatch);
    try { assembleSheet(a); } catch (e) { expect(e.detail.check).toBe('lines'); }
    const b = make(); b.lines[0].amount += 1; b.subtotal += 1; // the line and the subtotal agree, the grand total does not
    try { assembleSheet(b); expect.unreachable(); } catch (e) { expect(e).toBeInstanceOf(SheetMismatch); expect(e.detail.check).toBe('grand'); }
    const c = make(); c.lines[1].cgst += 1;
    expect(() => assembleSheet(c)).toThrow(SheetMismatch);
    const d = make(); d.grand += 1;
    expect(() => assembleSheet(d)).toThrow(SheetMismatch);
    const e = make(); e.extraDiscount += 1;
    expect(() => assembleSheet(e)).toThrow(SheetMismatch);
    const f = make(); f.charges[0].amount += 1;
    expect(() => assembleSheet(f)).toThrow(SheetMismatch);
    const g = make(); g.lines[0].amount += 0.5;
    expect(() => assembleSheet(g)).toThrow(/whole number of paise/);
    // CGST where the sheet says inter-state is a wrong book too
    const h = make(); h.interState = true;
    expect(() => assembleSheet(h)).toThrow(SheetMismatch);
  });

  it('decides the columns and the quantity unit itself, and copies parties key by key (nothing else of a record gets in)', () => {
    const plainInput = () => { const { computed: _x, ...input } = inputOf(two); return input; };
    const a = assembleSheet(plainInput());
    expect(a.columns).toEqual({ box: false, discount: false });
    const b = plainInput(); b.lines[0].box = '4'; b.lines[1].unit = 'Mtr';
    const sb = assembleSheet({ ...b, billedTo: { ...BUYER, costPrice: 55, notes: 'SECRET-PARTY-NOTE', id: 'abc' }, seller: { ...SELLER, internalCode: 'Q' } });
    expect(sb.columns.box).toBe(true);
    expect(sb.lines[0].box).toBe('4');
    expect(sb.totals.qtyUnit).toBe('');
    expect(JSON.stringify(sb)).not.toMatch(/SECRET-PARTY-NOTE|costPrice|internalCode|"id"/);
    const { computed: _y, ...withDiscount } = inputOf([{ name: 'Item', hsn: '1', qty: 2, unit: 'Nos', unitPrice: 10000, discountPct: 10, gstRate: 18 }]);
    const sd = assembleSheet(withDiscount);
    expect(sd.columns.discount).toBe(true);
    expect(sd.lines[0]).toMatchObject({ discountPct: 10, price: 10000, amount: 18000 });
  });

  it('credit note and challan: their own labels; the challan prints no reverse-charge letter, the credit note keeps it; the ITC sentence only on a taxed invoice with both GSTINs', () => {
    const cn = build([two, { kind: 'credit_note', meta: { reverseCharge: 'N', againstNote: 'Against INV/2026-27/0001 dt. 01-10-2026' } }]);
    expect(cn.title).toBe('CREDIT NOTE');
    expect(cn.meta).toMatchObject({ numberLabel: 'Credit Note No.', reverseCharge: 'N', againstNote: 'Against INV/2026-27/0001 dt. 01-10-2026' });
    expect(cn.itcNote).toBeNull();
    const ch = build([two, { kind: 'challan', meta: { reverseCharge: 'N' } }]);
    expect(ch.title).toBe('DELIVERY CHALLAN');
    expect(ch.meta).toMatchObject({ numberLabel: 'Challan No.', reverseCharge: '' });
    expect(ch.meta.againstNote).toBeUndefined();
    const unregistered = build([two, { billedTo: { ...BUYER, gstin: '' } }]);
    expect(unregistered.itcNote).toBeNull();
    expect(unregistered.billedTo.gstin).toBe('');
    const noSeller = build([two, { seller: { ...SELLER, gstin: '' } }]);
    expect(noSeller.itcNote).toBeNull();
  });

  it('the IRN row and the QR box only when something was typed or uploaded; no invented facts', () => {
    const { computed: _x, ...input } = inputOf(two);
    expect(assembleSheet(input).einvoice).toBeNull();
    expect(assembleSheet({ ...input, einvoice: { irn: '', ackNo: '', ackDate: '' } }).einvoice).toBeNull();
    const irn = 'a'.repeat(64);
    expect(assembleSheet({ ...input, einvoice: { irn, ackNo: '112233', ackDate: '15-11-2026' } }).einvoice).toEqual({ irn, ackNo: '112233', ackDate: '15-11-2026' });
    expect(assembleSheet({ ...input, einvoice: { irn, ackNo: '1', ackDate: 'x', qr: { fileId: 'f1' } } }).einvoice.qr).toEqual({ fileId: 'f1' });
    expect(assembleSheet(input).meta).toMatchObject({ eWayBillNo: '', grRrNo: '', grRrDate: '' });
  });
});

describe('the made-up sheets of the layout tests (fixtures/supplier-sheet.js)', () => {
  it('every variant is a sheet whose books add up (assembleSheet checked it), with the parts the option asks for', () => {
    for (const lines of [1, 8, 40, 120]) expect(madeUpSheet({ lines }).lines).toHaveLength(lines);
    const full = madeUpSheet({ irn: true, qr: true, box: true, discount: true, charges: 5055, extraDiscount: 10000, description: true });
    expect(full.einvoice).toMatchObject({ irn: expect.any(String), ackNo: '112233445566', qr: { dataUrl: expect.stringMatching(/^data:image\/png/) } });
    expect(full.columns).toEqual({ box: true, discount: true });
    expect(full.taxRows.map((r) => r.kind)).toContain('charge');
    expect(full.lines[0].description).toBe('SN-1001, SN-1002');
    expect(madeUpSheet({ interState: true }).hsn.mode).toBe('igst');
    expect(madeUpSheet({ bos: true }).hsn).toBeNull();
    expect(madeUpSheet({ kind: 'credit_note' }).meta.againstNote).toMatch(/^Against /);
    expect(madeUpSheet({ description: 2000 }).lines[0].description).toHaveLength(2000);
    expect(madeUpSheet({ tamil: true }).billedTo.name).toBe('அன்பு கடை');
  });
});

describe('printed identities (identity.js)', () => {
  it('28 and 37 are one state; the code printed is the GSTIN\'s own first two digits', () => {
    expect(GSTIN.apOld.slice(0, 2)).toBe('28');
    expect(GSTIN.apNew.slice(0, 2)).toBe('37');
    expect(interStateOf(GSTIN.apOld, GSTIN.apNew)).toBe(false);
    expect(interStateOf(GSTIN.company, GSTIN.vendor)).toBe(true);
    expect(interStateOf(GSTIN.company, GSTIN.local)).toBe(false);
    expect(stateInfo(GSTIN.apOld, '')).toEqual({ stateName: 'Andhra Pradesh', stateCode: '28' });
    expect(stateInfo(GSTIN.apNew, '')).toEqual({ stateName: 'Andhra Pradesh', stateCode: '37' });
    // the GSTIN wins over a typed state; a typed state alone gives the GST_STATES name and (for two codes) the current code
    expect(stateInfo(GSTIN.vendor, 'Tamil Nadu')).toEqual({ stateName: 'Karnataka', stateCode: '29' });
    expect(stateInfo('', 'kerala')).toEqual({ stateName: 'Kerala', stateCode: '32' });
    expect(stateInfo('', 'Andhra  Pradesh')).toEqual({ stateName: 'Andhra Pradesh', stateCode: '37' });
    expect(stateInfo('', 'Sample Land')).toEqual({ stateName: 'Sample Land', stateCode: '' });
    expect(stateInfo('', '')).toEqual({ stateName: '', stateCode: '' });
  });

  it('the type of GST is never guessed: a missing, malformed or unknown GSTIN gives null', () => {
    expect(interStateOf('', GSTIN.local)).toBeNull();
    expect(interStateOf(GSTIN.company, 'not a gstin')).toBeNull();
    expect(interStateOf(GSTIN.company, `${GSTIN.local.slice(0, 14)}A`)).toBeNull(); // wrong check character
    expect(interStateOf(GSTIN.company, undefined)).toBeNull();
  });

  it('addresses, phones and PAN', () => {
    expect(addressLines({ address: ' 12 Sample Road \n\n  Made Up Nagar ', state: 'Tamil Nadu', pincode: '600099' })).toEqual(['12 Sample Road', 'Made Up Nagar', 'Tamil Nadu - 600099']);
    expect(addressLines({ address: '4 Beach Road\nKochi - 682001', city: 'Kochi', pincode: '682001' })).toEqual(['4 Beach Road', 'Kochi - 682001']); // the PIN is already in the text
    expect(addressLines({ address: '7 Bazaar Street\nSample City', city: 'Sample City', pincode: '600010' })).toEqual(['7 Bazaar Street', 'Sample City - 600010']);
    expect(addressLines({ address: '7 Bazaar Street', city: 'Sample City' })).toEqual(['7 Bazaar Street', 'Sample City']);
    expect(addressLines({})).toEqual([]);
    expect(phonesOf('9000000031', '+91 90000 00031', '', undefined, '9000000032')).toEqual(['9000000031', '9000000032']);
    expect(panOf(GSTIN.company)).toBe(PAN.company);
    expect(panOf('nope')).toBe('');
  });

  it('a customer is its company name (else its name) with phone and WhatsApp; a vendor has CIN, Udyam and a second phone; no PAN on a customer', () => {
    const c = customerIdentity({ ...CUSTOMERS.local });
    expect(c.sheet).toMatchObject({ name: 'Anand Retail Stores', stateName: 'Tamil Nadu', stateCode: '33', gstin: GSTIN.local, phones: ['9000000031', '9000000032'], email: 'orders@anand-retail.example' });
    expect(c.sheet.pan).toBeUndefined();
    expect(c.ledger).toEqual({ name: 'Anand Retail Stores', addressLines: c.sheet.addressLines, email: 'orders@anand-retail.example', phones: ['9000000031', '9000000032'], gstin: GSTIN.local });
    expect(customerIdentity({ name: 'Walk In Buyer', address: '5 Corner Lane' }).sheet.gstin).toBe('');
    const ship = customerIdentity(CUSTOMER_SHIP_TO, { ship: true });
    expect(ship.sheet.addressLines).toEqual(['22 Warehouse Road', 'Sample Port']); // the customer's city and PIN belong to its billing address
    expect(customerIdentity(CUSTOMER_SHIP_TO).sheet.addressLines).toEqual(['8 Lake Road', 'Sample Lakeside - 500099']);
    expect(customerIdentity({ ...CUSTOMER_SHIP_TO, shippingAddress: '' }, { ship: true }).sheet.addressLines).toEqual(['8 Lake Road', 'Sample Lakeside - 500099']);
    const v = vendorIdentity({ ...VENDOR, ...VENDOR_IDENTITY }).sheet;
    expect(v).toMatchObject({ name: 'Acme Traders Private Limited', stateCode: '29', gstin: GSTIN.vendor, pan: PAN.vendor, cin: VENDOR_IDENTITY.cin, udyam: VENDOR_IDENTITY.udyam, phones: ['9000000021', '9000000023'] });
    expect(v.addressLines.at(-1)).toBe('Sample Town - 560099');
    expect(vendorIdentity({ name: 'Plain Vendor' }).sheet).toEqual({ name: 'Plain Vendor', addressLines: [], stateName: '', stateCode: '', gstin: '', phones: [] });
  });
});

describe('the reply helpers of the sheet routes', () => {
  const fake = () => { const h = {}; return { h, body: null, setHeader(k, v) { h[k] = v; }, send(b) { this.body = b; } }; };
  it('sendPdf sets the PDF headers: inline or attachment, a safe file name, never cached', () => {
    const a = fake();
    sendPdf(a, Buffer.from('%PDF'), 'INV/2026-27/0001');
    expect(a.h).toEqual({ 'Content-Type': 'application/pdf', 'Content-Disposition': 'inline; filename="INV-2026-27-0001.pdf"', 'Cache-Control': 'private, no-store' });
    expect(a.body.toString()).toBe('%PDF');
    const b = fake();
    sendPdf(b, Buffer.from('%PDF'), 'a "bad"; name\r\nX: y', { download: true });
    expect(b.h['Content-Disposition']).toBe('attachment; filename="a-bad-name-X-y.pdf"');
    expect(b.h['Content-Disposition']).toMatch(/^attachment; filename="[A-Za-z0-9_-]+\.pdf"$/);
    expect(pdfFileName('')).toBe('document.pdf');
    expect(pdfFileName('அன்பு')).toBe('document.pdf');
    expect(pdfFileName('x'.repeat(200)).length).toBe(84);
  });
});

describe('dates and times of the sheet are India time', () => {
  it('dmy and timeText', () => {
    expect(dmy(new Date('2026-10-21T19:00:00Z'))).toBe('22-10-2026'); // 00:30 the next day in India
    expect(dmy('2026-12-01')).toBe('01-12-2026');
    expect(dmy(undefined)).toBe('');
    expect(timeText(new Date('2026-11-15T04:55:00Z'))).toBe('10:25 AM');
    expect(timeText(new Date('2026-10-21T04:05:00Z'))).toBe('09:35 AM');
    expect(timeText(new Date('2026-11-15T12:40:00Z'))).toBe('06:10 PM');
    expect(timeText(null)).toBe('');
  });
});

describe('the sheet of the company\'s own documents (source A) and GET /billing/docs/:id/sheet', () => {
  let org, A, tech, other, ids, customers;
  const make = async (type, customerId, body = {}) => {
    const r = await A.post('/billing/docs', { type, customerId, items: [line({ name: 'Router', hsn: '85176200', qty: 3, unitPrice: 1000 }), line({ name: 'Patch cable', hsn: '85444200', qty: 2, unitPrice: 250, gstRate: 5 })], ...body });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.data;
  };
  const inTenant = (fn) => runWithTenant(String(org.user.tenantId), fn);
  const docOf = (id) => inTenant(async () => await BillingDoc.findById(id));
  const sheetOf = async (id) => { const r = await A.get(`/billing/docs/${id}/sheet`); expect(r.status, JSON.stringify(r.body)).toBe(200); return r.body.data; };

  beforeAll(async () => {
    org = await newOrg('Sheet');
    A = as(org);
    tech = as(await addMember(org, 'technician'));
    other = as(await newOrg('Elsewhere'));
    expect((await A.patch('/settings/organization', COMPANY)).status).toBe(200);
    expect((await A.post('/billing/accounts', { name: 'Made Up Bank Current', kind: 'bank', bankName: 'Made Up Bank', accountNo: COMPANY_BANK.accountNo, ifsc: COMPANY_BANK.ifsc, isDefault: true })).status).toBe(201);
    expect((await A.put('/billing/settings', { banks: [COMPANY_BANK], jurisdiction: 'Sample City', terms: { invoice: 'Goods once sold will not be taken back.\n\nInterest is charged on late payment.', challan: 'Received in good condition.' } })).status).toBe(200);
    customers = {};
    for (const k of ['local', 'outstate', 'unregistered', 'tamil']) customers[k] = (await A.post('/customers', CUSTOMERS[k])).body.data;
    ids = {};
  });

  it('an intra-state invoice: the company as the seller, the customer as billed-to and shipped-to, CGST + SGST rows, the typed dispatch boxes, the bank, terms and jurisdiction', async () => {
    const inv = await make('invoice', customers.local.id, { dispatch: DISPATCH, notes: 'PRIVATE-NOTE-7' });
    ids.intra = inv.id;
    const s = await sheetOf(inv.id);
    expect(s.seller).toMatchObject({ name: COMPANY.legalName, gstin: GSTIN.company, pan: PAN.company, stateName: 'Tamil Nadu', stateCode: '33', phones: [COMPANY.phone], email: COMPANY.email });
    expect(s.seller.addressLines).toEqual(['12 Sample Road', 'Made Up Nagar', 'Sample City']);
    expect(s.billedTo).toMatchObject({ name: 'Anand Retail Stores', gstin: GSTIN.local, stateName: 'Tamil Nadu', stateCode: '33', phones: ['9000000031'] }); // a document keeps the customer's phone (not its WhatsApp)
    expect(s.shippedTo).toEqual(s.billedTo);
    expect(s.title).toBe('TAX INVOICE');
    expect(s.meta).toMatchObject({
      numberLabel: 'Invoice No.', number: inv.number, placeOfSupply: 'Tamil Nadu (33)', reverseCharge: 'N', paymentTerms: '30 Days', orderNo: 'PO/2026/0042', orderDate: '01-12-2026',
      grRrNo: 'LR-5501', grRrDate: '', transport: 'Speedy Carriers', station: 'Sample Harbour', eWayBillNo: '',
    });
    expect(s.meta.date).toBe(dmy(new Date()));
    expect(s.meta.time).toMatch(/^\d{2}:\d{2} (AM|PM)$/); // entered on the day it is dated
    expect(s.einvoice).toBeNull();
    expect(labels(s)).toEqual(['Add : CGST @ 2.50 %=1250', 'Add : SGST @ 2.50 %=1250', 'Add : CGST @ 9.00 %=27000', 'Add : SGST @ 9.00 %=27000']);
    expect(s.totals.grand).toBe(inv.totals.grandTotal);
    expect(s.totals.grand).toBe(computeTotals(two, { interState: false }).totals.grandTotal);
    expect(s.totals.words).toBe('Rupees Four Thousand Sixty Five Only');
    expect(s.hsn.mode).toBe('cgst_sgst');
    expect(s.bankLine).toBe('Made Up Bank, Sample Branch, A/C NO. 000011112222, IFSC MADE0000001');
    expect(s.terms).toEqual(['Goods once sold will not be taken back.', 'Interest is charged on late payment.']);
    expect(s.jurisdiction).toBe('Sample City');
    expect(s.signatory).toEqual({ forName: COMPANY.legalName, label: 'Authorised Signatory' });
    expect(s.columns).toEqual({ box: false, discount: false });
    expect(s.itcNote).toMatch(/Input Tax Credit/);
  });

  it('the document\'s notes never appear, nor a line\'s cost price nor any record id', async () => {
    const s = await sheetOf(ids.intra);
    const text = JSON.stringify(s);
    expect(text).not.toContain('PRIVATE-NOTE-7');
    expect(text).not.toMatch(/costPrice|notes|createdBy|approvedBy|creditApproval|customerId|_id|"id"/);
    expect(text).not.toContain(customers.local.id);
    expect(text).not.toContain(ids.intra);
  });

  it('an inter-state invoice: one IGST row per rate and the ship-to\'s state as the place of supply', async () => {
    const inv = await make('invoice', customers.outstate.id);
    const s = await sheetOf(inv.id);
    expect(labels(s)).toEqual(['Add : IGST @ 5.00 %=2500', 'Add : IGST @ 18.00 %=54000']);
    expect(s.meta.placeOfSupply).toBe('Kerala (32)');
    expect(s.hsn.mode).toBe('igst');
    expect(s.billedTo.stateCode).toBe('32');
    expect(s.totals.grand).toBe(inv.totals.grandTotal);
  });

  it('an extra discount and an other charge on a real document: the rows in the printed order, the grand total the stored one', async () => {
    const inv = await make('invoice', customers.local.id, { extraDiscount: 100, otherCharges: { label: 'Freight', amount: 50.55 } });
    const s = await sheetOf(inv.id);
    expect(labels(s)).toEqual(['Add : Freight=5055', 'Add : CGST @ 2.50 %=1250', 'Add : SGST @ 2.50 %=1250', 'Add : CGST @ 9.00 %=27455', 'Add : SGST @ 9.00 %=27455', 'Less : Discount=10000', 'Add : Rounded Off (+)=35']);
    expect(s.totals.grand).toBe(402500);
    expect(inv.totals.grandTotal).toBe(402500);
    expect(s.subtotal).toBe(350000);
  });

  it('a bill of supply has no tax rows, no HSN summary and the title BILL OF SUPPLY', async () => {
    const r = await A.post('/billing/docs', { type: 'invoice', taxMode: 'bos', customerId: customers.unregistered.id, items: [{ name: 'Rice', qty: 10, unit: 'Kg', unitPrice: 50, gstRate: 0 }] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const s = await sheetOf(r.body.data.id);
    expect(s.title).toBe('BILL OF SUPPLY');
    expect(s.taxRows.filter((x) => x.kind === 'tax')).toEqual([]);
    expect(s.hsn).toBeNull();
    expect(s.itcNote).toBeNull();
    expect(s.meta.reverseCharge).toBe('');
    expect(s.billedTo.gstin).toBe('');
    expect(s.totals.grand).toBe(50000);
  });

  it('a challan prints no reverse-charge letter; a credit note is "Against <invoice> dt. <date>"', async () => {
    const ch = await sheetOf((await make('challan', customers.local.id, { issue: true })).id);
    expect(ch.title).toBe('DELIVERY CHALLAN');
    expect(ch.meta).toMatchObject({ numberLabel: 'Challan No.', reverseCharge: '' });
    expect(ch.terms).toEqual(['Received in good condition.']);
    const cn = await make('credit_note', customers.local.id, { againstDocId: ids.intra, issue: true });
    const s = await sheetOf(cn.id);
    const inv = await inTenant(async () => await BillingDoc.findById(ids.intra).lean());
    expect(s.title).toBe('CREDIT NOTE');
    expect(s.meta.numberLabel).toBe('Credit Note No.');
    expect(s.meta.againstNote).toBe(`Against ${inv.number} dt. ${dmy(inv.date)}`);
    expect(s.itcNote).toBeNull();
  });

  it('a document dated on another day has no time; the date prints as dd-mm-yyyy', async () => {
    const inv = await make('invoice', customers.local.id, { date: '2026-11-15' });
    const s = await sheetOf(inv.id);
    expect(s.meta.date).toBe('15-11-2026');
    expect(s.meta.time).toBe('');
  });

  it('a customer with a shipping address of its own is shipped-to at that address; a Tamil name is kept as typed', async () => {
    const made = await A.post('/customers', CUSTOMER_SHIP_TO);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const c = made.body.data;
    const s = await sheetOf((await make('invoice', c.id)).id);
    expect(s.billedTo.addressLines).toEqual(['8 Lake Road', 'Sample Lakeside - 500099']); // the snapshot carries the customer's city and PIN (tests/supplier-template.test.js)
    expect(s.shippedTo.addressLines).toEqual(['22 Warehouse Road', 'Sample Port']);
    expect(s.shippedTo).toMatchObject({ name: 'Lakeside Depot Co', stateName: 'Andhra Pradesh', stateCode: '37', gstin: GSTIN.apNew });
    expect(s.meta.placeOfSupply).toBe(s.meta.placeOfSupply.startsWith('Andhra') ? 'Andhra Pradesh (37)' : 'unreachable');
    expect((await sheetOf((await make('invoice', customers.tamil.id)).id)).billedTo.name).toBe('அன்பு கடை');
  });

  it('no bank line when the document says no bank; a quotation and a pro forma are refused in plain words; a purchase is a 404', async () => {
    const none = await sheetOf((await make('invoice', customers.local.id, { bankAccountId: null })).id);
    expect(none.bankLine).toBe('');
    for (const type of ['quotation', 'proforma']) {
      const d = await make(type, customers.local.id);
      const r = await A.get(`/billing/docs/${d.id}/sheet`);
      expect(r.status).toBe(409);
      expect(r.body.error.message).toBe('This format is for invoices, challans and credit notes');
    }
    const vendor = (await A.post('/billing/vendors', { name: 'TN Wholesale', state: 'Tamil Nadu' })).body.data;
    const purchase = (await A.post('/billing/purchases', { vendorId: vendor.id, items: [{ name: 'Packing material', qty: 1, unitPrice: 100, gstRate: 18 }] })).body.data;
    const p = await A.get(`/billing/docs/${purchase.id}/sheet`);
    expect(p.status).toBe(404);
    expect(p.body.error.message).toBe('Document not found');
  });

  it('is for people who may view billing, and only for the company\'s own documents', async () => {
    expect((await tech.get(`/billing/docs/${ids.intra}/sheet`)).status).toBe(403);
    expect((await other.get(`/billing/docs/${ids.intra}/sheet`)).status).toBe(404);
    expect((await api.get(`${V1}/billing/docs/${ids.intra}/sheet`)).status).toBe(401);
    expect((await A.get('/billing/docs/not-an-id/sheet')).status).toBe(422); // the id is checked before anything is read
  });

  it('the route gives the same sheet as the builder (what the PDF will draw): the amounts come from the stored document, nothing is recomputed', async () => {
    const doc = await docOf(ids.intra);
    const ctx = { tenantId: doc.tenantId };
    const raw = await inTenant(() => sheetFromBillingDoc(ctx, doc));
    expect(await inTenant(() => forBrowser(raw, ctx))).toEqual(await sheetOf(ids.intra));
    expect(raw.totals.grand).toBe(doc.totals.grandTotal);
    // a stored total that was tampered with is not printed: the books do not add up, the route answers 500
    await inTenant(async () => await BillingDoc.updateOne({ _id: doc._id }, { $set: { 'totals.grandTotal': doc.totals.grandTotal + 1 } }));
    const r = await A.get(`/billing/docs/${ids.intra}/sheet`);
    expect(r.status).toBe(500);
    expect(r.body.error.message).toMatch(/do not add up/);
    await inTenant(async () => await BillingDoc.updateOne({ _id: doc._id }, { $set: { 'totals.grandTotal': doc.totals.grandTotal } }));
    expect((await A.get(`/billing/docs/${ids.intra}/sheet`)).status).toBe(200);
  });

  it('the partner\'s copy: in a partner\'s request the company\'s settings, bank and identity are read as the company, and the sheet is the same', async () => {
    const doc = await docOf(ids.intra);
    const ctx = { tenantId: String(org.user.tenantId) };
    const partner = { id: 'p1', kind: 'dealer', customerId: String(doc.customerId), userId: 'u1' };
    const run = (fn) => tenantStore.run({ tenantId: ctx.tenantId, partner }, fn);
    await expect(run(async () => await getBillingSettings(ctx))).rejects.toThrow(/partner portal/); // the partner itself may read none of it
    const staff = await inTenant(() => sheetFromBillingDoc(ctx, doc));
    expect(await run(() => sheetFromBillingDoc(ctx, doc, { partnerCopy: true }))).toEqual(staff);
    expect(await run(() => sheetFromBillingDoc(ctx, doc))).toEqual(staff);
    expect(JSON.stringify(await run(() => forPortal(staff, ctx)))).not.toMatch(/"url"|fileId/);
  });

  it('the pictures: the signature and the seal are on the sheet only when the document asks for them; a staff browser gets signed links, a partner\'s browser data URLs, the PDF bytes; a fileId never leaves', async () => {
    const up = await api.post(`${V1}/files`).set(org.auth).field('purpose', 'billing.signature').attach('file', PNG, { filename: 'sign.png', contentType: 'image/png' });
    expect(up.status).toBe(201);
    expect((await A.put('/billing/settings', { signatureId: up.body.data.id })).status).toBe(200);
    const on = await make('invoice', customers.local.id, { showSeal: true });
    const off = await make('invoice', customers.local.id, { showSeal: false });
    const ctx = { tenantId: String(org.user.tenantId) };
    const raw = await inTenant(async () => sheetFromBillingDoc(ctx, await BillingDoc.findById(on.id)));
    expect(raw.signatory.sign).toEqual({ fileId: up.body.data.id });
    expect((await inTenant(async () => sheetFromBillingDoc(ctx, await BillingDoc.findById(off.id)))).signatory.sign).toBeUndefined();

    const staff = await sheetOf(on.id);
    expect(staff.signatory.sign.url).toContain('/files/');
    expect(staff.signatory.sign.fileId).toBeUndefined();
    const portal = await inTenant(() => forPortal(raw, ctx));
    expect(portal.signatory.sign).toEqual({ dataUrl: `data:image/png;base64,${PNG.toString('base64')}` });
    expect(JSON.stringify(portal)).not.toContain(up.body.data.id); // no fileId and no signed URL in a partner's sheet
    expect(raw.signatory.sign).toEqual({ fileId: up.body.data.id }); // the sheet that was given is not changed
    const pdf = await inTenant(() => forPdf(raw, ctx));
    expect(pdf.sign.subarray(0, 4).equals(PNG.subarray(0, 4))).toBe(true);
    expect(pdf.logo).toBeNull();
    expect(pdf.seal).toBeNull();
    expect(pdf.qr).toBeNull();
    // a picture that cannot be read is left out, not left as an id
    const gone = structuredClone(raw);
    gone.signatory.sign = { fileId: '64b000000000000000000000' };
    expect((await inTenant(() => forBrowser(gone, ctx))).signatory.sign).toBeUndefined();
    expect((await inTenant(() => forPortal(gone, ctx))).signatory.sign).toBeUndefined();
    expect((await inTenant(() => forPdf(gone, ctx))).sign).toBeNull();
    // a generated picture (a data URL) is kept for the browser and the PDF, and only when it really is a PNG or a JPEG
    const qr = { ...raw, einvoice: { irn: '', ackNo: '', ackDate: '', qr: { dataUrl: `data:image/png;base64,${PNG.toString('base64')}` } } };
    expect((await inTenant(() => forBrowser(qr, ctx))).einvoice.qr.dataUrl).toMatch(/^data:image\/png/);
    expect((await inTenant(() => forPdf(qr, ctx))).qr.length).toBe(PNG.length);
    const fake = { ...raw, einvoice: { irn: '', ackNo: '', ackDate: '', qr: { dataUrl: 'data:image/png;base64,AAAA' } } };
    expect((await inTenant(() => forBrowser(fake, ctx))).einvoice.qr).toBeUndefined();
  });

  it('a company that saved PIN, PAN, CIN and Udyam prints them in the seller block (needs the identity fields of U1)', async () => {
    const saved = await A.patch('/settings/organization', { ...COMPANY, ...COMPANY_EXTRA });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const s = await sheetOf(ids.intra);
    expect(s.seller).toMatchObject({ pan: PAN.company, cin: COMPANY_EXTRA.cin, udyam: COMPANY_EXTRA.udyam, phones: [COMPANY.phone, COMPANY_EXTRA.altPhone] });
    expect(s.seller.addressLines.at(-1)).toBe('Tamil Nadu - 600099');
    const id = await inTenant(() => tenantIdentity({ tenantId: String(org.user.tenantId) }));
    expect(id.ledger).toEqual({ name: COMPANY.legalName, addressLines: s.seller.addressLines, email: COMPANY.email, phones: [COMPANY.phone, COMPANY_EXTRA.altPhone], gstin: GSTIN.company });
  });
});
