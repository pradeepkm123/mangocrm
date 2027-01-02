import { BillingDoc, Customer, Payment, Product } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { can } from '../../middleware/auth.js';
import { toCsv, paymentBranchFilter } from '../../services/helpers.js';
import { branchMatch } from '../../models/plugins.js';
import { currentBranchId } from '../../utils/tenantContext.js';
import { Expense, Purchase } from './model.js';
import { customerBalances, LEDGER_PAYMENT } from './balances.js';
import { rupeesStr, ymdBounds, ymdOf } from './util.js';

/**
 * Billing reports. Every report returns the same shape so one screen can show, print and
 * export any of them:
 *   { key, title, from, to, columns: [{ key, label, type }], rows: [...], totals: {...} | null }
 * type: text | money (paise) | num | pct | date. Rows may carry `id` + `link` for click-through
 * and `bold` for subtotal lines.
 */
export const REPORTS = [
  { key: 'sales', title: 'Sales register', perms: ['billing.view'] },
  { key: 'gst_sales', title: 'GST summary (sales)', perms: ['billing.view'] },
  { key: 'hsn', title: 'HSN summary', perms: ['billing.view'] },
  { key: 'items', title: 'Item-wise sales & profit', perms: ['billing.view'] },
  { key: 'parties', title: 'Customer-wise sales & balance', perms: ['billing.view'] },
  { key: 'payments', title: 'Payments received', perms: ['billing.view'] },
  { key: 'stock', title: 'Stock valuation', perms: ['inventory.view'] },
  { key: 'purchases', title: 'Purchase register', perms: ['purchases.view'] },
  { key: 'gst_purchases', title: 'GST summary (purchases · input credit)', perms: ['purchases.view'] },
  { key: 'expenses', title: 'Expenses by category', perms: ['expenses.view'] },
  { key: 'pnl', title: 'Profit & loss', perms: ['purchases.view', 'expenses.view'] },
];

export const allowedReports = (ctx) => REPORTS.filter((r) => r.perms.every((p) => can(ctx, p))).map(({ key, title }) => ({ key, title }));

// Sales follow the branch picked in the topbar switcher (purchases, expenses and stock have no branch).
const SALES = (ctx, b) => ({ tenantId: ctx.tenantId, deletedAt: null, ...branchMatch(), type: { $in: ['invoice', 'credit_note'] }, status: { $nin: ['Cancelled', 'Draft'] }, date: { $gte: b.from, $lt: b.to } });
const SIGN = { $cond: [{ $eq: ['$type', 'credit_note'] }, -1, 1] };
const sum = (rows, k) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);

/** Other charges (delivery, packing…) by GST rate and document type: taxable value and tax, like lines. */
const chargesByRate = (ctx, b) => BillingDoc.aggregate([
  { $match: { ...SALES(ctx, b), 'otherCharges.amount': { $gt: 0 } } },
  {
    $group: {
      _id: { r: { $ifNull: ['$otherCharges.gstRate', 0] }, t: '$type' },
      taxable: { $sum: '$otherCharges.amount' }, cgst: { $sum: '$otherCharges.cgst' }, sgst: { $sum: '$otherCharges.sgst' }, igst: { $sum: '$otherCharges.igst' },
    },
  },
]);
const totalsOf = (rows, keys) => Object.fromEntries(keys.map((k) => [k, sum(rows, k)]));
const M = (key, label) => ({ key, label, type: 'money' });
const T = (key, label) => ({ key, label, type: 'text' });
const N = (key, label) => ({ key, label, type: 'num' });

/** Line-level cost of goods (qty × captured cost; falls back to the product's current purchase price). */
async function lineCosts(ctx, b) {
  const rows = await BillingDoc.aggregate([
    { $match: SALES(ctx, b) },
    { $unwind: '$items' },
    {
      $group: {
        _id: { $ifNull: ['$items.productId', '$items.name'] },
        productId: { $first: '$items.productId' }, name: { $first: '$items.name' }, unit: { $first: '$items.unit' },
        qty: { $sum: { $multiply: ['$items.qty', SIGN] } },
        sales: { $sum: { $multiply: ['$items.taxable', SIGN] } },
        cost: { $sum: { $multiply: ['$items.qty', { $ifNull: ['$items.costPrice', 0] }, SIGN] } },
        qtyNoCost: { $sum: { $cond: [{ $and: [{ $ne: ['$items.productId', null] }, { $not: [{ $gt: ['$items.costPrice', 0] }] }] }, { $multiply: ['$items.qty', SIGN] }, 0] } },
      },
    },
  ]);
  const ids = rows.filter((r) => r.productId && r.qtyNoCost).map((r) => r.productId);
  const prices = new Map((ids.length ? await Product.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).setOptions({ withDeleted: true }).select('purchasePrice') : []).map((p) => [String(p._id), p.purchasePrice || 0]));
  for (const r of rows) if (r.qtyNoCost) r.cost += Math.round(r.qtyNoCost * (prices.get(String(r.productId)) || 0));
  return rows;
}

const builders = {
  async sales(ctx, b) {
    const docs = await BillingDoc.find({ tenantId: ctx.tenantId, type: 'invoice', status: { $nin: ['Cancelled', 'Draft'] }, date: { $gte: b.from, $lt: b.to } }).sort({ date: 1, seq: 1 }).select('-items');
    const rows = docs.map((d) => ({
      id: String(d._id), link: `/billing/${d._id}`, date: ymdOf(d.date), number: d.number, customer: d.customerSnapshot?.name, gstin: d.customerSnapshot?.gstin || '',
      taxable: d.totals.taxable, cgst: d.totals.cgst, sgst: d.totals.sgst, igst: d.totals.igst, total: d.totals.grandTotal, paid: d.amountPaid, balance: d.balance, status: d.status,
    }));
    return {
      columns: [{ key: 'date', label: 'Date', type: 'date' }, T('number', 'Invoice'), T('customer', 'Customer'), T('gstin', 'GSTIN'), M('taxable', 'Taxable'), M('cgst', 'CGST'), M('sgst', 'SGST'), M('igst', 'IGST'), M('total', 'Total'), M('paid', 'Paid'), M('balance', 'Balance'), T('status', 'Status')],
      rows, totals: totalsOf(rows, ['taxable', 'cgst', 'sgst', 'igst', 'total', 'paid', 'balance']),
    };
  },

  async gst_sales(ctx, b) {
    const [g, charges] = await Promise.all([
      BillingDoc.aggregate([
        { $match: SALES(ctx, b) }, { $unwind: '$items' },
        { $group: { _id: { r: '$items.gstRate', t: '$type' }, taxable: { $sum: '$items.taxable' }, cgst: { $sum: '$items.cgst' }, sgst: { $sum: '$items.sgst' }, igst: { $sum: '$items.igst' } } },
      ]),
      chargesByRate(ctx, b),
    ]);
    // Other charges are taxed at the principal supply's rate, so they add to that rate's row.
    for (const c of charges) {
      const hit = g.find((x) => x._id.r === c._id.r && x._id.t === c._id.t);
      if (hit) for (const k of ['taxable', 'cgst', 'sgst', 'igst']) hit[k] += c[k] || 0;
      else g.push(c);
    }
    const rates = [...new Set(g.map((x) => x._id.r))].sort((x, y) => x - y);
    const pick = (r, t) => g.find((x) => x._id.r === r && x._id.t === t) || { taxable: 0, cgst: 0, sgst: 0, igst: 0 };
    const rows = rates.map((r) => {
      const inv = pick(r, 'invoice'), cn = pick(r, 'credit_note');
      const row = { rate: `${r}%`, invoiced: inv.taxable, returned: cn.taxable, taxable: inv.taxable - cn.taxable, cgst: inv.cgst - cn.cgst, sgst: inv.sgst - cn.sgst, igst: inv.igst - cn.igst };
      return { ...row, tax: row.cgst + row.sgst + row.igst };
    });
    return {
      columns: [T('rate', 'GST rate'), M('invoiced', 'Invoiced (taxable)'), M('returned', 'Credit notes (taxable)'), M('taxable', 'Net taxable'), M('cgst', 'CGST'), M('sgst', 'SGST'), M('igst', 'IGST'), M('tax', 'Total GST')],
      rows, totals: totalsOf(rows, ['invoiced', 'returned', 'taxable', 'cgst', 'sgst', 'igst', 'tax']),
    };
  },

  async hsn(ctx, b) {
    const g = await BillingDoc.aggregate([
      { $match: SALES(ctx, b) }, { $unwind: '$items' },
      {
        $group: {
          _id: { h: { $ifNull: ['$items.hsn', ''] }, r: '$items.gstRate' }, name: { $first: '$items.name' }, unit: { $first: '$items.unit' },
          qty: { $sum: { $multiply: ['$items.qty', SIGN] } }, taxable: { $sum: { $multiply: ['$items.taxable', SIGN] } },
          cgst: { $sum: { $multiply: ['$items.cgst', SIGN] } }, sgst: { $sum: { $multiply: ['$items.sgst', SIGN] } }, igst: { $sum: { $multiply: ['$items.igst', SIGN] } },
        },
      },
      { $sort: { '_id.h': 1, '_id.r': 1 } },
    ]);
    const rows = g.map((x) => ({ hsn: x._id.h || '(none)', description: x.name, unit: x.unit || 'Nos', rate: `${x._id.r}%`, qty: x.qty, taxable: x.taxable, cgst: x.cgst, sgst: x.sgst, igst: x.igst, total: x.taxable + x.cgst + x.sgst + x.igst }));
    const byRate = new Map();
    for (const c of await chargesByRate(ctx, b)) {
      const r = byRate.get(c._id.r) || { taxable: 0, cgst: 0, sgst: 0, igst: 0 };
      const sign = c._id.t === 'credit_note' ? -1 : 1;
      for (const k of ['taxable', 'cgst', 'sgst', 'igst']) r[k] += sign * (c[k] || 0);
      byRate.set(c._id.r, r);
    }
    for (const [rate, x] of [...byRate].sort((p, q) => p[0] - q[0])) {
      rows.push({ hsn: '(other charges)', description: 'Other charges (delivery, packing…)', unit: '', rate: `${rate}%`, qty: 0, ...x, total: x.taxable + x.cgst + x.sgst + x.igst });
    }
    return {
      columns: [T('hsn', 'HSN / SAC'), T('description', 'Description'), T('unit', 'UQC'), T('rate', 'Rate'), N('qty', 'Qty'), M('taxable', 'Taxable'), M('cgst', 'CGST'), M('sgst', 'SGST'), M('igst', 'IGST'), M('total', 'Total')],
      rows, totals: totalsOf(rows, ['qty', 'taxable', 'cgst', 'sgst', 'igst', 'total']),
    };
  },

  async items(ctx, b) {
    const g = await lineCosts(ctx, b);
    const rows = g.map((x) => ({ item: x.name, unit: x.unit || '', qty: x.qty, sales: x.sales, cost: x.cost, profit: x.sales - x.cost, margin: x.sales ? Math.round(((x.sales - x.cost) / x.sales) * 1000) / 10 : 0 }))
      .sort((p, q) => q.sales - p.sales);
    const t = totalsOf(rows, ['qty', 'sales', 'cost', 'profit']);
    t.margin = t.sales ? Math.round((t.profit / t.sales) * 1000) / 10 : 0;
    return { columns: [T('item', 'Item'), T('unit', 'Unit'), N('qty', 'Qty sold'), M('sales', 'Sales (excl. GST)'), M('cost', 'Cost'), M('profit', 'Profit'), { key: 'margin', label: 'Margin', type: 'pct' }], rows, totals: t, notes: 'Cost uses each product’s purchase price at the time it was billed. Services and items without a product have no cost.' };
  },

  async parties(ctx, b) {
    const [docs, pays] = await Promise.all([
      BillingDoc.aggregate([{ $match: SALES(ctx, b) }, { $group: { _id: { c: '$customerId', t: '$type' }, name: { $first: '$customerSnapshot.name' }, total: { $sum: '$totals.grandTotal' }, n: { $sum: 1 } } }]),
      paymentBranchFilter(ctx).then((pf) => Payment.aggregate([{ $match: { tenantId: ctx.tenantId, deletedAt: null, $and: [LEDGER_PAYMENT, pf], receivedAt: { $gte: b.from, $lt: b.to } } }, { $group: { _id: '$customerId', total: { $sum: '$amount' } } }])),
    ]);
    const map = new Map();
    const row = (id, name) => { const k = String(id); if (!map.has(k)) map.set(k, { id: k, customer: name || '', invoices: 0, billed: 0, credited: 0, received: 0 }); const r = map.get(k); if (name && !r.customer) r.customer = name; return r; };
    for (const d of docs) { const r = row(d._id.c, d.name); if (d._id.t === 'invoice') { r.billed += d.total; r.invoices += d.n; } else r.credited += d.total; }
    for (const p of pays) row(p._id).received += p.total;
    const bal = await customerBalances(ctx, [...map.keys()]);
    // A statement link only for a customer this login can read (an archived one too, not another branch's).
    for (const c of await Customer.find({ tenantId: ctx.tenantId, _id: { $in: [...map.keys()] } }).setOptions({ withDeleted: true }).select('name')) {
      const r = map.get(String(c._id));
      r.link = `/billing/ledger/customer/${r.id}`;
      if (!r.customer) r.customer = c.name;
    }
    const rows = [...map.values()].map((r) => ({ ...r, balance: bal.get(r.id)?.balance || 0 })).sort((p, q) => q.billed - p.billed);
    return { columns: [T('customer', 'Customer'), N('invoices', 'Invoices'), M('billed', 'Billed'), M('credited', 'Credit notes'), M('received', 'Received'), M('balance', 'Balance today')], rows, totals: totalsOf(rows, ['invoices', 'billed', 'credited', 'received', 'balance']) };
  },

  async payments(ctx, b) {
    const pays = await Payment.find({ tenantId: ctx.tenantId, ...(await paymentBranchFilter(ctx)), receivedAt: { $gte: b.from, $lt: b.to } }).sort({ receivedAt: 1 })
      .populate([{ path: 'customerId', select: 'name' }, { path: 'docId', select: 'number' }, { path: 'serviceId', select: 'ticketNo' }, { path: 'accountId', select: 'name' }]);
    const rows = pays.map((p) => ({
      id: p.docId ? String(p.docId._id) : null, link: p.docId ? `/billing/${p.docId._id}` : null, date: ymdOf(p.receivedAt), customer: p.customerId?.name || '',
      against: p.docId?.number || (p.serviceId ? `Ticket #${p.serviceId.ticketNo}` : 'On account'), mode: p.mode, account: p.accountId?.name || '—', reference: p.reference || '', amount: p.amount,
    }));
    return { columns: [{ key: 'date', label: 'Date', type: 'date' }, T('customer', 'Customer'), T('against', 'Against'), T('mode', 'Mode'), T('account', 'Account'), T('reference', 'Reference'), M('amount', 'Amount')], rows, totals: totalsOf(rows, ['amount']) };
  },

  async stock(ctx) {
    const ps = await Product.find({ tenantId: ctx.tenantId, trackStock: true }).sort({ name: 1 });
    const rows = ps.map((p) => ({
      id: String(p._id), item: p.name, sku: p.sku || '', category: p.category || '', unit: p.unit || '', stock: p.stock, cost: p.purchasePrice || 0,
      value: Math.max(0, p.stock) * (p.purchasePrice || 0), price: p.price, saleValue: Math.max(0, p.stock) * p.price,
      status: p.stock <= 0 ? 'Out of stock' : p.stock <= (p.lowStockAt || 0) ? 'Low' : 'In stock',
    }));
    return { columns: [T('item', 'Item'), T('sku', 'SKU'), T('category', 'Category'), N('stock', 'Stock'), T('unit', 'Unit'), M('cost', 'Purchase price'), M('value', 'Stock value'), M('price', 'Selling price'), M('saleValue', 'Sale value'), T('status', 'Status')], rows, totals: totalsOf(rows, ['stock', 'value', 'saleValue']), notes: 'Stock as of today, valued at purchase price (excl. GST).' };
  },

  async purchases(ctx, b) {
    const ps = await Purchase.find({ tenantId: ctx.tenantId, status: { $ne: 'Cancelled' }, date: { $gte: b.from, $lt: b.to } }).sort({ date: 1, seq: 1 }).select('-items');
    const rows = ps.map((p) => ({
      id: String(p._id), link: `/billing/purchases/${p._id}`, date: ymdOf(p.date), number: p.number, billNo: p.billNo || '', vendor: p.vendorSnapshot?.name, gstin: p.vendorSnapshot?.gstin || '',
      taxable: p.totals.taxable, cgst: p.totals.cgst, sgst: p.totals.sgst, igst: p.totals.igst, total: p.totals.grandTotal, paid: p.amountPaid, balance: p.balance, status: p.status,
    }));
    return {
      columns: [{ key: 'date', label: 'Date', type: 'date' }, T('number', 'Number'), T('billNo', 'Vendor bill'), T('vendor', 'Vendor'), T('gstin', 'GSTIN'), M('taxable', 'Taxable'), M('cgst', 'CGST'), M('sgst', 'SGST'), M('igst', 'IGST'), M('total', 'Total'), M('paid', 'Paid'), M('balance', 'Balance'), T('status', 'Status')],
      rows, totals: totalsOf(rows, ['taxable', 'cgst', 'sgst', 'igst', 'total', 'paid', 'balance']),
    };
  },

  async gst_purchases(ctx, b) {
    const [pg, eg] = await Promise.all([
      Purchase.aggregate([
        { $match: { tenantId: ctx.tenantId, deletedAt: null, ...branchMatch(), status: { $ne: 'Cancelled' }, date: { $gte: b.from, $lt: b.to } } }, { $unwind: '$items' },
        { $group: { _id: '$items.gstRate', taxable: { $sum: '$items.taxable' }, cgst: { $sum: '$items.cgst' }, sgst: { $sum: '$items.sgst' }, igst: { $sum: '$items.igst' } } }, { $sort: { _id: 1 } },
      ]),
      Expense.aggregate([
        { $match: { tenantId: ctx.tenantId, deletedAt: null, ...branchMatch(), gstRate: { $gt: 0 }, date: { $gte: b.from, $lt: b.to } } },
        { $group: { _id: '$gstRate', taxable: { $sum: '$amount' }, cgst: { $sum: '$cgst' }, sgst: { $sum: '$sgst' }, igst: { $sum: '$igst' } } }, { $sort: { _id: 1 } },
      ]),
    ]);
    const mk = (source) => (x) => ({ source, rate: `${x._id}%`, taxable: x.taxable, cgst: x.cgst, sgst: x.sgst, igst: x.igst, itc: x.cgst + x.sgst + x.igst });
    const rows = [...pg.map(mk('Purchases')), ...eg.map(mk('Expenses'))];
    return { columns: [T('source', 'Source'), T('rate', 'GST rate'), M('taxable', 'Taxable'), M('cgst', 'CGST'), M('sgst', 'SGST'), M('igst', 'IGST'), M('itc', 'Input credit')], rows, totals: totalsOf(rows, ['taxable', 'cgst', 'sgst', 'igst', 'itc']) };
  },

  async expenses(ctx, b) {
    const g = await Expense.aggregate([
      { $match: { tenantId: ctx.tenantId, deletedAt: null, ...branchMatch(), date: { $gte: b.from, $lt: b.to } } },
      { $group: { _id: '$category', n: { $sum: 1 }, amount: { $sum: '$amount' }, gst: { $sum: { $add: ['$cgst', '$sgst', '$igst'] } }, total: { $sum: '$total' } } },
      { $sort: { total: -1 } },
    ]);
    const all = g.reduce((a, x) => a + x.total, 0);
    const rows = g.map((x) => ({ category: x._id, n: x.n, amount: x.amount, gst: x.gst, total: x.total, share: all ? Math.round((x.total / all) * 1000) / 10 : 0 }));
    return { columns: [T('category', 'Category'), N('n', 'Entries'), M('amount', 'Amount (excl. GST)'), M('gst', 'GST'), M('total', 'Total paid'), { key: 'share', label: 'Share', type: 'pct' }], rows, totals: { ...totalsOf(rows, ['n', 'amount', 'gst', 'total']), share: rows.length ? 100 : 0 } };
  },

  async pnl(ctx, b) {
    const [docs, costs, purch, exps] = await Promise.all([
      BillingDoc.aggregate([{ $match: SALES(ctx, b) }, { $group: { _id: '$type', taxable: { $sum: '$totals.taxable' }, extra: { $sum: { $ifNull: ['$extraDiscount', 0] } }, tax: { $sum: { $add: ['$totals.cgst', '$totals.sgst', '$totals.igst'] } } } }]),
      lineCosts(ctx, b),
      Purchase.aggregate([{ $match: { tenantId: ctx.tenantId, deletedAt: null, ...branchMatch(), status: { $ne: 'Cancelled' }, date: { $gte: b.from, $lt: b.to } } }, { $group: { _id: null, taxable: { $sum: '$totals.taxable' }, tax: { $sum: { $add: ['$totals.cgst', '$totals.sgst', '$totals.igst'] } } } }]),
      Expense.aggregate([{ $match: { tenantId: ctx.tenantId, deletedAt: null, ...branchMatch(), date: { $gte: b.from, $lt: b.to } } }, { $group: { _id: '$category', amount: { $sum: '$amount' }, tax: { $sum: { $add: ['$cgst', '$sgst', '$igst'] } } } }, { $sort: { amount: -1 } }]),
    ]);
    const inv = docs.find((d) => d._id === 'invoice') || { taxable: 0, extra: 0, tax: 0 };
    const cn = docs.find((d) => d._id === 'credit_note') || { taxable: 0, extra: 0, tax: 0 };
    const sales = inv.taxable - inv.extra;
    const returns = cn.taxable - cn.extra;
    const netSales = sales - returns;
    const cogs = costs.reduce((a, r) => a + r.cost, 0);
    const gross = netSales - cogs;
    const expTotal = exps.reduce((a, e) => a + e.amount, 0);
    const net = gross - expTotal;
    const outputGst = inv.tax - cn.tax;
    const inputGst = (purch[0]?.tax || 0) + exps.reduce((a, e) => a + e.tax, 0);
    const L = (label, amount, extra = {}) => ({ label, amount, ...extra });
    const rows = [
      L('Sales (excl. GST, after discounts)', sales), L('Less: credit notes', -returns), L('Net sales', netSales, { bold: true }),
      L('Cost of goods sold (purchase price of items sold)', -cogs), L('Gross profit', gross, { bold: true }),
      ...exps.map((e) => L(`Expense · ${e._id}`, -e.amount, { indent: true })), L('Total expenses (excl. GST)', -expTotal),
      L(net >= 0 ? 'Net profit' : 'Net loss', net, { bold: true }),
      L('For reference: purchases in the period (excl. GST)', purch[0]?.taxable || 0, { muted: true }),
      L('GST collected on sales', outputGst, { muted: true }), L('GST paid on purchases & expenses (input credit)', inputGst, { muted: true }),
      L('Net GST payable', outputGst - inputGst, { muted: true, bold: true }),
    ];
    return { columns: [T('label', 'Particulars'), M('amount', 'Amount')], rows, totals: null, summary: { netSales, cogs, gross, expenses: expTotal, net, margin: netSales ? Math.round((net / netSales) * 1000) / 10 : 0 } };
  },
};

const COMPANY_WIDE = {
  stock: 'Stock is held for the whole company, not per branch.',
  purchases: 'Purchases are for the whole company: they have no branch.',
  gst_purchases: 'Purchases and expenses are for the whole company: they have no branch.',
  expenses: 'Expenses are for the whole company: they have no branch.',
  pnl: 'Sales and cost of goods are this branch’s; purchases and expenses are for the whole company, as they have no branch.',
};

export async function runReport(ctx, key, q) {
  const def = REPORTS.find((r) => r.key === key);
  if (!def) throw ApiError.notFound('Report not found');
  const missing = def.perms.filter((p) => !can(ctx, p));
  if (missing.length) throw ApiError.forbidden(`Missing permission: ${missing.join(', ')}`);
  const b = ymdBounds(q, { defaultFrom: 'month' });
  const out = await builders[key](ctx, b);
  // Purchases, expenses and stock belong to the whole company: say so while one branch is viewed.
  if (currentBranchId() && COMPANY_WIDE[key]) out.notes = [out.notes, COMPANY_WIDE[key]].filter(Boolean).join(' ');
  return { key, title: def.title, from: b.fromYmd, to: b.toYmd, ...out };
}

export function reportCsv(report) {
  const cols = report.columns.map((c) => ({ label: c.label, get: (r) => (c.type === 'money' ? rupeesStr(r[c.key]) : r[c.key] ?? '') }));
  const rows = [...report.rows];
  if (report.totals) rows.push({ ...Object.fromEntries(report.columns.map((c) => [c.key, ''])), ...report.totals, [report.columns[0].key]: 'Total' });
  return toCsv(rows, cols);
}
