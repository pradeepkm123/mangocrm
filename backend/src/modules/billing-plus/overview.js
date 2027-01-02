import { BillingDoc, Customer, Payment, Product } from '../../models/index.js';
import { can } from '../../middleware/auth.js';
import { localDate, paymentBranchFilter } from '../../services/helpers.js';
import { branchMatch } from '../../models/plugins.js';
import { docCounts } from '../../services/billing.service.js';
import { CreditApproval, Expense, Purchase, Vendor } from './model.js';
import { branchCustomerIds, customerBalances, vendorBalances } from './balances.js';
import { listAccounts } from './accounts.js';
import { istStart, monthKeys, ymdBounds } from './util.js';
import { lateFilter } from './bill-due.js';
import { PaymentCheck } from '../payproof/model.js';

const OPEN = { type: 'invoice', status: { $in: ['Unpaid', 'Partially Paid'] } };
const DUE = { $max: [0, { $subtract: [{ $subtract: ['$totals.grandTotal', '$amountPaid'] }, { $ifNull: ['$amountCredited', 0] }] }] };
const byMonth = (field) => ({ $dateToString: { format: '%Y-%m', date: field, timezone: 'Asia/Kolkata' } });

/** Month by month (IST): sales less credit notes, money received, purchases and expenses. Also the dashboard's network trend. */
export async function monthly(ctx, keys, { sales = true, received = true, purchases = false, expenses = false } = {}) {
  const from = istStart(`${keys[0]}-01`);
  const t = { tenantId: ctx.tenantId, deletedAt: null };
  // Sales and money received follow the viewed branch; purchases and expenses have no branch.
  const pf = received ? await paymentBranchFilter(ctx) : {};
  const [s, r, p, e] = await Promise.all([
    sales ? BillingDoc.aggregate([{ $match: { ...t, ...branchMatch(), type: { $in: ['invoice', 'credit_note'] }, status: { $nin: ['Cancelled', 'Draft'] }, date: { $gte: from } } }, { $group: { _id: byMonth('$date'), v: { $sum: { $multiply: ['$totals.grandTotal', { $cond: [{ $eq: ['$type', 'credit_note'] }, -1, 1] }] } } } }]) : [],
    received ? Payment.aggregate([{ $match: { ...t, ...pf, receivedAt: { $gte: from } } }, { $group: { _id: byMonth('$receivedAt'), v: { $sum: '$amount' } } }]) : [],
    purchases ? Purchase.aggregate([{ $match: { ...t, ...branchMatch(), status: { $ne: 'Cancelled' }, date: { $gte: from } } }, { $group: { _id: byMonth('$date'), v: { $sum: '$totals.grandTotal' } } }]) : [],
    expenses ? Expense.aggregate([{ $match: { ...t, ...branchMatch(), date: { $gte: from } } }, { $group: { _id: byMonth('$date'), v: { $sum: '$total' } } }]) : [],
  ]);
  const v = (rows, k) => rows.find((x) => x._id === k)?.v || 0;
  return keys.map((k) => ({ month: k, ...(sales ? { sales: v(s, k) } : {}), ...(received ? { received: v(r, k) } : {}), ...(purchases ? { purchases: v(p, k) } : {}), ...(expenses ? { expenses: v(e, k) } : {}) }));
}

export async function overview(ctx) {
  const today = localDate();
  const month = ymdBounds({ from: `${today.slice(0, 7)}-01`, to: today });
  const t = { tenantId: ctx.tenantId, deletedAt: null };
  const out = { today };
  const jobs = [];
  if (can(ctx, 'billing.view')) {
    const now = new Date();
    // While one branch is viewed: its invoices and quotations, the payments for them, and what its customers owe.
    const [pf, customers] = await Promise.all([paymentBranchFilter(ctx), branchCustomerIds(ctx)]);
    jobs.push(Promise.all([
      BillingDoc.aggregate([{ $match: { ...t, ...branchMatch(), type: 'invoice', status: { $nin: ['Cancelled', 'Draft'] }, date: { $gte: month.from, $lt: month.to } } }, { $group: { _id: null, v: { $sum: '$totals.grandTotal' }, n: { $sum: 1 } } }]),
      Payment.aggregate([{ $match: { ...t, ...pf, receivedAt: { $gte: month.from, $lt: month.to } } }, { $group: { _id: '$mode', v: { $sum: '$amount' }, n: { $sum: 1 } } }, { $sort: { v: -1 } }]),
      BillingDoc.aggregate([
        { $match: { ...t, ...branchMatch(), ...OPEN } },
        { $project: { due: DUE, age: { $dateDiff: { startDate: { $ifNull: ['$dueDate', '$date'] }, endDate: now, unit: 'day' } }, hasDue: { $ne: [{ $ifNull: ['$dueDate', null] }, null] } } },
        { $group: { _id: { $switch: { branches: [{ case: { $lte: ['$age', 0] }, then: 'Not due' }, { case: { $lte: ['$age', 30] }, then: '1–30 days' }, { case: { $lte: ['$age', 60] }, then: '31–60 days' }, { case: { $lte: ['$age', 90] }, then: '61–90 days' }], default: '90+ days' } }, v: { $sum: '$due' }, n: { $sum: 1 }, overdue: { $sum: { $cond: [{ $and: ['$hasDue', { $gt: ['$age', 0] }] }, '$due', 0] } } } },
      ]),
      customerBalances(ctx, customers),
      monthly(ctx, monthKeys(today, 6), { purchases: can(ctx, 'purchases.view'), expenses: can(ctx, 'expenses.view') }),
    ]).then(async ([sales, modes, aging, balances, trend]) => {
      const top = [...balances.entries()].filter(([, r]) => r.balance > 0).sort((a, b) => b[1].balance - a[1].balance).slice(0, 6);
      const names = new Map((await Customer.find({ tenantId: ctx.tenantId, _id: { $in: top.map(([k]) => k) } }).select('name phone')).map((c) => [String(c._id), c]));
      const order = ['Not due', '1–30 days', '31–60 days', '61–90 days', '90+ days'];
      out.sales = {
        month: sales[0]?.v || 0, invoices: sales[0]?.n || 0,
        received: modes.reduce((a, m) => a + m.v, 0), modes: modes.map((m) => ({ mode: m._id, amount: m.v, n: m.n })),
        receivable: [...balances.values()].reduce((a, r) => a + Math.max(0, r.balance), 0),
        overdue: aging.reduce((a, x) => a + x.overdue, 0),
        aging: order.map((k) => ({ bucket: k, amount: aging.find((x) => x._id === k)?.v || 0, n: aging.find((x) => x._id === k)?.n || 0 })),
        topDues: top.map(([k, r]) => ({ id: k, name: names.get(k)?.name || '—', phone: names.get(k)?.phone, balance: r.balance })),
      };
      out.trend = trend;
    }));
  }
  if (can(ctx, 'billing.view')) {
    // Quotations dated this month: how many were won (approved or turned into an invoice), lost or still open.
    jobs.push(BillingDoc.aggregate([
      { $match: { ...t, ...branchMatch(), type: 'quotation', status: { $ne: 'Cancelled' }, date: { $gte: month.from, $lt: month.to } } },
      { $group: { _id: { $switch: { branches: [{ case: { $in: ['$status', ['Approved', 'Converted']] }, then: 'won' }, { case: { $eq: ['$status', 'Rejected'] }, then: 'lost' }], default: 'open' } }, n: { $sum: 1 }, v: { $sum: '$totals.grandTotal' } } },
    ]).then((rows) => {
      const g = (k) => rows.find((r) => r._id === k) || { n: 0, v: 0 };
      out.quotes = { n: rows.reduce((x, r) => x + r.n, 0), quoted: rows.reduce((x, r) => x + r.v, 0), won: g('won').n, wonAmount: g('won').v, lost: g('lost').n, open: g('open').n };
    }));
  }
  if (can(ctx, 'purchases.view')) {
    jobs.push(Promise.all([
      vendorBalances(ctx),
      Purchase.aggregate([{ $match: { ...t, ...branchMatch(), status: { $in: ['Unpaid', 'Partially Paid'] }, ...lateFilter() } }, { $group: { _id: null, v: { $sum: { $subtract: ['$totals.grandTotal', '$amountPaid'] } }, n: { $sum: 1 } } }]),
      Purchase.aggregate([{ $match: { ...t, ...branchMatch(), status: { $ne: 'Cancelled' }, date: { $gte: month.from, $lt: month.to } } }, { $group: { _id: null, v: { $sum: '$totals.grandTotal' }, n: { $sum: 1 } } }]),
    ]).then(([vb, overdue, mon]) => {
      out.payables = { total: [...vb.values()].reduce((a, r) => a + Math.max(0, r.balance), 0), overdue: overdue[0]?.v || 0, overdueBills: overdue[0]?.n || 0, purchasedThisMonth: mon[0]?.v || 0, bills: mon[0]?.n || 0 };
    }));
  }
  if (can(ctx, 'expenses.view')) {
    jobs.push(Expense.aggregate([{ $match: { ...t, ...branchMatch(), date: { $gte: month.from, $lt: month.to } } }, { $group: { _id: null, v: { $sum: '$total' }, n: { $sum: 1 } } }]).then((e) => { out.expenses = { month: e[0]?.v || 0, n: e[0]?.n || 0 }; }));
  }
  if (can(ctx, 'accounts.view')) jobs.push(listAccounts(ctx).then((a) => { out.accounts = { total: a.total, cash: a.cash, bank: a.bank, list: a.accounts.filter((x) => x.active).map((x) => ({ id: x.id, name: x.name, kind: x.kind, balance: x.balance })) }; }));
  if (can(ctx, 'inventory.view')) {
    jobs.push(Promise.all([
      Product.find({ tenantId: ctx.tenantId, trackStock: true, active: true, $expr: { $lte: ['$stock', '$lowStockAt'] } }).sort({ stock: 1 }).limit(8).select('name stock unit lowStockAt'),
      Product.countDocuments({ tenantId: ctx.tenantId, trackStock: true, stock: { $lte: 0 } }),
      Product.countDocuments({ tenantId: ctx.tenantId, trackStock: true, stock: { $gt: 0 }, $expr: { $lte: ['$stock', '$lowStockAt'] } }),
    ]).then(([items, outN, lowN]) => { out.stock = { out: outN, low: lowN, items: items.map((p) => ({ id: String(p._id), name: p.name, stock: p.stock, unit: p.unit, lowStockAt: p.lowStockAt })) }; }));
  }
  if (can(ctx, 'billing.approve')) jobs.push(CreditApproval.countDocuments({ tenantId: ctx.tenantId, status: 'pending' }).then((n) => { out.pendingApprovals = n; }));
  await Promise.all(jobs);
  return out;
}

/** Counts for the billing tabs (only the ones the caller can open). */
export async function tabCounts(ctx) {
  const t = { tenantId: ctx.tenantId };
  const out = {};
  const jobs = [];
  if (can(ctx, 'billing.view')) jobs.push(docCounts(ctx).then((c) => { for (const [k, v] of Object.entries(c)) out[k] = v.n; }));
  if (can(ctx, 'purchases.view')) jobs.push(Purchase.countDocuments(t).then((n) => { out.purchases = n; }));
  if (can(ctx, 'expenses.view')) jobs.push(Expense.countDocuments(t).then((n) => { out.expenses = n; }));
  if (can(ctx, 'products.view')) jobs.push(Product.countDocuments(t).then((n) => { out.products = n; }));
  if (can(ctx, 'inventory.view')) jobs.push(Product.countDocuments({ ...t, trackStock: true, $expr: { $lte: ['$stock', '$lowStockAt'] } }).then((n) => { out.inventoryAlerts = n; }));
  if (can(ctx, 'customers.view')) jobs.push(Customer.countDocuments(t).then((n) => { out.customers = n; }));
  if (can(ctx, 'vendors.view')) jobs.push(Vendor.countDocuments(t).then((n) => { out.vendors = n; }));
  // Payment checks: the payments still to verify (modules/payproof).
  if (can(ctx, 'payments.verify')) jobs.push(PaymentCheck.countDocuments({ ...t, removedAt: null, kind: { $in: ['receipt', 'vendor'] }, state: { $in: ['waiting', 'flagged'] } }).then((n) => { out.paymentChecks = n; }));
  await Promise.all(jobs);
  return out;
}
