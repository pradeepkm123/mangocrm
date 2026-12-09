import { BillingDoc, Customer, Payment, Product } from '../../models/index.js';
import { can } from '../../middleware/auth.js';
import { localDate } from '../../services/helpers.js';
import { docCounts } from '../../services/billing.service.js';
import { CreditApproval, Expense, Purchase, Vendor } from './model.js';
import { customerBalances, vendorBalances } from './balances.js';
import { listAccounts } from './accounts.js';
import { addDaysYmd, istStart, monthKeys, ymdBounds } from './util.js';

const OPEN = { type: 'invoice', status: { $in: ['Unpaid', 'Partially Paid'] } };
const DUE = { $max: [0, { $subtract: [{ $subtract: ['$totals.grandTotal', '$amountPaid'] }, { $ifNull: ['$amountCredited', 0] }] }] };
const byMonth = (field) => ({ $dateToString: { format: '%Y-%m', date: field, timezone: 'Asia/Kolkata' } });

async function monthly(ctx, keys, { sales = true, received = true, purchases = false, expenses = false } = {}) {
  const from = istStart(`${keys[0]}-01`);
  const t = { tenantId: ctx.tenantId, deletedAt: null };
  const [s, r, p, e] = await Promise.all([
    sales ? BillingDoc.aggregate([{ $match: { ...t, type: { $in: ['invoice', 'credit_note'] }, status: { $nin: ['Cancelled', 'Draft'] }, date: { $gte: from } } }, { $group: { _id: byMonth('$date'), v: { $sum: { $multiply: ['$totals.grandTotal', { $cond: [{ $eq: ['$type', 'credit_note'] }, -1, 1] }] } } } }]) : [],
    received ? Payment.aggregate([{ $match: { ...t, receivedAt: { $gte: from } } }, { $group: { _id: byMonth('$receivedAt'), v: { $sum: '$amount' } } }]) : [],
    purchases ? Purchase.aggregate([{ $match: { ...t, status: { $ne: 'Cancelled' }, date: { $gte: from } } }, { $group: { _id: byMonth('$date'), v: { $sum: '$totals.grandTotal' } } }]) : [],
    expenses ? Expense.aggregate([{ $match: { ...t, date: { $gte: from } } }, { $group: { _id: byMonth('$date'), v: { $sum: '$total' } } }]) : [],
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
    jobs.push(Promise.all([
      BillingDoc.aggregate([{ $match: { ...t, type: 'invoice', status: { $nin: ['Cancelled', 'Draft'] }, date: { $gte: month.from, $lt: month.to } } }, { $group: { _id: null, v: { $sum: '$totals.grandTotal' }, n: { $sum: 1 } } }]),
      Payment.aggregate([{ $match: { ...t, receivedAt: { $gte: month.from, $lt: month.to } } }, { $group: { _id: '$mode', v: { $sum: '$amount' }, n: { $sum: 1 } } }, { $sort: { v: -1 } }]),
      BillingDoc.aggregate([
        { $match: { ...t, ...OPEN } },
        { $project: { due: DUE, age: { $dateDiff: { startDate: { $ifNull: ['$dueDate', '$date'] }, endDate: now, unit: 'day' } }, hasDue: { $ne: [{ $ifNull: ['$dueDate', null] }, null] } } },
        { $group: { _id: { $switch: { branches: [{ case: { $lte: ['$age', 0] }, then: 'Not due' }, { case: { $lte: ['$age', 30] }, then: '1–30 days' }, { case: { $lte: ['$age', 60] }, then: '31–60 days' }, { case: { $lte: ['$age', 90] }, then: '61–90 days' }], default: '90+ days' } }, v: { $sum: '$due' }, n: { $sum: 1 }, overdue: { $sum: { $cond: [{ $and: ['$hasDue', { $gt: ['$age', 0] }] }, '$due', 0] } } } },
      ]),
      customerBalances(ctx),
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
  if (can(ctx, 'purchases.view')) {
    jobs.push(Promise.all([
      vendorBalances(ctx),
      Purchase.aggregate([{ $match: { ...t, status: { $in: ['Unpaid', 'Partially Paid'] }, dueDate: { $lt: new Date() } } }, { $group: { _id: null, v: { $sum: { $subtract: ['$totals.grandTotal', '$amountPaid'] } }, n: { $sum: 1 } } }]),
      Purchase.aggregate([{ $match: { ...t, status: { $ne: 'Cancelled' }, date: { $gte: month.from, $lt: month.to } } }, { $group: { _id: null, v: { $sum: '$totals.grandTotal' }, n: { $sum: 1 } } }]),
    ]).then(([vb, overdue, mon]) => {
      out.payables = { total: [...vb.values()].reduce((a, r) => a + Math.max(0, r.balance), 0), overdue: overdue[0]?.v || 0, overdueBills: overdue[0]?.n || 0, purchasedThisMonth: mon[0]?.v || 0, bills: mon[0]?.n || 0 };
    }));
  }
  if (can(ctx, 'expenses.view')) {
    jobs.push(Expense.aggregate([{ $match: { ...t, date: { $gte: month.from, $lt: month.to } } }, { $group: { _id: null, v: { $sum: '$total' }, n: { $sum: 1 } } }]).then((e) => { out.expenses = { month: e[0]?.v || 0, n: e[0]?.n || 0 }; }));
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

/** Insights for a period (default: the last 12 months) compared with the period before it. */
export async function insights(ctx, q) {
  const today = localDate();
  const toYmd = q.to || today;
  const keys = monthKeys(toYmd, 12);
  const b = ymdBounds({ from: q.from || `${keys[0]}-01`, to: toYmd });
  const days = Math.max(1, Math.round((b.to - b.from) / 864e5));
  const prevFrom = new Date(b.from.getTime() - days * 864e5);
  const t = { tenantId: ctx.tenantId, deletedAt: null };
  const sales = { $match: { ...t, type: { $in: ['invoice', 'credit_note'] }, status: { $nin: ['Cancelled', 'Draft'] }, date: { $gte: b.from, $lt: b.to } } };
  const SIGN = { $cond: [{ $eq: ['$type', 'credit_note'] }, -1, 1] };
  const sumIn = (from, to) => Promise.all([
    BillingDoc.aggregate([{ $match: { ...t, type: 'invoice', status: { $nin: ['Cancelled', 'Draft'] }, date: { $gte: from, $lt: to } } }, { $group: { _id: null, v: { $sum: '$totals.grandTotal' }, n: { $sum: 1 } } }]),
    Payment.aggregate([{ $match: { ...t, receivedAt: { $gte: from, $lt: to } } }, { $group: { _id: null, v: { $sum: '$amount' } } }]),
    can(ctx, 'purchases.view') ? Purchase.aggregate([{ $match: { ...t, status: { $ne: 'Cancelled' }, date: { $gte: from, $lt: to } } }, { $group: { _id: null, v: { $sum: '$totals.grandTotal' } } }]) : [],
    can(ctx, 'expenses.view') ? Expense.aggregate([{ $match: { ...t, date: { $gte: from, $lt: to } } }, { $group: { _id: null, v: { $sum: '$total' } } }]) : [],
  ]).then(([s, r, p, e]) => ({ sales: s[0]?.v || 0, invoices: s[0]?.n || 0, received: r[0]?.v || 0, purchases: p[0]?.v || 0, expenses: e[0]?.v || 0 }));
  const [cur, prev, series, topProducts, topCustomers, balances] = await Promise.all([
    sumIn(b.from, b.to), sumIn(prevFrom, b.from),
    monthly(ctx, monthKeys(toYmd, Math.min(24, Math.max(1, Math.ceil(days / 30.4)))), { purchases: can(ctx, 'purchases.view'), expenses: can(ctx, 'expenses.view') }),
    BillingDoc.aggregate([sales, { $unwind: '$items' }, { $group: { _id: { $toLower: { $trim: { input: '$items.name' } } }, name: { $first: '$items.name' }, amount: { $sum: { $multiply: ['$items.taxable', SIGN] } }, units: { $sum: { $multiply: ['$items.qty', SIGN] } }, orders: { $addToSet: '$_id' } } }, { $project: { name: 1, amount: 1, units: 1, orders: { $size: '$orders' } } }, { $sort: { amount: -1 } }, { $limit: 8 }]),
    BillingDoc.aggregate([sales, { $group: { _id: '$customerId', name: { $first: '$customerSnapshot.name' }, amount: { $sum: { $multiply: ['$totals.grandTotal', SIGN] } }, invoices: { $sum: { $cond: [{ $eq: ['$type', 'invoice'] }, 1, 0] } } } }, { $sort: { amount: -1 } }, { $limit: 8 }]),
    customerBalances(ctx),
  ]);
  const receivable = [...balances.values()].reduce((a, r) => a + Math.max(0, r.balance), 0);
  const pct = (a, z) => (z ? Math.round(((a - z) / Math.abs(z)) * 1000) / 10 : null);
  return {
    from: b.fromYmd, to: b.toYmd, previous: { from: addDaysYmd(b.fromYmd, -days), to: addDaysYmd(b.fromYmd, -1), ...prev },
    totals: cur,
    change: { sales: pct(cur.sales, prev.sales), received: pct(cur.received, prev.received), purchases: pct(cur.purchases, prev.purchases), expenses: pct(cur.expenses, prev.expenses) },
    collectionEfficiency: cur.sales ? Math.round((cur.received / cur.sales) * 1000) / 10 : null,
    dso: cur.sales ? Math.round(receivable / (cur.sales / days)) : null,
    avgInvoice: cur.invoices ? Math.round(cur.sales / cur.invoices) : 0,
    receivable,
    series,
    topProducts: topProducts.map((p) => ({ name: p.name, amount: p.amount, units: p.units, orders: p.orders })),
    topCustomers: topCustomers.map((c) => ({ id: String(c._id), name: c.name, amount: c.amount, invoices: c.invoices })),
    show: { purchases: can(ctx, 'purchases.view'), expenses: can(ctx, 'expenses.view') },
  };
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
  await Promise.all(jobs);
  return out;
}
