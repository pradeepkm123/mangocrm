import zlib from 'node:zlib';
import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { pdfPages, pdfText, pdfPlaced, overprints } from './pdf-pages.js';
import { AuditLog, Setting, Tenant } from '../src/models/index.js';
import { useTaxInvoiceFormat } from '../src/services/invoice-format.migration.js';
import { gstinCheckChar } from '../src/modules/serviceops/gstin.js';
import { pictureInfo, assertPictureFile } from '../src/modules/billing-plus/pictures.js';
import { inrWords } from '../src/modules/billing-plus/words.js';

// The tax invoice (the GST print format) as the company's default: the "Dispatch and reference details" of a document, the one-time move
// of existing companies to the format, the PDF page by page, and the company's own logo / signature / seal uploads.
// Made-up company, customers and pictures only: nothing here is real data.

useTestApp();

const V1 = '/api/v1';
const as = (who) => ({
  get: (p) => api.get(V1 + p).set(who.auth),
  post: (p, b = {}) => api.post(V1 + p).set(who.auth).send(b),
  patch: (p, b) => api.patch(V1 + p).set(who.auth).send(b),
  put: (p, b) => api.put(V1 + p).set(who.auth).send(b),
});
const binary = (req) => req.buffer(true).parse((res, cb) => { const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => cb(null, Buffer.concat(c))); });
const gstin = (first14) => first14 + gstinCheckChar(first14); // a GSTIN that passes the check digit
const G_TN = gstin('33ABCDE1234F1Z');
const G_KL = gstin('32FGHIJ5678K1Z');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
// A 1 x 1 JPEG (with a colour profile), made for this test.
const JPG = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/4gHYSUNDX1BST0ZJTEUAAQEAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADb/2wBDABALDA4MChAODQ4SERATGCgaGBYWGDEjJR0oOjM9PDkzODdASFxOQERXRTc4UG1RV19iZ2hnPk1xeXBkeFxlZ2P/2wBDARESEhgVGC8aGi9jQjhCY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2P/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AKAAD//Z', 'base64');

/** A PNG header that says how big the picture is, with no picture behind it (enough to be refused for its size). */
function pngHeader(width, height, extra = 0) {
  const b = Buffer.alloc(33 + extra);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  b[24] = 8; b[25] = 2;
  return b;
}

/** A PNG with no clear background (colour type 2) whose picture data is `data`: the PDF library passes such data on without reading it. */
function rgbPng(width, height, data) {
  const chunk = (type, body) => {
    const head = Buffer.alloc(4); head.writeUInt32BE(body.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(type), body])));
    return Buffer.concat([head, Buffer.from(type), body, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', data), chunk('IEND', Buffer.alloc(0))]);
}

const upload = (who, purpose, buffer, filename, contentType) => api.post(`${V1}/files`).set(who.auth).field('purpose', purpose).attach('file', buffer, { filename, contentType });

const DISPATCH = {
  deliveryNote: 'DN-2291', deliveryNoteDate: '2026-12-10', paymentTerms: '50% advance, balance on delivery', referenceDate: '2026-12-05', otherReferences: 'Site visit 14',
  buyerOrderNo: 'PO/HL/0042', buyerOrderDate: '2026-12-01', dispatchDocNo: 'LR-55012', dispatchedThrough: 'Speedy Carriers', destination: 'Kochi', termsOfDelivery: 'Delivery within 7 days at the buyer\'s site.',
};

async function setupCompany(name) {
  const org = await newOrg(name);
  const A = as(org);
  await A.patch('/settings/organization', { legalName: `${name} Traders Pvt Ltd`, state: 'Tamil Nadu', gstin: G_TN, address: '12 Mill Road\nCoimbatore - 641001', email: 'accounts@northwind.example' });
  const buyer = (await A.post('/customers', { name: 'Harbour Lights Stores', state: 'Kerala', gstin: G_KL, address: '4 Beach Road\nKochi - 682001', phone: '9000012345' })).body.data;
  return { org, A, buyer };
}
const line = (over = {}) => ({ name: 'Dome camera', hsn: '85258900', qty: 12, unit: 'Nos', unitPrice: 1250, gstRate: 18, ...over });
const serials = (n, prefix = 'SN') => Array.from({ length: n }, (_, i) => `${prefix}-${String(i + 1).padStart(4, '0')}`);
const pdfOf = async (org, id, query = '') => {
  const r = await binary(api.get(`${V1}/billing/docs/${id}/pdf${query}`).set(org.auth));
  expect(r.status).toBe(200);
  return r.body;
};
const countOf = (lines, text) => lines.filter((l) => l === text).length;
const SIGNATORY = 'Priya Raman · Authorised Signatory'; // the signer's name, as typed in Billing settings, then the fixed words

describe('Dispatch and reference details of a document', () => {
  let org, A, buyer, exec, tech, other;
  beforeAll(async () => {
    ({ org, A, buyer } = await setupCompany('Dispatch'));
    exec = as(await addMember(org, 'sales_executive'));
    tech = as(await addMember(org, 'technician'));
    other = await setupCompany('Elsewhere');
  });
  const make = async (type, body = {}) => {
    const r = await A.post('/billing/docs', { type, customerId: buyer.id, items: [line()], ...body });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.data;
  };

  it('saves every box on an invoice, a challan and a credit note, and returns them as typed', async () => {
    const inv = await make('invoice', { dispatch: DISPATCH });
    expect(inv.dispatch).toEqual(DISPATCH);
    expect((await A.get(`/billing/docs/${inv.id}`)).body.data.dispatch).toEqual(DISPATCH); // the dates come back as yyyy-mm-dd, like the other dates of the API
    const ch = await make('challan', { dispatch: { dispatchedThrough: 'Own van', destination: 'Kochi' } });
    expect(ch.dispatch).toEqual({ dispatchedThrough: 'Own van', destination: 'Kochi' });
    const cn = await make('credit_note', { againstDocId: inv.id, dispatch: { otherReferences: 'Damaged in transit' } });
    expect(cn.dispatch).toEqual({ otherReferences: 'Damaged in transit' });
    expect((await A.get(`/billing/docs/${inv.id}/print-data`)).status).toBe(200);
  });

  it('trims the texts and leaves out an empty box; a document with nothing typed has no dispatch at all', async () => {
    const inv = await make('invoice', { dispatch: { deliveryNote: '  DN-7  ', destination: '   ', buyerOrderDate: '' } });
    expect(inv.dispatch).toEqual({ deliveryNote: 'DN-7' });
    const plain = await make('challan');
    expect(plain.dispatch).toBeUndefined();
  });

  it('refuses a text that is too long and a date that is not a day', async () => {
    const bad = (dispatch) => A.post('/billing/docs', { type: 'invoice', customerId: buyer.id, items: [line()], dispatch });
    expect((await bad({ deliveryNote: 'x'.repeat(121) })).status).toBe(422);
    expect((await bad({ destination: 'x'.repeat(121) })).status).toBe(422);
    expect((await bad({ termsOfDelivery: 'x'.repeat(501) })).status).toBe(422);
    expect((await bad({ buyerOrderDate: '2026-02-30' })).status).toBe(422);
    expect((await bad({ referenceDate: 'yesterday' })).status).toBe(422);
    expect((await bad({ deliveryNoteDate: '15/12/2026' })).status).toBe(422);
    const ok = await bad({ termsOfDelivery: 'x'.repeat(500), deliveryNote: 'y'.repeat(120) });
    expect(ok.status).toBe(201);
  });

  it('an edit sets the boxes it names, keeps the ones it does not, empties a box sent empty and all of them with null', async () => {
    const inv = await make('invoice', { dispatch: { deliveryNote: 'DN-1', destination: 'Kochi', buyerOrderDate: '2026-12-01' } });
    const a = (await A.patch(`/billing/docs/${inv.id}`, { dispatch: { destination: 'Thrissur', dispatchDocNo: 'LR-9' } })).body.data;
    expect(a.dispatch).toEqual({ deliveryNote: 'DN-1', destination: 'Thrissur', buyerOrderDate: '2026-12-01', dispatchDocNo: 'LR-9' });
    const b = (await A.patch(`/billing/docs/${inv.id}`, { notes: 'unrelated edit' })).body.data;
    expect(b.dispatch).toEqual(a.dispatch); // an edit that does not mention it leaves it alone
    const c = (await A.patch(`/billing/docs/${inv.id}`, { dispatch: { deliveryNote: '', buyerOrderDate: '' } })).body.data;
    expect(c.dispatch).toEqual({ destination: 'Thrissur', dispatchDocNo: 'LR-9' });
    const d = (await A.patch(`/billing/docs/${inv.id}`, { dispatch: null })).body.data;
    expect(d.dispatch).toBeUndefined();
    expect((await A.get(`/billing/docs/${inv.id}`)).body.data.dispatch).toBeUndefined();
  });

  it('a quotation, a proforma and a purchase bill have no such boxes: what is sent for them is ignored', async () => {
    const q = await make('quotation', { dispatch: DISPATCH });
    expect(q.dispatch).toBeUndefined();
    const pi = await make('proforma', { dispatch: DISPATCH });
    expect(pi.dispatch).toBeUndefined();
    const e = (await A.patch(`/billing/docs/${q.id}`, { dispatch: { destination: 'Kochi' } })).body.data;
    expect(e.dispatch).toBeUndefined();
  });

  it('an invoice made from a challan keeps the challan\'s boxes; one made from a quotation starts with none', async () => {
    const ch = await make('challan', { dispatch: { dispatchedThrough: 'Own van', buyerOrderNo: 'PO-77', destination: 'Kochi' } });
    const inv = (await A.post(`/billing/docs/${ch.id}/convert`, { to: 'invoice' })).body.data;
    expect(inv.dispatch).toEqual({ dispatchedThrough: 'Own van', buyerOrderNo: 'PO-77', destination: 'Kochi' });
    expect(inv.sourceDocId).toBe(ch.id);
    const q = await make('quotation');
    await A.post(`/billing/docs/${q.id}/status`, { status: 'Approved' });
    const fromQuote = (await A.post(`/billing/docs/${q.id}/convert`, { to: 'invoice' })).body.data;
    expect(fromQuote.dispatch).toBeUndefined();
  });

  it('a document copied by sending its boxes again keeps them; a credit note against an invoice does not inherit them', async () => {
    const inv = await make('invoice', { dispatch: DISPATCH });
    // "Duplicate" is a new document made from the form of the old one: the boxes travel in the body like any other field.
    const copy = await make('invoice', { dispatch: inv.dispatch });
    expect(copy.dispatch).toEqual(DISPATCH);
    expect(copy.id).not.toBe(inv.id);
    const cn = await make('credit_note', { againstDocId: inv.id });
    expect(cn.dispatch).toBeUndefined();
  });

  it('the company\'s usual terms of delivery start a new invoice; a typed value, even an empty one, wins', async () => {
    expect((await A.get('/billing/settings')).body.data.termsOfDelivery).toBe('');
    const set = await A.put('/billing/settings', { termsOfDelivery: 'Ex-works, freight to pay.' });
    expect(set.status).toBe(200);
    expect(set.body.data.termsOfDelivery).toBe('Ex-works, freight to pay.');
    expect((await A.get('/billing/settings')).body.data.termsOfDelivery).toBe('Ex-works, freight to pay.');
    expect((await make('invoice')).dispatch).toEqual({ termsOfDelivery: 'Ex-works, freight to pay.' });
    expect((await make('invoice', { dispatch: { destination: 'Kochi' } })).dispatch).toEqual({ destination: 'Kochi', termsOfDelivery: 'Ex-works, freight to pay.' });
    expect((await make('invoice', { dispatch: { termsOfDelivery: 'Door delivery' } })).dispatch).toEqual({ termsOfDelivery: 'Door delivery' });
    expect((await make('invoice', { dispatch: { termsOfDelivery: '' } })).dispatch).toBeUndefined(); // the person emptied the box: it stays empty
    expect((await make('challan')).dispatch).toBeUndefined(); // only invoices start with it
    const q = await make('quotation');
    await A.post(`/billing/docs/${q.id}/status`, { status: 'Approved' });
    expect((await A.post(`/billing/docs/${q.id}/convert`, { to: 'invoice' })).body.data.dispatch).toEqual({ termsOfDelivery: 'Ex-works, freight to pay.' });
    expect((await A.put('/billing/settings', { termsOfDelivery: 'x'.repeat(501) })).status).toBe(422);
    expect((await A.put('/billing/settings', { termsOfDelivery: '' })).body.data.termsOfDelivery).toBe('');
    expect((await make('invoice')).dispatch).toBeUndefined();
  });

  it('follows the billing permissions, and another company\'s document is not found', async () => {
    const body = { type: 'invoice', customerId: buyer.id, items: [line()], dispatch: { deliveryNote: 'DN-3' } };
    expect((await tech.post('/billing/docs', body)).status).toBe(403); // no billing at all
    const made = await exec.post('/billing/docs', body); // billing.create
    expect(made.status).toBe(201);
    expect(made.body.data.dispatch).toEqual({ deliveryNote: 'DN-3' });
    expect((await exec.patch(`/billing/docs/${made.body.data.id}`, { dispatch: { deliveryNote: 'DN-4' } })).status).toBe(403); // editing needs billing.edit
    expect((await A.patch(`/billing/docs/${made.body.data.id}`, { dispatch: { deliveryNote: 'DN-4' } })).body.data.dispatch).toEqual({ deliveryNote: 'DN-4' });
    const mine = await make('invoice', { dispatch: { deliveryNote: 'DN-5' } });
    const B = other.A;
    expect((await B.get(`/billing/docs/${mine.id}`)).status).toBe(404);
    expect((await B.patch(`/billing/docs/${mine.id}`, { dispatch: { deliveryNote: 'stolen' } })).status).toBe(404);
    expect((await B.get(`/billing/docs/${mine.id}/print-data`)).status).toBe(404);
    expect((await binary(api.get(`${V1}/billing/docs/${mine.id}/pdf`).set(other.org.auth))).status).toBe(404);
    expect((await A.get(`/billing/docs/${mine.id}`)).body.data.dispatch).toEqual({ deliveryNote: 'DN-5' });
  });
});

describe('The tax invoice is the default format; companies that exist move to it once', () => {
  const template = (org) => as(org).get('/billing/settings').then((r) => r.body.data.template);
  /** Makes a company look as it did before the format existed: no mark on it (the mark is how a company is known to have been looked at). */
  const asBefore = (org) => Tenant.updateOne({ _id: org.user.tenantId }, { $unset: { 'settings.invoiceFormat': '' } }).setOptions({ crossTenant: true });
  const switchLines = (org) => AuditLog.find({ tenantId: org.user.tenantId, action: 'billing.settings', userName: 'System' }).setOptions({ crossTenant: true });

  it('a new company prints as a tax invoice without choosing it, and is marked so nothing is done to it later', async () => {
    const org = await newOrg('Fresh');
    expect(await template(org)).toBe('gst');
    expect((await Tenant.findById(org.user.tenantId).setOptions({ crossTenant: true })).settings.invoiceFormat).toBe(1);
    await useTaxInvoiceFormat();
    expect(await template(org)).toBe('gst');
    expect(await switchLines(org)).toHaveLength(0);
  });

  it('a company on Classic becomes the tax invoice once, with one line in its audit log', async () => {
    const org = await newOrg('Old classic');
    await as(org).put('/billing/settings', { template: 'classic', signName: 'Owner' });
    await asBefore(org);
    const first = await useTaxInvoiceFormat();
    expect(first.switched).toBeGreaterThanOrEqual(1);
    expect(await template(org)).toBe('gst');
    expect((await as(org).get('/billing/settings')).body.data.signName).toBe('Owner'); // the rest of its settings is untouched
    const lines = await switchLines(org);
    expect(lines).toHaveLength(1);
    expect(lines[0].summary).toMatch(/tax invoice/i);
    expect((await Tenant.findById(org.user.tenantId).setOptions({ crossTenant: true })).settings.invoiceFormat).toBe(1);
    await useTaxInvoiceFormat();
    expect(await switchLines(org)).toHaveLength(1); // a second start does nothing more
  });

  it('a company that chooses Classic afterwards stays on Classic', async () => {
    const org = await newOrg('Back to classic');
    await as(org).put('/billing/settings', { template: 'classic' });
    await asBefore(org);
    await useTaxInvoiceFormat();
    expect(await template(org)).toBe('gst');
    await as(org).put('/billing/settings', { template: 'classic' }); // its own choice, made after the move
    await useTaxInvoiceFormat();
    expect(await template(org)).toBe('classic');
    expect(await switchLines(org)).toHaveLength(1);
  });

  it('companies on Modern or Thermal are never touched, and one with no saved settings gets the default', async () => {
    const modern = await newOrg('Modern');
    const thermal = await newOrg('Thermal');
    const bare = await newOrg('Bare');
    await as(modern).put('/billing/settings', { template: 'modern' });
    await as(thermal).put('/billing/settings', { template: 'thermal' });
    for (const o of [modern, thermal, bare]) await asBefore(o);
    await useTaxInvoiceFormat();
    expect(await template(modern)).toBe('modern');
    expect(await template(thermal)).toBe('thermal');
    expect(await template(bare)).toBe('gst');
    for (const o of [modern, thermal, bare]) {
      expect(await switchLines(o)).toHaveLength(0);
      expect((await Tenant.findById(o.user.tenantId).setOptions({ crossTenant: true })).settings.invoiceFormat).toBe(1); // looked at, so never looked at again
    }
    expect(await Setting.countDocuments({ tenantId: modern.user.tenantId, key: 'billing.settings', 'value.template': 'modern' }).setOptions({ crossTenant: true })).toBe(1);
  });
});

describe('The tax invoice PDF, page by page', () => {
  let org, A, buyer;
  beforeAll(async () => {
    ({ org, A, buyer } = await setupCompany('Pages'));
    await A.put('/billing/settings', {
      jurisdiction: 'Coimbatore', signName: 'Priya Raman',
      banks: [{ label: 'Current', holder: 'Pages Traders Pvt Ltd', bankName: 'Example Bank', accountNo: '123456789012', ifsc: 'EXMP0001234', branch: 'Mill Road' }],
    });
  });
  const invoice = async (items, extra = {}) => {
    const r = await A.post('/billing/docs', { type: 'invoice', customerId: buyer.id, items, ...extra });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.data;
  };

  it('prints a one-line invoice on one page with every part of the bottom of the tax invoice', async () => {
    const inv = await invoice([line()]);
    const pages = pdfPages(await pdfOf(org, inv.id)); // no ?template: the company's own choice, which is the tax invoice
    expect(pages).toHaveLength(1);
    const t = pages[0];
    for (const s of ['Tax Invoice', 'Consignee (Ship to)', 'Buyer (Bill to)', 'Invoice No.', 'Dated', 'Delivery Note', 'Mode/Terms of Payment', 'Reference No. & Date.', 'Other References',
      "Buyer's Order No.", 'Dispatch Doc No.', 'Delivery Note Date', 'Dispatched through', 'Destination', 'Terms of Delivery', 'Description of Goods', 'HSN/SAC',
      'Amount Chargeable (in words)', 'E. & O.E', 'Tax Amount (in words)', "Company's PAN", 'Declaration', 'Priya Raman · Authorised Signatory', 'SUBJECT TO COIMBATORE JURISDICTION', 'This is a Computer Generated Invoice']) {
      expect(t, s).toContain(s);
    }
    expect(t).toContain(inv.number);
    expect(t).toContain('Pages Traders Pvt Ltd'); // the company's legal name, as typed
    expect(t).toContain(`GSTIN/UIN: ${G_TN}`);
    expect(t).toContain('State Name :  Tamil Nadu, Code : 33');
    expect(t).toContain('E-Mail : accounts@northwind.example');
    expect(t).toContain('Harbour Lights Stores');
    expect(t).toContain('mob-9000012345');
    expect(t).toContain('INR Seventeen Thousand Seven Hundred Only'); // 12 x 1,250 = 15,000 + IGST 18% = 2,700
    expect(t).toContain('INR Two Thousand Seven Hundred Only');
    expect(t).toContain('IGST');
    expect(t).toContain('17,700.00');
    expect(t).toContain('Dome camera');
    expect(t).toContain('85258900');
    expect(t).toContain('ABCDE1234F'); // the PAN inside the GSTIN
    expect(t).toContain('Priya Raman · Authorised Signatory');
    expect(t).not.toContain('continued ...');
    expect(t.some((l) => l.startsWith('for Pages Traders'))).toBe(true);
    expect(t).toContain('Company\'s Bank Details');
    expect(t).toContain('123456789012');
    expect(t.some((l) => /Page \d/.test(l))).toBe(false);
  });

  it('a 20-serial-number item runs to a second page: "continued ..." on the first, the same header and "Tax Invoice(Page 2)" on the second', async () => {
    const sn = serials(20);
    const inv = await invoice([line({ description: [...sn, 'Warranty: 1 year on parts'].join('\n') })]);
    const pages = pdfPages(await pdfOf(org, inv.id));
    expect(pages).toHaveLength(2);
    const [p1, p2] = pages;
    expect(p1).toContain('Tax Invoice');
    expect(p1).toContain('continued ...');
    expect(p1).toContain('Dome camera');
    for (const s of sn) expect(countOf(p1, s), s).toBe(1);
    expect(p1).toContain('Warranty: 1 year on parts');
    expect(p1).toContain('SUBJECT TO COIMBATORE JURISDICTION');
    expect(p1).not.toContain('Amount Chargeable (in words)');
    expect(p2).toContain('Tax Invoice(Page 2)');
    expect(p2).not.toContain('continued ...');
    for (const s of ['Amount Chargeable (in words)', 'INR Seventeen Thousand Seven Hundred Only', 'Tax Amount (in words)', 'Priya Raman · Authorised Signatory', 'SUBJECT TO COIMBATORE JURISDICTION', 'This is a Computer Generated Invoice', 'Description of Goods', 'Invoice No.']) {
      expect(p2, s).toContain(s);
    }
    expect(p2).toContain(inv.number); // the header is repeated
    expect(p2).toContain('Harbour Lights Stores');
    expect(p2.filter((l) => sn.includes(l))).toEqual([]); // no serial number twice
    expect(p2).toContain('IGST');
    expect(p2.some((l) => l.startsWith('Total'))).toBe(true);
  });

  it('a 40-line invoice paginates: every line once, each page titled in turn, "continued ..." between them', async () => {
    const items = Array.from({ length: 40 }, (_, i) => line({ name: `Camera model ${String(i + 1).padStart(2, '0')}`, qty: 1, unitPrice: 100 }));
    const inv = await invoice(items);
    const pages = pdfPages(await pdfOf(org, inv.id));
    expect(pages.length).toBeGreaterThanOrEqual(2);
    pages.forEach((p, i) => {
      expect(p).toContain(i === 0 ? 'Tax Invoice' : `Tax Invoice(Page ${i + 1})`);
      expect(p).toContain(inv.number);
      expect(p).toContain('SUBJECT TO COIMBATORE JURISDICTION');
      expect(p.includes('continued ...')).toBe(i < pages.length - 1);
    });
    const all = pages.flat();
    for (const it of items) expect(countOf(all, it.name), it.name).toBe(1);
    expect(pages[pages.length - 1]).toContain('Amount Chargeable (in words)');
    expect(pages[pages.length - 1]).toContain(SIGNATORY);
    expect(countOf(all, SIGNATORY)).toBe(1);
    expect(countOf(all, 'Amount Chargeable (in words)')).toBe(1);
  });

  it('a 3-page and a 200-serial-number document print every line, once, and end with the total and the signature', async () => {
    const inv = await invoice([line({ description: serials(200, 'S').join('\n').slice(0, 1990) }), line({ name: 'Power supply', unitPrice: 300 }), line({ name: 'Cable roll', unitPrice: 200 })]);
    const pages = pdfPages(await pdfOf(org, inv.id));
    expect(pages.length).toBeGreaterThanOrEqual(3);
    const all = pages.flat();
    const sent = serials(200, 'S').join('\n').slice(0, 1990).split('\n').filter((s) => /^S-\d{4}$/.test(s)); // the description is cut at 2,000 characters by the API: only whole lines count
    expect(sent.length).toBeGreaterThan(150);
    for (const s of sent) expect(countOf(all, s), s).toBe(1);
    for (const s of ['Power supply', 'Cable roll']) expect(countOf(all, s)).toBe(1);
    pages.forEach((p, i) => expect(p).toContain(i === 0 ? 'Tax Invoice' : `Tax Invoice(Page ${i + 1})`));
    expect(pages[pages.length - 1]).toContain(SIGNATORY);
    expect(pages[pages.length - 1]).toContain('Amount Chargeable (in words)');
    // nothing after "continued ..." on a page but the footer: every page but the last says it carries on
    pages.slice(0, -1).forEach((p) => expect(p).toContain('continued ...'));
  });

  it('a tax summary of many different HSN codes goes on to pages of its own: no text over the header, the items or the total', async () => {
    const local = (await A.post('/customers', { name: 'Anna Nagar Traders', state: 'Tamil Nadu', gstin: gstin('33KLMNO9012P1Z'), address: '9 Lake Road\nCoimbatore', phone: '9000012346' })).body.data;
    const codes = (n) => Array.from({ length: n }, (_, i) => String(85000000 + i * 137));
    for (const [n, who] of [[12, buyer], [24, buyer], [30, local], [45, buyer], [70, local]]) {
      const items = codes(n).map((hsn, i) => line({ name: `Part ${n}-${i + 1}`, hsn, qty: 1 + (i % 3), unitPrice: 100 + i, gstRate: [5, 12, 18, 28][i % 4] }));
      const inv = await invoice(items, { customerId: who.id });
      const buf = await pdfOf(org, inv.id);
      const pages = pdfPages(buf);
      const all = pages.flat();
      expect(overprints(pdfPlaced(buf)), `${n} HSN codes`).toEqual([]);
      for (const it of items) expect(countOf(all, it.name), it.name).toBe(1);
      for (const hsn of codes(n)) expect(all.filter((l) => l === hsn).length, `HSN ${hsn} in the summary`).toBeGreaterThanOrEqual(2); // the item's own column and the summary
      expect(countOf(all, 'Amount Chargeable (in words)')).toBe(1);
      expect(countOf(all, 'Tax Amount (in words)')).toBe(1);
      expect(countOf(all, SIGNATORY)).toBe(1);
      expect(pages[pages.length - 1]).toContain(SIGNATORY);
      pages.forEach((p, i) => expect(p).toContain(i === 0 ? 'Tax Invoice' : `Tax Invoice(Page ${i + 1})`));
    }
  });

  it('a long declaration is never cut: it is all there, smaller or carried on to the next page', async () => {
    const terms = `${Array.from({ length: 37 }, (_, i) => `${i + 1}. Goods once sold will not be taken back or exchanged under any circumstances whatever (clause ${i + 1}).`).join('\n')}\n38. Final clause ZQX-LAST.`;
    expect(terms.length).toBeLessThanOrEqual(4000); // the most the API keeps
    const inv = await invoice([line()], { terms });
    const pages = pdfPages(await pdfOf(org, inv.id));
    const all = pages.flat().join(' ');
    for (const n of [1, 2, 20, 37]) expect(all, `clause ${n}`).toContain(`(clause ${n}).`);
    expect(all).toContain('38. Final clause ZQX-LAST.');
    expect(pages[pages.length - 1]).toContain(SIGNATORY);
    expect(pages.flat().filter((l) => l === SIGNATORY)).toHaveLength(1);
    // the same for a long remark
    const withNotes = await invoice([line()], { notes: `Remark start. ${'Installation to be done after the site is ready. '.repeat(40)}Remark end ZQX-NOTE.` });
    expect(pdfText(await pdfOf(org, withNotes.id)).join(' ')).toContain('Remark end ZQX-NOTE.');
  });

  it('prints the declaration and the remarks in the sample\'s wider letters (120 %), and no other text that wide', async () => {
    const wide = (buf) => {
      const raw = buf.toString('latin1');
      const scales = [];
      for (const m of raw.matchAll(/stream\r?\n/g)) {
        const from = m.index + m[0].length;
        try { for (const z of zlib.inflateSync(buf.subarray(from, raw.indexOf('endstream', from))).toString('latin1').matchAll(/([\d.]+) Tz/g)) scales.push(z[1]); } catch { /* not a compressed stream */ }
      }
      return scales;
    };
    const inv = await invoice([line()], { terms: 'Goods once sold will not be taken back.', notes: 'Please call before delivery.' });
    const scales = wide(await pdfOf(org, inv.id));
    expect(scales.length, 'the declaration and the remark are drawn stretched').toBeGreaterThan(0);
    expect(new Set(scales), 'only the declaration and the remarks, all at 120 %').toEqual(new Set(['120']));
  });

  it('a name in another script is printed as a "?" instead of as other letters, and the page still draws', async () => {
    const tamil = (await A.post('/customers', { name: 'தமிழ் Traders', state: 'Kerala', gstin: G_KL, address: '4 Beach Road\nKochi' })).body.data;
    const inv = await invoice([line({ name: 'कैमरा Dome' })], { customerId: tamil.id });
    const t = pdfText(await pdfOf(org, inv.id));
    expect(t).toContain('? Traders');
    expect(t).toContain('? Dome');
    expect(t).toContain('INR Seventeen Thousand Seven Hundred Only');
  });

  it('prints each box of the details grid from what was typed, else from what the document already knows', async () => {
    const date = '2026-12-15';
    const dueDate = '2026-12-30';
    const typed = await invoice([line()], { date, dueDate, reference: 'Enquiry 88', dispatch: { ...DISPATCH, paymentTerms: undefined } });
    const t = pdfText(await pdfOf(org, typed.id));
    expect(t).toContain('15-Dec-26'); // Dated
    expect(t).toContain('DN-2291');
    expect(t).toContain('10-Dec-26');
    expect(t.some((l) => l.startsWith('15 Days'))).toBe(true); // worked out from the due date (with "(Due 30-Dec-26)" where the box has room)
    expect(t.join(' ')).toContain('Enquiry 88 dt. 05-Dec-26'); // the box wraps it onto two lines if it must
    expect(t).toContain('Site visit 14');
    expect(t).toContain('PO/HL/0042');
    expect(t).toContain('01-Dec-26');
    expect(t).toContain('LR-55012');
    expect(t).toContain('Speedy Carriers');
    expect(t).toContain('Kochi');
    expect(t).toContain("Delivery within 7 days at the buyer's site.");
    const typedTerms = await invoice([line()], { date, dueDate, dispatch: { paymentTerms: '50% advance' } });
    expect(pdfText(await pdfOf(org, typedTerms.id))).toContain('50% advance'); // a typed value wins over the days
    const sameDay = await invoice([line()], { date, dueDate: date });
    expect(pdfText(await pdfOf(org, sameDay.id)).some((l) => l.startsWith('Immediate'))).toBe(true);
  });

  it('an invoice made from a challan prints the challan as its delivery note; the vehicle of the delivery window is "Dispatched through"; a credit note says what it is against', async () => {
    const ch = (await A.post('/billing/docs', { type: 'challan', customerId: buyer.id, items: [line()], issue: true })).body.data;
    const inv = (await A.post(`/billing/docs/${ch.id}/convert`, { to: 'invoice' })).body.data;
    const del = await A.post(`/billing/docs/${inv.id}/delivery`, { vehicle: 'TN 37 AB 1234' });
    expect(del.status).toBe(200);
    const t = pdfText(await pdfOf(org, inv.id));
    expect(t).toContain(ch.number); // Delivery Note
    expect(t).toContain('Vehicle TN 37 AB 1234');
    expect(t.filter((l) => /^\d{2}-[A-Z][a-z]{2}-\d{2}$/.test(l)).length).toBeGreaterThanOrEqual(2); // the invoice date and the challan's date
    const typed = await A.patch(`/billing/docs/${inv.id}`, { dispatch: { deliveryNote: 'Own note 5', dispatchedThrough: 'Courier' } });
    expect(typed.status).toBe(200);
    const t2 = pdfText(await pdfOf(org, inv.id));
    expect(t2).toContain('Own note 5');
    expect(t2).not.toContain(ch.number);
    expect(t2).toContain('Courier');
    expect(t2).not.toContain('Vehicle TN 37 AB 1234');
    const cn = (await A.post('/billing/docs', { type: 'credit_note', customerId: buyer.id, againstDocId: inv.id, items: [line({ qty: 1 })], issue: true })).body.data;
    const tc = pdfText(await pdfOf(org, cn.id));
    expect(tc).toContain('Credit Note');
    expect(tc).toContain('Credit Note No.');
    expect(tc.join(' ')).toContain(`Against ${inv.number} dt. `);
    expect(tc).toContain('This is a Computer Generated Document');
  });

  it('Classic, Modern and Thermal are still there for a company that wants them, and a quotation keeps its price sheet', async () => {
    const inv = await invoice([line()]);
    for (const tpl of ['classic', 'modern', 'thermal']) {
      const t = pdfText(await pdfOf(org, inv.id, `?template=${tpl}`));
      expect(t.some((l) => /Computer Generated/.test(l)), tpl).toBe(false); // not the tax invoice's footer
      expect(t.length, tpl).toBeGreaterThan(10);
    }
    const q = (await A.post('/billing/docs', { type: 'quotation', customerId: buyer.id, items: [line()] })).body.data;
    const qt = pdfText(await pdfOf(org, q.id));
    expect(qt).not.toContain('Tax Invoice');
    expect(qt.join(' ')).toContain('QUOTATION');
  });
});

describe('Long texts stay inside their boxes', () => {
  let org, A, buyer;
  beforeAll(async () => {
    ({ org, A, buyer } = await setupCompany('Boxes'));
    await A.put('/billing/settings', { jurisdiction: 'Coimbatore', signName: 'Mohammed Abdul Rahman Shaikh Ibrahim Khan Sahib' });
  });
  const invoice = async (items, extra = {}) => {
    const r = await A.post('/billing/docs', { type: 'invoice', customerId: buyer.id, items, ...extra });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.data;
  };

  it('the tax in words of a lakh-and-paise amount wraps under its label instead of running out of the frame', async () => {
    const inv = await invoice([line({ qty: 1, unitPrice: 1968453.11 })]);
    const words = inrWords(inv.totals.igst);
    expect(words.length).toBeGreaterThan(75); // "INR Three Lakh Fifty Four Thousand ... and Fifty Six Paise Only": wider than the room beside "Tax Amount (in words) :"
    const t = pdfText(await pdfOf(org, inv.id));
    expect(t.join(' ')).toContain(words);
    expect(t.filter((l) => l.startsWith('INR ') && l.endsWith('Paise Only'))).toEqual([]); // not as one line
    expect(t.filter((l) => words.startsWith(l) && l.startsWith('INR ')).length).toBe(1);
  });

  it('a long name of an extra charge wraps inside the description column, its amount on the first line', async () => {
    const label = 'Transportation, loading and unloading charges to the site';
    const inv = await invoice([line()], { otherCharges: { label, amount: 250 } });
    const t = pdfText(await pdfOf(org, inv.id));
    expect(t.join(' ')).toContain(label);
    expect(t.filter((l) => l === label)).toHaveLength(1); // once whole, in the HSN summary's row of the charge; in the description column it is wider than the column and is on more than one line
    expect(t.filter((l) => l.startsWith('Transportation,') && l !== label).length).toBe(1);
    expect(t).toContain('250.00');
  });

  it('a long signer name goes on lines above "Authorised Signatory" instead of running out of the signatory box', async () => {
    const inv = await invoice([line()]);
    const t = pdfText(await pdfOf(org, inv.id));
    expect(t).toContain('Authorised Signatory');
    expect(t.join(' ')).toContain('Mohammed Abdul Rahman Shaikh Ibrahim Khan Sahib');
    expect(t.filter((l) => l.includes('Authorised Signatory') && l.length > 'Authorised Signatory'.length)).toEqual([]);
  });

  it('a date typed with a short year (0026-12-15, a typo the date box allows) still prints a year: 15-Dec-26', async () => {
    const inv = await invoice([line()], { dispatch: { buyerOrderNo: 'PO-9', buyerOrderDate: '0026-12-15' } });
    const t = pdfText(await pdfOf(org, inv.id));
    expect(t).toContain('15-Dec-26');
    expect(t.filter((l) => /-[A-Z][a-z]{2}-$/.test(l))).toEqual([]); // never "15-Dec-" with the year missing
  });

  it('boxes of the details grid that are all at their longest still leave the first page its items, in a header that is set smaller', async () => {
    const long = (c, n = 120) => c.repeat(n);
    const dispatch = { deliveryNote: long('D'), paymentTerms: long('P'), otherReferences: long('O'), buyerOrderNo: long('B'), dispatchDocNo: long('X'), dispatchedThrough: long('T'), destination: long('Z'), termsOfDelivery: `${'Terms of delivery sentence. '.repeat(18)}`.slice(0, 500) };
    const inv = await invoice([line({ name: 'Dome camera ZQX' })], { dispatch, reference: long('R', 110) });
    const pages = pdfPages(await pdfOf(org, inv.id));
    expect(pages[0], 'the item is on the first page').toContain('Dome camera ZQX');
    expect(pages.length).toBeLessThanOrEqual(2);
    expect(pages[pages.length - 1]).toContain('Authorised Signatory');
    expect(pages.flat().filter((l) => l === 'Dome camera ZQX')).toHaveLength(1);
  });
});

describe('More edges of the tax invoice PDF', () => {
  let org, A, buyer;
  beforeAll(async () => { ({ org, A, buyer } = await setupCompany('Edges')); });
  const invoice = async (items, extra = {}, customerId = buyer.id) => {
    const r = await A.post('/billing/docs', { type: 'invoice', customerId, items, ...extra });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.data;
  };

  it('an item is never started at the foot of a page with its name alone: the name goes with its first two lines', async () => {
    let moved = 0;
    for (let n = 28; n <= 40; n += 1) {
      const inv = await invoice([line({ name: 'First item', description: serials(n, 'F').join('\n') }), line({ name: 'Second item', description: serials(5, 'G').join('\n') })]);
      const pages = pdfPages(await pdfOf(org, inv.id));
      expect(pages.length, `${n} lines`).toBeGreaterThanOrEqual(2);
      const first = pages[0];
      if (first.includes('Second item')) {
        expect(first, `${n} lines: the name and two lines of its notes together`).toEqual(expect.arrayContaining(['G-0001', 'G-0002']));
      } else if (pages[1].includes('Second item')) moved += 1;
    }
    expect(moved, 'the run did reach the foot of the page').toBeGreaterThan(0);
  });

  it('a customer with no GSTIN gets an "Invoice", one with a GSTIN a "Tax Invoice" (as on the other formats)', async () => {
    const walkIn = (await A.post('/customers', { name: 'Walk-in Customer', state: 'Tamil Nadu', address: '9 Market Road' })).body.data;
    const plain = pdfText(await pdfOf(org, (await invoice([line()], {}, walkIn.id)).id));
    expect(plain[0]).toBe('Invoice');
    expect(plain).not.toContain('Tax Invoice');
    expect(pdfText(await pdfOf(org, (await invoice([line()])).id))[0]).toBe('Tax Invoice');
  });
});

describe('The company\'s own logo, signature and seal', () => {
  let org, A, buyer;
  beforeAll(async () => { ({ org, A, buyer } = await setupCompany('Pictures')); });
  const purposes = ['billing.logo', 'billing.signature', 'billing.seal'];

  it('accepts a PNG and a JPEG for each of the three', async () => {
    for (const purpose of purposes) {
      const png = await upload(org, purpose, PNG, 'scan.png', 'image/png');
      expect(png.status, `${purpose} png ${JSON.stringify(png.body)}`).toBe(201);
      expect(png.body.data.mime).toBe('image/png');
      const jpg = await upload(org, purpose, JPG, 'scan.jpg', 'image/jpeg');
      expect(jpg.status, `${purpose} jpg ${JSON.stringify(jpg.body)}`).toBe(201);
      expect(jpg.body.data.mime).toBe('image/jpeg');
    }
  });

  it('refuses a WEBP, GIF, SVG, TIFF, BMP, HEIC or PDF scan with "Use a PNG or JPG picture"', async () => {
    const riff = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x24, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(40)]);
    const others = {
      'logo.webp': ['image/webp', riff],
      'logo.gif': ['image/gif', Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(40)])],
      'logo.svg': ['image/svg+xml', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>')],
      'scan.tif': ['image/tiff', Buffer.concat([Buffer.from([0x49, 0x49, 0x2a, 0]), Buffer.alloc(40)])],
      'scan.bmp': ['image/bmp', Buffer.concat([Buffer.from('BM'), Buffer.alloc(60)])],
      'photo.heic': ['image/heic', Buffer.concat([Buffer.alloc(4), Buffer.from('ftypheic'), Buffer.alloc(40)])],
      'scan.pdf': ['application/pdf', Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF')],
      'disguised.png': ['image/png', riff], // a WEBP that is named and labelled as a PNG is still a WEBP
    };
    for (const purpose of purposes) {
      for (const [name, [type, bytes]] of Object.entries(others)) {
        const r = await upload(org, purpose, bytes, name, type);
        expect(r.status, `${purpose} ${name}`).toBe(400);
        expect(r.body.error.message, `${purpose} ${name}`).toContain('Use a PNG or JPG picture');
      }
    }
  });

  it('refuses a picture that is damaged, or too large to put on every PDF and e-mail, with the size it may be', async () => {
    const damaged = await upload(org, 'billing.logo', Buffer.concat([PNG.subarray(0, 40), Buffer.alloc(30, 7)]), 'broken.png', 'image/png');
    expect(damaged.status).toBe(400);
    expect(damaged.body.error.message).toContain('Use a PNG or JPG picture');
    const bytes = await upload(org, 'billing.signature', pngHeader(1000, 1000, 2.5 * 1024 * 1024), 'huge.png', 'image/png'); // over 2 MB
    expect(bytes.status).toBe(400);
    expect(bytes.body.error.message).toMatch(/too large.*2 MB/);
    const pixels = await upload(org, 'billing.seal', pngHeader(6000, 4000), 'phone.png', 'image/png'); // a phone scan: 6000 x 4000
    expect(pixels.status).toBe(400);
    expect(pixels.body.error.message).toMatch(/6000 x 4000 pixels.*2000 pixels/);
    expect((await upload(org, 'billing.logo', Buffer.alloc(0), 'empty.png', 'image/png')).status).toBe(400);
  });

  it('refuses a PNG whose picture data is damaged, cut short or far larger than its header says; takes a whole one', async () => {
    const rows = 20 * (1 + 20 * 3);
    const whole = rgbPng(20, 20, zlib.deflateSync(Buffer.alloc(rows, 120)));
    expect((await upload(org, 'billing.signature', whole, 'whole.png', 'image/png')).status).toBe(201);
    const bad = {
      garbage: rgbPng(20, 20, Buffer.alloc(50, 7)), // not a zlib stream at all
      'cut short': rgbPng(20, 20, zlib.deflateSync(Buffer.alloc(100, 120))), // a whole stream, but fewer rows than the header says
      'too much data': rgbPng(20, 20, zlib.deflateSync(Buffer.alloc(rows + 500, 120))),
      'unpacks to 64 MB': rgbPng(20, 20, zlib.deflateSync(Buffer.alloc(64 * 1024 * 1024))), // small on the wire, huge unpacked
    };
    for (const [why, png] of Object.entries(bad)) {
      const r = await upload(org, 'billing.seal', png, 'scan.png', 'image/png');
      expect(r.status, why).toBe(400);
      expect(r.body.error.message, why).toContain('Use a PNG or JPG picture');
    }
  });

  it('reads the kind and size of a picture from its bytes, and takes only a stored PNG or JPEG as the company\'s picture', () => {
    expect(pictureInfo(PNG)).toEqual({ mime: 'image/png', width: 1, height: 1 });
    expect(pictureInfo(JPG)).toEqual({ mime: 'image/jpeg', width: 1, height: 1 });
    expect(pictureInfo(Buffer.from('GIF89a....'))).toBeNull();
    expect(() => assertPictureFile({ mime: 'image/webp' })).toThrow('Use a PNG or JPG picture');
    expect(() => assertPictureFile({ mime: 'image/png' })).not.toThrow();
    expect(() => assertPictureFile({ mime: 'IMAGE/JPEG' })).not.toThrow();
  });

  it('saves the three pictures in the billing settings and prints them on the tax invoice, the signature and seal only when the document asks', async () => {
    const [logo, sign, seal] = await Promise.all(purposes.map(async (p) => (await upload(org, p, p === 'billing.logo' ? JPG : PNG, p === 'billing.logo' ? 'l.jpg' : 'p.png', p === 'billing.logo' ? 'image/jpeg' : 'image/png')).body.data));
    const set = await A.put('/billing/settings', { logoId: logo.id, signatureId: sign.id, sealId: seal.id, signName: 'Owner' });
    expect(set.status).toBe(200);
    expect(set.body.data.logo.url).toContain('/files/');
    expect(set.body.data.signature.url).toContain('/files/');
    expect(set.body.data.seal.url).toContain('/files/');
    const mk = async (showSeal) => (await A.post('/billing/docs', { type: 'invoice', customerId: buyer.id, items: [line()], showSeal })).body.data;
    const withSeal = await mk(true);
    const without = await mk(false);
    const imagesIn = async (id) => ((await pdfOf(org, id)).toString('latin1').match(/\/Subtype \/Image/g) || []).length;
    const on = await imagesIn(withSeal.id);
    const off = await imagesIn(without.id);
    expect(on).toBeGreaterThan(off); // the signature and the seal are on the paper only when the document asks for them
    expect(off).toBeGreaterThanOrEqual(1); // the logo is always printed
    expect(off).toBe(1); // the logo (a JPEG: one picture)
    expect(on).toBe(5); // plus the signature and the seal (two PNGs with a clear background: each is a picture and its transparency)
    expect(pdfPages(await pdfOf(org, withSeal.id))).toHaveLength(1);
    // A picture of another kind cannot be chosen, even by its id: a file that was uploaded for another purpose is refused as before.
    const wrong = (await upload(org, 'product.photo', PNG, 'x.png', 'image/png')).body.data;
    expect((await A.put('/billing/settings', { logoId: wrong.id })).status).toBe(400);
  });
});
