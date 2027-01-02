import { Customer, Payment, Product, BillingDoc } from '../../models/index.js';
import { moveStock } from '../../services/stock.service.js';
import { setSetting } from '../../services/settings.service.js';
import * as billing from '../../services/billing.service.js';
import { BillingProfile, Vendor, Purchase, VendorPayment, Expense, BillingAccount, AccountEntry } from './model.js';
import { SETTINGS_KEY, DEFAULT_EXPENSE_CATEGORIES } from './settings.js';
import { createVendor } from './parties.js';
import { cancelPurchase, createPurchase, payVendor } from './purchases.js';
import { createExpense } from './expenses.js';
import { addEntry, createAccount } from './accounts.js';
import { timeline, backdate, rebalanceStock, ago, inBranch } from '../../scripts/demo-kit.js';
import { sampleGstin } from '../../scripts/demo-data.js';

const R = (rupees) => Math.round(rupees * 100);
const DAY = 864e5;

/** Vendors: [key, fields]. */
const VENDORS = [
  ['sv', { name: 'Secure Vision Distributors', company: 'Secure Vision Pvt Ltd', contactPerson: 'Anand Rao', phone: '9845012345', email: 'sales@securevision.example', gstin: '29AABCS1234K1ZC', address: '4 Industrial Area, Peenya', city: 'Bengaluru', state: 'Karnataka', openingBalance: R(12000) }],
  ['cet', { name: 'Chennai Electronics Traders', company: 'CET Traders', contactPerson: 'Mohan', phone: '9840098400', gstin: '33AAFCC5678M1Z7', address: '21 Ritchie Street', city: 'Chennai', state: 'Tamil Nadu' }],
  ['bca', { name: 'Bharat Cables & Accessories', phone: '9444012345', city: 'Chennai', state: 'Tamil Nadu', notes: 'Cables, connectors, SMPS' }],
  ['kss', { name: 'Kovai Security Supplies', contactPerson: 'Ramesh Kannan', phone: '9843012345', email: 'orders@kovaisecurity.example', gstin: sampleGstin('Tamil Nadu', 41), address: '18 Avinashi Road', city: 'Coimbatore', state: 'Tamil Nadu', notes: 'Cameras and DVRs for the Coimbatore branch' }],
  ['wps', { name: 'Western Power Systems', company: 'Western Power Systems LLP', contactPerson: 'Sachin Patil', phone: '9822012345', email: 'accounts@westernpower.example', gstin: sampleGstin('Maharashtra', 42), address: 'Plot 22, Bhosari MIDC', city: 'Pune', state: 'Maharashtra', notes: 'UPS and batteries (inter-state, IGST)' }],
  ['sns', { name: 'Star Networking Solutions', contactPerson: 'Imran Khan', phone: '9840512345', gstin: sampleGstin('Tamil Nadu', 43), address: '7 Mount Road', city: 'Chennai', state: 'Tamil Nadu', notes: 'PoE switches and routers' }],
  ['mtd', { name: 'Madurai Tech Distributors', contactPerson: 'Pandi Selvam', phone: '9842012345', gstin: sampleGstin('Tamil Nadu', 44), address: '55 Town Hall Road', city: 'Madurai', state: 'Tamil Nadu', notes: 'Hard disks and access control' }],
];

/**
 * Purchase bills over three months: [daysAgo, vendor, billNo, [[sku, qty]], creditDays, payments].
 * payments: [daysAgo, share of the bill (1 = all of it, a fraction, 'rest', or rupees), mode]. Only
 * goods with healthy stock are bought, so the low-stock and out-of-stock products stay that way.
 */
const PURCHASES = [
  [86, 'sv', 'SV/2627/0712', [['CAM-IP4', 6], ['NVR-16', 1]], 30, [[80, 1, 'Bank transfer']]],
  [78, 'cet', 'CET-4102', [['SMPS-10', 20], ['BNC-10', 20]], 0, [[78, 1, 'Cash']]],
  [71, 'bca', 'BCA/1187', [['CBL-COAX', 6]], 15, [[66, 1, 'UPI']]],
  [63, 'kss', 'KSS/26-27/339', [['CAM-B2', 12], ['DVR-4', 4]], 30, [[60, 0.5, 'Bank transfer'], [33, 'rest', 'Cheque']]],
  [56, 'wps', 'WPS/INV/2291', [['BAT-7AH', 10]], 30, [[50, 1, 'Bank transfer']]],
  [49, 'sns', 'SNS-0456', [['POE-8', 4]], 15, [[47, 1, 'UPI']]],
  [42, 'mtd', 'MTD/778', [['HDD-2T', 4], ['EM-600', 3]], 21, [[35, 0.4, 'Bank transfer']]], // balance overdue
  [34, 'sv', 'SV/2627/0803', [['ACC-RFID', 2], ['ALM-WL', 2]], 30, [[30, 0.5, 'Bank transfer']]],
  [20, 'sv', 'SV/2627/0881', [['CAM-D2', 10], ['NVR-8', 1]], 30, [[15, 15000, 'Bank transfer']]], // the original demo bill
  [15, 'kss', 'KSS/26-27/402', [['CAM-B2', 10]], 30, []],
  [8, 'cet', 'CET-4471', [['BIO-1', 3]], 0, [[7, 1, 'UPI']]], // the original demo bill
  [5, 'bca', 'BCA/1240', [['CBL-COAX', 4], ['BNC-10', 10]], 15, []],
  [2, 'wps', 'WPS/INV/2410', [['BAT-7AH', 6]], 30, []],
];

/** Expenses: [daysAgo, category, payee, description, rupees, mode, gstRate, supplierGstin]. No salaries (payroll has those). */
const EXPENSES = [
  [88, 'Fuel', 'Indian Oil', 'Service van diesel', 2200, 'Cash'],
  [84, 'Marketing', 'Dinamalar Classifieds', 'Newspaper classified ad', 4500, 'Bank transfer', 5],
  [76, 'Office supplies', 'Sri Ganesh Stationers', 'Printer paper and files', 1850, 'Cash'],
  [72, 'Electricity', 'TANGEDCO', 'Chennai office, Sep–Oct', 3150, 'UPI'],
  [70, 'Fuel', 'Indian Oil', 'Service van diesel', 2600, 'Cash'],
  [66, 'Travel & conveyance', 'Ola Cabs', 'Client meeting, Coimbatore', 640, 'UPI'],
  [64, 'Rent', 'Lakshmi Properties', 'Chennai office rent', 18000, 'Bank transfer'],
  [63, 'Rent', 'RS Puram Estates', 'Coimbatore office rent', 12000, 'Bank transfer'],
  [63, 'Internet & phone', 'Airtel', 'Office broadband', 1000, 'Bank transfer', 18, '33AAACB2894G1ZU'],
  [62, 'Rent', 'Meenakshi Complex', 'Madurai office rent', 9000, 'UPI'],
  [60, 'Bank charges', 'HDFC Bank', 'NEFT / RTGS charges', 118, 'Bank transfer'],
  [58, 'Internet & phone', 'Jio', 'Staff mobile plans', 2000, 'Bank transfer', 18],
  [56, 'Fuel', 'Bharat Petroleum', 'Service van diesel', 2400, 'Cash'],
  [52, 'Repairs & maintenance', 'Cool Air Services', 'Office AC service', 2800, 'UPI', 18],
  [50, 'Other', 'Ayudha Pooja', 'Pooja and sweets for the team', 2500, 'Cash'],
  [47, 'Marketing', 'Sri Murugan Printers', 'Pamphlets, 5,000 nos', 3800, 'Cash', 18],
  [45, 'Fuel', 'Indian Oil', 'Service van diesel', 2500, 'Cash'],
  [42, 'Electricity', 'TANGEDCO', 'Chennai office, Oct–Nov', 3620, 'UPI'],
  [41, 'Electricity', 'TANGEDCO', 'Madurai office', 1650, 'UPI'],
  [40, 'Electricity', 'TANGEDCO', 'Coimbatore office', 2100, 'UPI'],
  [38, 'Travel & conveyance', 'TNSTC', 'Bus fare, technician to Madurai site', 420, 'Cash'],
  [36, 'Office supplies', 'Sri Ganesh Stationers', 'Toner cartridge', 3200, 'UPI', 18],
  [35, 'Fuel', 'Indian Oil', 'Service van diesel', 2300, 'Cash'],
  [33, 'Internet & phone', 'Airtel', 'Office broadband', 1000, 'Bank transfer', 18, '33AAACB2894G1ZU'],
  [32, 'Rent', 'RS Puram Estates', 'Coimbatore office rent', 12000, 'Bank transfer'],
  [31, 'Rent', 'Meenakshi Complex', 'Madurai office rent', 9000, 'UPI'],
  [30, 'Bank charges', 'HDFC Bank', 'Quarterly SMS charges', 59, 'Bank transfer'],
  [28, 'Internet & phone', 'Jio', 'Staff mobile plans', 2000, 'Bank transfer', 18],
  [25, 'Rent', 'Lakshmi Properties', 'Office rent', 18000, 'Bank transfer'], // the original demo expenses: here and below
  [24, 'Marketing', 'Social media promotion', 'Instagram promotion, festive offer', 3000, 'Card'],
  [21, 'Fuel', 'Bharat Petroleum', 'Service van diesel', 2700, 'Cash'],
  [19, 'Repairs & maintenance', 'TVS Service Centre', 'Service van servicing', 6400, 'Bank transfer', 18],
  [17, 'Travel & conveyance', 'Auto fare', 'Material pick-up, Ritchie Street', 280, 'Cash'],
  [14, 'Fuel', 'Indian Oil', 'Service van diesel', 2450, 'Cash'],
  [12, 'Electricity', 'TANGEDCO', undefined, 3400, 'UPI'],
  [9, 'Office supplies', 'Online order', 'Label printer rolls', 1100, 'UPI', 18],
  [5, 'Fuel', 'Indian Oil', 'Service van diesel', 2500, 'Cash'],
  [3, 'Internet & phone', 'Airtel', 'Office broadband', 1000, 'Bank transfer', 18, '33AAACB2894G1ZU'],
  [3, 'Rent', 'Lakshmi Properties', 'Chennai office rent', 18000, 'Bank transfer'],
  [2, 'Rent', 'RS Puram Estates', 'Coimbatore office rent', 12000, 'Bank transfer'],
  [1, 'Rent', 'Meenakshi Complex', 'Madurai office rent', 9000, 'UPI'],
];

/** Demo data so every billing tab has something to show in development. */
export async function seed({ users, ctxFor }) {
  const ctx = await ctxFor(users.admin);
  const tenantId = ctx.tenantId;
  const t = { tenantId };
  const tl = timeline(tenantId);
  // [Model, id, when]: rows whose createdAt is moved to the moment they "happened".
  const made = [];
  const step = (when, fn) => tl.at(when, async () => {
    const r = await fn();
    if (r?._id && r.constructor?.modelName) made.push([r.constructor, r._id, when]);
    return r;
  });

  await setSetting(ctx, SETTINGS_KEY, {
    banks: [{ label: 'Current account', holder: 'Demo Services Private Limited', bankName: 'HDFC Bank', accountNo: '50200012345678', ifsc: 'HDFC0001234', branch: 'Anna Salai, Chennai' }],
    upiId: 'demoservices@hdfcbank', upiName: 'Demo Services', signName: 'Priya Raman', template: 'gst', color: '#1f6f5c',
    terms: {
      quotation: 'Prices are valid for 15 days. 50% advance with the order, balance on installation.',
      challan: 'Goods sent for installation. Please check the items and sign on receipt.',
    },
    credit: { enforceLimit: true, blockOverdue: false, defaultDays: 15, graceDays: 0 },
    expenseCategories: DEFAULT_EXPENSE_CATEGORIES,
  });

  // Cash and bank accounts; earlier demo payments are posted to them by mode.
  const cash = await step(ago(100, 9), () => createAccount(ctx, { name: 'Cash in hand', kind: 'cash', openingBalance: R(15000), isDefault: true }));
  const bank = await step(ago(100, 9, 5), () => createAccount(ctx, { name: 'HDFC Current A/c', kind: 'bank', bankName: 'HDFC Bank', accountNo: '50200012345678', ifsc: 'HDFC0001234', openingBalance: R(250000), isDefault: true }));
  // One recent UPI/bank payment is left without an account, as happens when a payment was recorded before the
  // accounts were set up: it shows under "No account chosen" on Payments, where someone can file it with "Set account".
  const unfiled = await Payment.findOne({ ...t, accountId: null, mode: { $ne: 'Cash' }, receivedAt: { $lt: new Date(Date.now() - DAY) } }).sort({ receivedAt: -1 }).select('_id');
  const notUnfiled = unfiled ? { _id: { $ne: unfiled._id } } : {};
  await Payment.updateMany({ ...t, ...notUnfiled, accountId: null, mode: 'Cash' }, { $set: { accountId: cash._id } });
  await Payment.updateMany({ ...t, ...notUnfiled, accountId: null, mode: { $ne: 'Cash' } }, { $set: { accountId: bank._id } });

  // Stock on the original demo goods (services stay untracked).
  const goods = {
    'CAM-D2': { brand: 'Hikvision', purchasePrice: R(1750), lowStockAt: 5, opening: 12 },
    'NVR-8': { brand: 'Hikvision', purchasePrice: R(5900), lowStockAt: 3, opening: 1 },
    'BIO-1': { brand: 'eSSL', purchasePrice: R(4300), lowStockAt: 4, opening: 0 },
    'VDP-7': { brand: 'CP Plus', purchasePrice: R(7100), lowStockAt: 2, opening: 0 },
  };
  for (const [sku, g] of Object.entries(goods)) {
    const p = await Product.findOneAndUpdate({ ...t, sku }, { $set: { trackStock: true, brand: g.brand, purchasePrice: g.purchasePrice, lowStockAt: g.lowStockAt } }, { returnDocument: 'after' });
    if (p && g.opening) await tl.at(ago(100, 9, 30), () => moveStock(ctx, { productId: p._id, qty: g.opening, kind: 'opening', unitCost: g.purchasePrice, ref: { kind: 'Product', id: p._id, label: 'Opening stock' }, note: 'Opening stock' }));
  }
  const P = Object.fromEntries((await Product.find(t)).map((p) => [p.sku, p]));
  const line = (p, qty, unitPrice) => ({ productId: String(p._id), name: p.name, hsn: p.hsn, qty, unit: p.unit, unitPrice, gstRate: p.gstRate });

  // Vendors, purchase bills (stock in) and what was paid against them.
  const V = {};
  for (const [i, [key, data]] of VENDORS.entries()) V[key] = await step(ago(99 - i, 11), () => createVendor(ctx, data));
  await step(ago(75, 12), () => payVendor(ctx, { vendorId: String(V.sv._id), amount: R(12000), mode: 'Bank transfer', reference: 'HDFCR52026873100', accountId: String(bank._id), paidAt: ago(75, 12), note: 'Old balance cleared' }));
  for (const [days, vk, billNo, lines, creditDays, pays] of PURCHASES) {
    const items = lines.filter(([sku]) => P[sku]).map(([sku, qty]) => line(P[sku], qty, P[sku].purchasePrice || Math.round(P[sku].price * 0.7)));
    if (!items.length || !V[vk]) continue;
    const date = ago(days, 11);
    const bill = await step(date, () => createPurchase(ctx, { vendorId: String(V[vk]._id), billNo, date, dueDate: creditDays ? new Date(date.getTime() + creditDays * DAY) : undefined, items, notes: days === 20 ? 'Monthly stock order' : undefined }, { creditCheck: false }));
    let paid = 0;
    for (const [pd, share, mode] of pays) {
      const total = bill.totals.grandTotal;
      const amount = share === 'rest' ? total - paid : share > 1 ? R(share) : share === 1 ? total : Math.round((total * share) / 10000) * 100;
      if (amount <= 0) continue;
      paid += amount;
      const account = mode === 'Cash' ? cash : bank;
      // References as banks print them (each used once: payment checks refuse a reference used before).
      const n = 880000 + days * 1000 + pd;
      const ref = mode === 'Cash' ? undefined : mode === 'UPI' ? `UPI 4127${String(n).padStart(8, '0')}` : mode === 'Cheque' ? `CHQ ${String(n).slice(-6)}` : `HDFCR520268${String(n).padStart(6, '0').slice(-6)}`;
      await step(ago(pd, 15), () => payVendor(ctx, { purchaseId: String(bill._id), amount, mode, reference: ref, accountId: String(account._id), paidAt: ago(pd, 15) }));
    }
  }

  // Expenses in several categories, paid from cash and bank. Who paid: the driver fills the van, the
  // technicians pay their own fares (to be reimbursed), the office pays the rest. Bills that show GST in
  // their total (fuel stations, shops) are entered as the total with GST included.
  const payer = (category) => (category === 'Fuel' ? users.staff : category === 'Travel & conveyance' ? users.tech : users.admin);
  for (const [i, [days, category, payee, description, rupees, mode, gstRate, supplierGstin]] of EXPENSES.entries()) {
    const account = mode === 'Cash' ? cash : bank;
    const included = !!gstRate && (category === 'Office supplies' || category === 'Repairs & maintenance' || i % 4 === 0);
    const amount = included ? R(Math.round(rupees * (1 + gstRate / 100))) : R(rupees);
    await step(ago(days, 12), () => createExpense(ctx, { date: ago(days, 12), category, payee, description, amount, gstRate, gstIncluded: included, supplierGstin, mode, accountId: String(account._id), paidById: payer(category) ? String(payer(category)._id) : undefined }));
  }

  // Money in / transfer entries.
  await step(ago(28, 10), () => addEntry(ctx, { kind: 'receipt', accountId: String(bank._id), amount: R(50000), party: 'Priya Raman', note: 'Owner capital introduced', date: ago(28, 10) }));
  await step(ago(57, 17), () => addEntry(ctx, { kind: 'contra', accountId: String(cash._id), toAccountId: String(bank._id), amount: R(8000), note: 'Cash deposited in bank', date: ago(57, 17) }));
  await step(ago(6, 17), () => addEntry(ctx, { kind: 'contra', accountId: String(cash._id), toAccountId: String(bank._id), amount: R(10000), note: 'Cash deposited in bank', date: ago(6, 17) }));

  // A fresh invoice and challan that take goods out, and a credit note that brings one back.
  const custs = await Customer.find(t).sort({ createdAt: 1 }).limit(9);
  // Some customers take goods at a site or godown, not at the billing address (printed as Ship to).
  const SHIP = ['Site office, Plot 14, SIPCOT Industrial Park, Sriperumbudur', 'Warehouse 3, Red Hills Road, Puzhal, Chennai', 'New branch (under fit-out), 22 Avinashi Road, Coimbatore'];
  for (const [i, c] of [custs[4], custs[5], custs[7]].entries()) if (c) await Customer.updateOne({ _id: c._id }, { $set: { shippingAddress: SHIP[i] } });
  if (custs.length >= 6 && P['CAM-D2'] && P['NVR-8']) {
    const c5 = custs[5];
    const c4 = custs[4];
    const inv = await inBranch(tenantId, c5.branchId, () => step(ago(2, 11, 15), () => billing.createDoc(ctx, { type: 'invoice', customerId: String(c5._id), date: ago(2, 11, 15), items: [line(P['CAM-D2'], 4, P['CAM-D2'].price), { name: 'Installation charges', qty: 1, unitPrice: R(1500), gstRate: 18, hsn: '998732', unit: 'Job' }] })));
    await step(ago(2, 17), () => billing.recordPayment(ctx, { docId: String(inv._id), amount: Math.round(inv.totals.grandTotal / 2), mode: 'Cash', accountId: String(cash._id), receivedAt: ago(2, 17) }));
    const cam = inv.items[0];
    await inBranch(tenantId, c5.branchId, () => step(ago(1, 10, 30), () => billing.createDoc(ctx, { type: 'credit_note', customerId: String(c5._id), againstDocId: String(inv._id), date: ago(1, 10, 30), issue: true, items: [{ productId: String(P['CAM-D2']._id), name: cam.name, hsn: cam.hsn, qty: 1, unit: cam.unit, unitPrice: cam.unitPrice, gstRate: cam.gstRate }], notes: `Against invoice ${inv.number}: one camera returned (damaged in transit)` })));
    const ch = await inBranch(tenantId, c4.branchId, () => step(ago(1, 12), () => billing.createDoc(ctx, { type: 'challan', customerId: String(c4._id), date: ago(1, 12), issue: true, items: [line(P['NVR-8'], 1, P['NVR-8'].price)], notes: 'Demo unit for site trial' })));
    await tl.at(ago(1, 16), () => billing.setDelivery(ctx, ch._id, { vehicle: 'TN 09 AB 1234', driver: 'Ramesh', driverPhone: '9840000009', deliveredTo: 'Site supervisor', deliveredAt: ago(1, 16) }));

    // Documents from the quotation editor: reference, other charges, a bill of supply and a draft.
    // They print the default bank account (HDFC Current A/c) chosen automatically.
    const [c3, c6, c7, c8] = [custs[3], custs[6] || custs[0], custs[7] || custs[1], custs[8] || custs[2]];
    const validFor = (days) => new Date(Date.now() + days * DAY);
    await inBranch(tenantId, c6.branchId, () => step(ago(4, 12), () => billing.createDoc(ctx, {
      type: 'quotation', saveAs: 'final', customerId: String(c6._id), date: ago(4, 12), validUntil: validFor(11), reference: 'Enquiry EQ-2291 · site survey done',
      items: [line(P['CAM-D2'], 6, P['CAM-D2'].price), line(P['NVR-8'], 1, P['NVR-8'].price)],
      otherCharges: { label: 'Delivery & packing', amount: R(800) }, notes: 'Includes cabling up to 90 m per camera.',
    })));
    await inBranch(tenantId, c7.branchId, () => step(ago(3, 15), () => billing.createDoc(ctx, {
      type: 'quotation', taxMode: 'bos', saveAs: 'final', customerId: String(c7._id), date: ago(3, 15), validUntil: validFor(27), reference: 'AMC renewal 2027',
      items: [
        { name: 'Annual maintenance visit (quarterly)', qty: 4, unit: 'Visit', unitPrice: R(1500), gstRate: 0, hsn: '998719' },
        { name: 'Camera lens and housing cleaning', qty: 16, unit: 'Nos', unitPrice: R(100), gstRate: 0, hsn: '998719' },
      ],
      notes: 'Bill of supply: no GST is charged on this quotation.',
    })));
    await inBranch(tenantId, c8.branchId, () => step(ago(1, 11), () => billing.createDoc(ctx, {
      type: 'quotation', saveAs: 'draft', customerId: String(c8._id), date: ago(1, 11), reference: 'Draft · waiting for floor plan',
      items: [line(P['CAM-D2'], 4, P['CAM-D2'].price)], otherCharges: { label: 'Installation travel', amount: R(500) },
    })));
    await inBranch(tenantId, c3.branchId, () => step(ago(1, 15), () => billing.createDoc(ctx, {
      type: 'invoice', saveAs: 'final', customerId: String(c3._id), date: ago(1, 15), reference: 'PO 7781',
      items: [line(P['CAM-D2'], 2, P['CAM-D2'].price)], otherCharges: { label: 'Delivery', amount: R(350) }, roundOff: false,
    })));
    // Repeat buyers: three customers came back for more work this month (Insights › Customers).
    const REPEAT = [
      [0, 26, 'CCTV health check visit', 1800], [0, 9, 'Camera relocation, 2 points', 2400],
      [2, 21, 'Network rack dressing', 3500], [2, 6, 'DVR to NVR migration labour', 4200],
      [1, 13, 'Biometric device configuration', 1500], [1, 4, 'Annual maintenance visit', 2000],
    ];
    const repeatInvs = [];
    for (const [ci, days, label, rupees] of REPEAT) {
      const c = custs[ci];
      const inv = await inBranch(tenantId, c.branchId, () => step(ago(days, 12), () => billing.createDoc(ctx, { type: 'invoice', saveAs: 'final', customerId: String(c._id), date: ago(days, 12), items: [{ name: label, qty: 1, unit: 'Job', unitPrice: R(rupees), gstRate: 18, hsn: '998719' }] })));
      if (days > 8) await step(ago(days - 2, 16), () => billing.recordPayment(ctx, { docId: String(inv._id), amount: inv.totals.grandTotal, mode: 'UPI', reference: `UPI 4131${String(ci * 100 + days).padStart(8, '0')}`, accountId: String(bank._id), receivedAt: ago(days - 2, 16) }));
      repeatInvs.push([c, inv, days]);
    }

    // Every list tab has rows: a draft invoice, a draft and a cancelled credit note, a cancelled purchase,
    // and delivery details (by transport, or collected at the counter) on recent invoices.
    await inBranch(tenantId, c3.branchId, () => step(ago(0, 10), () => billing.createDoc(ctx, {
      type: 'invoice', saveAs: 'draft', customerId: String(c3._id), date: ago(0, 10), reference: 'Draft · waiting for the PO',
      items: [{ name: 'NVR storage upgrade, 4 TB', qty: 1, unit: 'Job', unitPrice: R(2500), gstRate: 18, hsn: '998719' }],
    })));
    const [[cA, invA], , [cB, invB]] = repeatInvs;
    await inBranch(tenantId, cA.branchId, () => step(ago(5, 11), () => billing.createDoc(ctx, {
      type: 'credit_note', customerId: String(cA._id), againstDocId: String(invA._id), date: ago(5, 11),
      items: [{ name: 'Discount on visit (agreed on call)', qty: 1, unit: 'Job', unitPrice: R(300), gstRate: 18, hsn: '998719' }], notes: `Draft · against ${invA.number}, waiting for approval`,
    })));
    const wrongCn = await inBranch(tenantId, cB.branchId, () => step(ago(15, 12), () => billing.createDoc(ctx, {
      type: 'credit_note', issue: true, customerId: String(cB._id), againstDocId: String(invB._id), date: ago(15, 12),
      items: [{ name: 'Rate correction', qty: 1, unit: 'Job', unitPrice: R(500), gstRate: 18, hsn: '998719' }], notes: `Against ${invB.number}: raised by mistake, cancelled`,
    })));
    await tl.at(ago(15, 13), () => billing.setDocStatus(ctx, wrongCn._id, { status: 'Cancelled' }));
    if (P['CAM-D2'] && V.sv) {
      const wrongBill = await step(ago(11, 11), () => createPurchase(ctx, { vendorId: String(V.sv._id), billNo: 'SV/DUP-118', date: ago(11, 11), items: [line(P['CAM-D2'], 2, P['CAM-D2'].purchasePrice || Math.round(P['CAM-D2'].price * 0.7))], notes: 'Entered twice by mistake' }, { creditCheck: false }));
      await tl.at(ago(11, 12), () => cancelPurchase(ctx, wrongBill._id));
    }
    const recent = await BillingDoc.find({ ...t, type: 'invoice', status: { $in: ['Paid', 'Partially Paid', 'Unpaid'] } }).sort({ date: -1 }).limit(8);
    const DELIVERY = [
      { vehicle: 'TN 09 BX 4471', driver: 'Ramesh', driverPhone: '9840000009' },
      { vehicle: 'TN 22 AK 1190', driver: 'Selvam', driverPhone: '9840011190' },
      { deliveredTo: 'Customer collected at the counter' },
      { vehicle: 'TN 09 BX 4471', driver: 'Ramesh', driverPhone: '9840000009', deliveredTo: 'Site supervisor' },
      { deliveredTo: 'Office manager (picked up)' },
    ];
    for (const [i, d] of DELIVERY.entries()) {
      const doc = recent[i];
      if (doc) await tl.at(new Date(doc.date.getTime() + 5 * 3600e3), () => billing.setDelivery(ctx, doc._id, { ...d, deliveredAt: new Date(doc.date.getTime() + 5 * 3600e3) }));
    }
    await BillingProfile.create({ ...t, customerId: custs[0]._id, creditLimit: R(50000), creditDays: 15 });
    await BillingProfile.create({ ...t, customerId: custs[1]._id, openingBalance: R(8500), creditDays: 30 });
  }

  // Move everything to when it happened, then fix the stock ledger's running balances.
  await tl.apply();
  const keep = [Vendor, Purchase, VendorPayment, Expense, BillingAccount, AccountEntry, BillingDoc, Payment];
  const byModel = new Map();
  for (const [Model, id, when] of made) {
    if (!keep.includes(Model)) continue;
    if (!byModel.has(Model)) byModel.set(Model, []);
    byModel.get(Model).push([id, { createdAt: when, updatedAt: when }]);
  }
  for (const [Model, rows] of byModel) await backdate(Model, tenantId, rows);
  await rebalanceStock(tenantId);
}
