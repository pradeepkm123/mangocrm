import { Customer, Payment, Product } from '../../models/index.js';
import { moveStock } from '../../services/stock.service.js';
import { setSetting } from '../../services/settings.service.js';
import * as billing from '../../services/billing.service.js';
import { BillingProfile } from './model.js';
import { SETTINGS_KEY, DEFAULT_EXPENSE_CATEGORIES } from './settings.js';
import { createVendor } from './parties.js';
import { createPurchase, payVendor } from './purchases.js';
import { createExpense } from './expenses.js';
import { addEntry, createAccount } from './accounts.js';

const daysAgo = (n) => new Date(Date.now() - n * 864e5);
const R = (rupees) => Math.round(rupees * 100);

/** Demo data so every billing tab has something to show in development. */
export async function seed({ users, ctxFor }) {
  const ctx = await ctxFor(users.admin);
  const t = { tenantId: ctx.tenantId };

  await setSetting(ctx, SETTINGS_KEY, {
    banks: [{ label: 'Current account', holder: 'Demo Services Private Limited', bankName: 'HDFC Bank', accountNo: '50200012345678', ifsc: 'HDFC0001234', branch: 'Anna Salai, Chennai' }],
    upiId: 'demoservices@hdfcbank', upiName: 'Demo Services', signName: 'Priya Raman', template: 'classic', color: '#1f6f5c',
    terms: {
      quotation: 'Prices are valid for 15 days. 50% advance with the order, balance on installation.',
      challan: 'Goods sent for installation. Please check the items and sign on receipt.',
    },
    credit: { enforceLimit: true, blockOverdue: false, defaultDays: 15, graceDays: 0 },
    expenseCategories: DEFAULT_EXPENSE_CATEGORIES,
  });

  // Cash and bank accounts; earlier demo payments are posted to them by mode.
  const cash = await createAccount(ctx, { name: 'Cash in hand', kind: 'cash', openingBalance: R(15000), isDefault: true });
  const bank = await createAccount(ctx, { name: 'HDFC Current A/c', kind: 'bank', bankName: 'HDFC Bank', accountNo: '50200012345678', ifsc: 'HDFC0001234', openingBalance: R(250000), isDefault: true });
  await Payment.updateMany({ ...t, accountId: null, mode: 'Cash' }, { $set: { accountId: cash._id } });
  await Payment.updateMany({ ...t, accountId: null, mode: { $ne: 'Cash' } }, { $set: { accountId: bank._id } });

  // Stock on the demo goods (services stay untracked).
  const goods = {
    'CAM-D2': { brand: 'Hikvision', purchasePrice: R(1750), lowStockAt: 5, opening: 12 },
    'NVR-8': { brand: 'Hikvision', purchasePrice: R(5900), lowStockAt: 3, opening: 1 },
    'BIO-1': { brand: 'eSSL', purchasePrice: R(4300), lowStockAt: 4, opening: 0 },
    'VDP-7': { brand: 'CP Plus', purchasePrice: R(7100), lowStockAt: 2, opening: 0 },
  };
  const P = {};
  for (const [sku, g] of Object.entries(goods)) {
    const p = await Product.findOneAndUpdate({ ...t, sku }, { $set: { trackStock: true, brand: g.brand, purchasePrice: g.purchasePrice, lowStockAt: g.lowStockAt } }, { returnDocument: 'after' });
    if (!p) continue;
    P[sku] = p;
    if (g.opening) await moveStock(ctx, { productId: p._id, qty: g.opening, kind: 'opening', unitCost: g.purchasePrice, ref: { kind: 'Product', id: p._id, label: 'Opening stock' }, note: 'Opening stock' });
  }
  if (!P['CAM-D2'] || !P['NVR-8'] || !P['BIO-1']) return;
  const line = (p, qty, unitPrice) => ({ productId: String(p._id), name: p.name, hsn: p.hsn, qty, unit: p.unit, unitPrice, gstRate: p.gstRate });

  // Vendors and purchases (stock in).
  const v1 = await createVendor(ctx, { name: 'Secure Vision Distributors', company: 'Secure Vision Pvt Ltd', contactPerson: 'Anand Rao', phone: '9845012345', email: 'sales@securevision.example', gstin: '29AABCS1234K1Z5', address: '4 Industrial Area, Peenya', city: 'Bengaluru', state: 'Karnataka', openingBalance: R(12000) });
  const v2 = await createVendor(ctx, { name: 'Chennai Electronics Traders', company: 'CET Traders', contactPerson: 'Mohan', phone: '9840098400', gstin: '33AAFCC5678M1Z2', address: '21 Ritchie Street', city: 'Chennai', state: 'Tamil Nadu' });
  await createVendor(ctx, { name: 'Bharat Cables & Accessories', phone: '9444012345', city: 'Chennai', state: 'Tamil Nadu', notes: 'Cables, connectors, SMPS' });
  const p1 = await createPurchase(ctx, { vendorId: String(v1._id), billNo: 'SV/2526/0881', date: daysAgo(20), dueDate: daysAgo(-10), items: [line(P['CAM-D2'], 10, R(1750)), line(P['NVR-8'], 1, R(5900))], notes: 'Monthly stock order' });
  await payVendor(ctx, { purchaseId: String(p1._id), amount: R(15000), mode: 'Bank transfer', reference: 'NEFT 88123', accountId: String(bank._id), paidAt: daysAgo(15) });
  const p2 = await createPurchase(ctx, { vendorId: String(v2._id), billNo: 'CET-4471', date: daysAgo(8), items: [line(P['BIO-1'], 3, R(4300))] });
  await payVendor(ctx, { purchaseId: String(p2._id), amount: p2.totals.grandTotal, mode: 'UPI', reference: 'UPI 5561', accountId: String(bank._id), paidAt: daysAgo(7) });

  // Expenses in several categories, paid from cash and bank.
  await createExpense(ctx, { date: daysAgo(25), category: 'Rent', payee: 'Lakshmi Properties', description: 'Office rent', amount: R(18000), mode: 'Bank transfer', accountId: String(bank._id) });
  await createExpense(ctx, { date: daysAgo(12), category: 'Electricity', payee: 'TANGEDCO', amount: R(3400), mode: 'UPI', accountId: String(bank._id) });
  await createExpense(ctx, { date: daysAgo(5), category: 'Fuel', payee: 'Indian Oil', description: 'Service van diesel', amount: R(2500), mode: 'Cash', accountId: String(cash._id) });
  await createExpense(ctx, { date: daysAgo(3), category: 'Internet & phone', payee: 'Airtel', description: 'Office broadband', amount: R(1000), gstRate: 18, supplierGstin: '33AAACB2894G1ZQ', mode: 'Bank transfer', accountId: String(bank._id) });

  // Money in / transfer entries.
  await addEntry(ctx, { kind: 'receipt', accountId: String(bank._id), amount: R(50000), party: 'Priya Raman', note: 'Owner capital introduced', date: daysAgo(28) });
  await addEntry(ctx, { kind: 'contra', accountId: String(cash._id), toAccountId: String(bank._id), amount: R(10000), note: 'Cash deposited in bank', date: daysAgo(6) });

  // A fresh invoice and challan that take goods out, and a credit note that brings one back.
  const custs = await Customer.find(t).sort({ createdAt: 1 }).limit(9);
  if (custs.length >= 6) {
    const inv = await billing.createDoc(ctx, { type: 'invoice', customerId: String(custs[5]._id), date: daysAgo(2), items: [line(P['CAM-D2'], 4, P['CAM-D2'].price), { name: 'Installation charges', qty: 1, unitPrice: R(1500), gstRate: 18, hsn: '998732', unit: 'Job' }] });
    await billing.recordPayment(ctx, { docId: String(inv._id), amount: Math.round(inv.totals.grandTotal / 2), mode: 'Cash', accountId: String(cash._id) });
    const cam = inv.items[0];
    await billing.createDoc(ctx, { type: 'credit_note', customerId: String(custs[5]._id), againstDocId: String(inv._id), issue: true, items: [{ productId: String(P['CAM-D2']._id), name: cam.name, hsn: cam.hsn, qty: 1, unit: cam.unit, unitPrice: cam.unitPrice, gstRate: cam.gstRate }], notes: `Against invoice ${inv.number}: one camera returned (damaged in transit)` });
    const ch = await billing.createDoc(ctx, { type: 'challan', customerId: String(custs[4]._id), issue: true, items: [line(P['NVR-8'], 1, P['NVR-8'].price)], notes: 'Demo unit for site trial' });
    await billing.setDelivery(ctx, ch._id, { vehicle: 'TN 09 AB 1234', driver: 'Ramesh', driverPhone: '9840000009', deliveredTo: 'Site supervisor', deliveredAt: daysAgo(1) });
    await BillingProfile.create({ ...t, customerId: custs[0]._id, creditLimit: R(50000), creditDays: 15 });
    await BillingProfile.create({ ...t, customerId: custs[1]._id, openingBalance: R(8500), creditDays: 30 });
  }
}
