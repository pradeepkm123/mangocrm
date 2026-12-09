import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { computeTotals } from '../src/utils/money.js';
import { BillingDoc } from '../src/models/index.js';

const CLIENT_MONEY = fileURLToPath(new URL('../../frontend/src/lib/money.ts', import.meta.url));

useTestApp();

/**
 * The "Create quotation" flow of the document editor: bill of supply (own number series, no GST),
 * reference, other charges, the round-off switch, the bank account and seal printed on the
 * document, links to leads, and Save as draft vs Save.
 */
const V1 = '/api/v1';
const as = (who) => ({
  get: (p) => api.get(V1 + p).set(who.auth),
  post: (p, b = {}) => api.post(V1 + p).set(who.auth).send(b),
  patch: (p, b) => api.patch(V1 + p).set(who.auth).send(b),
  put: (p, b) => api.put(V1 + p).set(who.auth).send(b),
});

async function setupOrg(name) {
  const org = await newOrg(name);
  const A = as(org);
  await A.patch('/settings/organization', { state: 'Tamil Nadu', gstin: '33ABCDE1234F1Z5', legalName: `${name} Pvt Ltd` });
  const tn = (await A.post('/customers', { name: `${name} Local Buyer`, state: 'Tamil Nadu', phone: `9${String(Date.now()).slice(-9)}` })).body.data;
  const ka = (await A.post('/customers', { name: `${name} Bengaluru Buyer`, state: 'Karnataka', gstin: '29ABCDE1234F1Z5' })).body.data;
  return { org, A, tn, ka };
}
const stockOf = async (A, id) => (await A.get(`/billing/inventory/${id}/log`)).body.data.product.stock;
const camLine = (p, qty) => ({ productId: p.id, name: p.name, qty, unitPrice: p.price / 100, gstRate: p.gstRate });

describe('totals with other charges and the round-off switch', () => {
  it('taxes other charges at the highest line rate and can keep the exact paise', () => {
    const items = [{ qty: 1, unitPrice: 100000, gstRate: 18 }, { qty: 1, unitPrice: 50000, gstRate: 5 }];
    const { totals, charges } = computeTotals(items, { charges: 10000 });
    expect(charges).toEqual({ amount: 10000, gstRate: 18, cgst: 900, sgst: 900, igst: 0, total: 11800 });
    expect(totals).toMatchObject({ taxable: 160000, charges: 10000, cgst: 9000 + 1250 + 900, sgst: 9000 + 1250 + 900, igst: 0, grandTotal: 182300 });
    const inter = computeTotals(items, { charges: 10000, interState: true });
    expect(inter.totals).toMatchObject({ cgst: 0, sgst: 0, igst: 18000 + 2500 + 1800 });
    // Every line at 0% (a bill of supply): the charges carry no tax either.
    expect(computeTotals([{ qty: 1, unitPrice: 100000, gstRate: 0 }], { charges: 10000 }).totals).toMatchObject({ taxable: 110000, cgst: 0, sgst: 0, igst: 0, grandTotal: 110000 });
    const odd = [{ qty: 1, unitPrice: 9999, gstRate: 18 }];
    expect(computeTotals(odd).totals).toMatchObject({ roundOff: 1, grandTotal: 11800 });
    expect(computeTotals(odd, { roundOff: false }).totals).toMatchObject({ roundOff: 0, grandTotal: 11799 });
  });
});

describe('the editor preview matches the server', () => {
  // The document editor shows previewTotals (frontend/src/lib/money.ts) before saving; the server
  // recomputes with computeTotals. Both must give the same paise for the same input.
  it.skipIf(!existsSync(CLIENT_MONEY))('gives identical totals for random documents', async () => {
    const { previewTotals } = await import(CLIENT_MONEY);
    let seed = 7;
    const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    const RATES = [0, 0.25, 3, 5, 12, 18, 28];
    for (let k = 0; k < 400; k += 1) {
      const items = Array.from({ length: 1 + rnd(5) }, () => ({ name: 'x', qty: (1 + rnd(40)) / (rnd(3) ? 1 : 4), unitPrice: rnd(2_000_000), discountPct: rnd(4) ? 0 : rnd(30), gstRate: RATES[rnd(RATES.length)] }));
      const opts = { interState: !!rnd(2), extraDiscount: rnd(3) ? 0 : rnd(50_000), charges: rnd(2) ? 0 : rnd(100_000), roundOff: !!rnd(3) };
      const server = computeTotals(items, opts);
      const client = previewTotals(items, opts.interState, opts.extraDiscount, { charges: opts.charges, roundOff: opts.roundOff });
      expect(client.totals).toEqual(server.totals);
      expect(client.charges).toEqual(server.charges);
      expect(client.lines.map((l) => l.total)).toEqual(server.lines.map((l) => l.total));
    }
  });
});

describe('create quotation flow', () => {
  let org, A, tn, ka, cam, bankA, bankB, cash;
  beforeAll(async () => {
    ({ org, A, tn, ka } = await setupOrg('Quote'));
    cam = (await A.post('/products', { name: 'Dome Camera', sku: 'QCAM-1', price: 1000, gstRate: 18, trackStock: true, openingStock: 20 })).body.data;
    await A.put('/billing/settings', { banks: [{ label: 'Current', holder: 'Quote Pvt Ltd', bankName: 'HDFC', accountNo: '50200011112222', ifsc: 'HDFC0000001', branch: 'Anna Salai' }] });
    bankA = (await A.post('/billing/accounts', { name: 'HDFC Current', kind: 'bank', bankName: 'HDFC Bank', accountNo: '50200011112222', ifsc: 'HDFC0000001' })).body.data; // first bank → default
    bankB = (await A.post('/billing/accounts', { name: 'SBI Savings', kind: 'bank', bankName: 'State Bank of India', accountNo: '30011122233', ifsc: 'SBIN0001234' })).body.data;
    cash = (await A.post('/billing/accounts', { name: 'Cash', kind: 'cash' })).body.data;
  });

  it('numbers bills of supply in their own series, previews the next number and charges no GST', async () => {
    const preview = (await A.get('/billing/next-number?type=quotation&taxMode=bos')).body.data;
    expect(preview.number).toMatch(/^QT-BOS\/\d{4}-\d{2}\/0001$/);
    expect((await A.get('/billing/next-number?type=quotation&taxMode=bos')).body.data.number).toBe(preview.number); // preview takes nothing
    const bos = (await A.post('/billing/docs', { type: 'quotation', taxMode: 'bos', customerId: tn.id, items: [camLine(cam, 2)], otherCharges: { label: 'Delivery', amount: 250 } })).body.data;
    expect(bos.number).toBe(preview.number);
    expect(bos.taxMode).toBe('bos');
    expect(bos.items[0].gstRate).toBe(0);
    expect(bos.totals).toMatchObject({ taxable: 225000, cgst: 0, sgst: 0, igst: 0, grandTotal: 225000 });
    expect(bos.otherCharges).toMatchObject({ label: 'Delivery', amount: 25000, gstRate: 0, total: 25000 });
    expect((await A.get('/billing/next-number?type=quotation&taxMode=bos')).body.data.number).toMatch(/\/0002$/);
    // The regular series is separate.
    const gst = (await A.post('/billing/docs', { type: 'quotation', customerId: tn.id, items: [camLine(cam, 1)] })).body.data;
    expect(gst.number).toMatch(/^QT\/\d{4}-\d{2}\/0001$/);
    expect(gst.taxMode).toBe('gst');
    // The tax mode is fixed once created.
    const edited = (await A.patch(`/billing/docs/${bos.id}`, { taxMode: 'gst', items: [camLine(cam, 1)] })).body.data;
    expect(edited.taxMode).toBe('bos');
    expect(edited.totals).toMatchObject({ cgst: 0, grandTotal: 125000 });
    // Conversions and credit notes follow: BOS quotation → BOS invoice → BOS credit note.
    await A.post(`/billing/docs/${bos.id}/status`, { status: 'Approved' });
    const inv = (await A.post(`/billing/docs/${bos.id}/convert`, { to: 'invoice' })).body.data;
    expect(inv.number).toMatch(/^INV-BOS\/\d{4}-\d{2}\/0001$/);
    expect(inv).toMatchObject({ taxMode: 'bos', otherCharges: { label: 'Delivery', amount: 25000 } });
    const cn = (await A.post('/billing/docs', { type: 'credit_note', customerId: tn.id, againstDocId: inv.id, taxMode: 'gst', items: [camLine(cam, 1)] })).body.data;
    expect(cn.number).toMatch(/^CN-BOS\//);
    expect(cn.totals.cgst).toBe(0);
    const pd = (await A.get(`/billing/docs/${inv.id}/pdf`)).status;
    expect(pd).toBe(200);
  });

  it('taxes other charges like the lines, keeps the reference and honours the round-off switch', async () => {
    const q = (await A.post('/billing/docs', {
      type: 'quotation', customerId: ka.id, reference: 'PO 4471 · Ravi', items: [camLine(cam, 1), { name: 'Cable', qty: 1, unitPrice: 99.99, gstRate: 5 }],
      otherCharges: { label: 'Packing', amount: 100 }, roundOff: false,
    })).body.data;
    expect(q.reference).toBe('PO 4471 · Ravi');
    expect(q.interState).toBe(true);
    // 1000 @18% + 99.99 @5% + packing 100 @18% (highest line rate), IGST.
    expect(q.otherCharges).toMatchObject({ amount: 10000, gstRate: 18, igst: 1800, cgst: 0 });
    expect(q.totals).toMatchObject({ taxable: 100000 + 9999 + 10000, charges: 10000, igst: 18000 + 500 + 1800, roundOff: 0, grandTotal: 119999 + 20300 });
    expect(q.roundOff).toBe(false);
    const rounded = (await A.patch(`/billing/docs/${q.id}`, { roundOff: true })).body.data;
    expect(rounded.totals).toMatchObject({ roundOff: 1, grandTotal: 140300 });
    const cleared = (await A.patch(`/billing/docs/${q.id}`, { otherCharges: null, reference: '' })).body.data;
    expect(cleared.otherCharges ?? null).toBe(null);
    expect(cleared.reference || '').toBe(''); // cleared
    expect(cleared.totals).toMatchObject({ charges: 0, taxable: 109999 });

    // Invoiced other charges land in the GST summary at the principal supply's rate.
    const inv = (await A.post('/billing/docs', { type: 'invoice', customerId: tn.id, items: [camLine(cam, 1)], otherCharges: { label: 'Delivery', amount: 100 } })).body.data;
    expect(inv.totals).toMatchObject({ taxable: 110000, cgst: 9900, sgst: 9900, grandTotal: 129800 });
    const gst = (await A.get('/billing/reports/gst_sales')).body.data;
    expect(gst.rows.find((r) => r.rate === '18%')).toMatchObject({ invoiced: 110000, cgst: 9900, sgst: 9900 });
    const hsn = (await A.get('/billing/reports/hsn')).body.data;
    expect(hsn.rows.find((r) => r.hsn === '(other charges)' && r.rate === '18%')).toMatchObject({ taxable: 10000, cgst: 900, sgst: 900 });
    expect(hsn.rows.find((r) => r.hsn === '(other charges)' && r.rate === '0%')).toMatchObject({ taxable: 25000, cgst: 0 }); // the bill of supply invoice
  });

  it('prints the chosen bank account, defaults to the default one and refuses foreign or cash accounts', async () => {
    const base = { type: 'quotation', customerId: tn.id, items: [camLine(cam, 1)] };
    const banks = (await A.get('/billing/doc-banks')).body.data;
    expect(banks.map((b) => [b.name, b.last4, b.isDefault])).toEqual([['HDFC Current', '2222', true], ['SBI Savings', '2233', false]]);
    const dflt = (await A.post('/billing/docs', base)).body.data;
    expect(dflt.bankAccountId).toBe(bankA.id);
    let pd = (await A.get(`/billing/docs/${dflt.id}/print-data`)).body.data;
    expect(pd.bank).toMatchObject({ bankName: 'HDFC Bank', accountNo: '50200011112222', holder: 'Quote Pvt Ltd', branch: 'Anna Salai' }); // holder + branch from settings
    const sbi = (await A.post('/billing/docs', { ...base, bankAccountId: bankB.id })).body.data;
    pd = (await A.get(`/billing/docs/${sbi.id}/print-data`)).body.data;
    expect(pd.bank).toMatchObject({ bankName: 'State Bank of India', accountNo: '30011122233', ifsc: 'SBIN0001234' });
    const none = (await A.post('/billing/docs', { ...base, bankAccountId: null, showSeal: false })).body.data;
    expect(none.bankAccountId).toBeNull();
    pd = (await A.get(`/billing/docs/${none.id}/print-data`)).body.data;
    expect(pd).toMatchObject({ bank: null, showSeal: false });
    expect((await A.post('/billing/docs', { ...base, bankAccountId: cash.id })).status).toBe(400);
    const other = await setupOrg('Foreign');
    const foreign = (await other.A.post('/billing/accounts', { name: 'Their bank', kind: 'bank' })).body.data;
    expect((await A.post('/billing/docs', { ...base, bankAccountId: foreign.id })).status).toBe(400);
    expect((await A.patch(`/billing/docs/${sbi.id}`, { bankAccountId: foreign.id })).status).toBe(400);
    // A deactivated account cannot be chosen again, but a document that has it keeps it on edit.
    await A.patch(`/billing/accounts/${bankB.id}`, { active: false });
    expect((await A.post('/billing/docs', { ...base, bankAccountId: bankB.id })).status).toBe(400);
    expect((await A.patch(`/billing/docs/${sbi.id}`, { bankAccountId: bankB.id, notes: 'x' })).body.data.bankAccountId).toBe(bankB.id);
    expect((await A.patch(`/billing/docs/${sbi.id}`, { bankAccountId: bankA.id })).body.data.bankAccountId).toBe(bankA.id);
    await A.patch(`/billing/accounts/${bankB.id}`, { active: true });
  });

  it('uploads a round seal in billing settings and prints it with the signature when asked', async () => {
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const up = (purpose) => api.post(`${V1}/files`).set(org.auth).field('purpose', purpose).attach('file', PNG, { filename: 's.png', contentType: 'image/png' });
    const wrong = (await up('billing.signature')).body.data;
    expect((await A.put('/billing/settings', { sealId: wrong.id })).status).toBe(400); // wrong purpose
    const seal = (await up('billing.seal')).body.data;
    const s = (await A.put('/billing/settings', { sealId: seal.id, signatureId: wrong.id })).body.data;
    expect(s.seal.url).toContain('/files/');
    const d = (await A.post('/billing/docs', { type: 'quotation', customerId: tn.id, items: [camLine(cam, 1)] })).body.data;
    expect(d.showSeal).toBe(true);
    const pd = (await A.get(`/billing/docs/${d.id}/print-data`)).body.data;
    expect(pd).toMatchObject({ showSeal: true, seal: { id: seal.id }, signature: { id: wrong.id } });
    for (const t of ['classic', 'modern', 'thermal']) expect((await A.get(`/billing/docs/${d.id}/pdf?template=${t}`)).status).toBe(200);
  });

  it('keeps Draft for "Save as draft" and gives each type its saved status for "Save"', async () => {
    const base = { customerId: tn.id, items: [camLine(cam, 1)] };
    const draft = (await A.post('/billing/docs', { ...base, type: 'quotation', saveAs: 'draft' })).body.data;
    expect(draft.status).toBe('Draft');
    expect((await A.post('/billing/docs', { ...base, type: 'quotation', saveAs: 'final' })).body.data.status).toBe('Sent');
    expect((await A.post('/billing/docs', { ...base, type: 'proforma', saveAs: 'final' })).body.data.status).toBe('Sent');
    expect((await A.post('/billing/docs', { ...base, type: 'quotation' })).body.data.status).toBe('Draft'); // API default unchanged
    // Saving the draft for real; a saved document cannot go back to draft.
    const saved = (await A.patch(`/billing/docs/${draft.id}`, { saveAs: 'final' })).body.data;
    expect(saved.status).toBe('Sent');
    expect((await A.patch(`/billing/docs/${draft.id}`, { saveAs: 'draft' })).status).toBe(409);

    const before = await stockOf(A, cam.id);
    const ch = (await A.post('/billing/docs', { ...base, type: 'challan', saveAs: 'final' })).body.data;
    expect(ch.status).toBe('Issued');
    expect(await stockOf(A, cam.id)).toBe(before - 1);
    const chDraft = (await A.post('/billing/docs', { ...base, type: 'challan', saveAs: 'draft', issue: true })).body.data;
    expect(chDraft.status).toBe('Draft'); // saveAs wins over issue
    expect(await stockOf(A, cam.id)).toBe(before - 1);
  });

  it('draft invoices move no stock, count nowhere and take payments only once issued', async () => {
    const sales0 = (await A.get('/billing/reports/sales')).body.data.totals.total;
    const bal0 = (await A.get(`/billing/ledger/customer/${tn.id}`)).body.data.closing;
    const stock0 = await stockOf(A, cam.id);
    const inv = (await A.post('/billing/docs', { type: 'invoice', customerId: tn.id, items: [camLine(cam, 2)], saveAs: 'draft' })).body.data;
    expect(inv.status).toBe('Draft');
    expect(await stockOf(A, cam.id)).toBe(stock0);
    expect((await A.get('/billing/reports/sales')).body.data.totals.total).toBe(sales0);
    expect((await A.get(`/billing/ledger/customer/${tn.id}`)).body.data.closing).toBe(bal0);
    expect((await A.post('/payments', { docId: inv.id, amount: 100 })).status).toBe(400);
    expect((await A.post('/billing/docs', { type: 'credit_note', customerId: tn.id, againstDocId: inv.id, items: [camLine(cam, 1)] })).status).toBe(400);
    // Issue it: now owed, stock out, in the reports.
    const issued = await A.post(`/billing/docs/${inv.id}/status`, { status: 'Issued' });
    expect(issued.status).toBe(200);
    expect(issued.body.data.status).toBe('Unpaid');
    expect(await stockOf(A, cam.id)).toBe(stock0 - 2);
    expect((await A.get('/billing/reports/sales')).body.data.totals.total).toBe(sales0 + inv.totals.grandTotal);
    expect((await A.post(`/billing/docs/${inv.id}/status`, { status: 'Issued' })).status).toBe(409);
    expect((await A.post('/payments', { docId: inv.id, amount: 100 })).status).toBe(201);
    // Editing a draft invoice with Save issues it as well.
    const d2 = (await A.post('/billing/docs', { type: 'invoice', customerId: tn.id, items: [camLine(cam, 1)], saveAs: 'draft' })).body.data;
    const s2 = (await A.patch(`/billing/docs/${d2.id}`, { saveAs: 'final', items: [camLine(cam, 3)] })).body.data;
    expect(s2.status).toBe('Unpaid');
    expect(await stockOf(A, cam.id)).toBe(stock0 - 5);
  });

  it('applies credit control when a draft invoice is issued, not when it is saved as draft', async () => {
    const exec = await addMember(org, 'sales_executive');
    const E = as(exec);
    // A sales executive who may also edit documents (not approve credit).
    const f = (await A.get(`/users/${exec.id}/features`)).body.data;
    expect((await A.put(`/users/${exec.id}/features`, { permissions: [...f.effective, 'billing.edit'] })).status).toBe(200);
    await A.put(`/billing/customers/${ka.id}/profile`, { creditLimit: 500 });
    const blocked = await E.post('/billing/docs', { type: 'invoice', customerId: ka.id, items: [camLine(cam, 1)] });
    expect(blocked.status).toBe(409);
    const draft = await E.post('/billing/docs', { type: 'invoice', customerId: ka.id, items: [camLine(cam, 1)], saveAs: 'draft' });
    expect(draft.status).toBe(201);
    expect(draft.body.data.status).toBe('Draft');
    expect((await E.patch(`/billing/docs/${draft.body.data.id}`, { saveAs: 'final' })).body.error.code).toBe('CREDIT_LIMIT');
    expect((await E.post(`/billing/docs/${draft.body.data.id}/status`, { status: 'Issued' })).body.error.code).toBe('CREDIT_LIMIT');
    expect((await E.get(`/billing/docs/${draft.body.data.id}`)).body.data.status).toBe('Draft');
    expect((await A.post(`/billing/docs/${draft.body.data.id}/status`, { status: 'Issued' })).status).toBe(200); // approver may override
    // Next-number preview needs billing.create.
    const leader = as(await addMember(org, 'team_leader'));
    expect((await leader.get('/billing/next-number?type=quotation')).status).toBe(403);
    expect((await E.get('/billing/next-number?type=invoice&taxMode=gst')).status).toBe(200);
    expect((await E.get('/billing/doc-banks')).status).toBe(200);
  });

  it('links a document to a lead the user can see, of the same customer', async () => {
    const exec = await addMember(org, 'sales_executive');
    const E = as(exec);
    const mine = (await A.post('/leads', { firstName: 'Kavya', phone: '9876501234', assigneeId: exec.id })).body.data;
    const notMine = (await A.post('/leads', { firstName: 'Arun', phone: '9876505678' })).body.data;
    const q = await E.post('/billing/docs', { type: 'quotation', customerId: tn.id, leadId: mine.id, items: [camLine(cam, 1)] });
    expect(q.status).toBe(201);
    expect(q.body.data.leadId).toBe(mine.id);
    expect((await E.post('/billing/docs', { type: 'quotation', customerId: tn.id, leadId: notMine.id, items: [camLine(cam, 1)] })).status).toBe(400); // own scope
    expect((await A.post('/billing/docs', { type: 'quotation', customerId: tn.id, leadId: notMine.id, items: [camLine(cam, 1)] })).status).toBe(201); // all scope
    const other = await setupOrg('LeadElsewhere');
    const foreign = (await other.A.post('/leads', { firstName: 'Zed', phone: '9876509999' })).body.data;
    expect((await A.post('/billing/docs', { type: 'quotation', customerId: tn.id, leadId: foreign.id, items: [camLine(cam, 1)] })).status).toBe(400);
    // A converted lead belongs to its customer.
    await A.post(`/leads/${mine.id}/convert`, { customerId: tn.id });
    expect((await A.post('/billing/docs', { type: 'quotation', customerId: ka.id, leadId: mine.id, items: [camLine(cam, 1)] })).status).toBe(400);
    expect((await A.patch(`/billing/docs/${q.body.data.id}`, { leadId: foreign.id })).status).toBe(400);
    // Converting keeps the lead even for a user who could not pick it.
    await A.post(`/billing/docs/${q.body.data.id}/status`, { status: 'Approved' });
    const inv = (await A.post(`/billing/docs/${q.body.data.id}/convert`, { to: 'proforma' })).body.data;
    expect(inv.leadId).toBe(mine.id);
  });

  it('leaves documents made before these options exactly as they were', async () => {
    const d = (await A.post('/billing/docs', { type: 'invoice', customerId: tn.id, items: [{ name: 'Service visit', qty: 1, unitPrice: 99.99, gstRate: 18 }] })).body.data;
    // Strip the new fields, as on a document saved before they existed.
    await BillingDoc.updateOne({ _id: d.id }, { $unset: { taxMode: 1, roundOff: 1, showSeal: 1, bankAccountId: 1, otherCharges: 1, 'totals.charges': 1 } }).setOptions({ crossTenant: true });
    const old = (await A.get(`/billing/docs/${d.id}`)).body.data;
    expect(old.totals).toMatchObject({ roundOff: 1, grandTotal: 11800 });
    expect(old.taxMode).toBe('gst');
    const pd = (await A.get(`/billing/docs/${d.id}/print-data`)).body.data;
    expect(pd).toMatchObject({ showSeal: true, bank: { holder: 'Quote Pvt Ltd', accountNo: '50200011112222' } }); // the settings bank, as before
    const edited = (await A.patch(`/billing/docs/${d.id}`, { notes: 'Thanks' })).body.data;
    expect(edited.totals).toMatchObject({ roundOff: 1, grandTotal: 11800, cgst: 900, sgst: 900 });
    expect(edited.status).toBe('Unpaid');
    expect(edited.bankAccountId).toBeUndefined();
    expect((await A.get('/billing/docs?type=invoice')).status).toBe(200);
  });
});
