import { BillingDoc, Customer, Payment, Product } from '../../models/index.js';
import { branchMatch } from '../../models/plugins.js';
import { can } from '../../middleware/auth.js';
import { localDate, paymentBranchFilter } from '../../services/helpers.js';
import { ApiError } from '../../utils/errors.js';
import { AccountEntry, BillingAccount, Expense, Purchase, Vendor, VendorPayment } from './model.js';
import { branchCustomerIds, customerBalances, vendorBalances } from './balances.js';
import { addDaysYmd, istStart, monthKeys, ymdBounds } from './util.js';

/**
 * Billing insights: one period compared with the period of the same length just before it.
 * Every figure is computed from the books when asked; a block the caller has no permission for is left out.
 */

const MAX_DAYS = 1096;
const SIGN = { $cond: [{ $eq: ['$type', 'credit_note'] }, -1, 1] };
const IS_INVOICE = { $eq: ['$type', 'invoice'] };
const IST_DAY = (field) => ({ $dateToString: { format: '%Y-%m-%d', date: `$${field}`, timezone: 'Asia/Kolkata' } });
const dayDiff = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);
const nextMonth = (m) => {
  const [y, mo] = m.split('-').map(Number);
  return new Date(Date.UTC(y, mo, 1)).toISOString().slice(0, 7);
};
const pct = (a, z) => (z ? Math.round(((a - z) / Math.abs(z)) * 1000) / 10 : null);
const shareOf = (a, total) => (total > 0 ? Math.round((a / total) * 1000) / 10 : 0);
const sum = (rows, k) => rows.reduce((a, r) => a + (r[k] || 0), 0);

/** Ages of unpaid bills, in days past the due date (or the bill date when there is none). */
export const AGE_BUCKETS = [
  { key: 'notDue', label: 'Not due yet' },
  { key: 'd1_5', label: '1–5 days' },
  { key: 'd6_10', label: '6–10 days' },
  { key: 'd11_20', label: '11–20 days' },
  { key: 'd20', label: 'Over 20 days' },
];
const AGE_SWITCH = {
  $switch: {
    branches: [
      { case: { $lte: ['$age', 0] }, then: 'notDue' },
      { case: { $lte: ['$age', 5] }, then: 'd1_5' },
      { case: { $lte: ['$age', 10] }, then: 'd6_10' },
      { case: { $lte: ['$age', 20] }, then: 'd11_20' },
    ],
    default: 'd20',
  },
};

/**
 * The period asked for (default: the last 12 months, from the first of the month), the period of the
 * same length just before it, and the bucket size for its chart: days up to 62 days, weeks up to 184, then months.
 */
export function resolvePeriod(q = {}) {
  const toYmd = q.to || localDate();
  const fromYmd = q.from || `${monthKeys(toYmd, 12)[0]}-01`;
  const b = ymdBounds({ from: fromYmd, to: toYmd });
  const days = dayDiff(fromYmd, toYmd) + 1;
  if (days > MAX_DAYS) throw ApiError.badRequest('Choose a period of up to three years');
  const prevFromYmd = addDaysYmd(fromYmd, -days);
  return {
    from: b.from, to: b.to, fromYmd, toYmd, days,
    prev: { from: istStart(prevFromYmd), to: b.from, fromYmd: prevFromYmd, toYmd: addDaysYmd(fromYmd, -1) },
    bucket: days <= 62 ? 'day' : days <= 184 ? 'week' : 'month',
  };
}

/** The chart's buckets, oldest first, each with its first and last day (clipped to the period). */
export function bucketsOf(p) {
  const out = [];
  if (p.bucket === 'month') {
    for (let m = p.fromYmd.slice(0, 7); m <= p.toYmd.slice(0, 7); m = nextMonth(m)) {
      const last = addDaysYmd(`${nextMonth(m)}-01`, -1);
      out.push({ key: m, start: m === p.fromYmd.slice(0, 7) ? p.fromYmd : `${m}-01`, end: last < p.toYmd ? last : p.toYmd });
    }
    return out;
  }
  const step = p.bucket === 'week' ? 7 : 1;
  for (let i = 0; i < p.days; i += step) {
    const start = addDaysYmd(p.fromYmd, i);
    out.push({ key: start, start, end: addDaysYmd(p.fromYmd, Math.min(i + step, p.days) - 1) });
  }
  return out;
}
const bucketKey = (p, ymd) => (p.bucket === 'month' ? ymd.slice(0, 7) : p.bucket === 'week' ? addDaysYmd(p.fromYmd, Math.floor(dayDiff(p.fromYmd, ymd) / 7) * 7) : ymd);

/**
 * Per-day sums over the previous and the current period, folded into the chart's buckets. A day of the
 * previous period lands in the bucket of the same day `days` later, so bar i compares like with like.
 */
function fold(p, rows, keyOf = (ymd) => bucketKey(p, ymd)) {
  const cur = new Map();
  const prev = new Map();
  const t = { v: 0, g: 0, n: 0, pv: 0, pg: 0, pn: 0 };
  for (const r of rows) {
    if (r._id >= p.fromYmd) {
      const k = keyOf(r._id);
      cur.set(k, (cur.get(k) || 0) + r.v);
      t.v += r.v; t.g += r.g || 0; t.n += r.n;
    } else {
      const k = keyOf(addDaysYmd(r._id, p.days));
      prev.set(k, (prev.get(k) || 0) + r.v);
      t.pv += r.v; t.pg += r.g || 0; t.pn += r.n;
    }
  }
  return { cur, prev, ...t };
}

/** Unpaid documents by age, as of today. `due` is what is still owed on one document. */
async function aging(Model, match, due, party) {
  const now = new Date();
  const overdue = { $and: ['$hasDue', { $gt: ['$age', 0] }] };
  const [r] = await Model.aggregate([
    { $match: match },
    {
      $project: {
        party: `$${party}`, due,
        hasDue: { $eq: [{ $type: '$dueDate' }, 'date'] },
        age: { $dateDiff: { startDate: { $ifNull: ['$dueDate', '$date'] }, endDate: now, unit: 'day', timezone: 'Asia/Kolkata' } },
      },
    },
    { $match: { due: { $gt: 0 } } },
    {
      $facet: {
        buckets: [{ $group: { _id: AGE_SWITCH, amount: { $sum: '$due' }, n: { $sum: 1 } } }],
        all: [{ $group: { _id: null, amount: { $sum: '$due' }, n: { $sum: 1 }, parties: { $addToSet: '$party' }, oldest: { $max: '$age' }, overdue: { $sum: { $cond: [overdue, '$due', 0] } }, overdueN: { $sum: { $cond: [overdue, 1, 0] } } } }],
      },
    },
  ]);
  const all = r?.all?.[0];
  return {
    total: all?.amount || 0,
    count: all?.n || 0,
    parties: all?.parties?.length || 0,
    oldestDays: Math.max(0, all?.oldest || 0),
    overdue: all?.overdue || 0,
    overdueCount: all?.overdueN || 0,
    buckets: AGE_BUCKETS.map((b) => {
      const x = r?.buckets?.find((y) => y._id === b.key);
      return { key: b.key, label: b.label, amount: x?.amount || 0, count: x?.n || 0 };
    }),
  };
}

/**
 * Money in and out of the business in the period and the one before: customer payments and account
 * receipts in; vendor payments, expenses and account payments out (each only when the caller can see it).
 * Transfers between the business's own accounts are left out.
 */
async function cashFlow(ctx, p, t) {
  const win = (field) => ({ [field]: { $gte: p.prev.from, $lt: p.to } });
  const key = (field) => ({ mode: '$mode', account: '$accountId', prev: { $lt: [`$${field}`, p.from] } });
  // Vendor debit and credit notes are not money moved: left out of every cash flow.
  const flows = (Model, field, value, dir) => Model.aggregate([{ $match: { ...t, ...win(field), ...(Model === VendorPayment ? { kind: { $ne: 'note' } } : {}) } }, { $group: { _id: key(field), v: { $sum: value } } }])
    .then((rows) => rows.map((x) => ({ ...x._id, dir, v: x.v })));
  const sources = { vendorPayments: can(ctx, 'purchases.view'), expenses: can(ctx, 'expenses.view'), entries: can(ctx, 'accounts.view') };
  const [payments, ...rest] = await Promise.all([
    flows(Payment, 'receivedAt', '$amount', 'in'),
    sources.vendorPayments ? flows(VendorPayment, 'paidAt', '$amount', 'out') : [],
    sources.expenses ? flows(Expense, 'date', '$total', 'out') : [],
    sources.entries
      ? AccountEntry.aggregate([{ $match: { ...t, kind: { $in: ['receipt', 'payment'] }, ...win('date') } }, { $group: { _id: { kind: '$kind', account: '$accountId', prev: { $lt: ['$date', p.from] } }, v: { $sum: '$amount' } } }])
        .then((rows) => rows.map((x) => ({ mode: null, account: x._id.account, prev: x._id.prev, dir: x._id.kind === 'receipt' ? 'in' : 'out', v: x.v })))
      : [],
    // Deleted accounts too, so earlier money keeps its account's name.
    sources.entries ? BillingAccount.aggregate([{ $match: { tenantId: ctx.tenantId } }, { $project: { name: 1, kind: 1 } }]) : [],
  ]);
  const accounts = new Map((rest.pop() || []).map((a) => [String(a._id), a]));
  const rows = [...payments, ...rest.flat()];
  const group = (keyOf) => {
    const m = new Map();
    for (const r of rows) {
      const [k, label, extra] = keyOf(r);
      const row = m.get(k) || { key: k, label, ...extra, in: 0, out: 0, prevIn: 0, prevOut: 0 };
      row[r.prev ? (r.dir === 'in' ? 'prevIn' : 'prevOut') : r.dir] += r.v;
      m.set(k, row);
    }
    return [...m.values()].sort((a, b) => b.in + b.out - (a.in + a.out) || b.prevIn + b.prevOut - (a.prevIn + a.prevOut));
  };
  const byMode = group((r) => (r.mode ? [r.mode, r.mode] : ['entries', 'Account entries']));
  const byAccount = sources.entries
    ? group((r) => {
      const a = r.account && accounts.get(String(r.account));
      return a ? [String(a._id), a.name, { kind: a.kind }] : ['none', 'No account chosen', { kind: null }];
    })
    : null;
  const totals = { in: sum(byMode, 'in'), out: sum(byMode, 'out'), prevIn: sum(byMode, 'prevIn'), prevOut: sum(byMode, 'prevOut') };
  return { totals: { ...totals, net: totals.in - totals.out, prevNet: totals.prevIn - totals.prevOut }, byMode, byAccount, sources: { payments: true, ...sources } };
}

/** Insights for a period (default: the last 12 months) compared with the period just before it. */
export async function insights(ctx, q = {}) {
  const p = resolvePeriod(q);
  const t = { tenantId: ctx.tenantId, deletedAt: null };
  const both = (field) => ({ [field]: { $gte: p.prev.from, $lt: p.to } });
  const cur = (field) => ({ [field]: { $gte: p.from, $lt: p.to } });
  const issued = { ...t, ...branchMatch(), status: { $nin: ['Cancelled', 'Draft'] } };
  const salesMatch = { $match: { ...issued, type: { $in: ['invoice', 'credit_note'] }, ...cur('date') } };
  const see = {
    purchases: can(ctx, 'purchases.view'),
    expenses: can(ctx, 'expenses.view'),
    customers: can(ctx, 'customers.view'),
    vendors: can(ctx, 'vendors.view'),
    products: can(ctx, 'products.view'),
    inventory: can(ctx, 'inventory.view'),
    accounts: can(ctx, 'accounts.view'),
  };
  const perDay = (Model, match, field, v, g, n) => Model.aggregate([{ $match: match }, { $group: { _id: IST_DAY(field), v: { $sum: v }, g: { $sum: g }, n: { $sum: n } } }]);
  const gross = { $cond: [IS_INVOICE, '$totals.grandTotal', 0] };
  // While one branch is viewed: payments for its invoices, tickets and customers, and what its customers owe.
  const [pf, branchCustomers] = await Promise.all([paymentBranchFilter(ctx), branchCustomerIds(ctx)]);

  const [salesDays, purchaseDays, expenseDays, receivedDays, flow, recv, pay, custRows, vendRows, lines, balances, vbal, counts, inventory, expenseCats, activeCats] = await Promise.all([
    perDay(BillingDoc, { ...issued, type: { $in: ['invoice', 'credit_note'] }, ...both('date') }, 'date', { $multiply: ['$totals.grandTotal', SIGN] }, gross, { $cond: [IS_INVOICE, 1, 0] }),
    see.purchases ? perDay(Purchase, { ...t, status: { $ne: 'Cancelled' }, ...both('date') }, 'date', '$totals.grandTotal', '$totals.grandTotal', 1) : [],
    see.expenses ? perDay(Expense, { ...t, ...both('date') }, 'date', '$total', '$total', 1) : [],
    perDay(Payment, { ...t, ...pf, ...both('receivedAt') }, 'receivedAt', '$amount', '$amount', 1),
    cashFlow(ctx, p, t),
    aging(BillingDoc, { ...t, ...branchMatch(), type: 'invoice', status: { $in: ['Unpaid', 'Partially Paid'] } }, { $max: [0, { $subtract: [{ $subtract: ['$totals.grandTotal', '$amountPaid'] }, { $ifNull: ['$amountCredited', 0] }] }] }, 'customerId'),
    see.purchases ? aging(Purchase, { ...t, status: { $in: ['Unpaid', 'Partially Paid'] } }, { $max: [0, { $subtract: ['$totals.grandTotal', '$amountPaid'] }] }, 'vendorId') : null,
    BillingDoc.aggregate([salesMatch, { $group: { _id: '$customerId', name: { $first: '$customerSnapshot.name' }, amount: { $sum: { $multiply: ['$totals.grandTotal', SIGN] } }, invoices: { $sum: { $cond: [IS_INVOICE, 1, 0] } } } }, { $sort: { amount: -1, name: 1 } }]),
    see.purchases ? Purchase.aggregate([{ $match: { ...t, ...branchMatch(), status: { $ne: 'Cancelled' }, ...cur('date') } }, { $group: { _id: '$vendorId', name: { $first: '$vendorSnapshot.name' }, amount: { $sum: '$totals.grandTotal' }, bills: { $sum: 1 } } }, { $sort: { amount: -1, name: 1 } }]) : [],
    BillingDoc.aggregate([
      salesMatch,
      { $unwind: '$items' },
      { $group: { _id: { $ifNull: ['$items.productId', { $toLower: { $trim: { input: '$items.name' } } }] }, productId: { $first: '$items.productId' }, name: { $first: '$items.name' }, amount: { $sum: { $multiply: ['$items.taxable', SIGN] } }, units: { $sum: { $multiply: ['$items.qty', SIGN] } }, orders: { $addToSet: { $cond: [IS_INVOICE, '$_id', null] } } } },
      { $sort: { amount: -1, name: 1 } },
    ]),
    customerBalances(ctx, branchCustomers),
    see.purchases ? vendorBalances(ctx) : null,
    Promise.all([
      see.customers ? Customer.countDocuments({ tenantId: ctx.tenantId }) : null,
      see.customers ? Customer.countDocuments({ tenantId: ctx.tenantId, createdAt: { $gte: p.from, $lt: p.to } }) : null,
      see.purchases && see.vendors ? Vendor.countDocuments({ tenantId: ctx.tenantId, active: true }) : null,
      see.products ? Product.countDocuments({ tenantId: ctx.tenantId, active: true }) : null,
    ]),
    see.inventory
      ? Product.aggregate([
        { $match: { tenantId: ctx.tenantId, deletedAt: null, trackStock: true } },
        { $group: { _id: null, tracked: { $sum: 1 }, out: { $sum: { $cond: [{ $lte: ['$stock', 0] }, 1, 0] } }, low: { $sum: { $cond: [{ $and: [{ $gt: ['$stock', 0] }, { $lte: ['$stock', { $ifNull: ['$lowStockAt', 0] }] }] }, 1, 0] } }, value: { $sum: { $multiply: [{ $max: ['$stock', 0] }, { $ifNull: ['$purchasePrice', 0] }] } } } },
      ]).then(([s]) => ({ tracked: s?.tracked || 0, out: s?.out || 0, low: s?.low || 0, healthy: (s?.tracked || 0) - (s?.out || 0) - (s?.low || 0), value: s?.value || 0 }))
      : null,
    see.expenses ? Expense.aggregate([{ $match: { ...t, ...branchMatch(), ...both('date') } }, { $group: { _id: { category: '$category', prev: { $lt: ['$date', p.from] } }, v: { $sum: '$total' }, n: { $sum: 1 } } }]) : [],
    see.products ? Product.distinct('category', { tenantId: ctx.tenantId, deletedAt: null, active: true }) : [],
  ]);

  // ---- Business overview: sales (net of credit notes), purchases and expenses per bucket ----
  const s = fold(p, salesDays);
  const pu = fold(p, purchaseDays);
  const ex = fold(p, expenseDays);
  const series = bucketsOf(p).map((b) => ({
    key: b.key, start: b.start, end: b.end, prevStart: addDaysYmd(b.start, -p.days), prevEnd: addDaysYmd(b.end, -p.days),
    sales: s.cur.get(b.key) || 0, prevSales: s.prev.get(b.key) || 0,
    ...(see.purchases ? { purchases: pu.cur.get(b.key) || 0, prevPurchases: pu.prev.get(b.key) || 0 } : {}),
    ...(see.expenses ? { expenses: ex.cur.get(b.key) || 0, prevExpenses: ex.prev.get(b.key) || 0 } : {}),
  }));
  const net = see.purchases && see.expenses ? s.v - pu.v - ex.v : null;
  const prevNet = see.purchases && see.expenses ? s.pv - pu.pv - ex.pv : null;
  const overview = {
    series,
    totals: { sales: s.v, invoices: s.n, ...(see.purchases ? { purchases: pu.v, bills: pu.n } : {}), ...(see.expenses ? { expenses: ex.v, entries: ex.n } : {}), net },
    previous: { sales: s.pv, invoices: s.pn, ...(see.purchases ? { purchases: pu.pv, bills: pu.pn } : {}), ...(see.expenses ? { expenses: ex.pv, entries: ex.pn } : {}), net: prevNet },
    change: { sales: pct(s.v, s.pv), ...(see.purchases ? { purchases: pct(pu.v, pu.pv) } : {}), ...(see.expenses ? { expenses: pct(ex.v, ex.pv) } : {}), net: net === null ? null : pct(net, prevNet) },
  };

  // ---- Customers ----
  const receivable = [...balances.values()].reduce((a, r) => a + Math.max(0, r.balance), 0);
  const owing = [...balances.values()].filter((r) => r.balance > 0);
  const buyers = custRows.filter((c) => c.invoices > 0);
  const [customerTotal, customerNew, vendorTotal, productsActive] = counts;
  const readable = new Set((await Customer.find({ tenantId: ctx.tenantId, _id: { $in: custRows.slice(0, 6).map((c) => c._id) } }).setOptions({ withDeleted: true }).select('_id').lean()).map((c) => String(c._id)));
  const customers = {
    total: customerTotal, new: customerNew,
    active: buyers.length,
    repeat: buyers.filter((c) => c.invoices >= 2).length,
    withDues: owing.length, dues: receivable,
    top: custRows.slice(0, 6).map((c) => ({ id: String(c._id), name: c.name || '—', amount: c.amount, invoices: c.invoices, share: shareOf(c.amount, s.v), ...(readable.has(String(c._id)) ? {} : { open: false }) })),
  };

  // ---- Vendors ----
  const vendors = see.purchases
    ? (() => {
      const owed = [...vbal.values()].filter((r) => r.balance > 0);
      return {
        total: vendorTotal, active: vendRows.length,
        withDues: owed.length, dues: owed.reduce((a, r) => a + r.balance, 0),
        top: vendRows.slice(0, 6).map((v) => ({ id: String(v._id), name: v.name || '—', amount: v.amount, bills: v.bills, share: shareOf(v.amount, pu.v) })),
      };
    })()
    : null;

  // ---- Products and categories (taxable value after returns) ----
  const productRows = lines.map((l) => ({ id: l.productId ? String(l.productId) : null, name: l.name, amount: l.amount, units: l.units, orders: l.orders.filter(Boolean) })); // invoices only, not credit notes
  const lineTotal = sum(productRows, 'amount');
  const products = {
    active: productsActive,
    sold: productRows.filter((r) => r.units > 0).length,
    units: sum(productRows, 'units'),
    amount: lineTotal,
    top: productRows.slice(0, 6).map((r) => ({ id: r.id, name: r.name, amount: r.amount, units: r.units, orders: r.orders.length, share: shareOf(r.amount, lineTotal) })),
  };
  let categories = null;
  if (see.products) {
    // Deleted products too, so earlier sales keep their category.
    const ids = lines.filter((l) => l.productId).map((l) => l.productId);
    const catOf = new Map((await Product.aggregate([{ $match: { tenantId: ctx.tenantId, _id: { $in: ids } } }, { $project: { category: 1 } }])).map((x) => [String(x._id), (x.category || '').trim()]));
    const m = new Map();
    for (const r of productRows) {
      const name = (r.id && catOf.get(r.id)) || 'Uncategorised';
      const c = m.get(name) || { name, revenue: 0, units: 0, orders: new Set() };
      c.revenue += r.amount;
      c.units += r.units;
      for (const o of r.orders) c.orders.add(String(o));
      m.set(name, c);
    }
    const rows = [...m.values()].map((c) => ({ name: c.name, revenue: c.revenue, units: c.units, orders: c.orders.size, share: shareOf(c.revenue, lineTotal) })).sort((a, b) => b.revenue - a.revenue || a.name.localeCompare(b.name));
    categories = {
      active: activeCats.filter((c) => c && String(c).trim()).length,
      sold: rows.length,
      revenue: lineTotal,
      topShare: rows[0]?.share || 0,
      average: rows.length ? Math.round(lineTotal / rows.length) : 0,
      rows: rows.slice(0, 8),
    };
  }

  // ---- Expenses by head ----
  let expenses = null;
  if (see.expenses) {
    const m = new Map();
    for (const r of expenseCats) {
      const c = m.get(r._id.category) || { name: r._id.category, amount: 0, entries: 0, prevAmount: 0 };
      if (r._id.prev) c.prevAmount += r.v;
      else { c.amount += r.v; c.entries += r.n; }
      m.set(r._id.category, c);
    }
    const heads = [...m.values()].filter((c) => c.amount > 0).sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
    const top = heads.slice(0, 5);
    const rest = heads.slice(5);
    expenses = {
      total: ex.v, previous: ex.pv, change: pct(ex.v, ex.pv), entries: ex.n, heads: heads.length,
      top: top.map((c) => ({ ...c, share: shareOf(c.amount, ex.v), change: pct(c.amount, c.prevAmount) })),
      other: { heads: rest.length, amount: sum(rest, 'amount') },
    };
  }

  // ---- Earlier summary figures (gross invoices, payments received, month by month) ----
  const r = fold(p, receivedDays);
  const monthOf = (ymd) => ymd.slice(0, 7);
  const ms = fold(p, salesDays, monthOf);
  const mr = fold(p, receivedDays, monthOf);
  const mp = fold(p, purchaseDays, monthOf);
  const me = fold(p, expenseDays, monthOf);
  const months = [];
  for (let m = p.fromYmd.slice(0, 7); m <= p.toYmd.slice(0, 7); m = nextMonth(m)) months.push(m);
  const totals = { sales: s.g, invoices: s.n, received: r.v, purchases: pu.v, expenses: ex.v };
  const prev = { sales: s.pg, invoices: s.pn, received: r.pv, purchases: pu.pv, expenses: ex.pv };

  return {
    from: p.fromYmd, to: p.toYmd, days: p.days, bucket: p.bucket,
    previous: { from: p.prev.fromYmd, to: p.prev.toYmd, ...prev },
    show: { purchases: see.purchases, expenses: see.expenses, cash: true, accounts: see.accounts, vendors: see.purchases, categories: see.products, inventory: see.inventory },
    overview,
    receivables: recv,
    payables: pay,
    cash: flow,
    expenses,
    customers,
    vendors,
    products,
    categories,
    inventory,
    // Invoiced (before credit notes) and received, as on the earlier version of this tab.
    totals,
    change: { sales: pct(totals.sales, prev.sales), received: pct(totals.received, prev.received), purchases: pct(totals.purchases, prev.purchases), expenses: pct(totals.expenses, prev.expenses) },
    collectionEfficiency: totals.sales ? Math.round((totals.received / totals.sales) * 1000) / 10 : null,
    dso: totals.sales ? Math.round(receivable / (totals.sales / p.days)) : null,
    avgInvoice: totals.invoices ? Math.round(totals.sales / totals.invoices) : 0,
    receivable,
    series: months.map((m) => ({ month: m, sales: ms.cur.get(m) || 0, received: mr.cur.get(m) || 0, ...(see.purchases ? { purchases: mp.cur.get(m) || 0 } : {}), ...(see.expenses ? { expenses: me.cur.get(m) || 0 } : {}) })),
    topProducts: products.top.map((x) => ({ name: x.name, amount: x.amount, units: x.units, orders: x.orders })),
    topCustomers: customers.top.map((c) => ({ id: c.id, name: c.name, amount: c.amount, invoices: c.invoices })),
  };
}
