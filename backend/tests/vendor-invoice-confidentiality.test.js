import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { modules } from '../src/modules/index.js';
import { ruleFor } from '../src/modules/partners/staff.js';
import { PURCHASING_AUDIT_ACTIONS } from '../src/modules/procure/audit-scope.js';
import { COMPANY, COMPANY_BANK, COMPANY_EXTRA, CIN, CUSTOMERS, DEALER, DISTRIBUTOR, GSTIN, PAN, UDYAM, VENDOR, VENDOR_IDENTITY, VENDOR_SAME_STATE } from './fixtures/supplier-made-up.js';
import { solidPng } from './png-fixture.js';
import { readPdf } from './pdf-read.js';

useTestApp();

/**
 * The vendor's own tax invoice shows the vendor the company only as "Billed to" and "Shipped to" (the company's name, address, state, GSTIN,
 * phone and e-mail: what a tax invoice needs of its buyer). It must never show the vendor who the company sells to or at what price, the
 * company's bank, PAN, CIN or Udyam number, or another vendor's invoice. Made-up company, vendors and buyers only.
 *
 * The walk: every route of the invoice of a dispatch under /portal/vendor is found from the modules' own routers (so a route added tomorrow
 * is walked without anyone remembering it), called as the vendor with real ids, and every JSON answer and every PDF is scanned for the
 * buyers' names, phones, e-mails, GSTINs, addresses, document numbers, the sale price, the company's account number and IFSC, its PAN, CIN
 * and Udyam number, and for any key that names a buyer or a price. The scan is proved on a plant.
 */
const V = '/api/v1';
const bearer = (t) => ({ Authorization: `Bearer ${t}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const today = () => new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 10);
const binary = (req) => req.buffer(true).parse((res, cb) => { const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => cb(null, Buffer.concat(c))); });
const pdfText = (buf) => readPdf(buf).pages.flatMap((p) => p.texts.map((t) => t.s)).join(' | ');
let seq = 0;
async function login(org, path, name) {
  const add = ok(await api.post(`${V}/partners/${path}/logins`).set(org.auth).send({ name, email: `${name.toLowerCase().replace(/\W+/g, '.')}.${(seq += 1)}.${Date.now()}@example.com` }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  return { id: add.login.id, auth: bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' })).accessToken) };
}

// ---------------------------------------------------------------------------------------------
// The scan
// ---------------------------------------------------------------------------------------------
const HEX24 = /^[a-f\d]{24}$/i;
/** Keys that would name a buyer or a price whatever their value (a vendor's own record has none of these). */
const BAD_KEY = /^(buyer|buyerId|buyerName|customer|customerId|customerName|customerSnapshot|dealer|dealerId|dealerName|distributor|distributorId|distributorName|margin|retailSale|retailSaleId|transferId|saleId|sellerId|endCustomer)$/i;
const escape = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A trace is found as a whole token: the company's PAN inside a GSTIN (which the vendor rightly holds) is not the PAN on its own. */
const has = (text, t) => new RegExp(`(^|[^a-z0-9])${escape(t)}($|[^a-z0-9])`).test(text);

function scan(json, want) {
  const hits = [];
  const walk = (v, at) => {
    if (v == null) return;
    if (typeof v === 'string') {
      if (HEX24.test(v)) { if (want.ids.has(v.toLowerCase())) hits.push(`${at} is the id of a sale record (${v})`); return; }
      const low = v.toLowerCase();
      for (const t of want.strings) if (has(low, t)) hits.push(`${at} contains “${t}”`);
      return;
    }
    if (typeof v === 'number') { if (want.numbers.has(v)) hits.push(`${at} is the sale price or a total of it (${v})`); return; }
    if (typeof v !== 'object') return;
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${at}[${i}]`)); return; }
    for (const [k, x] of Object.entries(v)) {
      if (want.keys && BAD_KEY.test(k)) hits.push(`${at}.${k} is a key that names a buyer or a price`);
      walk(x, `${at}.${k}`);
    }
  };
  walk(json, '$');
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

describe('what the vendor\'s own invoice shows the vendor, and nobody else', () => {
  let org, vendorA, vendorB, a, b, dist, dealerLogin, technician, sales, cam, order, shipment, url, qr, pdfOfA;
  const B = {}; // the buyers and what was sold to them
  const forbidden = { strings: [], ids: new Set(), numbers: new Set(), keys: true };

  beforeAll(async () => {
    org = await newOrg('Invoice confidentiality');
    await setOrgPlan(org, 'enterprise');
    technician = await addMember(org, 'technician');
    sales = await addMember(org, 'sales_executive');
    ok(await api.patch(`${V}/settings/organization`).set(org.auth).send({ ...COMPANY, ...COMPANY_EXTRA }));
    ok(await api.post(`${V}/billing/accounts`).set(org.auth).send({ name: 'Made Up Bank Current', kind: 'bank', bankName: 'Made Up Bank', accountNo: COMPANY_BANK.accountNo, ifsc: COMPANY_BANK.ifsc, isDefault: true }), 201);
    ok(await api.put(`${V}/billing/settings`).set(org.auth).send({ banks: [COMPANY_BANK], jurisdiction: 'Sample City', terms: { invoice: 'Goods once sold will not be taken back.', challan: 'Received in good condition.' } }));
    vendorA = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send(VENDOR), 201);
    vendorB = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send(VENDOR_SAME_STATE), 201);
    a = await login(org, `vendor/${vendorA.id}`, 'Meera at Acme');
    b = await login(org, `vendor/${vendorB.id}`, 'Tara at Bright');
    ok(await api.patch(`${V}/portal/vendor/invoice-details`).set(a.auth).send({ ...VENDOR_IDENTITY }));
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Dome Camera', hsn: '85258900', price: 4987, purchasePrice: 100, gstRate: 18, trackStock: true, openingStock: 0 }), 201);

    // The buyers, each with every detail the vendor must not learn.
    B.dist = ok(await api.post(`${V}/customers`).set(org.auth).send(DISTRIBUTOR), 201);
    B.dealer = ok(await api.post(`${V}/customers`).set(org.auth).send(DEALER), 201);
    B.end = ok(await api.post(`${V}/customers`).set(org.auth).send(CUSTOMERS.outstate), 201);
    B.distP = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: B.dist.id, kind: 'distributor' }), 201);
    B.dealerP = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: B.dealer.id, kind: 'dealer' }), 201);
    dist = await login(org, `network/${B.distP.id}`, 'Person at the distributor');
    dealerLogin = await login(org, `network/${B.dealerP.id}`, 'Person at the dealer');

    // Vendor A's order, its dispatch of 6 cameras, and its own invoice made in the portal with a QR picture.
    order = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendorA.id, terms: 'credit', items: [{ productId: cam.id, qty: 6, unitPrice: 100, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${order.id}/accept`).set(a.auth));
    const sent = ok(await api.post(`${V}/portal/vendor/orders/${order.id}/dispatch`).set(a.auth).send({ carrier: 'Blue Dart', trackingNo: 'BD-9001-77', lines: [{ lineId: order.items[0].id, qty: 6, serials: ['RC-001', 'RC-002', 'RC-003', 'RC-004', 'RC-005', 'RC-006'] }] }));
    shipment = sent.shipments[0];
    url = `${V}/portal/vendor/orders/${order.id}/shipments/${shipment.id}/invoice`;
    qr = ok(await api.post(`${V}/portal/vendor/files`).set(a.auth).attach('file', solidPng(40, 40, [10, 10, 10]), { filename: 'qr.png', contentType: 'image/png' }), 201);
    const draft = ok(await api.get(url).set(a.auth)).draft;
    const made = await api.put(url).set(a.auth).send({
      number: 'RC/26-27/0001', date: today(), time: draft.time,
      lines: draft.lines.map((l) => ({ lineId: l.lineId, hsn: l.hsn, box: '', unitPrice: l.unitPrice / 100, gstRate: l.gstRate })),
      transport: { vehicleNo: 'KA01AB1234', station: 'Sample City' },
      eInvoice: { irn: 'ab12'.repeat(16), ackNo: '112233445566', ackDate: today(), qrFileId: qr.id },
    });
    ok(made);
    pdfOfA = await binary(api.get(`${url}/pdf`).set(a.auth));
    expect(pdfOfA.status).toBe(200);
  });

  it('the company sells to a distributor, a dealer and directly to a customer, at its own price', async () => {
    // The goods arrive (the vendor's 6 serials), then stock goes out by serial at the company's own price (₹4,987 a unit; it cost ₹100).
    ok(await api.post(`${V}/procure/orders/${order.id}/receive`).set(org.auth).send({ shipmentId: shipment.id, items: [{ lineId: order.items[0].id, qty: 6, serials: ['RC-001', 'RC-002', 'RC-003', 'RC-004', 'RC-005', 'RC-006'] }] }));
    const toDist = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: B.distP.id, lines: [{ productId: cam.id, qty: 2, rate: 4987, serials: ['RC-001', 'RC-002'] }] }), 201);
    const toDealer = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: B.dealerP.id, lines: [{ productId: cam.id, qty: 2, rate: 4987, serials: ['RC-003', 'RC-004'] }] }), 201);
    ok(await api.post(`${V}/partners/transfers/${toDist.id}/dispatch`).set(org.auth).send({ courier: 'Road transport' }));
    ok(await api.post(`${V}/partners/transfers/${toDealer.id}/dispatch`).set(org.auth).send({ courier: 'Road transport' }));
    const direct = ok(await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: B.end.id, items: [{ name: 'Dome Camera', qty: 1, unitPrice: 4987, gstRate: 18, description: 'Serial no: RC-005' }] }), 201);
    B.docs = { dist: toDist, dealer: toDealer, direct };

    // What the vendor must never see: who bought (names, phones, e-mails, GSTINs, addresses), the documents, the price, and the company's own bank, PAN, CIN, Udyam.
    for (const c of [DISTRIBUTOR, DEALER, CUSTOMERS.outstate]) forbidden.strings.push(...[c.name, c.company, c.phone, c.email, c.gstin].filter(Boolean).map((x) => String(x).toLowerCase()));
    forbidden.strings.push('harbour lights', 'summit', 'corner dealer', 'trade centre', 'market road', 'beach road', '9000000041', '9000000051', '9000000033');
    for (const n of [toDist.number, toDealer.number, direct.number]) forbidden.strings.push(String(n).toLowerCase());
    forbidden.strings.push('4,987', '5,884.66', '5884.66', COMPANY_BANK.accountNo, COMPANY_BANK.ifsc.toLowerCase(), PAN.company.toLowerCase(), CIN.toLowerCase(), UDYAM.toLowerCase());
    for (const id of [toDist.id, toDealer.id, direct.id, B.dist.id, B.dealer.id, B.end.id, B.distP.id, B.dealerP.id].filter(Boolean)) forbidden.ids.add(String(id).toLowerCase());
    for (const n of [498700, 4987, 997400, 1176932, 588466]) forbidden.numbers.add(n);
    expect(forbidden.strings.every((s) => s && s.length > 2)).toBe(true);
    expect(forbidden.strings.length).toBeGreaterThan(20);
    expect(direct.number).toBeTruthy();
  });

  it('what the vendor may see of the company is in its invoice and nothing else: the name, address, state, GSTIN, phone and e-mail of the buyer of its goods', async () => {
    const g = ok(await api.get(url).set(a.auth));
    expect(g.state).toBe('made');
    expect(g.billedTo).toMatchObject({ name: COMPANY.legalName, gstin: GSTIN.company, email: COMPANY.email });
    expect(Object.keys(g.billedTo).sort()).toEqual(['addressLines', 'email', 'gstin', 'name', 'phones', 'stateCode', 'stateName']);
    expect(Object.keys(g.shippedTo).sort()).toEqual(['addressLines', 'email', 'gstin', 'name', 'phones', 'stateCode', 'stateName']);
    expect(scan(g, forbidden)).toEqual([]);
    // The printed paper too.
    const text = pdfText(pdfOfA.body);
    expect(text).toContain(COMPANY.legalName);
    expect(text).toContain(GSTIN.company);
    expect(text).toContain('RC/26-27/0001');
    expect(scan(text, forbidden)).toEqual([]);
    // Nothing of the order's other dispatches or the vendor's serials' destinations, and no company price: the invoice is at the vendor's own prices.
    expect(JSON.stringify(g.sheet)).not.toMatch(/4,?987|RC-00/);
  });

  it('every route of the invoice under /portal/vendor, walked as the vendor with real ids: no answer, JSON or PDF, names a buyer, a price or the company\'s bank', async () => {
    const routes = routesUnder('/portal/vendor').filter((r) => /\/invoice(\/|$)/.test(r.path) && r.path.includes(':shipmentId'));
    expect(routes.map((r) => `${r.method} ${r.path}`).sort()).toEqual([
      'GET /portal/vendor/orders/:id/shipments/:shipmentId/invoice',
      'GET /portal/vendor/orders/:id/shipments/:shipmentId/invoice/pdf',
      'PUT /portal/vendor/orders/:id/shipments/:shipmentId/invoice',
    ]);
    // Every one has a rule for the roles of a vendor's own people (the portal guard refuses one with none).
    for (const r of routes) expect(ruleFor(r.method, r.path.replace(/:\w+/g, 'x')), `${r.method} ${r.path} has no portal rule`).not.toBeNull();
    expect(ruleFor('PUT', `/portal/vendor/orders/x/shipments/x/invoice`).need).toEqual(['orders.manage']);
    expect(ruleFor('GET', `/portal/vendor/orders/x/shipments/x/invoice/pdf`).need).toEqual(['orders.view']);
    const hits = [];
    const walked = [];
    for (const r of routes) {
      const at = `${V}${r.path.replace(':id', order.id).replace(':shipmentId', shipment.id)}`;
      // Asked for, as the owner of the order; and with nothing (or nonsense) in the body.
      const bodies = r.method === 'PUT' ? [{}, { number: 'X', date: today(), lines: [], buyer: 'Summit Distributors', customerId: B.dist.id }, { amount: 1 }] : [null];
      for (const body of bodies) {
        const res = r.method === 'GET' ? await binary(api.get(at).set(a.auth)) : await api.put(at).set(a.auth).send(body);
        walked.push(`${r.method} ${r.path} → ${res.status}`);
        if (res.status >= 500) hits.push(`${r.method} ${r.path} answered ${res.status}`);
        if (r.method === 'PUT') expect(res.status, `${r.method} ${r.path}`).toBeGreaterThanOrEqual(400); // refused, and what it says is read too
        if (/application\/pdf/.test(res.headers['content-type'] || '')) {
          expect(res.headers['content-disposition']).toMatch(/^inline; filename="[A-Za-z0-9_-]+\.pdf"$/);
          expect(res.headers['cache-control']).toBe('private, no-store');
          for (const h of scan(pdfText(res.body), forbidden)) hits.push(`${r.method} ${r.path}: ${h}`);
        } else {
          const json = res.body?.toString ? (() => { try { return JSON.parse(res.body.toString()); } catch { return res.body; } })() : res.body;
          for (const h of scan(json, forbidden)) hits.push(`${r.method} ${r.path}: ${h}`);
        }
      }
    }
    expect(hits).toEqual([]);
    expect(walked.filter((w) => / → 200$/.test(w))).toHaveLength(2); // the GET and the PDF
  });

  it('the places around the invoice that a vendor login reaches answer the same: the order, its list, notifications and the team', async () => {
    const hits = [];
    for (const p of [`/portal/vendor/orders/${order.id}`, '/portal/vendor/orders', '/notifications', '/portal/me', '/portal/team', '/portal/vendor/invoice-details', '/portal/vendor/summary', '/portal/vendor/profile']) {
      const res = await api.get(`${V}${p}`).set(a.auth);
      expect(res.status, p).toBeLessThan(500);
      for (const h of scan(res.body, forbidden)) hits.push(`${p}: ${h}`);
    }
    expect(hits).toEqual([]);
  });

  it('the places a vendor must not reach answer nothing about the sales or the company\'s bank, even when asked for the invoice\'s own ids', async () => {
    const d = B.docs;
    const probes = [
      ['GET', `/billing/docs/${d.direct.id}`], ['GET', '/billing/docs'], ['GET', `/customers/${B.end.id}`], ['GET', '/customers'],
      ['GET', `/partners/transfers/${d.dist.id}`], ['GET', '/partners/transfers'], ['GET', '/settings/organization'], ['GET', '/billing/settings'], ['GET', '/billing/accounts'],
      ['GET', '/procure/orders'], ['GET', `/procure/orders/${order.id}`], ['GET', `/procure/orders/${order.id}/shipments/${shipment.id}/invoice/pdf`],
      ['GET', `/files/${qr.id}`], ['GET', '/backup'], ['GET', '/audit-logs'], ['GET', `/search?q=${encodeURIComponent('Summit')}`],
    ];
    const bad = [];
    for (const [method, path] of probes) {
      const res = await api[method.toLowerCase()](`${V}${path}`).set(a.auth);
      if (res.status < 400 || res.status >= 500) bad.push(`${method} ${path} → ${res.status}`);
      for (const h of scan(res.body, forbidden)) bad.push(`${method} ${path}: ${h}`);
    }
    expect(bad).toEqual([]);
  });

  it('another vendor, a distributor and a dealer cannot read or change the invoice; another vendor never sees its number, its QR picture or its lines', async () => {
    const theirs = { strings: ['rc/26-27/0001', 'bd-9001-77', 'blue dart', 'rc-00', 'dome camera'], ids: new Set([order.id, shipment.id, qr.id].map((x) => String(x).toLowerCase())), numbers: new Set(), keys: false };
    const bad = [];
    const notFound = await Promise.all([api.get(url).set(b.auth), api.put(url).set(b.auth).send({ number: 'X-1', date: today(), lines: [] }), api.get(`${url}/pdf`).set(b.auth)]);
    expect(notFound.map((r) => r.status)).toEqual([404, 422, 404]); // the empty body fails its shape first
    // The same with a body that would be valid: the order is not its own.
    const draft = ok(await api.get(url).set(a.auth)).draft;
    const valid = { number: 'X-2', date: today(), rev: 1, lines: draft.lines.map((l) => ({ lineId: l.lineId, unitPrice: l.unitPrice / 100, gstRate: l.gstRate })) };
    expect((await api.put(url).set(b.auth).send(valid)).status).toBe(404);
    // Its own QR file id cannot be borrowed by the other vendor either: the picture is a 404 to its login.
    expect((await api.get(`${V}/files/${qr.id}`).set(b.auth)).status).toBeGreaterThanOrEqual(403);
    for (const res of notFound) for (const h of scan(res.body, theirs)) bad.push(h);
    const own = ok(await api.get(`${V}/portal/vendor/orders`).set(b.auth));
    for (const h of scan(own, theirs)) bad.push(`its own list: ${h}`);
    for (const p of ['/notifications', '/portal/me']) for (const h of scan((await api.get(`${V}${p}`).set(b.auth)).body, theirs)) bad.push(`${p}: ${h}`);
    expect(bad).toEqual([]);
    // Its own invoice of its own order does not touch A's.
    for (const who of [dist, dealerLogin]) {
      for (const call of [() => api.get(url).set(who.auth), () => api.put(url).set(who.auth).send(valid), () => api.get(`${url}/pdf`).set(who.auth)]) expect((await call()).status).toBe(403);
    }
    expect((await api.get(url)).status).toBe(401);
    // The vendor's invoice row is still as it was made.
    expect(ok(await api.get(url).set(a.auth)).invoice).toMatchObject({ number: 'RC/26-27/0001', rev: 1 });
  });

  it('the company\'s buyers print it; staff without purchasing rights neither read the vendor\'s invoice nor hear of it', async () => {
    const staffUrl = `${V}/procure/orders/${order.id}/shipments/${shipment.id}/invoice/pdf`;
    const asBuyer = await binary(api.get(staffUrl).set(org.auth));
    expect(asBuyer.status).toBe(200);
    expect(pdfText(asBuyer.body)).toContain('RC/26-27/0001');
    expect(asBuyer.headers['cache-control']).toBe('private, no-store');
    for (const who of [technician, sales]) {
      expect((await api.get(staffUrl).set(who.auth)).status, 'staff pdf').toBeGreaterThanOrEqual(403);
      const notes = await api.get(`${V}/notifications`).set(who.auth);
      expect(JSON.stringify(notes.body)).not.toMatch(/RC\/26-27\/0001|made invoice/);
      expect((await api.get(`${V}/files/${qr.id}`).set(who.auth)).status).toBeGreaterThanOrEqual(403);
    }
    // The buyers were told; the traces of what a vendor did in its portal are left out of the audit log for a reader who may not see purchasing.
    const mine = ok(await api.get(`${V}/notifications`).set(org.auth)).items;
    expect(mine.some((n) => /made invoice RC\/26-27\/0001/.test(n.title))).toBe(true);
    expect(PURCHASING_AUDIT_ACTIONS.test('portal.invoice.make')).toBe(true);
    expect(PURCHASING_AUDIT_ACTIONS.test('portal.invoice.edit')).toBe(true);
  });

  it('the walk itself can fail: a buyer\'s name, the company\'s account number, a lone PAN, a price and a key that names a buyer are each found; the PAN inside a GSTIN is not', () => {
    const want = { strings: ['summit', COMPANY_BANK.accountNo, PAN.company.toLowerCase()], ids: new Set(['6b37871370a7b874f7b12950']), numbers: new Set([498700]), keys: true };
    const hits = scan({ a: [{ note: 'For SUMMIT Distributors' }, { bank: `A/C ${COMPANY_BANK.accountNo}` }, { pan: PAN.company }], buyerName: 'x', deep: { id: '6b37871370a7b874f7b12950', price: 498700 } }, want);
    expect(hits).toHaveLength(6);
    expect(scan({ gstin: GSTIN.company, vendorPan: 'AABCV2002B' }, want)).toEqual([]);
    // The vendor's own numbers are not the company's.
    expect(scan({ number: 'PR/2026-27/0001', amount: 10000 }, want)).toEqual([]);
  });
});
