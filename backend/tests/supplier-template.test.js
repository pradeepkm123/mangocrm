import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { BillingDoc, Tenant } from '../src/models/index.js';
import { Vendor } from '../src/modules/billing-plus/model.js';
import { runWithTenant } from '../src/utils/tenantContext.js';
import { setSetting } from '../src/services/settings.service.js';
import { SETTINGS_KEY, TEMPLATES } from '../src/modules/billing-plus/settings.js';
import { sheetFromBillingDoc } from '../src/modules/billing-plus/invoice-sheet-doc.js';
import { forPdf } from '../src/modules/billing-plus/invoice-sheet-images.js';
import { supplierPdf } from '../src/modules/billing-plus/pdf-supplier.js';
import { readPdf } from './pdf-read.js';
import { COMPANY, COMPANY_BANK, COMPANY_EXTRA, CUSTOMERS, CUSTOMER_SHIP_TO, DISPATCH, GSTIN, PAN, VENDOR, VENDOR_IDENTITY, gstin, line } from './fixtures/supplier-made-up.js';

// The "supplier" print template of the company's own documents and the staff vendor form that feeds the vendor's paper; plus five follow-ups
// of the supplier-format work: the PAN on the price sheet and the Tally tax invoice, the customer's city and PIN on a document, and the
// "SUB TOTAL" of a bill-of-supply quotation. (The company sale to a partner carries the transfer's shipment: tests/partner-invoice.test.js.)
// Made-up company, vendors and customers only.

useTestApp();

const V1 = '/api/v1';
const as = (who) => ({
  get: (p) => api.get(V1 + p).set(who.auth),
  post: (p, b = {}) => api.post(V1 + p).set(who.auth).send(b),
  patch: (p, b) => api.patch(V1 + p).set(who.auth).send(b),
  put: (p, b) => api.put(V1 + p).set(who.auth).send(b),
  pdf: (p) => api.get(V1 + p).set(who.auth).buffer(true).parse(bin),
});
const bin = (res, cb) => { const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks))); };
const texts = (buf) => readPdf(buf).pages.flatMap((p) => p.texts.map((t) => t.s));
const ok = (r, status = 200) => { expect(r.status, JSON.stringify(r.body)).toBe(status); return r.body.data; };

/** A new company: the made-up identity, a bank, terms and the jurisdiction; customers for each case. */
async function company(name, { settings = {}, profile = COMPANY } = {}) {
  const org = await newOrg(name);
  const A = as(org);
  ok(await A.patch('/settings/organization', profile));
  ok(await A.put('/billing/settings', { banks: [COMPANY_BANK], jurisdiction: 'Sample City', terms: { invoice: 'Goods once sold will not be taken back.', challan: 'Received in good condition.' }, ...settings }));
  const customers = {};
  for (const [k, body] of Object.entries({ local: CUSTOMERS.local, outstate: CUSTOMERS.outstate, depot: CUSTOMER_SHIP_TO, walkIn: CUSTOMERS.unregistered })) customers[k] = ok(await A.post('/customers', body), 201);
  const inTenant = (fn) => runWithTenant(String(org.user.tenantId), fn);
  const make = async (type, customerId, body = {}) => ok(await A.post('/billing/docs', { type, customerId, items: [line({ name: 'Router', hsn: '85176200', qty: 3, unitPrice: 1000 }), line({ name: 'Patch cable', hsn: '85444200', qty: 2, unitPrice: 250, gstRate: 5 })], ...body }), 201);
  return { org, A, customers, inTenant, make };
}

describe('the supplier print template: the setting, the lists of templates', () => {
  let c;
  beforeAll(async () => { c = await company('SupplierSetting'); });

  it('"supplier" is one of the templates a company can pick, and the setting is kept', async () => {
    expect(TEMPLATES).toEqual(['classic', 'modern', 'thermal', 'gst', 'supplier']);
    const saved = ok(await c.A.put('/billing/settings', { template: 'supplier' }));
    expect(saved.template).toBe('supplier');
    expect(ok(await c.A.get('/billing/settings')).template).toBe('supplier');
    const inv = await c.make('invoice', c.customers.local.id);
    expect(ok(await c.A.get(`/billing/docs/${inv.id}/print-data`)).template).toBe('supplier');
  });

  it('a name outside the list is refused, the one saved before stays', async () => {
    const r = await c.A.put('/billing/settings', { template: 'fancy' });
    expect(r.status).toBe(422);
    expect(ok(await c.A.get('/billing/settings')).template).toBe('supplier');
  });

  it('the PDF route takes ?template=supplier and refuses a name outside the list', async () => {
    const inv = await c.make('invoice', c.customers.local.id);
    const good = await c.A.pdf(`/billing/docs/${inv.id}/pdf?template=supplier`);
    expect(good.status).toBe(200);
    expect(good.body.subarray(0, 5).toString()).toBe('%PDF-');
    expect((await c.A.get(`/billing/docs/${inv.id}/pdf?template=nope`)).status).toBe(422);
  });
});

describe('an invoice, a challan and a credit note under the supplier template print the paper the screen shows', () => {
  let c, invoice, sheet;
  beforeAll(async () => {
    c = await company('SupplierPaper', { settings: { template: 'supplier' } });
    ok(await c.A.patch('/settings/organization', COMPANY_EXTRA));
    invoice = await c.make('invoice', c.customers.local.id, { dispatch: DISPATCH });
    sheet = ok(await c.A.get(`/billing/docs/${invoice.id}/sheet`));
  });

  it('the invoice PDF holds the sheet\'s words, and its text is the text supplierPdf draws from the same sheet', async () => {
    const r = await c.A.pdf(`/billing/docs/${invoice.id}/pdf`);
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toMatch(/application\/pdf/);
    const t = texts(r.body);
    for (const word of [sheet.title, invoice.number, COMPANY.legalName, GSTIN.company, GSTIN.local, sheet.totals.words, 'Authorised Signatory', COMPANY_EXTRA.pan, COMPANY_EXTRA.cin]) {
      expect(t.join('\n'), word).toContain(word);
    }
    expect(t.join('\n')).toContain('Original Copy');
    const doc = await c.inTenant(async () => await BillingDoc.findById(invoice.id));
    const raw = await c.inTenant(() => sheetFromBillingDoc({ tenantId: doc.tenantId }, doc));
    const drawn = await c.inTenant(async () => await supplierPdf(raw, await forPdf(raw, { tenantId: doc.tenantId })));
    expect(t).toEqual(texts(drawn));
  });

  it('the same invoice with ?template=gst is the Tally layout, not the supplier paper; the supplier paper has its own words', async () => {
    const supplier = texts((await c.A.pdf(`/billing/docs/${invoice.id}/pdf`)).body);
    const gst = texts((await c.A.pdf(`/billing/docs/${invoice.id}/pdf?template=gst`)).body);
    expect(gst).not.toEqual(supplier);
    expect(supplier).toContain('Original Copy');
    expect(supplier).toContain('TAX INVOICE');
    expect(gst).not.toContain('Original Copy');
    expect(gst).toContain('Tax Invoice');
  });

  it('a challan and a credit note too', async () => {
    const challan = await c.make('challan', c.customers.local.id, { issue: true });
    const note = await c.make('credit_note', c.customers.local.id, { againstDocId: invoice.id, issue: true });
    const a = await c.A.pdf(`/billing/docs/${challan.id}/pdf`);
    const b = await c.A.pdf(`/billing/docs/${note.id}/pdf`);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(texts(a.body).join('\n')).toContain('DELIVERY CHALLAN');
    expect(texts(b.body).join('\n')).toContain('CREDIT NOTE');
    expect(texts(a.body)).not.toEqual(texts((await c.A.pdf(`/billing/docs/${challan.id}/pdf?template=gst`)).body));
  });

  it('a bill of supply prints as the supplier paper too', async () => {
    const bos = ok(await c.A.post('/billing/docs', { type: 'invoice', taxMode: 'bos', customerId: c.customers.walkIn.id, items: [{ name: 'Rice', qty: 10, unit: 'Kg', unitPrice: 50, gstRate: 0 }] }), 201);
    const t = texts((await c.A.pdf(`/billing/docs/${bos.id}/pdf`)).body).join('\n');
    expect(t).toContain('BILL OF SUPPLY');
    expect(t).toContain('Authorised Signatory');
  });

  it('a quotation and a pro forma under the supplier template print the same GST price sheet as under the gst template', async () => {
    const quote = await c.make('quotation', c.customers.local.id, { validUntil: '2027-02-01' });
    const proforma = await c.make('proforma', c.customers.outstate.id);
    for (const [doc, title] of [[quote, 'QUOTATION'], [proforma, 'PROFORMA INVOICE']]) {
      const under = texts((await c.A.pdf(`/billing/docs/${doc.id}/pdf`)).body);
      const gst = texts((await c.A.pdf(`/billing/docs/${doc.id}/pdf?template=gst`)).body);
      expect(under).toContain(title);
      expect(under).toEqual(gst);
    }
  });

  it('a purchase bill under the supplier template prints as Classic, as it does under the gst template', async () => {
    const vendor = ok(await c.A.post('/billing/vendors', VENDOR), 201);
    const bill = ok(await c.A.post('/billing/purchases', { vendorId: vendor.id, billNo: 'AT-1', items: [{ name: 'Router', qty: 2, unitPrice: 900, gstRate: 18 }] }), 201);
    const under = texts((await c.A.pdf(`/billing/purchases/${bill.id}/pdf`)).body);
    expect(under.join('\n')).toContain('PURCHASE BILL');
    expect(under).toEqual(texts((await c.A.pdf(`/billing/purchases/${bill.id}/pdf?template=classic`)).body));
    expect(under).toEqual(texts((await c.A.pdf(`/billing/purchases/${bill.id}/pdf?template=gst`)).body));
  });

  it('a saved template outside the list falls back to Classic, as it does today', async () => {
    const d = await company('SupplierFallback');
    const inv = await d.make('invoice', d.customers.local.id);
    await d.inTenant(async () => await setSetting({ tenantId: d.org.user.tenantId }, SETTINGS_KEY, { template: 'fancy' }));
    const fallback = texts((await d.A.pdf(`/billing/docs/${inv.id}/pdf`)).body);
    expect(fallback).toEqual(texts((await d.A.pdf(`/billing/docs/${inv.id}/pdf?template=classic`)).body));
    expect(fallback).not.toContain('Original Copy');
  });

  it('books that do not add up are not printed: plain words, nothing drawn', async () => {
    const d = await company('SupplierBooks', { settings: { template: 'supplier' } });
    const inv = await d.make('invoice', d.customers.local.id);
    const doc = await d.inTenant(async () => await BillingDoc.findById(inv.id).lean());
    await d.inTenant(async () => await BillingDoc.updateOne({ _id: doc._id }, { $set: { 'totals.grandTotal': doc.totals.grandTotal + 1 } }));
    const r = await d.A.get(`/billing/docs/${inv.id}/pdf`);
    expect(r.status).toBe(500);
    expect(r.body.error.message).toMatch(/do not add up/);
    // the same document under another template is still printed
    expect((await d.A.pdf(`/billing/docs/${inv.id}/pdf?template=classic`)).status).toBe(200);
  });

  it('another company\'s document is not found, and a role without billing access is refused', async () => {
    const other = as(await newOrg('SupplierElsewhere'));
    expect((await other.get(`/billing/docs/${invoice.id}/pdf`)).status).toBe(404);
    const tech = as(await addMember(c.org, 'technician'));
    expect([403, 404]).toContain((await tech.get(`/billing/docs/${invoice.id}/pdf`)).status);
  });
});

describe('the vendor form saves the details the vendor\'s paper prints (staff side)', () => {
  let c, tech;
  beforeAll(async () => {
    c = await company('SupplierVendors');
    tech = as(await addMember(c.org, 'technician'));
  });
  const vendorRow = (id) => c.inTenant(async () => await Vendor.findById(id).lean());

  it('a new vendor keeps its PIN, second phone, CIN, Udyam number, invoice terms, jurisdiction and bank line, and the form reads them back', async () => {
    const v = ok(await c.A.post('/billing/vendors', { ...VENDOR, ...VENDOR_IDENTITY }), 201);
    expect(v).toMatchObject(VENDOR_IDENTITY);
    expect(ok(await c.A.get(`/billing/vendors/${v.id}`))).toMatchObject(VENDOR_IDENTITY);
    expect(await vendorRow(v.id)).toMatchObject(VENDOR_IDENTITY);
  });

  it('an edit changes one detail and leaves the others; an empty box clears it', async () => {
    const v = ok(await c.A.post('/billing/vendors', { ...VENDOR, name: 'Edit Me Traders', gstin: gstin('29AABCV2010B1Z'), pan: 'AABCV2010B', ...VENDOR_IDENTITY }), 201);
    ok(await c.A.patch(`/billing/vendors/${v.id}`, { pincode: '560100', cin: 'u98765ka2012ptc654322' }));
    expect(await vendorRow(v.id)).toMatchObject({ ...VENDOR_IDENTITY, pincode: '560100', cin: 'U98765KA2012PTC654322' });
    ok(await c.A.patch(`/billing/vendors/${v.id}`, { invoiceTerms: '', jurisdiction: '   ', udyam: '' }));
    const row = await vendorRow(v.id);
    expect(row.invoiceTerms || '').toBe('');
    expect(row.jurisdiction || '').toBe('');
    expect(row.udyam || '').toBe('');
    expect(row).toMatchObject({ pincode: '560100', phone2: VENDOR_IDENTITY.phone2, invoiceBankLine: VENDOR_IDENTITY.invoiceBankLine });
  });

  it('a wrong PIN, second phone, CIN or Udyam number is refused in plain words and nothing is saved', async () => {
    const bad = { pincode: '5601', cin: 'U1234', udyam: 'MSME-1', phone2: '12' };
    for (const [field, value] of Object.entries(bad)) {
      const r = await c.A.post('/billing/vendors', { ...VENDOR, name: `Bad ${field}`, gstin: '', [field]: value });
      expect(r.status, field).toBe(422);
      expect(r.body.error.details.fieldErrors[field]?.[0], field).toMatch(/\w+ \w+/);
      expect(r.body.error.details.fieldErrors[field]?.[0], field).not.toMatch(/^Invalid/);
    }
    const v = ok(await c.A.post('/billing/vendors', { ...VENDOR, name: 'Good Basics', gstin: '', pincode: '560001' }), 201);
    expect((await c.A.patch(`/billing/vendors/${v.id}`, { pincode: 'ABC' })).status).toBe(422);
    expect((await vendorRow(v.id)).pincode).toBe('560001');
  });

  it('a role without vendor editing cannot save them', async () => {
    const v = ok(await c.A.post('/billing/vendors', { ...VENDOR, name: 'Guarded Traders', gstin: '' }), 201);
    expect((await tech.patch(`/billing/vendors/${v.id}`, { pincode: '560002' })).status).toBe(403);
    expect((await tech.post('/billing/vendors', { ...VENDOR, name: 'Nope', pincode: '560002' })).status).toBe(403);
    expect((await vendorRow(v.id)).pincode || '').toBe('');
  });

  it('another company\'s vendor cannot be edited', async () => {
    const v = ok(await c.A.post('/billing/vendors', { ...VENDOR, name: 'Tenant Bound Traders', gstin: '' }), 201);
    const other = as(await newOrg('SupplierVendorsElsewhere'));
    expect([403, 404]).toContain((await other.patch(`/billing/vendors/${v.id}`, { pincode: '560003' })).status);
    expect((await vendorRow(v.id)).pincode || '').toBe('');
  });

  it('a GSTIN saved with no state gives the state its first two digits name; a state that is typed or already saved is never changed', async () => {
    // created: the state left empty → Karnataka (29) from the GSTIN
    const g = ok(await c.A.post('/billing/vendors', { ...VENDOR, name: 'State From Gstin', state: '', gstin: gstin('29AABCV2015G1Z'), pan: 'AABCV2015G' }), 201);
    expect(g.state).toBe('Karnataka');
    // created: a typed state stays as typed
    const typed = ok(await c.A.post('/billing/vendors', { ...VENDOR, name: 'State Typed', state: 'Kerala', gstin: gstin('29AABCV2012D1Z'), pan: 'AABCV2012D' }), 201);
    expect(typed.state).toBe('Kerala');
    // edited: a vendor with no state and no GSTIN gets a GSTIN → the state follows it
    const none = ok(await c.A.post('/billing/vendors', { ...VENDOR, name: 'State Later', state: '', gstin: '', pan: '' }), 201);
    expect(none.state || '').toBe('');
    const later = ok(await c.A.patch(`/billing/vendors/${none.id}`, { gstin: GSTIN.vendorSameState, pan: PAN.vendorSameState }));
    expect(later.state).toBe('Tamil Nadu');
    // edited: a saved state is kept when the GSTIN changes, and another field never touches it
    const kept = ok(await c.A.patch(`/billing/vendors/${none.id}`, { gstin: gstin('29AABCV2014F1Z'), pan: 'AABCV2014F' }));
    expect(kept.state).toBe('Tamil Nadu');
    expect(ok(await c.A.patch(`/billing/vendors/${none.id}`, { city: 'Sample Town' })).state).toBe('Tamil Nadu');
    // a GSTIN the code of which names no state leaves the state empty
    const odd = ok(await c.A.post('/billing/vendors', { ...VENDOR, name: 'State Unknown', state: '', gstin: '00AAAAA0000A1Z5', pan: '' }), 201);
    expect(odd.state || '').toBe('');
  });
});

describe('F1: the company\'s PAN on the price sheet and the Tally tax invoice', () => {
  const NO_GSTIN = { ...COMPANY, gstin: '', ...{ pan: PAN.company } };
  let c, q, inv;
  beforeAll(async () => {
    c = await company('PanNoGstin', { settings: { template: 'gst' }, profile: NO_GSTIN });
    q = await c.make('quotation', c.customers.walkIn.id);
    inv = await c.make('invoice', c.customers.walkIn.id);
  });
  const allText = async (id) => texts((await c.A.pdf(`/billing/docs/${id}/pdf`)).body).join('\n');

  it('a company with a typed PAN and no GSTIN prints the PAN on the price sheet and on the Tally invoice', async () => {
    expect(ok(await c.A.get('/settings/organization')).settings).toMatchObject({ pan: PAN.company });
    expect(await allText(q.id)).toContain(`Company's PAN No: ${PAN.company}`);
    const tally = await allText(inv.id);
    expect(tally).toContain("Company's PAN");
    expect(tally).toContain(PAN.company);
  });

  it('the typed PAN comes first, and with none typed the PAN inside the GSTIN is printed', async () => {
    const d = await company('PanBoth', { settings: { template: 'gst' } });
    const quote = await d.make('quotation', d.customers.local.id);
    const invoice = await d.make('invoice', d.customers.local.id);
    // GSTIN only: the PAN part of it (characters 3 to 12)
    expect(texts((await d.A.pdf(`/billing/docs/${quote.id}/pdf`)).body).join('\n')).toContain(`Company's PAN No: ${PAN.company}`);
    expect(texts((await d.A.pdf(`/billing/docs/${invoice.id}/pdf`)).body)).toContain(PAN.company);
    // a typed PAN that differs from the GSTIN's (saved past the form's own check): the typed one wins
    await Tenant.updateOne({ _id: d.org.user.tenantId }, { $set: { 'settings.pan': 'AAACX9999Z' } });
    expect(texts((await d.A.pdf(`/billing/docs/${quote.id}/pdf`)).body).join('\n')).toContain("Company's PAN No: AAACX9999Z");
    const tally = texts((await d.A.pdf(`/billing/docs/${invoice.id}/pdf`)).body);
    expect(tally).toContain('AAACX9999Z');
    expect(tally).not.toContain(PAN.company); // the GSTIN's own PAN part is not printed on its own line any more
  });

  it('a company with neither a PAN nor a GSTIN prints no PAN line', async () => {
    const d = await company('PanNone', { settings: { template: 'gst' }, profile: { ...COMPANY, gstin: '' } });
    const quote = await d.make('quotation', d.customers.walkIn.id);
    expect(texts((await d.A.pdf(`/billing/docs/${quote.id}/pdf`)).body).join('\n')).not.toContain("Company's PAN");
  });
});

describe('F2: the customer\'s city and PIN on a document', () => {
  let c, inv, quote;
  const LINE = 'Sample Lakeside - 500099';
  beforeAll(async () => {
    c = await company('CityPin', { settings: { template: 'gst' } });
    inv = await c.make('invoice', c.customers.depot.id);
    quote = await c.make('quotation', c.customers.depot.id);
  });
  const snap = async (id) => (await c.inTenant(async () => await BillingDoc.findById(id).lean())).customerSnapshot;

  it('a new document carries the customer\'s city and PIN in its snapshot', async () => {
    expect(await snap(inv.id)).toMatchObject({ city: 'Sample Lakeside', pincode: '500099' });
  });

  it('an edited document takes them again', async () => {
    const e = await c.make('invoice', c.customers.depot.id);
    await c.inTenant(async () => await BillingDoc.updateOne({ _id: e.id }, { $unset: { 'customerSnapshot.city': 1, 'customerSnapshot.pincode': 1 } }));
    expect(await snap(e.id)).not.toHaveProperty('pincode');
    ok(await c.A.patch(`/billing/docs/${e.id}`, { notes: 'edited' }));
    expect(await snap(e.id)).toMatchObject({ city: 'Sample Lakeside', pincode: '500099' });
  });

  it('the Tally tax invoice, the price sheet and the supplier paper print the city and PIN line under the address', async () => {
    const tally = texts((await c.A.pdf(`/billing/docs/${inv.id}/pdf`)).body).join('\n');
    expect(tally).toContain(LINE);
    expect(texts((await c.A.pdf(`/billing/docs/${quote.id}/pdf`)).body).join('\n')).toContain(LINE);
    const supplier = texts((await c.A.pdf(`/billing/docs/${inv.id}/pdf?template=supplier`)).body).join('\n');
    expect(supplier).toContain(LINE);
  });

  it('a document made before the snapshot had them prints its address as typed, with no error and no invented PIN', async () => {
    const old = await c.make('invoice', c.customers.depot.id);
    await c.inTenant(async () => await BillingDoc.updateOne({ _id: old.id }, { $unset: { 'customerSnapshot.city': 1, 'customerSnapshot.pincode': 1 } }));
    for (const template of ['gst', 'supplier']) {
      const r = await c.A.pdf(`/billing/docs/${old.id}/pdf?template=${template}`);
      expect(r.status, template).toBe(200);
      const t = texts(r.body).join('\n');
      expect(t, template).toContain('Sample Lakeside');
      expect(t, template).not.toContain('500099');
    }
  });
});

describe('F4: a bill-of-supply quotation\'s first total row', () => {
  let c;
  beforeAll(async () => { c = await company('BosWord', { settings: { template: 'gst' } }); });

  it('says SUB TOTAL, not TAXABLE, when no tax is charged; a quotation with tax still says TAXABLE', async () => {
    const bos = ok(await c.A.post('/billing/docs', { type: 'quotation', taxMode: 'bos', customerId: c.customers.walkIn.id, items: [{ name: 'Rice', qty: 10, unit: 'Kg', unitPrice: 50, gstRate: 0 }] }), 201);
    const t = texts((await c.A.pdf(`/billing/docs/${bos.id}/pdf`)).body);
    expect(t).toContain('SUB TOTAL');
    expect(t).not.toContain('TAXABLE');
    const taxed = await c.make('quotation', c.customers.local.id);
    const u = texts((await c.A.pdf(`/billing/docs/${taxed.id}/pdf`)).body);
    expect(u).toContain('TAXABLE');
    expect(u).not.toContain('SUB TOTAL');
  });
});
