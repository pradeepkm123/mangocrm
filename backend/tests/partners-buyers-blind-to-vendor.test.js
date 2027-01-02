import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import { modules } from '../src/modules/index.js';
import { COMPANY, COMPANY_BANK, COMPANY_EXTRA, DEALER, DISTRIBUTOR, VENDOR, VENDOR_IDENTITY } from './fixtures/supplier-made-up.js';
import { readPdf } from './pdf-read.js';

/**
 * The company buys from a vendor and sells the goods on to a distributor and a dealer, and those two must never learn who the vendor is
 * (the flow is blind from both sides: the owner's story in frontend/e2e/vendor-story.spec.ts ends with "the buyers see nothing of the vendor").
 * procure-vendor-confidentiality.test.js holds the vendor's side (it never sees a buyer or a price, docs/VENDOR_SCM_PLAN.md decision 6); this holds
 * the buyers' side, for every read route and not only the pages the story opens.
 *
 * The walk: every GET route under /portal that is not the vendor's own is found from the modules' own routers (so a route added tomorrow is walked
 * without anyone remembering it), called as the distributor and as the dealer with real ids of their own records (and as a PDF or a CSV where the
 * route has one), and every answer is scanned for the vendor's name, company, contact person, phones, e-mail, GSTIN, PAN, CIN, Udyam, address,
 * bank account, IFSC, UPI id, notes, brand, its people's names and e-mail, its invoice, courier and file, the ids of its records, and the company's
 * own cost of the goods; and for any key that names a vendor or a cost. The vendor here is filled in on every field it has (made-up data only).
 * The scan is proved on a plant, and the vendor's own places are refused to both buyers.
 *
 * What the scan does NOT judge: a word the company typed itself. A product called after the vendor ("RamCO Camera") is the company's own name for
 * it and stands on every buyer's stock and report pages whatever the system does; here no such product exists, and the test says so (the company's
 * catalogue is read for it), so a hit is always the system's doing.
 */
useTestApp();

const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
let seq = 0;
async function login(org, path, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${(seq += 1)}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/${path}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { id: add.login.id, email, auth: bearer(acc.accessToken) };
}
const binary = (req) => req.buffer(true).parse((res, cb) => { const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => cb(null, Buffer.concat(c))); });
const pdfText = (buf) => readPdf(buf).pages.flatMap((p) => p.texts.map((t) => t.s)).join(' | ');
/** Any answer, read the way the scan reads it: a PDF as its text, JSON as JSON, anything else as text. */
async function read(who, url) {
  const res = await binary(api.get(`${V}${url}`).set(who.auth));
  const type = res.headers['content-type'] || '';
  const buf = Buffer.isBuffer(res.body) ? res.body : Buffer.from(JSON.stringify(res.body ?? ''));
  if (/pdf/.test(type)) return { status: res.status, type, json: null, text: pdfText(buf) };
  const text = buf.toString('utf8');
  let json = null;
  try { json = JSON.parse(text); } catch { /* text, not JSON */ }
  return { status: res.status, type, json, text };
}

// ---------------------------------------------------------------------------------------------
// The scan
// ---------------------------------------------------------------------------------------------
const HEX24 = /^[a-f\d]{24}$/i;
/** Keys that would name a vendor, its order or the company's cost of the goods, whatever their value (a buyer's own records have none of these). */
const BAD_KEY = /^(vendor|vendorId|vendorName|vendorCompany|vendorSnapshot|vendorState|vendorInvoice|purchasePrice|purchaseGross|purchaseInclGst|costPrice|landedCost|purchaseOrder|purchaseOrderId|shipments|acceptedByName|usualVendor)$/i;
const escape = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A trace is found as a whole token: the vendor's PAN inside its GSTIN is the GSTIN, which is looked for on its own. */
const has = (text, t) => new RegExp(`(^|[^a-z0-9])${escape(t)}($|[^a-z0-9])`).test(text);

function scan(value, want) {
  const hits = [];
  const walk = (v, at) => {
    if (v == null) return;
    if (typeof v === 'string') {
      if (HEX24.test(v)) { if (want.ids.has(v.toLowerCase())) hits.push(`${at} is the id of a vendor record (${v})`); return; }
      const low = v.toLowerCase();
      for (const t of want.strings) if (has(low, t)) hits.push(`${at} contains “${t}”`);
      for (const id of want.ids) if (low.includes(id)) hits.push(`${at} holds the id of a vendor record (${id})`); // inside a link or a longer text
      return;
    }
    if (typeof v === 'number') { if (want.numbers.has(v)) hits.push(`${at} is the company's cost of the goods or the vendor's bill (${v})`); return; }
    if (typeof v !== 'object') return;
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${at}[${i}]`)); return; }
    for (const [k, x] of Object.entries(v)) {
      if (want.keys && BAD_KEY.test(k)) hits.push(`${at}.${k} is a key that names a vendor or a cost`);
      walk(x, `${at}.${k}`);
    }
  };
  walk(value, '$');
  return hits;
}

/** Routes of every module whose path starts with a prefix: found by giving each module a router that only writes down what is asked of it. */
function routesUnder(prefix) {
  const found = [];
  const recorder = new Proxy({}, {
    get: (_t, method) => (path, ..._handlers) => { if (typeof path === 'string' && ['get', 'post', 'put', 'patch', 'delete'].includes(method)) found.push({ method: method.toUpperCase(), path }); return recorder; },
  });
  for (const m of modules) m.routes?.(recorder);
  return found.filter((r) => r.path.startsWith(prefix));
}

// ---------------------------------------------------------------------------------------------
// The vendor, filled in on every field it has
// ---------------------------------------------------------------------------------------------
const ACME = {
  ...VENDOR,
  ...VENDOR_IDENTITY,
  name: 'Acme Traders',
  company: 'Acme Traders Private Limited',
  contactPerson: 'Meera Acme',
  // The vendor's own bank, in words and numbers that no other party of these tests has (the fixtures' bank name is also the company's).
  bank: { holder: 'Acme Traders Private Limited', accountNo: '000033334444', ifsc: 'MADE0000002', bankName: 'Acme Side Bank', branch: 'Acme Side Branch', upiId: 'acme.traders@acmeside' },
  invoiceBankLine: 'Acme Side Bank, Acme Side Branch, A/C NO. 000033334444, IFSC MADE0000002',
  invoiceTerms: 'Acme terms: interest at 18% a year is charged on late payment.',
  notes: 'Pays on the fifth; ask for Mr Rao in accounts',
  brands: ['Acme Vision'],
  creditDays: 30,
  creditLimit: 500000,
  warrantyMonths: 12,
};
/** The company's own cost of the goods, rupees a unit (a figure no sale of these tests can make by chance), and what six units come to. */
const COST = { unit: 1234, six: 7404, gst: 1332.72, total: 8736.72 };
const SERIALS = ['AT-001', 'AT-002', 'AT-003', 'AT-004', 'AT-005', 'AT-006'];
/** The company's own customer who bought one unit straight from it. */
const CUSTOMER_END = { name: 'Lakshmi Traders', phone: '9840079006', email: 'lakshmi@traders.example', address: '9 Temple Road, Salem' };
const inDays = (n) => new Date(Date.now() + 5.5 * 36e5 + n * 864e5).toISOString().slice(0, 10);

describe('the distributor and the dealer never learn who the vendor is', () => {
  let org, vendor, vendorLogin, cam, order, shipment, invoiceFile, receipt, claim, bill;
  let distP, dealerP, dist, dealer, distTransfer, dealerTransfer, toDealerFromDist;
  let vendorPartnerId;
  const want = { strings: [], ids: new Set(), numbers: new Set(), keys: true };

  beforeAll(async () => {
    org = await newOrg('Buyers blind');
    await setOrgPlan(org, 'enterprise');
    // The company's own identity and bank: a buyer's invoice prints them, and they are not the vendor's.
    ok(await api.patch(`${V}/settings/organization`).set(org.auth).send({ ...COMPANY, ...COMPANY_EXTRA }));
    ok(await api.post(`${V}/billing/accounts`).set(org.auth).send({ name: 'Made Up Bank Current', kind: 'bank', bankName: 'Made Up Bank', accountNo: COMPANY_BANK.accountNo, ifsc: COMPANY_BANK.ifsc, isDefault: true }), 201);
    ok(await api.put(`${V}/billing/settings`).set(org.auth).send({ banks: [COMPANY_BANK], jurisdiction: 'Sample City', terms: { invoice: 'Goods once sold will not be taken back.', challan: 'Received in good condition.' } }));

    vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send(ACME), 201);
    vendorLogin = await login(org, `vendor/${vendor.id}`, 'Meera at Acme');
    vendorPartnerId = String(ok(await api.get(`${V}/auth/me`).set(vendorLogin.auth)).partner.id);
    // The goods name this vendor as their usual one, and carry the company's cost.
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Dome Camera', hsn: '85258900', price: 4987, purchasePrice: COST.unit, gstRate: 18, trackStock: true, openingStock: 0, vendorId: vendor.id, description: 'Indoor dome camera, 2 MP' }), 201);

    // The buyers: a distributor and a dealer of it, each with every detail of its own and a login.
    const cd = ok(await api.post(`${V}/customers`).set(org.auth).send(DISTRIBUTOR), 201);
    const ce = ok(await api.post(`${V}/customers`).set(org.auth).send(DEALER), 201);
    distP = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: cd.id, kind: 'distributor' }), 201);
    dealerP = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: ce.id, kind: 'dealer' }), 201);
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: distP.id, dealerId: dealerP.id }), 201);
    dist = { ...(await login(org, `network/${distP.id}`, 'Person at the distributor')), key: 'distributor' };
    dealer = { ...(await login(org, `network/${dealerP.id}`, 'Person at the dealer')), key: 'dealer' };

    // The vendor's order, invoice, courier, receipt with a damaged unit, claim and bill (as procure-vendor-confidentiality.test.js makes them).
    order = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, terms: 'credit', items: [{ productId: cam.id, qty: 6, unitPrice: COST.unit, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${order.id}/accept`).set(vendorLogin.auth));
    invoiceFile = ok(await api.post(`${V}/portal/vendor/files`).set(vendorLogin.auth).attach('file', Buffer.from('%PDF-1.4\n% invoice\n'), { filename: 'AT-INV-1.pdf', contentType: 'application/pdf' }), 201);
    const shipped = ok(await api.post(`${V}/portal/vendor/orders/${order.id}/dispatch`).set(vendorLogin.auth).send({
      carrier: 'Blue Dart', trackingNo: 'BD-9001-77', expectedOn: '2099-01-01', lines: [{ lineId: order.items[0].id, qty: 6, serials: SERIALS }],
      invoiceNo: 'AT/26-27/0001', invoiceDate: new Date().toISOString().slice(0, 10), invoiceAmount: COST.total, fileIds: [invoiceFile.id],
    }));
    shipment = shipped.shipments[0];
    ok(await api.post(`${V}/portal/vendor/orders/${order.id}/shipments/${shipment.id}/status`).set(vendorLogin.auth).send({ status: 'in_transit', note: 'At the Hosur hub' }));
    receipt = ok(await api.post(`${V}/procure/orders/${order.id}/receive`).set(org.auth).send({ shipmentId: shipment.id, inspection: true, items: [{ lineId: order.items[0].id, qty: 6, serials: SERIALS }] })).receipts[0];
    ok(await api.post(`${V}/procure/receipts/${receipt.id}/inspect`).set(org.auth).send({ units: [...SERIALS.slice(0, 5).map((s) => ({ serial: s, result: 'passed' })), { serial: 'AT-006', result: 'damaged', reason: 'Cracked dome' }] }));
    claim = ok(await api.post(`${V}/procure/claims`).set(org.auth).send({ receiptId: receipt.id, kind: 'damage', lines: [{ lineId: order.items[0].id, serials: ['AT-006'] }], note: 'Cracked dome on arrival' }), 201);
    ok(await api.post(`${V}/portal/vendor/claims/${claim.id}/answer`).set(vendorLogin.auth).send({ answer: 'acknowledged', note: 'We will replace it' }));
    bill = ok(await api.post(`${V}/procure/orders/${order.id}/bill`).set(org.auth).send({}), 201);
    // A message and a request for credit between the company and the vendor, and a request for quotation.
    ok(await api.post(`${V}/conversations`).set(org.auth).send({ to: { kind: 'partner', id: vendorPartnerId }, subject: 'Next order', text: 'Please confirm the dates.' }), 201);
    ok(await api.post(`${V}/procure/vendors/${vendor.id}/credit-requests`).set(org.auth).send({ additional: 20000, reason: 'A big job' }), 201);
    ok(await api.post(`${V}/procure/requests`).set(org.auth).send({ vendorId: vendor.id, askVendor: true, neededBy: inDays(10), items: [{ productId: cam.id, qty: 10 }] }), 201);
  });

  it('what the buyers must never see is written down from the vendor\'s own records, and the company has no product named after it', async () => {
    // Every word the vendor's record holds (its bank account number only in the full form the company typed).
    for (const w of [
      ACME.name, ACME.company, ACME.contactPerson, ACME.phone, ACME.phone2, ACME.email, ACME.gstin, ACME.pan, ACME.cin, ACME.udyam, ACME.pincode, ACME.city,
      '4 vendor lane', 'made up layout', ACME.bank.accountNo, ACME.bank.ifsc, ACME.bank.bankName, ACME.bank.branch, ACME.bank.upiId, ACME.invoiceTerms, ACME.notes, ...ACME.brands,
      'acme', 'meera', 'mr rao', 'acme.traders@acmeside',
      'Meera at Acme', vendorLogin.email,
      'AT/26-27/0001', 'BD-9001-77', 'Blue Dart', 'AT-INV-1', 'At the Hosur hub', 'Cracked dome on arrival', 'We will replace it', 'Please confirm the dates', 'A big job',
      `${COST.unit.toLocaleString('en-IN')}.00`, '7,404.00', '8,736.72', '1,332.72',
    ]) want.strings.push(String(w).toLowerCase());
    for (const id of [vendor.id, vendorLogin.id, vendorPartnerId, order.id, order.items[0].id, shipment.id, invoiceFile.id, receipt.id, claim.id, bill.id || bill._id].filter(Boolean)) want.ids.add(String(id).toLowerCase());
    for (const n of [COST.unit, COST.unit * 100, COST.six, COST.six * 100, COST.gst, Math.round(COST.gst * 100), COST.total, Math.round(COST.total * 100)]) want.numbers.add(n);
    expect(want.strings.every((s) => s && s.length > 2)).toBe(true);
    expect(want.strings.length).toBeGreaterThan(35);
    expect(want.ids.size).toBeGreaterThanOrEqual(9);

    // The company's own catalogue has nothing called after the vendor (that would be the company's word, not the system's).
    const named = ok(await api.get(`${V}/products?q=acme`).set(org.auth));
    expect(named).toEqual([]);
    expect(ok(await api.get(`${V}/products?q=Dome`).set(org.auth)).map((p) => p.name)).toEqual(['Dome Camera']);
  });

  it('the company sells the vendor\'s units to the distributor and the dealer, who sells on to its customer; the distributor sells to its dealer; orders, a return, a claim, a payment and a message follow', async () => {
    distTransfer = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: distP.id, lines: [{ productId: cam.id, qty: 2, rate: 4987, serials: ['AT-001', 'AT-002'] }] }), 201);
    dealerTransfer = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: dealerP.id, lines: [{ productId: cam.id, qty: 2, rate: 4987, serials: ['AT-003', 'AT-004'] }] }), 201);
    for (const t of [distTransfer, dealerTransfer]) ok(await api.post(`${V}/partners/transfers/${t.id}/dispatch`).set(org.auth).send({ courier: 'Road transport' }));
    ok(await api.post(`${V}/portal/trade/transfers/${distTransfer.id}/receive`).set(dist.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${dealerTransfer.id}/receive`).set(dealer.auth).send({}));
    // The dealer sells one to a customer of its own; the company bills another customer directly.
    ok(await api.post(`${V}/portal/trade/retail`).set(dealer.auth).send({
      customer: { name: 'Meenakshi Sundaram', phone: '9840079005', email: 'meenakshi@sundaram.example', address: '22 Lake View Lane, Coimbatore' },
      lines: [{ productId: cam.id, qty: 1, rate: 5999, serials: ['AT-003'] }],
    }), 201);
    const end = ok(await api.post(`${V}/customers`).set(org.auth).send(CUSTOMER_END), 201);
    ok(await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: end.id, items: [{ name: 'Dome Camera', qty: 1, unitPrice: 4987, gstRate: 18, description: 'Serial no: AT-005' }] }), 201);
    // The distributor sells one of its two on to its dealer, who receives it; the dealer pays on account.
    toDealerFromDist = ok(await api.post(`${V}/portal/trade/sales`).set(dist.auth).send({ buyerId: dealerP.id, lines: [{ productId: cam.id, qty: 1, rate: 5200, serials: ['AT-002'] }] }), 201);
    ok(await api.post(`${V}/portal/trade/sales/${toDealerFromDist.id}/dispatch`).set(dist.auth).send({ courier: 'Road transport' }));
    ok(await api.post(`${V}/portal/trade/transfers/${toDealerFromDist.id}/receive`).set(dealer.auth).send({}));
    ok(await api.post(`${V}/portal/trade/payments`).set(dist.auth).send({ buyerId: dealerP.id, amount: 1000, mode: 'UPI', reference: 'UPI-411100005555' }), 201);
    // An order to the company, a return of one unit, a warranty claim on the unit the dealer sold (the company's desk accepts it).
    ok(await api.post(`${V}/portal/trade/orders`).set(dealer.auth).send({ lines: [{ productId: cam.id, qty: 3 }], note: 'Needed before the festival' }), 201);
    ok(await api.post(`${V}/portal/trade/orders`).set(dist.auth).send({ lines: [{ productId: cam.id, qty: 5 }] }), 201);
    ok(await api.post(`${V}/portal/trade/returns`).set(dealer.auth).send({ transferId: dealerTransfer.id, reason: 'Wrong model', lines: [{ productId: cam.id, qty: 1, serials: ['AT-004'] }] }), 201);
    const wc = ok(await api.post(`${V}/portal/trade/claims`).set(dealer.auth).send({ serial: 'AT-003', problem: 'No picture at night' }), 201);
    ok(await api.post(`${V}/partners/claims/${wc.id}/accept`).set(org.auth).send({}));
    ok(await api.post(`${V}/conversations`).set(org.auth).send({ to: { kind: 'partner', id: distP.id }, subject: 'Your new stock', text: 'Please confirm the delivery.' }), 201);
    // Each buyer has its own invoice and stock, so that the routes below answer with something.
    expect(ok(await api.get(`${V}/portal/trade/bills`).set(dist.auth)).items.length).toBeGreaterThan(0);
    expect(ok(await api.get(`${V}/portal/trade/stock`).set(dealer.auth)).items.length).toBeGreaterThan(0);
  });

  /** The ids of each buyer's own records, for the parameters of the routes it may call. */
  async function idsOf(who) {
    const items = async (path) => { const r = await read(who, path); return r.status === 200 ? (r.json?.data?.items || []) : []; };
    const month = new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 7);
    const reports = await read(who, '/portal/trade/business-reports');
    return {
      transfers: [...new Set([...(await items('/portal/trade/purchases')), ...(await items('/portal/trade/sales'))].map((x) => x.id))],
      bills: (await items('/portal/trade/bills')).map((x) => x.id),
      dealers: (await items('/portal/trade/dealers')).map((x) => x.dealer.id),
      'dealer-retail': (await items('/portal/trade/dealer-retail')).map((x) => x.id),
      retail: (await items('/portal/trade/retail')).map((x) => x.id),
      serials: SERIALS.slice(0, 4),
      months: [month],
      'business-reports': (reports.json?.data?.reports || []).map((r) => r.key),
      'payment-checks': (await items('/portal/trade/payment-checks')).map((x) => x.id),
      messages: (await items('/portal/messages')).map((x) => x.id),
      lists: (await items('/portal/pricing/lists')).map((x) => x.id),
      catalog: (await items('/portal/trade/catalog')).map((x) => x.id),
    };
  }

  it('every GET route under /portal that is not the vendor\'s, walked as the distributor and as the dealer with real ids: not one answer (JSON, PDF or CSV) shows the vendor', async () => {
    const routes = routesUnder('/portal').filter((r) => r.method === 'GET' && !r.path.startsWith('/portal/vendor'));
    expect(routes.length).toBeGreaterThanOrEqual(40); // the walk is not empty
    const hits = [];
    const walked = [];
    for (const who of [dist, dealer]) {
      const ids = await idsOf(who);
      for (const r of routes) {
        // A path parameter of a kind not known here must be taught to this walk: a new kind of record is a new place to leak.
        const missing = [];
        const urls = [];
        const params = [...r.path.matchAll(/\/([a-z-]+)\/:(\w+)/g)];
        if (!params.length) urls.push(r.path);
        else {
          const [, coll] = params[0];
          if (params.length > 1 || !(coll in ids)) missing.push(`${coll}/:${params[0][2]}`);
          // Two of each kind of record; every report and every serial number the story made (they are few and each is a different place to leak).
          else for (const id of (ids[coll].length ? ids[coll] : ['000000000000000000000000']).slice(0, coll === 'business-reports' || coll === 'serials' ? 20 : 2)) urls.push(r.path.replace(/:\w+/, id));
        }
        expect(missing, `GET ${r.path}: teach this walk where to find ${missing.join(', ')}`).toEqual([]);
        for (const url of urls) {
          // The CSV of a report and the printed ledger are read too.
          const variants = /business-reports\/[^/]+$/.test(url) ? [url, `${url}?format=csv`] : [url];
          for (const v of variants) {
            const res = await read(who, v);
            walked.push(`${who.key} GET ${v} → ${res.status}`);
            if (res.status >= 500) hits.push(`${who.key} GET ${v} answered ${res.status}`);
            for (const h of scan(res.json ?? res.text, want)) hits.push(`${who.key} GET ${v}: ${h}`);
          }
        }
      }
    }
    expect(hits).toEqual([]);
    const okWalks = walked.filter((w) => / → 200$/.test(w));
    // The routes a buyer uses every day each answered with data, for both buyers.
    for (const must of ['/portal/me', '/portal/trade/summary', '/portal/trade/stock', '/portal/trade/units', '/portal/trade/bills', '/portal/trade/purchases', '/portal/trade/catalog', '/portal/trade/reports', '/portal/trade/statement', '/portal/trade/claims', '/portal/trade/orders', '/portal/trade/returns', '/portal/trade/payments', '/portal/trade/business-reports', '/portal/trade/ledger/months', '/portal/rewards', '/portal/finance/credit', '/portal/messages']) {
      for (const who of ['distributor', 'dealer']) expect(okWalks, `${who} ${must}`).toContain(`${who} GET ${must} → 200`);
    }
    expect(okWalks.length).toBeGreaterThan(80);
    // The papers: the company's invoice to each buyer as a PDF, and its ledger.
    expect(okWalks.some((w) => /\/bills\/[a-f\d]{24}\/pdf/.test(w))).toBe(true);
    expect(okWalks.some((w) => /\/transfers\/[a-f\d]{24}\/pdf/.test(w))).toBe(true);
    expect(okWalks.some((w) => /\/ledger\/pdf/.test(w))).toBe(true);
  }, 180_000); // a hundred and more requests, the PDFs among them: past the usual 30 s on a busy machine

  it('and the same through the places a buyer\'s login reaches besides its own routes: notifications, its account and sessions; and the serial\'s journey has no vendor in it', async () => {
    const hits = [];
    for (const who of [dist, dealer]) {
      for (const p of ['/notifications', '/notifications/unread-count', '/auth/me', '/auth/sessions']) {
        const res = await read(who, p);
        expect(res.status, `${who.key} ${p}`).toBeLessThan(500);
        for (const h of scan(res.json ?? res.text, want)) hits.push(`${who.key} ${p}: ${h}`);
      }
      // The journey of a serial number the buyer holds: where it is and what happened to it, and never that a vendor listed it.
      const serial = who === dist ? 'AT-001' : 'AT-003';
      const journey = await read(who, `/portal/trade/serials/${serial}`);
      expect(journey.status).toBe(200);
      expect(journey.text.toLowerCase()).toContain(serial.toLowerCase());
      expect(journey.text.toLowerCase(), `${who.key}'s journey of ${serial} speaks of a vendor`).not.toMatch(/vendor|supplier invoice|purchase order/);
    }
    expect(hits).toEqual([]);
  });

  it('the vendor\'s own places are not the buyers\': its overview, stock, sales-through, claims, credit, bills and invoices answer no to a distributor, a dealer and the company\'s staff', async () => {
    const routes = routesUnder('/portal/vendor').filter((r) => r.method === 'GET');
    expect(routes.map((r) => r.path)).toContain('/portal/vendor/dashboard'); // the overview is among them
    for (const who of [dist, dealer]) {
      for (const r of routes) {
        const path = r.path.replace(/:\w+/g, '000000000000000000000000');
        const res = await api.get(`${V}${path}`).set(who.auth);
        expect(res.status, `${who.key} GET ${path}`).toBe(403);
        expect(scan(res.body, want), `${who.key} GET ${path}`).toEqual([]);
      }
    }
    // The company's own staff are refused on the portal as a whole.
    expect((await api.get(`${V}/portal/vendor/dashboard`).set(org.auth)).status).toBe(403);
    expect((await api.get(`${V}/portal/vendor/dashboard`)).status).toBe(401);
    // The vendor itself reads its overview, and it is clean of the buyers and of what the company sold the goods for (the other guard walks it with real sales).
    const mine = await api.get(`${V}/portal/vendor/dashboard`).set(vendorLogin.auth);
    expect(mine.status).toBe(200);
    expect(mine.body.data.sales.totals.sent).toBeGreaterThan(0); // it has sales-through to show, so the block is read
    const sale = { strings: ['summit', 'corner dealer', 'sundaram', 'lakshmi', 'meenakshi', '4,987', '5,999', '5,200', '9000000041', '9000000051'], ids: new Set([distP.id, dealerP.id, distTransfer.id, dealerTransfer.id, toDealerFromDist.id].map((x) => String(x).toLowerCase())), numbers: new Set([498700, 4987, 599900, 5999, 520000, 5200, 997400, 1176932]), keys: false };
    expect(scan(mine.body, sale)).toEqual([]);
  });
});

// The scan must be able to fail: each kind of trace it looks for, planted in an answer, is found (and a lookalike is not).
describe('the scan itself', () => {
  const plant = { strings: ['acme traders', '9000000021', 'at/26-27/0001'], ids: new Set(['6b37871370a7b874f7b12950']), numbers: new Set([123400]), keys: true };
  it('finds a name, a phone, a document number, an id (alone or inside a link), a cost and a key that names a vendor, wherever they sit', () => {
    const hits = scan({ data: { items: [{ note: 'Supplied by ACME Traders' }, { ref: 'AT/26-27/0001' }], vendorName: 'x', link: '/portal/orders/6b37871370a7b874f7b12950', deep: { a: [{ id: '6b37871370a7b874f7b12950', cost: 123400, call: 'call 9000000021' }] } } }, plant);
    expect(hits.length).toBe(7); // the name, the number, the key, the id in a link, the id alone, the cost, the phone
  });
  it('finds a word in a PDF\'s or a CSV\'s text as well, and does not mistake a buyer\'s own numbers for the vendor\'s', () => {
    expect(scan('Invoice | Supplied by Acme Traders | Total', plant)).toHaveLength(1);
    expect(scan({ number: 'PR/2026-27/0001', qty: 1234, total: 118000, phone: '9000000041' }, plant)).toEqual([]);
  });
});
