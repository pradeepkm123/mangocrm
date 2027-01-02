import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { expenseTax } from '../src/modules/billing-plus/expenses.js';
import { rupeesInWords } from '../src/modules/billing-plus/pdf.js';
import { amountWords, inrWords } from '../src/modules/billing-plus/words.js';
import { dmy, panOf, slashDate, stateCode, taxByRate, taxSummary } from '../src/modules/billing-plus/pdf-gst.js';

useTestApp();

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const V1 = '/api/v1';
const as = (who) => ({
  get: (p) => api.get(V1 + p).set(who.auth),
  post: (p, b = {}) => api.post(V1 + p).set(who.auth).send(b),
  patch: (p, b) => api.patch(V1 + p).set(who.auth).send(b),
  put: (p, b) => api.put(V1 + p).set(who.auth).send(b),
  del: (p) => api.delete(V1 + p).set(who.auth),
});
const binary = (req) => req.buffer(true).parse((res, cb) => { const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => cb(null, Buffer.concat(c))); });
const upload = (who, purpose) => api.post(`${V1}/files`).set(who.auth).field('purpose', purpose).attach('file', PNG, { filename: 'x.png', contentType: 'image/png' });

async function setupOrg(name) {
  const org = await newOrg(name);
  const A = as(org);
  await A.patch('/settings/organization', { state: 'Tamil Nadu', gstin: '33ABCDE1234F1Z5', legalName: `${name} Pvt Ltd` });
  const tn = (await A.post('/customers', { name: `${name} Local Buyer`, state: 'Tamil Nadu', phone: `9${String(Date.now()).slice(-9)}` })).body.data;
  const ka = (await A.post('/customers', { name: `${name} Bengaluru Buyer`, state: 'Karnataka', gstin: '29ABCDE1234F1Z5' })).body.data;
  return { org, A, tn, ka };
}
const product = async (A, body) => (await A.post('/products', { gstRate: 18, trackStock: true, ...body })).body.data;
const stockOf = async (A, id) => (await A.get(`/billing/inventory/${id}/log`)).body.data.product.stock;
const item = (p, qty, unitPrice = p.price / 100) => ({ productId: p.id, name: p.name, qty, unitPrice, gstRate: p.gstRate });

describe('GST helpers', () => {
  it('splits expense GST and words amounts in the Indian system', () => {
    expect(expenseTax(100000, 18)).toEqual({ cgst: 9000, sgst: 9000, igst: 0, total: 118000 });
    expect(expenseTax(100000, 18, true)).toEqual({ cgst: 0, sgst: 0, igst: 18000, total: 118000 });
    expect(expenseTax(33333, 5)).toMatchObject({ cgst: 834, sgst: 833, total: 35000 });
    expect(rupeesInWords(12345600)).toBe('Rupees One Lakh Twenty Three Thousand Four Hundred Fifty Six Only');
  });
});

describe('GST format helpers', () => {
  it('words amounts with paise the tax-invoice way', () => {
    expect(inrWords(5900000)).toBe('INR Fifty Nine Thousand Only');
    expect(inrWords(900000)).toBe('INR Nine Thousand Only');
    expect(amountWords(38881000)).toBe('Three Lakh Eighty Eight Thousand Eight Hundred Ten');
    expect(inrWords(3960528)).toBe('INR Thirty Nine Thousand Six Hundred Five and Twenty Eight Paise Only');
    expect(inrWords(0)).toBe('INR Zero Only');
    expect(rupeesInWords(5900000)).toBe('Rupees Fifty Nine Thousand Only'); // unchanged for the other designs
  });

  it('reads the state code and PAN from a GSTIN, and the code from a state name without one', () => {
    expect(stateCode('33ABCDE1234F1Z5', 'Kerala')).toBe('33'); // the GSTIN wins
    expect(stateCode('', 'Rajasthan')).toBe('08');
    expect(stateCode('', 'andhra pradesh')).toBe('37'); // the current code of a state with two
    expect(stateCode('', '')).toBe('');
    expect(panOf('33abcde1234f1z5')).toBe('ABCDE1234F');
    expect(panOf('not a gstin')).toBe('');
  });

  it('dates documents in India time', () => {
    expect(dmy('2026-12-14T19:00:00Z')).toBe('15-Dec-26'); // 00:30 on the 15th in India
    expect(slashDate('2026-06-22T06:30:00Z')).toBe('22/06/2026');
    expect(dmy(null)).toBe('');
  });

  it('sums tax by HSN and rate, with other charges as their own row', () => {
    const d = {
      items: [
        { hsn: '85258900', gstRate: 18, taxable: 10000, cgst: 900, sgst: 900, igst: 0 },
        { hsn: '85258900', gstRate: 18, taxable: 5000, cgst: 450, sgst: 450, igst: 0 },
        { hsn: '85219090', gstRate: 12, taxable: 2000, cgst: 120, sgst: 120, igst: 0 },
      ],
      otherCharges: { label: 'Freight', amount: 1000, gstRate: 18, cgst: 90, sgst: 90, igst: 0 },
    };
    expect(taxSummary(d)).toEqual([
      { hsn: '85258900', rate: 18, taxable: 15000, cgst: 1350, sgst: 1350, igst: 0 },
      { hsn: '85219090', rate: 12, taxable: 2000, cgst: 120, sgst: 120, igst: 0 },
      { hsn: 'Freight', rate: 18, taxable: 1000, cgst: 90, sgst: 90, igst: 0 },
    ]);
    expect(taxByRate(d)).toEqual([{ rate: 18, tax: 2880 }, { rate: 12, tax: 240 }]);
  });
});

describe('stock automation on billing documents', () => {
  let org, A, tn, cam;
  beforeAll(async () => {
    ({ org, A, tn } = await setupOrg('Stock'));
    cam = await product(A, { name: 'Dome Camera', sku: 'CAM-1', price: 1000, purchasePrice: 600, openingStock: 10, lowStockAt: 3, brand: 'Hikvision' });
  });

  it('logs opening stock and never lets a product edit change stock', async () => {
    expect(cam).toMatchObject({ stock: 10, purchasePrice: 60000, brand: 'Hikvision', trackStock: true, stockState: 'in' });
    const log = (await A.get(`/billing/inventory/${cam.id}/log`)).body.data;
    expect(log.moves.map((m) => [m.kind, m.qty, m.balance])).toEqual([['opening', 10, 10]]);
    await A.patch(`/products/${cam.id}`, { stock: 999, name: 'Dome Camera 2MP' });
    expect(await stockOf(A, cam.id)).toBe(10);
  });

  it('issues, edits, cancels and deletes invoices with matching stock moves', async () => {
    const inv = (await A.post('/billing/docs', { type: 'invoice', customerId: tn.id, items: [item(cam, 3)] })).body.data;
    expect(inv.totals).toMatchObject({ taxable: 300000, cgst: 27000, sgst: 27000, igst: 0, grandTotal: 354000 });
    expect(inv.items[0].costPrice).toBe(60000);
    expect(await stockOf(A, cam.id)).toBe(7);
    // Editing re-syncs (only the difference moves).
    expect((await A.patch(`/billing/docs/${inv.id}`, { items: [item(cam, 5)] })).status).toBe(200);
    expect(await stockOf(A, cam.id)).toBe(5);
    // Not enough stock: refused up front and no stock or numbers are consumed.
    const tooMany = await A.patch(`/billing/docs/${inv.id}`, { items: [item(cam, 20)] });
    expect(tooMany.status).toBe(409);
    expect(await stockOf(A, cam.id)).toBe(5);
    const big = await A.post('/billing/docs', { type: 'invoice', customerId: tn.id, items: [item(cam, 50)] });
    expect(big.status).toBe(409);
    const inv2 = (await A.post('/billing/docs', { type: 'invoice', customerId: tn.id, items: [item(cam, 2)] })).body.data;
    expect(Number(inv2.number.slice(-4))).toBe(Number(inv.number.slice(-4)) + 1); // continuous numbering
    expect(await stockOf(A, cam.id)).toBe(3);
    // Cancel reverses; deleting the cancelled invoice does not reverse twice.
    expect((await A.post(`/billing/docs/${inv2.id}/status`, { status: 'Cancelled' })).status).toBe(200);
    expect(await stockOf(A, cam.id)).toBe(5);
    expect((await A.del(`/billing/docs/${inv2.id}`)).status).toBe(204);
    expect(await stockOf(A, cam.id)).toBe(5);
    const kinds = (await A.get(`/billing/inventory/${cam.id}/log`)).body.data.moves.map((m) => m.qty);
    expect(kinds).toEqual([2, -2, -2, -3, 10]); // newest first: cancel, invoice 2, edit, invoice 1, opening
  });

  it('credit notes against an invoice bring goods back and reduce its balance', async () => {
    const inv = (await A.post('/billing/docs', { type: 'invoice', customerId: tn.id, items: [item(cam, 2)] })).body.data; // 236000
    expect(await stockOf(A, cam.id)).toBe(3);
    const draft = (await A.post('/billing/docs', { type: 'credit_note', customerId: tn.id, againstDocId: inv.id, items: [item(cam, 1)] })).body.data;
    expect(draft.status).toBe('Draft');
    expect(await stockOf(A, cam.id)).toBe(3); // drafts do not move stock
    expect((await A.post(`/billing/docs/${draft.id}/status`, { status: 'Issued' })).status).toBe(200);
    expect(await stockOf(A, cam.id)).toBe(4);
    let d = (await A.get(`/billing/docs/${inv.id}`)).body.data;
    expect(d).toMatchObject({ amountCredited: 118000, balance: 118000, status: 'Partially Paid' });
    expect(d.creditNotes).toHaveLength(1);
    // Cannot credit more than the invoice; payments respect the credited balance.
    expect((await A.post('/billing/docs', { type: 'credit_note', customerId: tn.id, againstDocId: inv.id, issue: true, items: [item(cam, 2)] })).status).toBe(400);
    expect((await A.post('/payments', { docId: inv.id, amount: 1200 })).status).toBe(400);
    // Invoice with an issued credit note cannot be cancelled until the note is cancelled.
    expect((await A.post(`/billing/docs/${inv.id}/status`, { status: 'Cancelled' })).status).toBe(409);
    expect((await A.post(`/billing/docs/${draft.id}/status`, { status: 'Cancelled' })).status).toBe(200);
    expect(await stockOf(A, cam.id)).toBe(3);
    d = (await A.get(`/billing/docs/${inv.id}`)).body.data;
    expect(d).toMatchObject({ amountCredited: 0, status: 'Unpaid' });
    // A price-only credit note does not move stock.
    await A.post('/billing/docs', { type: 'credit_note', customerId: tn.id, againstDocId: inv.id, issue: true, stockMode: 'none', items: [{ name: 'Price correction', qty: 1, unitPrice: 100, gstRate: 18 }] });
    expect(await stockOf(A, cam.id)).toBe(3);
  });

  it('challans move stock when issued, and the invoice made from them does not move it again', async () => {
    const ch = (await A.post('/billing/docs', { type: 'challan', customerId: tn.id, items: [item(cam, 1)] })).body.data;
    expect(await stockOf(A, cam.id)).toBe(3);
    await A.post(`/billing/docs/${ch.id}/status`, { status: 'Issued' });
    expect(await stockOf(A, cam.id)).toBe(2);
    const inv = await A.post(`/billing/docs/${ch.id}/convert`, { to: 'invoice' });
    expect(inv.status).toBe(201);
    expect(inv.body.data.stockMode).toBe('none');
    expect(await stockOf(A, cam.id)).toBe(2);
    expect((await A.get(`/billing/docs/${ch.id}`)).body.data.status).toBe('Converted');
    // Quotations and proformas never move stock.
    await A.post('/billing/docs', { type: 'quotation', customerId: tn.id, items: [item(cam, 2)] });
    await A.post('/billing/docs', { type: 'proforma', customerId: tn.id, items: [item(cam, 2)] });
    expect(await stockOf(A, cam.id)).toBe(2);
  });

  it('records delivery details with photos uploaded for that purpose', async () => {
    const ch = (await A.post('/billing/docs', { type: 'challan', customerId: tn.id, issue: true, items: [item(cam, 1)] })).body.data;
    const other = (await upload(await newOrg('Elsewhere'), 'billing.delivery')).body.data;
    const mine = (await upload(org, 'billing.delivery')).body.data;
    expect(mine.id).toBeTruthy();
    const r = await A.post(`/billing/docs/${ch.id}/delivery`, { vehicle: 'TN 01 AB 1234', driver: 'Ravi', deliveredTo: 'Store keeper', photoIds: [mine.id] });
    expect(r.status).toBe(200);
    expect(r.body.data.delivery).toMatchObject({ vehicle: 'TN 01 AB 1234', deliveredTo: 'Store keeper' });
    expect(r.body.data.delivery.photos).toHaveLength(1);
    expect((await A.post(`/billing/docs/${ch.id}/delivery`, { photoIds: [other.id] })).status).toBe(400); // another org's file
  });
});

describe('purchases, vendors, expenses, accounts, ledgers and reports', () => {
  let org, A, tn, ka, X, Y, kaVendor, tnVendor, cash, bank, inv1, inv2, purchase;
  beforeAll(async () => {
    ({ org, A, tn, ka } = await setupOrg('Books'));
    cash = (await A.post('/billing/accounts', { name: 'Cash', kind: 'cash', openingBalance: 1000 })).body.data;
    bank = (await A.post('/billing/accounts', { name: 'SBI Current', kind: 'bank', openingBalance: 10000, ifsc: 'SBIN0001234' })).body.data;
    X = await product(A, { name: 'Camera X', sku: 'X1', hsn: '852580', price: 1000, purchasePrice: 600, openingStock: 10 });
    Y = await product(A, { name: 'Cable Y', sku: 'Y1', hsn: '854449', price: 500, purchasePrice: 300, gstRate: 5, openingStock: 10, lowStockAt: 8 });
    kaVendor = (await A.post('/billing/vendors', { name: 'KA Distributor', state: 'Karnataka', gstin: '29AABCS1234K1Z5', phone: '9845012345' })).body.data;
    tnVendor = (await A.post('/billing/vendors', { name: 'TN Wholesale', state: 'Tamil Nadu' })).body.data;
    inv1 = (await A.post('/billing/docs', { type: 'invoice', customerId: tn.id, items: [item(X, 2)] })).body.data; // 2360
    inv2 = (await A.post('/billing/docs', { type: 'invoice', customerId: ka.id, items: [item(Y, 4)] })).body.data; // 2100 IGST
    await A.post('/billing/docs', { type: 'credit_note', customerId: tn.id, againstDocId: inv1.id, issue: true, items: [item(X, 1)] }); // 1180
    await A.post('/payments', { docId: inv1.id, amount: 1180, mode: 'Cash' });
  });

  it('uses IGST for an out-of-state vendor, brings stock in and updates the purchase price', async () => {
    const r = await A.post('/billing/purchases', { vendorId: kaVendor.id, billNo: 'KA-77', items: [item(X, 5, 600)] });
    expect(r.status).toBe(201);
    purchase = r.body.data;
    expect(purchase.number).toMatch(/^PUR\/\d{4}-\d{2}\/0001$/);
    expect(purchase).toMatchObject({ interState: true, status: 'Unpaid' });
    expect(purchase.totals).toMatchObject({ taxable: 300000, igst: 54000, cgst: 0, grandTotal: 354000 });
    expect(await stockOf(A, X.id)).toBe(14); // 10 − 2 + 1 + 5
    const local = (await A.post('/billing/purchases', { vendorId: tnVendor.id, items: [{ name: 'Packing material', qty: 1, unitPrice: 100, gstRate: 18 }] })).body.data;
    expect(local.totals).toMatchObject({ cgst: 900, sgst: 900, igst: 0 });
    await A.post(`/billing/purchases/${local.id}/cancel`);
    // The same state spelt with other spaces or capitals ("TamilNadu"), or filled from the GSTIN, is still the company's state.
    await A.patch(`/billing/vendors/${tnVendor.id}`, { state: 'TAMILNADU' });
    const same = (await A.post('/billing/purchases', { vendorId: tnVendor.id, items: [{ name: 'Tape', qty: 1, unitPrice: 100, gstRate: 18 }] })).body.data;
    expect(same.totals).toMatchObject({ cgst: 900, sgst: 900, igst: 0 });
    await A.post(`/billing/purchases/${same.id}/cancel`);
    await A.patch(`/billing/vendors/${tnVendor.id}`, { state: 'Tamil Nadu' });
  });

  it('tracks vendor payments, refuses overpayment and protects paid bills', async () => {
    expect((await A.post(`/billing/purchases/${purchase.id}/payments`, { amount: 4000 })).status).toBe(400);
    const pay = await A.post(`/billing/purchases/${purchase.id}/payments`, { amount: 1000, mode: 'Bank transfer' });
    expect(pay.status).toBe(201);
    expect(pay.body.data.accountId).toBe(bank.id); // default bank account by mode
    let p = (await A.get(`/billing/purchases/${purchase.id}`)).body.data;
    expect(p).toMatchObject({ status: 'Partially Paid', amountPaid: 100000, balance: 254000 });
    expect((await A.post(`/billing/purchases/${purchase.id}/cancel`)).status).toBe(409);
    await A.del(`/billing/vendor-payments/${p.payments[0].id}`);
    await A.post(`/billing/purchases/${purchase.id}/payments`, { amount: 3540, accountId: bank.id });
    p = (await A.get(`/billing/purchases/${purchase.id}`)).body.data;
    expect(p.status).toBe('Paid');
    const v = (await A.get(`/billing/vendors/${kaVendor.id}`)).body.data;
    expect(v).toMatchObject({ purchased: 354000, paid: 354000, balance: 0 });
  });

  it('refuses to cancel a purchase whose goods were already sold', async () => {
    const router = await product(A, { name: 'Router', price: 2000, purchasePrice: 1500 });
    const pur = (await A.post('/billing/purchases', { vendorId: tnVendor.id, items: [item(router, 3, 1500)] })).body.data;
    expect(await stockOf(A, router.id)).toBe(3);
    const sale = (await A.post('/billing/docs', { type: 'invoice', customerId: tn.id, items: [item(router, 2)] })).body.data;
    const r = await A.post(`/billing/purchases/${pur.id}/cancel`);
    expect(r.status).toBe(409);
    expect(r.body.error.message).toMatch(/already sold/);
    await A.post(`/billing/docs/${sale.id}/status`, { status: 'Cancelled' });
    expect((await A.post(`/billing/purchases/${pur.id}/cancel`)).status).toBe(200);
    expect(await stockOf(A, router.id)).toBe(0);
  });

  it('records expenses with optional input GST into the chosen account', async () => {
    expect((await A.post('/billing/expenses', { category: 'Courier', amount: 100 })).status).toBe(400); // unknown category
    const cats = (await A.get('/billing/expense-categories')).body.data;
    expect((await A.put('/billing/expense-categories', { categories: [...cats, 'Courier'] })).body.data).toContain('Courier');
    const rent = (await A.post('/billing/expenses', { category: 'Rent', amount: 5000, mode: 'Bank transfer', accountId: bank.id })).body.data;
    expect(rent).toMatchObject({ total: 500000, cgst: 0, accountId: bank.id });
    const net = (await A.post('/billing/expenses', { category: 'Internet & phone', amount: 1000, gstRate: 18, mode: 'Cash' })).body.data;
    expect(net).toMatchObject({ amount: 100000, cgst: 9000, sgst: 9000, total: 118000, accountId: cash.id });
    const list = (await A.get('/billing/expenses')).body;
    expect(list.meta.amount).toBe(618000);
    expect(list.meta.total).toBe(2); // record count for paging
  });

  it('computes account balances and statements from everything posted to them', async () => {
    await A.post('/billing/account-entries', { kind: 'contra', accountId: cash.id, toAccountId: bank.id, amount: 500, note: 'Deposit' });
    expect((await A.post('/billing/account-entries', { kind: 'contra', accountId: cash.id, toAccountId: cash.id, amount: 5 })).status).toBe(422);
    const accs = (await A.get('/billing/accounts')).body.data;
    const c = accs.accounts.find((a) => a.id === cash.id), b = accs.accounts.find((a) => a.id === bank.id);
    expect(c.balance).toBe(100000 + 118000 - 118000 - 50000); // opening + payment − internet − transfer
    expect(b.balance).toBe(1000000 - 354000 - 500000 + 50000); // opening − vendor − rent + transfer
    const st = (await A.get(`/billing/accounts/${bank.id}/statement`)).body.data;
    expect(st.opening).toBe(1000000);
    expect(st.closing).toBe(b.balance);
    expect(st.rows.at(-1).balance).toBe(b.balance);
    expect((await A.del(`/billing/accounts/${bank.id}`)).status).toBe(409); // has transactions
  });

  it('builds customer and vendor ledgers with running balances', async () => {
    await A.put(`/billing/customers/${ka.id}/profile`, { openingBalance: 500 });
    const lk = (await A.get(`/billing/ledger/customer/${ka.id}`)).body.data;
    expect(lk.opening).toBe(50000);
    expect(lk.closing).toBe(50000 + 210000);
    const lt = (await A.get(`/billing/ledger/customer/${tn.id}`)).body.data;
    expect(lt.rows.map((r) => r.kind)).toEqual(['invoice', 'credit_note', 'payment']);
    expect(lt.rows.map((r) => r.balance)).toEqual([236000, 118000, 0]);
    const lv = (await A.get(`/billing/ledger/vendor/${kaVendor.id}`)).body.data;
    expect(lv.rows[0]).toMatchObject({ kind: 'purchase', debit: 354000 });
    expect(lv.closing).toBe(0);
    const custs = (await A.get('/billing/customers')).body;
    expect(custs.data.find((x) => x.id === ka.id)).toMatchObject({ billed: 210000, balance: 260000 });
    expect(custs.meta.receivable).toBe(260000);
  });

  it('produces GST, HSN, profit and P&L reports from the books', async () => {
    const R = async (k) => (await A.get(`/billing/reports/${k}`)).body.data;
    const sales = await R('sales');
    expect(sales.totals).toMatchObject({ taxable: 400000, total: 446000 });
    const gst = await R('gst_sales');
    expect(gst.rows.find((r) => r.rate === '18%')).toMatchObject({ invoiced: 200000, returned: 100000, taxable: 100000, cgst: 9000, sgst: 9000, igst: 0 });
    expect(gst.rows.find((r) => r.rate === '5%')).toMatchObject({ taxable: 200000, igst: 10000 });
    const hsn = await R('hsn');
    expect(hsn.rows.find((r) => r.hsn === '852580')).toMatchObject({ qty: 1, taxable: 100000 });
    const items = await R('items');
    expect(items.rows.find((r) => r.item === 'Camera X')).toMatchObject({ qty: 1, sales: 100000, cost: 60000, profit: 40000 });
    expect(items.rows.find((r) => r.item === 'Cable Y')).toMatchObject({ qty: 4, sales: 200000, cost: 120000, profit: 80000 });
    const pnl = await R('pnl');
    expect(pnl.summary).toMatchObject({ netSales: 300000, cogs: 180000, gross: 120000, expenses: 600000, net: -480000 });
    const itc = await R('gst_purchases');
    expect(itc.totals.itc).toBe(54000 + 18000);
    const ex = await R('expenses');
    expect(ex.rows.map((r) => [r.category, r.total])).toEqual([['Rent', 500000], ['Internet & phone', 118000]]);
    const parties = await R('parties');
    expect(parties.rows.find((r) => r.id === tn.id)).toMatchObject({ billed: 236000, credited: 118000, received: 118000, balance: 0 });
    const stock = await R('stock');
    expect(stock.rows.find((r) => r.item === 'Camera X')).toMatchObject({ stock: 14, value: 14 * 60000 });
    const csv = await A.get('/billing/reports/gst_sales?format=csv');
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text).toContain('Net taxable');
    expect(csv.text).toContain('1000.00');
  });

  it('summarises the business on the overview and insights tabs', async () => {
    const o = (await A.get('/billing/overview')).body.data;
    expect(o.sales).toMatchObject({ month: 446000, invoices: 2, received: 118000, receivable: 260000 });
    expect(o.payables.total).toBe(0);
    expect(o.accounts.total).toBe(50000 + 196000);
    expect(o.stock.items.map((s) => s.name)).toContain('Cable Y'); // 6 left, alert at 8
    const ins = (await A.get('/billing/insights')).body.data;
    expect(ins.totals.sales).toBe(446000);
    expect(ins.series).toHaveLength(12);
    expect(ins.topProducts[0]).toMatchObject({ name: 'Cable Y', amount: 200000 });
    expect(ins.collectionEfficiency).toBeCloseTo((118000 / 446000) * 100, 0);
    const counts = (await A.get('/billing/tab-counts')).body.data;
    expect(counts).toMatchObject({ invoice: 3, purchases: 4, vendors: 2 }); // list counts include the cancelled router invoice
  });

  it('isolates every billing record from other organizations', async () => {
    const B = as(await newOrg('Outsider'));
    const exp = (await A.get('/billing/expenses')).body.data[0];
    for (const p of [`/billing/vendors/${kaVendor.id}`, `/billing/purchases/${purchase.id}`, `/billing/ledger/customer/${tn.id}`, `/billing/ledger/vendor/${kaVendor.id}`,
      `/billing/accounts/${bank.id}/statement`, `/billing/docs/${inv1.id}/pdf`, `/billing/docs/${inv1.id}/print-data`, `/billing/inventory/${X.id}/log`, `/billing/customers/${tn.id}/profile`]) {
      expect((await B.get(p)).status, p).toBe(404);
    }
    expect((await B.patch(`/billing/expenses/${exp.id}`, { amount: 1 })).status).toBe(404);
    expect((await B.post(`/billing/purchases/${purchase.id}/payments`, { amount: 1 })).status).toBe(404);
    expect((await B.post('/billing/purchases', { vendorId: kaVendor.id, items: [{ name: 'x', qty: 1, unitPrice: 1, gstRate: 0 }] })).status).toBe(400);
    expect((await B.post('/billing/inventory/adjust', { productId: X.id, mode: 'add', qty: 1, reason: 'test' })).status).toBe(404);
    expect((await B.get('/billing/vendors')).body.data).toHaveLength(0);
    expect(inv2.id).toBeTruthy();
    expect(org).toBeTruthy();
  });
});

describe('inventory, permissions and credit control', () => {
  let org, A, tn, cam, exec, manager, leader;
  beforeAll(async () => {
    ({ org, A, tn } = await setupOrg('Control'));
    cam = await product(A, { name: 'Bullet Camera', sku: 'BC-1', price: 1000, purchasePrice: 500, openingStock: 4, lowStockAt: 5 });
    await product(A, { name: 'Empty Box', sku: 'EB-1', price: 100, openingStock: 0 });
    await product(A, { name: 'Full Shelf', sku: 'FS-1', price: 100, purchasePrice: 50, openingStock: 50, lowStockAt: 5 });
    exec = await addMember(org, 'sales_executive');
    manager = await addMember(org, 'sales_manager');
    leader = await addMember(org, 'team_leader');
  });

  it('filters stock by level, values it, and adjusts with a reason', async () => {
    const inv = (await A.get('/billing/inventory')).body.data;
    expect(inv.summary).toMatchObject({ products: 3, out: 1, low: 1, in: 1, value: 4 * 50000 + 50 * 5000 });
    expect((await A.get('/billing/inventory?stock=out')).body.data.data.map((p) => p.sku)).toEqual(['EB-1']);
    expect((await A.get('/billing/inventory?stock=low')).body.data.data.map((p) => p.sku)).toEqual(['BC-1']);
    expect((await A.get('/billing/inventory?stock=in')).body.data.data.map((p) => p.sku)).toEqual(['FS-1']);
    expect((await A.post('/billing/inventory/adjust', { productId: cam.id, mode: 'add', qty: 2, reason: '' })).status).toBe(422);
    const r = await A.post('/billing/inventory/adjust', { productId: cam.id, mode: 'set', qty: 9, reason: 'Physical count' });
    expect(r.body.data.product.stock).toBe(9);
    expect((await A.post('/billing/inventory/adjust', { productId: cam.id, mode: 'remove', qty: 20, reason: 'Damaged' })).status).toBe(409);
    const ids = (await A.get('/billing/inventory')).body.data.data;
    const bulk = await A.post('/billing/inventory/bulk', { reason: 'Year-end count', items: ids.map((p) => ({ productId: p.id, stock: 6 })) });
    expect(bulk.body.data).toMatchObject({ changed: 3, unchanged: 0 });
    const log = (await A.get(`/billing/inventory/${cam.id}/log`)).body.data.moves;
    expect(log[0]).toMatchObject({ kind: 'adjustment', qty: -3, balance: 6, note: 'Year-end count' });
  });

  it('enforces billing permissions on every new endpoint', async () => {
    const E = as(exec), M = as(manager), L = as(leader);
    expect((await E.get('/billing/inventory')).status).toBe(200); // inventory.view
    expect((await E.post('/billing/inventory/adjust', { productId: cam.id, mode: 'add', qty: 1, reason: 'x1' })).status).toBe(403);
    expect((await E.get('/billing/vendors')).status).toBe(403);
    expect((await E.post('/billing/purchases', {})).status).toBe(403);
    expect((await E.get('/billing/reports/sales')).status).toBe(403);
    expect((await E.get('/billing/accounts')).status).toBe(403);
    expect((await E.post('/billing/import/products/preview', { csv: 'Name,Price\nA,1' })).status).toBe(403);
    expect((await M.get('/billing/reports/pnl')).status).toBe(200);
    expect((await M.get('/billing/reports/sales?format=csv')).status).toBe(200);
    expect((await M.post('/billing/purchases', { vendorId: '0123456789abcdef01234567', items: [] })).status).toBe(403);
    expect((await M.put('/billing/settings', { upiId: 'x@bank' })).status).toBe(403);
    expect((await L.get('/billing/reports/purchases')).status).toBe(403);
    expect((await L.get('/billing/reports/sales?format=csv')).status).toBe(403); // no reports.export
    const list = (await L.get('/billing/reports')).body.data.map((r) => r.key);
    expect(list).toContain('sales');
    expect(list).not.toContain('pnl');
  });

  it('stops invoices beyond the credit limit until an approver allows them', async () => {
    const E = as(exec);
    expect((await E.put(`/billing/customers/${tn.id}/profile`, { creditLimit: 1 })).status).toBe(403);
    await A.put(`/billing/customers/${tn.id}/profile`, { creditLimit: 3000, creditDays: 10 });
    const ok1 = await E.post('/billing/docs', { type: 'invoice', customerId: tn.id, items: [item(cam, 2)] }); // 2360
    expect(ok1.status).toBe(201);
    expect(new Date(ok1.body.data.dueDate) - new Date(ok1.body.data.date)).toBe(10 * 864e5); // credit days → due date
    const blocked = await E.post('/billing/docs', { type: 'invoice', customerId: tn.id, items: [item(cam, 1)] });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('CREDIT_LIMIT');
    expect(blocked.body.error.details.credit).toMatchObject({ outstanding: 236000, creditLimit: 300000, overLimit: true });
    const check = (await E.get(`/billing/credit-check?customerId=${tn.id}&amount=1180`)).body.data;
    expect(check).toMatchObject({ blocked: true, available: 64000 });

    const req = await E.post('/billing/credit-approvals', { customerId: tn.id, amount: 1180, note: 'Urgent site order' });
    expect(req.status).toBe(201);
    expect((await E.post('/billing/credit-approvals', { customerId: tn.id, amount: 1180 })).body.data.already).toBe(true);
    const bell = (await A.get('/notifications')).body.data.items;
    expect(bell.some((n) => n.type === 'billing.credit_request')).toBe(true);
    const id = req.body.data.approval.id;
    expect((await E.post(`/billing/credit-approvals/${id}/decide`, { approve: true })).status).toBe(403);
    expect((await A.post(`/billing/credit-approvals/${id}/decide`, { approve: true })).body.data.status).toBe('approved');
    expect((await E.get('/notifications')).body.data.items.some((n) => n.type === 'billing.credit_decision')).toBe(true);

    const allowed = await E.post('/billing/docs', { type: 'invoice', customerId: tn.id, items: [item(cam, 1)] });
    expect(allowed.status).toBe(201);
    expect(allowed.body.data.creditApprovalId).toBe(id);
    expect((await A.get('/billing/credit-approvals')).body.data.find((a) => a.id === id).status).toBe('used');
    expect((await E.post('/billing/docs', { type: 'invoice', customerId: tn.id, items: [item(cam, 1)] })).status).toBe(409); // approval used up
    expect((await A.post('/billing/docs', { type: 'invoice', customerId: tn.id, items: [item(cam, 1)] })).status).toBe(201); // approver may override
  });
});

describe('settings, print, PDF and CSV import', () => {
  let org, A, tn, inv;
  beforeAll(async () => {
    ({ org, A, tn } = await setupOrg('Print'));
    inv = (await A.post('/billing/docs', { type: 'invoice', customerId: tn.id, items: [{ name: 'Installation', qty: 1, unitPrice: 1500, gstRate: 18, hsn: '998732' }] })).body.data;
  });

  it('saves bank, UPI, logo and signature settings and checks file purposes', async () => {
    const wrong = (await upload(org, 'product.photo')).body.data;
    expect((await A.put('/billing/settings', { logoId: wrong.id })).status).toBe(400);
    const logo = (await upload(org, 'billing.logo')).body.data;
    const sign = (await upload(org, 'billing.signature')).body.data;
    const r = await A.put('/billing/settings', {
      logoId: logo.id, signatureId: sign.id, upiId: 'shop@okhdfc', upiName: 'Print Shop', template: 'modern', signName: 'Owner',
      banks: [{ label: 'Current', holder: 'Print Pvt Ltd', bankName: 'HDFC', accountNo: '123456789', ifsc: 'HDFC0000001' }], terms: { invoice: 'Pay in 7 days' },
    });
    expect(r.status).toBe(200);
    expect(r.body.data.logo.url).toContain('/files/');
    expect((await A.put('/billing/settings', { upiId: 'not a upi' })).status).toBe(422);
    const q = (await A.post('/billing/docs', { type: 'invoice', customerId: tn.id, items: [{ name: 'AMC', qty: 1, unitPrice: 100, gstRate: 18 }] })).body.data;
    expect(q.terms).toBe('Pay in 7 days'); // default terms per document type
  });

  it('prints a UPI QR for the balance and renders PDFs in every template', async () => {
    const pd = (await A.get(`/billing/docs/${inv.id}/print-data`)).body.data;
    expect(pd.upi.qr).toMatch(/^data:image\/png;base64,/);
    expect(pd.upi.link).toContain('pa=shop%40okhdfc');
    expect(pd.upi.amount).toBe(177000);
    for (const t of ['classic', 'modern', 'thermal']) {
      const r = await binary(api.get(`${V1}/billing/docs/${inv.id}/pdf?template=${t}`).set(org.auth));
      expect(r.status, t).toBe(200);
      expect(r.headers['content-type']).toBe('application/pdf');
      expect(r.body.subarray(0, 4).toString()).toBe('%PDF');
    }
  });

  it('prints the GST format, keeps line descriptions through conversion and prints the jurisdiction line', async () => {
    const set = await A.put('/billing/settings', { template: 'gst', jurisdiction: 'Chennai' });
    expect(set.status).toBe(200);
    expect(set.body.data).toMatchObject({ template: 'gst', jurisdiction: 'Chennai' });
    expect((await A.put('/billing/settings', { template: 'fancy' })).status).toBe(422);
    const line = { name: 'Dome camera', description: 'SN-001\nSN-002\nWarranty 2 years', hsn: '85258900', qty: 2, unitPrice: 2500, gstRate: 18 };
    const q = (await A.post('/billing/docs', { type: 'quotation', customerId: tn.id, items: [line, { name: 'Cable', qty: 10, unitPrice: 20, gstRate: 18 }] })).body.data;
    expect(q.items[0].description).toBe('SN-001\nSN-002\nWarranty 2 years');
    expect(q.items[1].description).toBeUndefined();
    await A.post(`/billing/docs/${q.id}/status`, { status: 'Approved' });
    const inv2 = (await A.post(`/billing/docs/${q.id}/convert`, { to: 'invoice' })).body.data;
    expect(inv2.items[0].description).toBe('SN-001\nSN-002\nWarranty 2 years');
    expect((await A.get(`/billing/docs/${inv2.id}`)).body.data.sourceDoc).toMatchObject({ number: q.number, type: 'quotation', date: expect.any(String) });
    expect((await A.get(`/billing/docs/${inv2.id}/print-data`)).body.data).toMatchObject({ template: 'gst', jurisdiction: 'Chennai' });
    // The settings' design (no ?template) and an explicit one, for every document type.
    const ka = (await A.post('/customers', { name: 'Print Mysuru Buyer', state: 'Karnataka', gstin: '29ABCDE1234F1Z5', shippingAddress: 'Godown 4\nMysuru' })).body.data;
    const pi = (await A.post('/billing/docs', { type: 'proforma', customerId: ka.id, items: [line], otherCharges: { label: 'Freight', amount: 200 }, extraDiscount: 10 })).body.data;
    const ch = (await A.post('/billing/docs', { type: 'challan', customerId: ka.id, items: [line] })).body.data;
    const cn = (await A.post('/billing/docs', { type: 'credit_note', customerId: tn.id, againstDocId: inv2.id, items: [{ ...line, qty: 1 }] })).body.data;
    for (const [d, query] of [[q, ''], [inv2, ''], [pi, ''], [ch, '?template=gst'], [cn, '?template=gst'], [inv, '?template=gst']]) {
      expect(d?.id, 'document made').toBeTruthy();
      const r = await binary(api.get(`${V1}/billing/docs/${d.id}/pdf${query}`).set(org.auth));
      expect(r.status, d.type).toBe(200);
      expect(r.headers['content-type']).toBe('application/pdf');
      expect(r.body.subarray(0, 4).toString()).toBe('%PDF');
    }
    // A long invoice runs onto more pages.
    const many = (await A.post('/billing/docs', { type: 'invoice', customerId: tn.id, items: Array.from({ length: 40 }, (_, i) => ({ ...line, name: `Camera ${i + 1}` })) })).body.data;
    const long = await binary(api.get(`${V1}/billing/docs/${many.id}/pdf`).set(org.auth));
    expect(long.status).toBe(200);
    expect((long.body.toString('latin1').match(/\/Type \/Page\b/g) || []).length).toBeGreaterThan(1);
    // A purchase bill has no GST format of its own: it prints in the classic layout.
    const vendor = (await A.post('/billing/vendors', { name: 'Print Paper Mills', state: 'Tamil Nadu' })).body.data;
    const bill = (await A.post('/billing/purchases', { vendorId: vendor.id, items: [{ name: 'Paper', qty: 1, unitPrice: 500, gstRate: 12 }] })).body.data;
    const pb = await binary(api.get(`${V1}/billing/purchases/${bill.id}/pdf?template=gst`).set(org.auth));
    expect(pb.status).toBe(200);
    expect(pb.body.subarray(0, 4).toString()).toBe('%PDF');
    // Clearing the jurisdiction leaves the line out.
    expect((await A.put('/billing/settings', { jurisdiction: '', template: 'modern' })).body.data).toMatchObject({ jurisdiction: '', template: 'modern' });
  });

  it('imports CSV with a preview of row errors and duplicates, then exports', async () => {
    await A.post('/products', { name: 'Existing', sku: 'DUP-1', price: 10, gstRate: 18 });
    const csv = 'Name,SKU,Selling price,Purchase price,GST %,Opening stock,Low stock alert\nNew Cam,NC-1,"1,200",800,18,7,2\nNo Price,NP-1,,,18,,\nCopy,DUP-1,50,,18,,\nBad GST,BG-1,10,,13,,\n';
    const pv = (await A.post('/billing/import/products/preview', { csv })).body.data;
    expect(pv).toMatchObject({ total: 4, valid: 1, invalid: 2, duplicates: 1 });
    expect(pv.rows[1].errors.join()).toMatch(/price/);
    const cm = (await A.post('/billing/import/products/commit', { csv })).body.data;
    expect(cm).toMatchObject({ created: 1, skipped: 1, invalid: 2 });
    const p = (await A.get('/products?q=New Cam')).body.data[0];
    expect(p).toMatchObject({ price: 120000, purchasePrice: 80000, trackStock: true, stock: 7, lowStockAt: 2 });
    const vc = (await A.post('/billing/import/vendors/commit', { csv: 'Vendor name,GSTIN,State\nNorth Supplies,07AAACN1234A1Z5,Delhi\n' })).body.data;
    expect(vc.created).toBe(1);
    const cc = (await A.post('/billing/import/customers/commit', { csv: 'Name,Phone,Credit limit,Credit days\nImported Buyer,9811122233,25000,20\n' })).body.data;
    expect(cc.created).toBe(1);
    const imported = (await A.get('/billing/customers?q=Imported')).body.data[0];
    expect(imported).toMatchObject({ creditLimit: 2500000, creditDays: 20 });
    expect((await A.post('/billing/import/widgets/preview', { csv })).status).toBe(404);
    const ex = await A.get('/billing/products/export');
    expect(ex.text).toContain('New Cam');
    expect((await A.get('/billing/vendors/export')).text).toContain('North Supplies');
    expect((await A.get('/billing/import/products/template')).text).toContain('Selling price');
  });
});
