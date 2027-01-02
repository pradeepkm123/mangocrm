import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { modules } from '../src/modules/index.js';
import { ruleFor } from '../src/modules/partners/staff.js';

/**
 * The company sells the vendor's goods to a distributor, a dealer and an end customer, and the vendor must never learn to whom or
 * at what price (docs/VENDOR_SCM_PLAN.md decision 6; the owner: "In that Vendor account they not show the Super Admin's invoice,
 * the customer name, related information"). And the vendor's own invoice and courier are seen by that vendor and the company's
 * buyers only.
 *
 * The walk: every route under /portal/vendor is found from the modules' own routers (so a route added tomorrow is walked without
 * anyone remembering it), called as the vendor with real ids, and every JSON answer is scanned for the buyers' names, phones,
 * emails, GSTINs, addresses, invoice and bill numbers, the sale price and the margin (as text and as numbers), and for any
 * id of the company's sale records. So are the other places a vendor login can reach (notifications, its messages, its account),
 * and the places it must not reach are called too, with the buyers' own ids, to read what they answer.
 */
useTestApp();

const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};

async function login(org, path, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/${path}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { id: add.login.id, auth: bearer(acc.accessToken) };
}

// ---------------------------------------------------------------------------------------------
// The scan
// ---------------------------------------------------------------------------------------------
const HEX24 = /^[a-f\d]{24}$/i;
/** Keys that would name a buyer or a price whatever their value (a vendor's own record has none of these). */
const BAD_KEY = /^(buyer|buyerId|buyerName|customer|customerId|customerName|customerSnapshot|dealer|dealerId|dealerName|distributor|distributorId|distributorName|margin|retailSale|retailSaleId|transferId|saleId|sellerId|endCustomer)$/i;

/** A document number ("r/2026-27/0001") is found as a whole: the vendor's own "PR/2026-27/0001" is not a trace of the company's "R/2026-27/0001". */
const has = (text, t) => (t.includes('/') ? new RegExp(`(^|[^a-z0-9])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`).test(text) : text.includes(t));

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

describe('the vendor never sees the company\'s sales, and only its own invoice and courier', () => {
  let org, vendor, other, a, b, cam, dist, dealerLogin, technician, sales;
  const B = {}; // the buyers and what was sold to them
  let order, po2, claim, receiptNo;
  const forbidden = { strings: [], ids: new Set(), numbers: new Set(), keys: true };

  beforeAll(async () => {
    org = await newOrg('Confidentiality');
    await setOrgPlan(org, 'enterprise');
    technician = await addMember(org, 'technician');
    sales = await addMember(org, 'sales_executive');
    vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'RamCO Dealer Pvt Ltd', phone: '9840077001', creditDays: 30 }), 201);
    other = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Second Vendor Co', phone: '9840077002' }), 201);
    a = await login(org, `vendor/${vendor.id}`, 'Ram at RamCO');
    b = await login(org, `vendor/${other.id}`, 'Person at the second vendor');
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Turret Camera', price: 4987, purchasePrice: 100, gstRate: 18, trackStock: true, openingStock: 0 }), 201);

    // The buyers, each with every detail the vendor must not learn.
    B.dist = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Zenith Distribution Pvt Ltd', phone: '9840079003', email: 'accounts@zenith-dist.example', company: 'Zenith Distribution Pvt Ltd', gstin: '33ABCDE1234F1Z5', address: '14 Velachery Main Road, Chennai' }), 201);
    B.dealer = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Kaveri Electronics', phone: '9840079004', email: 'owner@kaveri-electronics.example', company: 'Kaveri Electronics', gstin: '33PQRSX6789K1Z2', address: '7 Anna Salai, Madurai' }), 201);
    B.end = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Meenakshi Sundaram', phone: '9840079005', email: 'meenakshi@sundaram.example', address: '22 Lake View Lane, Coimbatore' }), 201);
    B.distP = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: B.dist.id, kind: 'distributor' }), 201);
    B.dealerP = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: B.dealer.id, kind: 'dealer' }), 201);
    dist = await login(org, `network/${B.distP.id}`, 'Person at the distributor');
    dealerLogin = await login(org, `network/${B.dealerP.id}`, 'Person at the dealer');
  });

  it('the vendor\'s order, invoice, courier, receipt with a damaged unit and a claim are in place', async () => {
    // 6 units bought: S-1..S-6, the invoice and the courier.
    const serials = ['RC-001', 'RC-002', 'RC-003', 'RC-004', 'RC-005', 'RC-006'];
    order = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, terms: 'credit', items: [{ productId: cam.id, qty: 6, unitPrice: 100, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${order.id}/accept`).set(a.auth));
    const pdf = ok(await api.post(`${V}/portal/vendor/files`).set(a.auth).attach('file', Buffer.from('%PDF-1.4\n% invoice\n'), { filename: 'RC-INV-1.pdf', contentType: 'application/pdf' }), 201);
    const shipped = ok(await api.post(`${V}/portal/vendor/orders/${order.id}/dispatch`).set(a.auth).send({
      carrier: 'Blue Dart', trackingNo: 'BD-9001-77', expectedOn: '2099-01-01', lines: [{ lineId: order.items[0].id, qty: 6, serials }],
      invoiceNo: 'RC/26-27/0001', invoiceDate: new Date().toISOString().slice(0, 10), invoiceAmount: 708, fileIds: [pdf.id],
    }));
    B.shipment = shipped.shipments[0];
    B.invoiceFile = pdf;
    ok(await api.post(`${V}/portal/vendor/orders/${order.id}/shipments/${B.shipment.id}/status`).set(a.auth).send({ status: 'in_transit', note: 'At the Chennai hub' }));
    // Received with inspection: RC-006 is damaged and claimed.
    const grn = ok(await api.post(`${V}/procure/orders/${order.id}/receive`).set(org.auth).send({ shipmentId: B.shipment.id, inspection: true, items: [{ lineId: order.items[0].id, qty: 6, serials }] })).receipts[0];
    receiptNo = grn.number;
    ok(await api.post(`${V}/procure/receipts/${grn.id}/inspect`).set(org.auth).send({ units: [...serials.slice(0, 5).map((s) => ({ serial: s, result: 'passed' })), { serial: 'RC-006', result: 'damaged', reason: 'Cracked dome' }] }));
    claim = ok(await api.post(`${V}/procure/claims`).set(org.auth).send({ receiptId: grn.id, kind: 'damage', lines: [{ lineId: order.items[0].id, serials: ['RC-006'] }], note: 'Cracked dome on arrival' }), 201);
    ok(await api.post(`${V}/portal/vendor/claims/${claim.id}/answer`).set(a.auth).send({ answer: 'acknowledged', note: 'We will replace it' }));
    ok(await api.post(`${V}/procure/orders/${order.id}/bill`).set(org.auth).send({}), 201);
    // A second order that only the second vendor has, with its own invoice and courier.
    po2 = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: other.id, terms: 'advance', items: [{ productId: cam.id, qty: 2, unitPrice: 100, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${po2.id}/accept`).set(b.auth));
    ok(await api.post(`${V}/portal/vendor/orders/${po2.id}/dispatch`).set(b.auth).send({ carrier: 'DTDC', trackingNo: 'DT-42', lines: [{ lineId: po2.items[0].id, qty: 2, serials: ['SV-001', 'SV-002'] }], invoiceNo: 'SV/77', invoiceAmount: 236 }));
  });

  it('the company sells to a distributor, a dealer (who sells on to an end customer) and directly to a customer', async () => {
    // Stock sent by serial at the company's own price (₹4,987 a unit; it cost ₹100).
    const toDist = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: B.distP.id, lines: [{ productId: cam.id, qty: 2, rate: 4987, serials: ['RC-001', 'RC-002'] }] }), 201);
    const toDealer = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: B.dealerP.id, lines: [{ productId: cam.id, qty: 2, rate: 4987, serials: ['RC-003', 'RC-004'] }] }), 201);
    ok(await api.post(`${V}/partners/transfers/${toDist.id}/dispatch`).set(org.auth).send({ courier: 'Road transport' }));
    ok(await api.post(`${V}/partners/transfers/${toDealer.id}/dispatch`).set(org.auth).send({ courier: 'Road transport' }));
    ok(await api.post(`${V}/portal/trade/transfers/${toDealer.id}/receive`).set(dealerLogin.auth).send({}));
    const retail = ok(await api.post(`${V}/portal/trade/retail`).set(dealerLogin.auth).send({
      customer: { name: 'Meenakshi Sundaram', phone: '9840079005', email: 'meenakshi@sundaram.example', address: '22 Lake View Lane, Coimbatore' },
      lines: [{ productId: cam.id, qty: 1, rate: 5999, serials: ['RC-003'] }],
    }), 201);
    // The company's own invoice to an end customer, naming the serial.
    const direct = ok(await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: B.end.id, items: [{ name: 'Turret Camera', qty: 1, unitPrice: 4987, gstRate: 18, description: 'Serial no: RC-005' }] }), 201);
    B.docs = { dist: toDist, dealer: toDealer, retail, direct };

    // What the vendor must never see, and what would give it away.
    for (const c of [B.dist, B.dealer, B.end]) {
      // What the customer record holds (a field it does not keep is not a thing to look for).
      forbidden.strings.push(...[c.name, c.phone, c.email, c.gstin, c.address].filter(Boolean).map((x) => String(x).toLowerCase()));
    }
    forbidden.strings.push('velachery', 'anna salai', 'lake view lane', 'zenith', 'kaveri', 'meenakshi', '33abcde1234f1z5', '33pqrsx6789k1z2');
    for (const n of [toDist.number, toDealer.number, retail.number, direct.number]) forbidden.strings.push(String(n).toLowerCase());
    forbidden.strings.push('4,987', '5,999', '₹4987', 'rs 4987', '5,884.66', '5884.66');
    for (const id of [toDist.id, toDealer.id, retail.id, direct.id, toDist.invoiceId, toDealer.invoiceId, B.dist.id, B.dealer.id, B.end.id, B.distP.id, B.dealerP.id].filter(Boolean)) forbidden.ids.add(String(id).toLowerCase());
    for (const n of [498700, 4987, 997400, 1176932, 588466, 488700, 599900, 5999]) forbidden.numbers.add(n);
    expect(forbidden.strings.every((s) => s && s.length > 2)).toBe(true);
    expect(forbidden.strings.length).toBeGreaterThan(15);
    expect(direct.number).toBeTruthy();

    // Each buyer sees only its own invoice in its own account.
    const distBills = ok(await api.get(`${V}/portal/trade/bills`).set(dist.auth));
    const dealerBills = ok(await api.get(`${V}/portal/trade/bills`).set(dealerLogin.auth));
    const numbers = (l) => (l.items || l).map((x) => x.number);
    expect(numbers(distBills)).toContain(toDist.number);
    expect(numbers(distBills)).not.toContain(toDealer.number);
    expect(numbers(distBills)).not.toContain(direct.number);
    expect(numbers(dealerBills)).toContain(toDealer.number);
    expect(numbers(dealerBills)).not.toContain(toDist.number);
    expect(numbers(dealerBills)).not.toContain(direct.number);
    const dealersBill = (dealerBills.items || dealerBills).find((x) => x.number === toDealer.number);
    expect((await api.get(`${V}/portal/trade/bills/${dealersBill.id}/pdf`).set(dealerLogin.auth)).status).toBe(200);
    expect((await api.get(`${V}/portal/trade/bills/${dealersBill.id}/pdf`).set(dist.auth)).status).toBe(404);
  });

  it('every route under /portal/vendor, walked as the vendor with real ids: not one answer names a buyer, a price or a sale', async () => {
    const routes = routesUnder('/portal/vendor');
    expect(routes.length).toBeGreaterThanOrEqual(20); // the walk is not empty
    // Every one has a rule for the roles of a vendor's own people (the portal guard refuses one with none).
    for (const r of routes) expect(ruleFor(r.method, r.path.replace(/:\w+/g, 'x')), `${r.method} ${r.path} has no portal rule`).not.toBeNull();

    // Real ids for the path parameters, from the vendor's own lists.
    const ids = {
      orders: ok(await api.get(`${V}/portal/vendor/orders`).set(a.auth)).items.map((x) => x.id),
      bills: ok(await api.get(`${V}/portal/vendor/bills`).set(a.auth)).items.map((x) => x.id),
      claims: ok(await api.get(`${V}/portal/vendor/claims`).set(a.auth)).items.map((x) => x.id),
      quotes: ok(await api.get(`${V}/portal/vendor/quotes`).set(a.auth)).items.map((x) => x.id),
      'credit-requests': [order.id], // not a real request: the answer is a refusal, which is read too
      months: [new Date().toISOString().slice(0, 7)], // the month-by-month ledger (partners/monthly-ledger.js)
    };
    expect(ids.orders.length).toBeGreaterThan(0);
    expect(ids.claims.length).toBeGreaterThan(0);
    expect(ids.bills.length).toBeGreaterThan(0);
    const fill = (path) => {
      const missing = [];
      const out = path.replace(/\/([a-z-]+)\/:(\w+)/g, (_m, coll, param) => {
        if (param === 'shipmentId') return `/${coll}/${B.shipment.id}`;
        const list = ids[coll];
        if (!list) { missing.push(`${coll}/:${param}`); return `/${coll}/x`; }
        return `/${coll}/${list[0]}`;
      });
      return { url: out, missing };
    };
    const seen = [];
    const hits = [];
    const walked = [];
    for (const r of routes) {
      // A route under a path parameter of a kind not known here must be taught to this walk: a new kind of record is a new place to leak.
      const fresh = r.path.replace(/:shipmentId/, ':shipmentId');
      const { url, missing } = fill(fresh);
      expect(missing, `${r.method} ${r.path}: teach the walk where to find ${missing.join(', ')}`).toEqual([]);
      const base = `${V}${url}`;
      let res;
      if (r.method === 'GET') res = await api.get(base).set(a.auth);
      else if (/\/files$/.test(url)) res = await api.post(base).set(a.auth); // an upload with no file
      else res = await api[r.method.toLowerCase()](base).set(a.auth).send({}); // an empty body: refused, and the refusal is read
      walked.push(`${r.method} ${r.path} → ${res.status}`);
      if (res.status >= 500) hits.push(`${r.method} ${r.path} answered ${res.status}`);
      const ct = res.headers['content-type'] || '';
      if (/application\/pdf/.test(ct)) {
        // A printed bill: its name is the bill's own number, nothing else.
        expect(res.headers['content-disposition'] || '').toMatch(/^inline; filename="[A-Za-z0-9_-]+\.pdf"$/);
        continue;
      }
      for (const h of scan(res.body, forbidden)) hits.push(`${r.method} ${r.path}: ${h}`);
      seen.push(r.path);
    }
    expect(hits).toEqual([]);
    // The walk saw the routes a vendor uses every day, and at least one answer of each kind was a 200.
    for (const must of ['/portal/vendor/summary', '/portal/vendor/dashboard', '/portal/vendor/orders', '/portal/vendor/sales-through', '/portal/vendor/claims', '/portal/vendor/credit', '/portal/vendor/statement', '/portal/vendor/bills', '/portal/vendor/payments']) expect(seen).toContain(must);
    expect(walked.filter((w) => / → 200$/.test(w)).length).toBeGreaterThan(10);
  });

  it('and the same through the places a vendor login can reach besides its own routes: notifications, messages, its account, the bill as a PDF', async () => {
    const hits = [];
    const read = async (path, who = a) => {
      const res = await api.get(`${V}${path}`).set(who.auth);
      for (const h of scan(res.body, forbidden)) hits.push(`${path}: ${h}`);
      return res;
    };
    const notes = await read('/notifications');
    expect(notes.status).toBe(200);
    expect(JSON.stringify(notes.body)).toMatch(/claim|order|dispatch|received/i); // it has notices, and they are read
    for (const p of ['/notifications/unread-count', '/portal/me', '/portal/team', '/portal/messages', '/portal/messages/unread', '/portal/messages/contacts', '/auth/me', '/auth/sessions']) await read(p);
    // The vendor's bill, printed.
    const bills = ok(await api.get(`${V}/portal/vendor/bills`).set(a.auth)).items;
    const pdf = await api.get(`${V}/portal/vendor/bills/${bills[0].id}/pdf`).set(a.auth);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toMatch(/pdf/);
    expect(hits).toEqual([]);
  });

  it('the places a vendor must not reach answer nothing about the sales, even when asked for a buyer\'s own ids and serials', async () => {
    const d = B.docs;
    const probes = [
      ['GET', `/search?q=${encodeURIComponent('Zenith')}`], ['GET', `/search?q=Meenakshi`], ['GET', `/search?q=${d.direct.number}`],
      ['GET', `/billing/docs/${d.dist.invoiceId}`], ['GET', `/billing/docs/${d.direct.id}`], ['GET', '/billing/docs'], ['GET', `/billing/docs/${d.direct.id}/pdf`],
      ['GET', `/customers/${B.end.id}`], ['GET', '/customers'], ['GET', `/partners/transfers/${d.dist.id}`], ['GET', '/partners/transfers'],
      ['GET', '/partners/serials/RC-003'], ['GET', '/partners/serials/RC-001'], ['GET', '/portal/trade/serials/RC-003'], ['GET', '/portal/trade/bills'], ['GET', `/portal/trade/transfers/${d.dist.id}`],
      ['GET', `/portal/trade/retail/${d.retail.id}`], ['GET', '/portal/trade/units'], ['GET', '/warranty/cases'], ['GET', '/partners/claims'], ['GET', '/partners/downstream'],
      ['GET', `/procure/vendors/${vendor.id}/stock-flow`], ['GET', '/procure/orders'], ['GET', '/procure/claims'], ['GET', `/reports/sales`], ['GET', '/billing/reports/sales'],
      ['GET', `/files/${B.invoiceFile.id}`], ['GET', '/backup'], ['GET', '/audit'],
    ];
    const bad = [];
    for (const [method, path] of probes) {
      const res = await api[method.toLowerCase()](`${V}${path}`).set(a.auth);
      // Refused or not found: never a 200 with data, never a server error.
      if (res.status < 400 || res.status >= 500) bad.push(`${method} ${path} → ${res.status}`);
      for (const h of scan(res.body, forbidden)) bad.push(`${method} ${path}: ${h}`);
    }
    expect(bad).toEqual([]);
  });

  it('what the vendor may see of the sales: its serials and where they are, nothing more', async () => {
    const st = ok(await api.get(`${V}/portal/vendor/sales-through`).set(a.auth));
    expect(st.totals).toMatchObject({ sent: 4 });
    const all = st.items.flatMap((i) => i.serials);
    expect(all.map((s) => s.serial).sort()).toEqual(['RC-001', 'RC-002', 'RC-003', 'RC-004']);
    expect(all.find((s) => s.serial === 'RC-003')).toMatchObject({ where: 'sold' }); // sold on to an end customer, and that is all it says
    expect(Object.keys(all[0]).sort()).toEqual(['serial', 'soldAt', 'where']);
  });

  it('the invoice, the courier and the serials of one vendor are not in another vendor\'s account, a buyer\'s, or a staff login\'s without purchasing', async () => {
    const courierAndInvoice = ['rc/26-27/0001', 'bd-9001-77', 'blue dart', 'rc-inv-1', 'at the chennai hub', order.number.toLowerCase(), claim.number.toLowerCase(), receiptNo.toLowerCase()];
    const hidden = { strings: courierAndInvoice, ids: new Set([order.id, claim.id, B.shipment.id, B.invoiceFile.id].map((x) => String(x).toLowerCase())), numbers: new Set(), keys: false };
    // Another vendor may not see even the serial numbers; a buyer or the warranty desk is shown the serials of units it holds or asks about.
    const withSerials = { ...hidden, strings: [...courierAndInvoice, 'rc-00'] };
    // A staff login without purchasing rights may know which order and receipt a serial came from (the warranty desk needs it), but not the vendor's invoice or how it travelled.
    const forStaff = { strings: ['rc/26-27/0001', 'bd-9001-77', 'blue dart', 'rc-inv-1', 'at the chennai hub'], ids: new Set([B.shipment.id, B.invoiceFile.id].map((x) => String(x).toLowerCase())), numbers: new Set(), keys: false };
    const seenBy = async (who, paths, mine = hidden) => {
      const bad = [];
      for (const p of paths) {
        const res = await api.get(`${V}${p}`).set(who.auth);
        for (const h of scan(res.body, mine)) bad.push(`${p} → ${res.status}: ${h}`);
      }
      return bad;
    };
    // Another vendor, on every route it has (its own ids), and on vendor A's ids.
    const otherOrders = ok(await api.get(`${V}/portal/vendor/orders`).set(b.auth)).items.map((x) => x.id);
    const paths = routesUnder('/portal/vendor').filter((r) => r.method === 'GET' && !r.path.includes(':')).map((r) => r.path.replace(/^/, ''));
    expect(await seenBy(b, [...paths, `/portal/vendor/orders/${otherOrders[0]}`, '/notifications', '/portal/me'], withSerials)).toEqual([]);
    for (const p of [`/portal/vendor/orders/${order.id}`, `/portal/vendor/claims/${claim.id}`]) expect((await api.get(`${V}${p}`).set(b.auth)).status).toBe(404);
    expect((await api.post(`${V}/portal/vendor/orders/${order.id}/shipments/${B.shipment.id}/status`).set(b.auth).send({ status: 'delivered' })).status).toBe(404);
    // A distributor, a dealer: the vendor routes are not theirs at all.
    for (const who of [dist, dealerLogin]) {
      for (const p of [`/portal/vendor/orders/${order.id}`, '/portal/vendor/orders', '/portal/vendor/sales-through', '/portal/vendor/claims']) expect((await api.get(`${V}${p}`).set(who.auth)).status).toBe(403);
      expect(await seenBy(who, ['/portal/trade/summary', '/portal/trade/bills', '/portal/trade/purchases', '/portal/trade/stock', '/portal/trade/units', '/portal/trade/statement', '/notifications', '/portal/trade/serials/RC-001', '/portal/trade/serials/RC-003'])).toEqual([]);
    }
    // A staff login without purchasing rights (a technician) and one with sales rights only: the order, its journey, the claim,
    // the receipts and the invoice file are not theirs; and the serial search does not say how the parcel travelled.
    for (const who of [technician]) {
      for (const p of [`/procure/orders/${order.id}`, `/procure/orders/${order.id}/journey`, `/procure/claims/${claim.id}`, '/procure/orders', '/procure/claims', '/procure/receipts', `/files/${B.invoiceFile.id}`]) expect((await api.get(`${V}${p}`).set(who.auth)).status, p).toBeGreaterThanOrEqual(403);
      expect(await seenBy(who, ['/partners/serials/RC-001', '/notifications', '/warranty/cases', '/search?q=RC-00', '/search?q=BD-9001'], forStaff)).toEqual([]);
    }
    expect((await api.get(`${V}/procure/orders/${order.id}`).set(sales.auth)).status).toBe(403);
    // The invoice file itself: the company's buyers and the vendor that sent it; another vendor's login is refused outright.
    expect((await api.get(`${V}/files/${B.invoiceFile.id}`).set(org.auth)).status).toBe(200);
    expect((await api.get(`${V}/files/${B.invoiceFile.id}`).set(b.auth)).status).toBe(403);
    expect((await api.get(`${V}/files/${B.invoiceFile.id}`).set(technician.auth)).status).toBe(404);
  });

  it('the company\'s buyers see the whole courier and the invoice; the serial search for billing or warranty staff does not name the courier', async () => {
    const view = ok(await api.get(`${V}/procure/orders/${order.id}`).set(org.auth));
    expect(view.shipments[0]).toMatchObject({ carrier: 'Blue Dart', trackingNo: 'BD-9001-77', invoice: { number: 'RC/26-27/0001' } });
    expect(view.shipments[0].trail.map((t) => t.status)).toEqual(['dispatched', 'in_transit', 'received']);
    const journey = ok(await api.get(`${V}/procure/orders/${order.id}/journey`).set(org.auth));
    expect(JSON.stringify(journey)).toContain('BD-9001-77');
    const asBuyer = ok(await api.get(`${V}/partners/serials/RC-001`).set(org.auth));
    expect(JSON.stringify(asBuyer.source || asBuyer)).toContain('Blue Dart');
    const asTech = await api.get(`${V}/partners/serials/RC-001`).set(technician.auth);
    if (asTech.status === 200) {
      expect(JSON.stringify(asTech.body)).not.toMatch(/Blue Dart|BD-9001/);
      expect(JSON.stringify(asTech.body)).toContain('RamCO');
    }
  });
});
// The scan must be able to fail: each kind of trace it looks for, planted in an answer, is found (and a lookalike is not).
describe('the scan itself', () => {
  const want = { strings: ['zenith', '9840079003', 'r/2026-27/0001'], ids: new Set(['6b37871370a7b874f7b12950']), numbers: new Set([498700]), keys: true };
  it('finds a name, a phone, a document number, an id, a price and a key that names a buyer, wherever they sit', () => {
    const hits = scan({ data: { items: [{ note: 'Sent to ZENITH Distribution' }, { ref: 'R/2026-27/0001' }], buyerName: 'x', deep: { a: [{ b: '6b37871370a7b874f7b12950', c: 498700, d: 'call 9840079003' }] } } }, want);
    expect(hits.length).toBe(6); // the name, the number, the key, the id, the price, the phone
  });
  it('does not mistake the vendor\'s own numbers for the company\'s', () => {
    expect(scan({ number: 'PR/2026-27/0001', qty: 1000, total: 118000 }, want)).toEqual([]);
  });
});
