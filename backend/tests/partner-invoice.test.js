import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { BillingDoc } from '../src/models/index.js';
import { runWithTenant } from '../src/utils/tenantContext.js';
import { rupeesInWords } from '../src/modules/billing-plus/words.js';
import { sheetForPartner } from '../src/modules/partner-invoices/sheet.js';
import router from '../src/routes/index.js';
import { readPdf } from './pdf-read.js';
import { madeUpSheet } from './fixtures/supplier-sheet.js';
import { CIN, COMPANY, COMPANY_BANK, COMPANY_EXTRA, DEALER, DISTRIBUTOR, GSTIN, PAN, UDYAM, gstin, line } from './fixtures/supplier-made-up.js';

/**
 * The partner's copy of the company's invoice (design B.8, unit U7): when the company sells to a distributor or a dealer, the
 * distributor or dealer opens, prints and downloads the same supplier-format invoice (pictures 88/89) inside its portal, whatever print
 * template the company chose for its own papers, with the company's details as the seller and its own details as billed-to.
 * Made-up company, distributor, dealers and bank only.
 */

useTestApp();

const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const binary = (req) => req.buffer(true).parse((res, cb) => { const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => cb(null, Buffer.concat(c))); });
const texts = (buf) => readPdf(buf).pages.flatMap((p) => p.texts.map((t) => t.s));
const labels = (s) => s.taxRows.map((r) => `${r.label}=${r.amount}`);

// A 1 x 1 PNG: the company's made-up logo, signature and seal.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const PNG_URL = `data:image/png;base64,${PNG.toString('base64')}`;

// Things that must never reach a partner: the company's private notes, another bank account of the company, a product's cost, another customer.
const NOTE = 'PRIVATE-NOTE-7';
const OTHER_BANK = { name: 'Second Current A/c', kind: 'bank', bankName: 'Other Made Up Bank', accountNo: '000099998888', ifsc: 'OTHR0000009' };
const COST_RUPEES = 1313.13;
const COST_PAISE = 131313;
const RIVAL = { ...DEALER, name: 'Rival Electronics', company: 'Rival Electronics House', gstin: gstin('33AABFR9001M1Z'), phone: '9000000061', email: 'hello@rival-electronics.example', address: '99 Other Street\nSample City', pincode: '600077' };

/** Every key and every value of a JSON value, with where it was found. */
function walk(value, path, visit) {
  if (Array.isArray(value)) value.forEach((x, i) => walk(x, `${path}[${i}]`, visit));
  else if (value && typeof value === 'object') for (const [k, x] of Object.entries(value)) { visit({ key: k, path: `${path}.${k}` }); walk(x, `${path}.${k}`, visit); }
  else visit({ value, path });
}
/** Keys that name a private thing, or a record of the company. */
const BAD_KEY = /^(costPrice|notes?|createdBy|approvedBy|creditOverride|creditApprovalId|priceList|accountNo|account|ifsc|upiId|bankAccountId|customerId|customer|sellerId|buyerId|partnerId|transferId|invoiceId|docId|tenantId|userId|fileId|url|id|_id|__v)$/;

describe('the allow-list of the partner\'s copy (sheetForPartner)', () => {
  it('a real sheet passes through whole: the allow-list loses nothing the paper needs', () => {
    for (const opts of [{}, { interState: true, box: true, discount: true, charges: 5055, extraDiscount: 10000, description: true }, { irn: true, qr: true }, { bos: true }, { kind: 'credit_note' }, { lines: 40, signature: true, logo: true }]) {
      const sheet = madeUpSheet(opts);
      expect(sheetForPartner(sheet), JSON.stringify(opts)).toEqual(sheet);
    }
  });

  it('keys outside the contract, at any depth, are dropped; so are stored-file ids, signed links and pictures that are not PNG or JPEG data URLs', () => {
    const sheet = madeUpSheet({ signature: true, logo: true });
    const dirty = structuredClone(sheet);
    Object.assign(dirty, { notes: NOTE, costPrice: COST_PAISE, createdBy: 'u1', creditOverride: { reason: 'x' }, customerId: 'c1', tenantId: 't1', _id: 'd1' });
    Object.assign(dirty.seller, { accountNo: '1', id: 'p1', logo: { fileId: 'f1', url: 'https://files.example/signed?sig=1' } });
    dirty.billedTo.notes = NOTE;
    dirty.signatory.sign = { fileId: 'f2' };
    dirty.signatory.seal = { dataUrl: 'data:text/html;base64,PGI+' };
    dirty.lines[0].costPrice = COST_PAISE;
    dirty.lines[0].productId = 'prod1';
    dirty.taxRows[0].ledgerId = 'l1';
    dirty.meta.internalRef = 'r1';
    dirty.totals.margin = 5;
    if (dirty.hsn) { dirty.hsn.rows[0].vendorId = 'v1'; dirty.hsn.total.note = 'n'; }
    const clean = sheetForPartner(dirty);
    const text = JSON.stringify(clean);
    expect(text).not.toMatch(/PRIVATE-NOTE|files\.example|fileId|tenantId|customerId|createdBy|creditOverride|productId|ledgerId|internalRef|margin|vendorId|"_id"|"id"|accountNo|text\/html/);
    expect(clean.seller.logo).toBeUndefined();
    expect(clean.signatory.sign).toBeUndefined();
    expect(clean.signatory.seal).toBeUndefined();
    // a nested record where a text belongs is flattened to text, never passed on
    expect(sheetForPartner({ ...sheet, bankLine: { accountNo: '1' }, jurisdiction: ['x'], seller: { ...sheet.seller, name: { id: 1 } } })).toMatchObject({ bankLine: '', jurisdiction: '', seller: { name: '' } });
    // what is left is still the same paper
    const { logo: _l, ...seller } = sheet.seller;
    const { sign: _s, seal: _a, ...signatory } = sheet.signatory;
    expect(clean).toEqual({ ...sheet, seller, signatory });
  });

  it('nothing in, nothing invented: an empty input gives an empty paper that still has the fixed words', () => {
    const s = sheetForPartner(undefined);
    expect(s).toMatchObject({ layout: 'supplier', copyLabel: 'Original Copy', einvoice: null, hsn: null, lines: [], taxRows: [], terms: [], bankLine: '' });
    expect(s.signatory.label).toBe('Authorised Signatory');
  });
});

describe('the partner\'s copy of a company sale: routes, the company as the seller, the partner as billed-to', () => {
  let org, A, tenantId, cam, cable, D, R1, R2, S1, ids;
  let dist, d1, d2, dealerCustomerId;
  let sale1, sale2, sale3, sale4, sale5, bill, creditNote, draft;
  const secrets = [];
  const tenantRun = (fn) => runWithTenant(String(org.user.tenantId), fn);
  const get = (who, path) => api.get(`${V}${path}`).set(who.auth);
  const sheetOf = async (who, path) => ok(await get(who, path)).sheet;
  const pdfOf = async (who, path, query = '') => { const r = await binary(api.get(`${V}${path}${query}`).set(who.auth)); expect(r.status, path).toBe(200); return r; };

  async function tradeLogin(partnerId, name) {
    const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
    const add = ok(await api.post(`${V}/partners/network/${partnerId}/logins`).set(org.auth).send({ name, email }), 201);
    const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token: new URL(add.devInviteLink).searchParams.get('token'), password: 'Passw0rd!' }));
    return { id: add.login.id, auth: bearer(acc.accessToken) };
  }
  const upload = async (purpose) => {
    const up = await api.post(`${V}/files`).set(org.auth).field('purpose', purpose).attach('file', PNG, { filename: 'p.png', contentType: 'image/png' });
    expect(up.status).toBe(201);
    return up.body.data.id;
  };
  /** The company sells to a partner (its own invoice and the sale behind it). */
  const sellTo = async (buyer, body = {}) => ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({
    buyerId: buyer.id, payment: 'full', note: NOTE,
    lines: [{ productId: cam.id, qty: 12 }, { productId: cable.id, qty: 20 }], ...body,
  }), 201);

  beforeAll(async () => {
    org = await newOrg('Partner copy');
    await setOrgPlan(org, 'enterprise');
    A = org;
    tenantId = String(org.user.tenantId);
    ok(await api.patch(`${V}/settings/organization`).set(org.auth).send({ ...COMPANY, ...COMPANY_EXTRA }));
    const bank = ok(await api.post(`${V}/billing/accounts`).set(org.auth).send({ name: 'Made Up Bank Current', kind: 'bank', bankName: 'Made Up Bank', accountNo: COMPANY_BANK.accountNo, ifsc: COMPANY_BANK.ifsc, isDefault: true }), 201);
    const other = ok(await api.post(`${V}/billing/accounts`).set(org.auth).send(OTHER_BANK), 201);
    const logoId = await upload('billing.logo');
    const signatureId = await upload('billing.signature');
    const sealId = await upload('billing.seal');
    ok(await api.put(`${V}/billing/settings`).set(org.auth).send({
      banks: [COMPANY_BANK], jurisdiction: 'Sample City', signName: 'Made Up Signer', logoId, signatureId, sealId,
      terms: { invoice: 'Goods once sold will not be taken back.\n\nInterest is charged on late payment.' },
    }));
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Dome camera', sku: 'DOM', price: 1250, gstRate: 18, hsn: '85258900', unit: 'Nos', trackStock: true, openingStock: 500, purchasePrice: COST_RUPEES }), 201);
    cable = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Patch cable', sku: 'PCB', price: 300, gstRate: 5, hsn: '85444200', unit: 'Nos', trackStock: true, openingStock: 500, purchasePrice: 100 }), 201);

    const customer = async (body) => ok(await api.post(`${V}/customers`).set(org.auth).send(body), 201);
    const [cd, c1, c2] = [await customer(DISTRIBUTOR), await customer(DEALER), await customer(RIVAL)];
    dealerCustomerId = c1.id;
    dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: cd.id, kind: 'distributor' }), 201);
    d1 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c1.id, kind: 'dealer' }), 201);
    d2 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c2.id, kind: 'dealer' }), 201);
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: d1.id, creditDays: 15, creditLimit: 500000 }), 201);
    D = await tradeLogin(dist.id, 'Person at Distributor');
    R1 = await tradeLogin(d1.id, 'Person at Dealer One');
    R2 = await tradeLogin(d2.id, 'Person at Dealer Two');

    // The company's sales: to the distributor (inter-state), to the first dealer (in the company's state), to the second dealer (one cancelled, one not).
    sale1 = await sellTo(dist);
    ok(await api.post(`${V}/partners/transfers/${sale1.id}/dispatch`).set(org.auth).send({ courier: 'City courier', docket: 'DK-1' }));
    ok(await api.post(`${V}/portal/trade/transfers/${sale1.id}/receive`).set(D.auth).send({}));
    sale2 = await sellTo(d1);
    sale4 = await sellTo(d2);
    ok(await api.post(`${V}/partners/transfers/${sale4.id}/cancel`).set(org.auth));
    sale5 = await sellTo(d2);
    // The distributor sells to its own dealer: a sale between two partners, with no tax invoice in this build.
    sale3 = ok(await api.post(`${V}/portal/trade/sales`).set(D.auth).send({ buyerId: d1.id, lines: [{ productId: cam.id, qty: 2, rate: 1500 }] }), 201);
    // A bill of the company's with no sale behind it, a credit note against the first dealer sale, and a draft.
    const mk = async (type, extra = {}) => ok(await api.post(`${V}/billing/docs`).set(org.auth).send({ type, customerId: c1.id, items: [line({ name: 'Router', hsn: '85176200', qty: 3, unitPrice: 1000 })], notes: NOTE, ...extra }), 201);
    bill = await mk('invoice');
    creditNote = await mk('credit_note', { againstDocId: sale2.invoice.id, issue: true });
    draft = await mk('invoice', { saveAs: 'draft' });
    S1 = await addMember(org, 'technician');

    ids = {
      tenantId, admin: org.user.id, D: D.id, R1: R1.id, R2: R2.id, customers: [cd.id, c1.id, c2.id], partners: [dist.id, d1.id, d2.id], products: [cam.id, cable.id],
      docs: [sale1.invoice.id, sale2.invoice.id, sale4.invoice.id, sale5.invoice.id, bill.id, creditNote.id], transfers: [sale1.id, sale2.id, sale3.id, sale4.id, sale5.id], accounts: [bank.id, other.id], files: [logoId, signatureId, sealId],
    };
    secrets.push(...Object.values(ids).flat());
  });

  // ---------------------------------------------------------------- the distributor: a company sale across the state line (IGST)

  it('the distributor opens the company\'s invoice of a sale: the company as the seller with every detail it typed, the distributor\'s own details as billed-to', async () => {
    const r = ok(await get(D, `/portal/trade/transfers/${sale1.id}/invoice`));
    expect(Object.keys(r).sort()).toEqual(['pdf', 'sheet']);
    expect(r.pdf).toBe(`/portal/trade/transfers/${sale1.id}/pdf`);
    const s = r.sheet;
    expect(s).toMatchObject({ version: 1, layout: 'supplier', title: 'TAX INVOICE', copyLabel: 'Original Copy' });
    // the company: legal name (not the short name), address, PIN line, state and code, GSTIN, PAN, CIN, Udyam, both phones, e-mail, logo
    expect(s.seller).toMatchObject({ name: COMPANY.legalName, gstin: GSTIN.company, pan: PAN.company, cin: CIN, udyam: UDYAM, stateName: 'Tamil Nadu', stateCode: '33', phones: [COMPANY.phone, COMPANY_EXTRA.altPhone], email: COMPANY.email });
    expect(s.seller.name).not.toMatch(/^Partner copy/);
    expect(s.seller.addressLines).toEqual(['12 Sample Road', 'Made Up Nagar', 'Sample City', 'Tamil Nadu - 600099']);
    expect(s.seller.logo).toEqual({ dataUrl: PNG_URL });
    // the distributor's own details, as the invoice holds them, with its city and PIN joined to the address
    expect(s.billedTo).toMatchObject({ name: DISTRIBUTOR.company, gstin: GSTIN.distributor, stateName: 'Maharashtra', stateCode: '27', phones: [DISTRIBUTOR.phone], email: DISTRIBUTOR.email });
    expect(s.billedTo.addressLines).toEqual(['31 Trade Centre', 'Sample Metro - 400099']);
    expect(s.shippedTo).toEqual(s.billedTo);
    expect(s.billedTo.pan).toBeUndefined(); // a customer's PAN is not on the invoice
    // inter-state: IGST rows per rate, the place of supply is the buyer's state
    expect(s.meta).toMatchObject({ numberLabel: 'Invoice No.', number: sale1.number, placeOfSupply: 'Maharashtra (27)', reverseCharge: 'N', eWayBillNo: '' });
    // the courier and the docket typed when the sale was dispatched fill the dispatch row the invoice left empty (see the test of the shipment below)
    expect(s.meta).toMatchObject({ transport: 'City courier', grRrNo: 'DK-1', vehicleNo: '', station: '' });
    expect(s.meta.grRrDate).toMatch(/^\d{2}-\d{2}-\d{4}$/);
    expect(s.meta.date).toMatch(/^\d{2}-\d{2}-\d{4}$/);
    expect(labels(s)).toEqual(['Add : IGST @ 5.00 %=30000', 'Add : IGST @ 18.00 %=270000']);
    expect(s.hsn.mode).toBe('igst');
    expect(s.lines.map((l) => [l.name, l.qty, l.price, l.amount])).toEqual([['Dome camera', 12, 125000, 1500000], ['Patch cable', 20, 30000, 600000]]);
    expect(s.subtotal).toBe(2100000);
    expect(s.totals).toMatchObject({ grand: 2400000, qtyTotal: 32, qtyUnit: 'Nos', words: rupeesInWords(2400000) });
    expect(s.totals.grand).toBe(sale1.total);
    // the company's bank line, terms, jurisdiction and signature block: its own paper
    expect(s.bankLine).toBe('Made Up Bank, Sample Branch, A/C NO. 000011112222, IFSC MADE0000001');
    expect(s.terms).toEqual(['Goods once sold will not be taken back.', 'Interest is charged on late payment.']);
    expect(s.jurisdiction).toBe('Sample City');
    expect(s.signatory).toEqual({ forName: COMPANY.legalName, label: 'Authorised Signatory', sign: { dataUrl: PNG_URL }, seal: { dataUrl: PNG_URL } });
    expect(s.einvoice).toBeNull(); // no IRN, Ack. or QR is made up
    expect(s.itcNote).toMatch(/Input Tax Credit/);
  });

  // ---------------------------------------------------------------- the dealer: a company sale inside the company's state (CGST + SGST)

  it('a dealer that buys straight from the company gets the same invoice with CGST and SGST, and its own details as billed-to', async () => {
    const s = await sheetOf(R1, `/portal/trade/transfers/${sale2.id}/invoice`);
    expect(s.seller).toMatchObject({ name: COMPANY.legalName, gstin: GSTIN.company, cin: CIN, udyam: UDYAM });
    expect(s.billedTo).toMatchObject({ name: DEALER.company, gstin: GSTIN.dealer, stateCode: '33', phones: [DEALER.phone] });
    expect(s.billedTo.addressLines).toEqual(['3 Market Road', 'Sample City - 600020']);
    expect(s.meta).toMatchObject({ number: sale2.number, placeOfSupply: 'Tamil Nadu (33)' });
    expect(labels(s)).toEqual(['Add : CGST @ 2.50 %=15000', 'Add : SGST @ 2.50 %=15000', 'Add : CGST @ 9.00 %=135000', 'Add : SGST @ 9.00 %=135000']);
    expect(s.hsn.mode).toBe('cgst_sgst');
    expect(s.hsn.total).toMatchObject({ taxable: 2100000, cgst: 150000, sgst: 150000, igst: 0, totalTax: 300000 });
    expect(s.totals.grand).toBe(2400000);
    expect(s.seller.name).not.toBe(s.billedTo.name);
  });

  it('a credit note and a bill with no sale behind it open through the bills route: GET /portal/trade/bills/:id/invoice', async () => {
    const r = ok(await get(R1, `/portal/trade/bills/${bill.id}/invoice`));
    expect(r.pdf).toBe(`/portal/trade/bills/${bill.id}/pdf`);
    expect(r.sheet).toMatchObject({ title: 'TAX INVOICE', seller: { name: COMPANY.legalName }, billedTo: { name: DEALER.company }, meta: { number: bill.number } });
    expect(r.sheet.lines.map((l) => l.name)).toEqual(['Router']);
    const cn = (await sheetOf(R1, `/portal/trade/bills/${creditNote.id}/invoice`));
    expect(cn).toMatchObject({ title: 'CREDIT NOTE', itcNote: null, meta: { numberLabel: 'Credit Note No.', number: creditNote.number, againstNote: expect.stringContaining(`Against ${sale2.number}`) } });
    // the bill of a sale is also reachable by its invoice id (the same paper as the sale's own route)
    expect(await sheetOf(R1, `/portal/trade/bills/${sale2.invoice.id}/invoice`)).toEqual(await sheetOf(R1, `/portal/trade/transfers/${sale2.id}/invoice`));
    // not another partner's bill, not a draft
    expect((await get(R2, `/portal/trade/bills/${bill.id}/invoice`)).status).toBe(404);
    expect((await get(D, `/portal/trade/bills/${bill.id}/invoice`)).status).toBe(404);
    expect((await get(R1, `/portal/trade/bills/${draft.id}/invoice`)).status).toBe(404);
    expect((await get(R1, '/portal/trade/bills/507f1f77bcf86cd799439011/invoice')).status).toBe(404);
    expect((await get(R1, '/portal/trade/bills/not-an-id/invoice')).status).toBe(422);
  });

  // ---------------------------------------------------------------- the PDF: the same paper, for print

  it('the PDF of a sale is the supplier format: the company\'s details, the partner\'s own, the bank line; inline, or a download; never cached', async () => {
    const r = await pdfOf(D, `/portal/trade/transfers/${sale1.id}/pdf`);
    expect(r.headers['content-type']).toBe('application/pdf');
    expect(r.headers['content-disposition']).toMatch(/^inline; filename="[A-Za-z0-9_-]+\.pdf"$/);
    expect(r.headers['cache-control']).toBe('private, no-store');
    expect(r.body.subarray(0, 5).toString()).toBe('%PDF-');
    const doc = readPdf(r.body);
    const all = texts(r.body);
    const has = (part) => all.some((t) => t.includes(part));
    for (const part of ['TAX INVOICE', 'Original Copy', 'Billed to', 'Shipped to', 'Grand Total', 'Receiver\'s Signature', 'Authorised Signatory', COMPANY.legalName, GSTIN.company, `CIN : ${CIN}`, `PAN : ${PAN.company}`, `Udyam No.:${UDYAM}`, `Tel. : ${COMPANY.phone} , ${COMPANY_EXTRA.altPhone}`, COMPANY.email, 'Tamil Nadu - 600099',
      DISTRIBUTOR.company, GSTIN.distributor, 'Sample Metro - 400099', sale1.number, 'Maharashtra (27)', 'A/C NO. 000011112222', 'IFSC MADE0000001', 'Goods once sold will not be taken back.', 'Sample City']) expect(has(part), part).toBe(true);
    expect(doc.pages[0].images.length).toBeGreaterThanOrEqual(3); // logo, signature, seal
    const dl = await pdfOf(D, `/portal/trade/transfers/${sale1.id}/pdf`, '?download=1');
    expect(dl.headers['content-disposition']).toMatch(/^attachment; filename="[A-Za-z0-9_-]+\.pdf"$/);
    expect((await get(D, `/portal/trade/transfers/${sale1.id}/pdf?download=2`)).status).toBe(422);
  });

  it('the old bills/:id/pdf path still answers and is the supplier format, the same paper as the new routes, whatever print template the company chose', async () => {
    const byBill = texts((await pdfOf(D, `/portal/trade/bills/${sale1.invoice.id}/pdf`)).body);
    expect(byBill).toEqual(expect.arrayContaining(['TAX INVOICE', 'Original Copy', 'Billed to', COMPANY.legalName]));
    const byTransfer = texts((await pdfOf(D, `/portal/trade/transfers/${sale1.id}/pdf`)).body);
    expect(byBill).toEqual(byTransfer);
    // the company's own print template is not the partner's business: the paper does not change with it
    for (const template of ['classic', 'modern', 'thermal', 'gst']) {
      ok(await api.put(`${V}/billing/settings`).set(org.auth).send({ template }));
      const r = await pdfOf(D, `/portal/trade/bills/${sale1.invoice.id}/pdf`);
      expect(texts(r.body), template).toEqual(byBill);
      expect((await pdfOf(D, `/portal/trade/transfers/${sale1.id}/pdf`)).headers['content-type']).toBe('application/pdf');
      expect(await sheetOf(D, `/portal/trade/transfers/${sale1.id}/invoice`), template).toMatchObject({ layout: 'supplier', title: 'TAX INVOICE' });
    }
    ok(await api.put(`${V}/billing/settings`).set(org.auth).send({ template: 'gst' }));
    // the bills route: a credit note prints as a credit note; download is honoured
    expect(texts((await pdfOf(R1, `/portal/trade/bills/${creditNote.id}/pdf`)).body)).toEqual(expect.arrayContaining(['CREDIT NOTE', creditNote.number]));
    expect((await pdfOf(R1, `/portal/trade/bills/${bill.id}/pdf`, '?download=1')).headers['content-disposition']).toMatch(/^attachment/);
  });

  // ---------------------------------------------------------------- what a partner is not given

  it('another partner\'s sale, a cancelled sale, a sale between two partners, an unknown sale: all 404, and a malformed id is refused; the routes are for distributors and dealers only', async () => {
    for (const end of ['invoice', 'pdf']) {
      const at = (id) => `/portal/trade/transfers/${id}/${end}`;
      expect((await get(R1, at(sale1.id))).status, `distributor's sale ${end}`).toBe(404); // the distributor's purchase, not this dealer's
      expect((await get(D, at(sale2.id))).status, `dealer's sale ${end}`).toBe(404);
      expect((await get(R1, at(sale5.id))).status, `other dealer's sale ${end}`).toBe(404);
      const cancelled = await get(R2, at(sale4.id));
      expect(cancelled.status, `cancelled ${end}`).toBe(404);
      expect(cancelled.body.error.message).toBe('This sale was cancelled, so it has no invoice');
      for (const who of [D, R1]) { // the distributor's own sale to its dealer, seen by both sides
        const r = await get(who, at(sale3.id));
        expect(r.status, `partner sale ${end}`).toBe(404);
        expect(r.body.error.message).toBe('This sale has no tax invoice');
      }
      expect((await get(R1, at('507f1f77bcf86cd799439011'))).status).toBe(404);
      expect((await get(R1, at('not-an-id'))).status).toBe(422);
      expect((await api.get(`${V}${at(sale2.id)}`)).status).toBe(401);
      expect((await get(org, at(sale2.id))).status, 'a staff login is not a partner').toBe(403);
    }
    expect((await get(D, `/portal/trade/bills/${sale3.id}/invoice`)).status).toBe(404); // a transfer id is not a bill id
    expect(ok(await get(R2, `/portal/trade/transfers/${sale5.id}/invoice`)).sheet.billedTo.name).toBe(RIVAL.company); // its own, for contrast
  });

  it('a vendor\'s login cannot open a partner\'s copy', async () => {
    const vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Vendor Z' }), 201);
    const add = ok(await api.post(`${V}/partners/vendor/${vendor.id}/logins`).set(org.auth).send({ name: 'Person at Vendor Z', email: `vz.${Date.now()}@example.com` }), 201);
    const token = ok(await api.post(`${V}/auth/accept-invite`).send({ token: new URL(add.devInviteLink).searchParams.get('token'), password: 'Passw0rd!' })).accessToken;
    for (const path of [`/portal/trade/transfers/${sale1.id}/invoice`, `/portal/trade/transfers/${sale1.id}/pdf`, `/portal/trade/bills/${sale1.invoice.id}/invoice`]) expect((await api.get(`${V}${path}`).set(bearer(token))).status, path).toBe(403);
  });

  it('a login with buying but no money opens the sale\'s invoice and PDF (the old defect), not the bills routes', async () => {
    const team = ok(await get(D, '/portal/team'));
    const sales = team.roles.find((r) => r.key === 'sales');
    const email = `sales.person.${Date.now()}@example.com`;
    const add = ok(await api.post(`${V}/portal/team`).set(D.auth).send({ name: 'Sales Person', email, roleId: sales.id }), 201);
    const who = { auth: bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token: new URL(add.devInviteLink).searchParams.get('token'), password: 'Passw0rd!' })).accessToken) };
    expect((await get(who, `/portal/trade/transfers/${sale1.id}/invoice`)).status).toBe(200);
    expect((await pdfOf(who, `/portal/trade/transfers/${sale1.id}/pdf`)).headers['content-type']).toBe('application/pdf');
    expect((await get(who, `/portal/trade/bills/${sale1.invoice.id}/invoice`)).status).toBe(403);
    expect((await get(who, `/portal/trade/bills/${sale1.invoice.id}/pdf`)).status).toBe(403);
  });

  it('confidential walk: no key or value of any partner copy holds a cost price, a note, an internal record id, another bank account, another customer or a signed link; the bank line is the one place of the document\'s own bank', async () => {
    const copies = [
      ['distributor sale', await sheetOf(D, `/portal/trade/transfers/${sale1.id}/invoice`)],
      ['dealer sale', await sheetOf(R1, `/portal/trade/transfers/${sale2.id}/invoice`)],
      ['other dealer sale', await sheetOf(R2, `/portal/trade/transfers/${sale5.id}/invoice`)],
      ['bill', await sheetOf(R1, `/portal/trade/bills/${bill.id}/invoice`)],
      ['credit note', await sheetOf(R1, `/portal/trade/bills/${creditNote.id}/invoice`)],
      ['staff preview', await sheetOf(A, `/partners/transfers/${sale1.id}/invoice`)],
    ];
    const forbidden = [NOTE, OTHER_BANK.accountNo, OTHER_BANK.ifsc, OTHER_BANK.bankName, String(COST_RUPEES), RIVAL.company, RIVAL.name, RIVAL.gstin, RIVAL.phone, RIVAL.email, ...secrets.map(String)];
    for (const [name, sheet] of copies) {
      const seen = { bank: [] };
      walk(sheet, 'sheet', (f) => {
        if (f.key) expect(f.key, `${name} ${f.path}`).not.toMatch(BAD_KEY);
        else {
          const v = f.value;
          if (typeof v === 'string') {
            for (const bad of forbidden) {
              // the second dealer's own copy is the one place its own company name belongs
              if (name === 'other dealer sale' && [RIVAL.company, RIVAL.name, RIVAL.gstin, RIVAL.phone, RIVAL.email].includes(bad)) continue;
              expect(v.includes(bad), `${name} ${f.path} holds "${bad}"`).toBe(false);
            }
            expect(v, `${name} ${f.path}`).not.toMatch(/^https?:|\/files\/|fileId/);
            if (v.includes(COMPANY_BANK.accountNo) || v.includes(COMPANY_BANK.ifsc)) seen.bank.push(f.path);
            if (v.startsWith('data:')) expect(v, f.path).toMatch(/^data:image\/png;base64,/);
          }
          if (typeof v === 'number') expect(v, `${name} ${f.path}`).not.toBe(COST_PAISE);
        }
      });
      // the company's own account number and IFSC appear in the bank line of the document and nowhere else
      expect(seen.bank.every((p) => p === 'sheet.bankLine'), `${name}: ${seen.bank}`).toBe(true);
    }
    // the same for the PDFs
    for (const [name, buf] of [['sale', (await pdfOf(D, `/portal/trade/transfers/${sale1.id}/pdf`)).body], ['bill', (await pdfOf(R1, `/portal/trade/bills/${bill.id}/pdf`)).body]]) {
      const text = texts(buf).join('\n');
      for (const bad of [NOTE, OTHER_BANK.accountNo, OTHER_BANK.ifsc, OTHER_BANK.bankName, String(COST_RUPEES), RIVAL.company, RIVAL.gstin]) expect(text.includes(bad), `${name} pdf holds "${bad}"`).toBe(false);
    }
  });

  it('a document that says "no bank details" prints no bank line and no account number anywhere', async () => {
    const none = ok(await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: dealerCustomerId, items: [line({ qty: 1, unitPrice: 100 })], bankAccountId: null }), 201);
    const r = ok(await get(R1, `/portal/trade/bills/${none.id}/invoice`));
    expect(r.sheet.bankLine).toBe('');
    expect(JSON.stringify(r.sheet)).not.toMatch(/000011112222|MADE0000001|000099998888/);
    expect(texts((await pdfOf(R1, `/portal/trade/bills/${none.id}/pdf`)).body).join('\n')).not.toMatch(/000011112222|MADE0000001|A\/C NO/);
  });

  it('the pictures are data URLs of the company\'s files: no stored-file id, no signed link, in the sheet', async () => {
    const r = await get(D, `/portal/trade/transfers/${sale1.id}/invoice`);
    const body = JSON.stringify(r.body);
    expect(body).not.toMatch(/"url"|fileId|\/files\/|sig=|https?:/);
    for (const id of ids.files) expect(body).not.toContain(id);
    expect(r.body.data.sheet.seller.logo.dataUrl).toBe(PNG_URL);
    expect(r.body.data.sheet.signatory.sign.dataUrl).toBe(PNG_URL);
    expect(r.body.data.sheet.signatory.seal.dataUrl).toBe(PNG_URL);
  });

  it('a stored document whose amounts do not add up is never printed: 500 in plain words, with no detail', async () => {
    const doc = await tenantRun(async () => await BillingDoc.findById(sale2.invoice.id).lean());
    await tenantRun(async () => await BillingDoc.updateOne({ _id: doc._id }, { $set: { 'totals.grandTotal': doc.totals.grandTotal + 1 } }));
    for (const path of [`/portal/trade/transfers/${sale2.id}/invoice`, `/portal/trade/transfers/${sale2.id}/pdf`, `/portal/trade/bills/${sale2.invoice.id}/pdf`]) {
      const r = await get(R1, path);
      expect(r.status, path).toBe(500);
      expect(r.body.error.message).toMatch(/do not add up/);
      expect(JSON.stringify(r.body)).not.toMatch(/"check"|grand|subtotal/);
    }
    await tenantRun(async () => await BillingDoc.updateOne({ _id: doc._id }, { $set: { 'totals.grandTotal': doc.totals.grandTotal } }));
    expect((await get(R1, `/portal/trade/transfers/${sale2.id}/invoice`)).status).toBe(200);
  });

  // ---------------------------------------------------------------- the company's staff: "the partner's copy" of a sale

  it('staff with billing access see the partner\'s copy exactly as the distributor sees it, and its PDF', async () => {
    const mine = ok(await get(D, `/portal/trade/transfers/${sale1.id}/invoice`));
    const staff = ok(await get(A, `/partners/transfers/${sale1.id}/invoice`));
    expect(staff.sheet).toEqual(mine.sheet);
    expect(staff.pdf).toBe(`/partners/transfers/${sale1.id}/pdf`);
    const pdf = await pdfOf(A, `/partners/transfers/${sale1.id}/pdf`);
    expect(pdf.headers['content-disposition']).toMatch(/^inline; filename="[A-Za-z0-9_-]+\.pdf"$/);
    expect(texts(pdf.body)).toEqual(texts((await pdfOf(D, `/portal/trade/transfers/${sale1.id}/pdf`)).body));
    expect(texts((await pdfOf(A, `/partners/transfers/${sale1.id}/pdf`, '?download=1')).body).length).toBeGreaterThan(20);
  });

  it('the staff preview is for company sales only and for people who may view billing', async () => {
    for (const end of ['invoice', 'pdf']) {
      expect((await get(A, `/partners/transfers/${sale3.id}/${end}`)).status, `partner sale ${end}`).toBe(404);
      expect((await get(A, `/partners/transfers/${sale4.id}/${end}`)).status, `cancelled ${end}`).toBe(404);
      expect((await get(A, `/partners/transfers/507f1f77bcf86cd799439011/${end}`)).status).toBe(404);
      expect((await get(A, `/partners/transfers/not-an-id/${end}`)).status).toBe(422);
      expect((await get(S1, `/partners/transfers/${sale1.id}/${end}`)).status, 'a technician may not view billing').toBe(403);
      expect((await get(D, `/partners/transfers/${sale1.id}/${end}`)).status, 'a partner login is closed out of staff routes').toBe(403);
      expect((await api.get(`${V}/partners/transfers/${sale1.id}/${end}`)).status).toBe(401);
    }
    const elsewhere = await newOrg('Elsewhere');
    expect((await get(elsewhere, `/partners/transfers/${sale1.id}/invoice`)).status).toBe(404);
  });

  it('the company\'s identity is read when the copy is made: a change of phone or terms shows in the next copy', async () => {
    ok(await api.patch(`${V}/settings/organization`).set(org.auth).send({ phone: '9000000099' }));
    expect((await sheetOf(D, `/portal/trade/transfers/${sale1.id}/invoice`)).seller.phones).toEqual(['9000000099', COMPANY_EXTRA.altPhone]);
    ok(await api.patch(`${V}/settings/organization`).set(org.auth).send({ phone: COMPANY.phone }));
  });

  it('the courier, docket and vehicle typed at dispatch fill the dispatch row the invoice left empty; what the document typed itself wins; a sale not dispatched has nothing to fill', async () => {
    // a packed sale: no shipment typed, the row stays empty
    const packed = (await sheetOf(R2, `/portal/trade/transfers/${sale5.id}/invoice`)).meta;
    expect(packed).toMatchObject({ transport: '', vehicleNo: '', grRrNo: '', grRrDate: '', station: '', eWayBillNo: '' });
    // a new sale, dispatched with a courier, a docket and a vehicle
    const sale6 = await sellTo(d1);
    ok(await api.post(`${V}/partners/transfers/${sale6.id}/dispatch`).set(org.auth).send({ courier: 'Speedy Logistics', docket: 'DK-77', vehicle: 'TN01AB1234' }));
    const day = (await sheetOf(R1, `/portal/trade/transfers/${sale6.id}/invoice`)).meta;
    expect(day).toMatchObject({ transport: 'Speedy Logistics', grRrNo: 'DK-77', vehicleNo: 'TN01AB1234', station: '', eWayBillNo: '' });
    expect(day.grRrDate).toBe(day.date); // the day the parcel went
    // the three readers agree: the dealer by the sale, by the bill, and the company's staff preview
    expect((await sheetOf(R1, `/portal/trade/bills/${sale6.invoice.id}/invoice`)).meta).toEqual(day);
    expect((await sheetOf(A, `/partners/transfers/${sale6.id}/invoice`)).meta).toEqual(day);
    // and the paper: the PDF carries the same words
    const words = texts((await pdfOf(R1, `/portal/trade/transfers/${sale6.id}/pdf`)).body);
    for (const w of ['Speedy Logistics', 'DK-77', 'TN01AB1234']) expect(words, w).toContain(w);
    // a box the invoice itself has typed is never overwritten; the others are still filled
    await tenantRun(async () => await BillingDoc.updateOne({ _id: sale6.invoice.id }, { $set: { 'dispatch.dispatchedThrough': 'Own Transport' } }));
    const own = (await sheetOf(R1, `/portal/trade/transfers/${sale6.id}/invoice`)).meta;
    expect(own).toMatchObject({ transport: 'Own Transport', grRrNo: 'DK-77', vehicleNo: 'TN01AB1234' });
    await tenantRun(async () => await BillingDoc.updateOne({ _id: sale6.invoice.id }, { $set: { 'dispatch.dispatchDocNo': 'OWN-9' } }));
    const typed = (await sheetOf(R1, `/portal/trade/transfers/${sale6.id}/invoice`)).meta;
    expect(typed).toMatchObject({ transport: 'Own Transport', grRrNo: 'OWN-9', vehicleNo: 'TN01AB1234' });
    expect(typed.grRrDate).toBe(''); // the parcel's date belongs to the shipment's docket: it is not put beside a docket the invoice typed itself
  });
});

describe('the module is mounted once and only its own routes are new', () => {
  it('the five routes exist and the old bills/:id/pdf is still registered once', async () => {
    const paths = router.stack.filter((l) => l.route).flatMap((l) => Object.keys(l.route.methods).map((m) => `${m.toUpperCase()} ${l.route.path}`));
    for (const p of ['GET /portal/trade/transfers/:id/invoice', 'GET /portal/trade/transfers/:id/pdf', 'GET /portal/trade/bills/:id/invoice', 'GET /partners/transfers/:id/invoice', 'GET /partners/transfers/:id/pdf']) expect(paths.filter((x) => x === p), p).toHaveLength(1);
    expect(paths.filter((x) => x === 'GET /portal/trade/bills/:id/pdf')).toHaveLength(1);
  });
});
