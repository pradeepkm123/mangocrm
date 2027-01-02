import { BillingDoc, Customer, Payment, Service } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId, can } from '../../middleware/auth.js';
import { escapeRegex, pageMeta, parsePaging } from '../../utils/query.js';
import { findScoped, toCsv, paymentBranchFilter } from '../../services/helpers.js';
import { currentBranchId } from '../../utils/tenantContext.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { openableIds } from '../../services/openable.js';
import { AccountEntry, BillingAccount, Expense, Purchase, Vendor, VendorPayment } from './model.js';
import { ymdBounds, ymdOf } from './util.js';

/**
 * Money timeline: every rupee that came in or went out, across cash and bank accounts, in one list.
 *   in:       customer payments, manual "money in" entries
 *   out:      payments to vendors, expenses (incl. GST), manual "money out" entries
 *   transfer: moves between two of the business's own accounts. Listed, never counted as received or paid.
 * Each kind is shown only to people allowed to see it; accounts.view sees everything.
 */
const CAP = 5000; // rows per kind in one period; past this the answer says it was cut short

export function visibleKinds(ctx) {
  const acc = can(ctx, 'accounts.view');
  return { payment: acc || can(ctx, 'payments.view'), vendor_payment: acc || can(ctx, 'purchases.view'), expense: acc || can(ctx, 'expenses.view'), entry: acc };
}

/** Records that a search box text points at: names, numbers, tickets and an exact amount. */
async function searchTerms(ctx, text) {
  const t = { tenantId: ctx.tenantId };
  const rx = new RegExp(escapeRegex(text), 'i');
  const digits = text.replace(/^#\s*/, '');
  const ticketNo = /^\d{1,9}$/.test(digits) ? Number(digits) : null;
  const num = text.replace(/[₹,\s]/g, '').replace(/^rs\.?/i, '');
  const amount = /^\d{1,10}(\.\d{1,2})?$/.test(num) ? Math.round(Number(num) * 100) : null;
  const ids = (rows) => rows.map((r) => r._id);
  const [customers, docs, services, vendors, purchases] = await Promise.all([
    Customer.find({ ...t, $or: [{ name: rx }, { company: rx }, { phone: rx }] }).select('_id').limit(500).lean(),
    BillingDoc.find({ ...t, number: rx }).select('_id').limit(500).lean(),
    ticketNo != null ? Service.find({ ...t, ticketNo }).select('_id').lean() : [],
    Vendor.find({ ...t, $or: [{ name: rx }, { company: rx }] }).select('_id').limit(500).lean(),
    Purchase.find({ ...t, $or: [{ number: rx }, { billNo: rx }] }).select('_id').limit(500).lean(),
  ]);
  return { rx, amount, customers: ids(customers), docs: ids(docs), services: ids(services), vendors: ids(vendors), purchases: ids(purchases) };
}

const all = (...conds) => { const c = conds.filter(Boolean); return c.length > 1 ? { $and: c } : c[0] || {}; };

async function collect(ctx, q) {
  const see = visibleKinds(ctx);
  const { from, to, fromYmd, toYmd } = ymdBounds(q, { defaultFrom: 'month' });
  const t = { tenantId: ctx.tenantId };
  const range = { ...(from ? { $gte: from } : {}), $lt: to };
  const dir = q.dir || 'all';
  const none = q.accountId === 'none';
  const acc = none ? null : q.accountId ? assertId(q.accountId) : undefined;
  const onAcc = acc === undefined ? null : { accountId: acc };
  const s = q.q ? await searchTerms(ctx, q.q) : null;
  const or = (list) => ({ $or: list.filter(Boolean) });
  const amt = (f) => (s?.amount != null ? { [f]: s.amount } : null);

  // While one branch is viewed: that branch's money in (payments for its invoices, tickets and
  // customers). Payments to vendors, expenses and account entries have no branch: All branches only.
  const branchView = Boolean(currentBranchId());
  const pf = await paymentBranchFilter(ctx);
  const want = {
    payment: see.payment && dir !== 'out',
    vendor_payment: see.vendor_payment && dir !== 'in' && !branchView,
    expense: see.expense && dir !== 'in' && !branchView,
    entry: see.entry && !none && !branchView,
  };
  const entryKinds = dir === 'in' ? ['receipt'] : dir === 'out' ? ['payment'] : ['receipt', 'payment', 'contra'];
  const find = (on, Model, f, field) => (on ? Model.find(f).sort({ [field]: -1, _id: -1 }).limit(CAP + 1).lean() : Promise.resolve([]));

  const [pays, vpays, exps, ents] = await Promise.all([
    find(want.payment, Payment, { ...t, receivedAt: range, ...all(pf.$or ? pf : null, onAcc, s && or([{ reference: s.rx }, { note: s.rx }, { mode: s.rx }, { customerId: { $in: s.customers } }, { docId: { $in: s.docs } }, { serviceId: { $in: s.services } }, amt('amount')])) }, 'receivedAt'),
    find(want.vendor_payment, VendorPayment, { ...t, paidAt: range, kind: { $ne: 'note' }, ...all(onAcc, s && or([{ reference: s.rx }, { note: s.rx }, { mode: s.rx }, { vendorId: { $in: s.vendors } }, { purchaseId: { $in: s.purchases } }, amt('amount')])) }, 'paidAt'),
    find(want.expense, Expense, { ...t, date: range, ...all(onAcc, s && or([{ payee: s.rx }, { description: s.rx }, { category: s.rx }, { reference: s.rx }, { vendorId: { $in: s.vendors } }, amt('total')])) }, 'date'),
    find(want.entry, AccountEntry, { ...t, date: range, kind: { $in: entryKinds }, ...all(acc ? { $or: [{ accountId: acc }, { toAccountId: acc }] } : null, s && or([{ party: s.rx }, { note: s.rx }, amt('amount')])) }, 'date'),
  ]);
  const truncated = [pays, vpays, exps, ents].some((l) => l.length > CAP);
  const cut = (l) => l.slice(0, CAP);
  const rows = [
    ...cut(pays).map((x) => ({ source: 'payment', raw: x, date: x.receivedAt, dir: 'in', amount: x.amount })),
    ...cut(vpays).map((x) => ({ source: 'vendor_payment', raw: x, date: x.paidAt, dir: 'out', amount: x.amount })),
    ...cut(exps).map((x) => ({ source: 'expense', raw: x, date: x.date, dir: 'out', amount: x.total })),
    ...cut(ents).map((x) => ({ source: 'entry', raw: x, date: x.date, dir: x.kind === 'receipt' ? 'in' : x.kind === 'payment' ? 'out' : 'transfer', amount: x.amount })),
  ].sort((a, b) => new Date(b.date) - new Date(a.date) || String(b.raw._id).localeCompare(String(a.raw._id)));

  const sum = (l) => l.reduce((n, r) => n + r.amount, 0);
  const ins = rows.filter((r) => r.dir === 'in');
  const outs = rows.filter((r) => r.dir === 'out');
  const moves = rows.filter((r) => r.dir === 'transfer');
  const customer = rows.filter((r) => r.source === 'payment');
  const totals = {
    in: sum(ins), out: sum(outs), net: sum(ins) - sum(outs), n: ins.length + outs.length,
    transfers: { n: moves.length, amount: sum(moves) },
    customerPayments: { n: customer.length, amount: sum(customer) },
  };
  return { rows, totals, truncated, from: fromYmd, to: toYmd, kinds: Object.keys(see).filter((k) => see[k]), branchOnly: branchView ? Object.keys(see).filter((k) => see[k] && !want[k] && k !== 'payment') : [] };
}

/** Names for the rows about to be shown: parties, linked tickets/bills, accounts and who entered them. */
async function describe(ctx, rows) {
  const of = (src) => rows.filter((r) => r.source === src).map((r) => r.raw);
  const p = (path, select) => ({ path, select, options: { lean: true } });
  const [accounts] = await Promise.all([
    BillingAccount.find({ tenantId: ctx.tenantId }).select('name kind').lean(),
    Payment.populate(of('payment'), [p('customerId', 'name phone'), p('docId', 'number type'), p('serviceId', 'ticketNo'), p('receivedBy', 'name')]),
    VendorPayment.populate(of('vendor_payment'), [p('vendorId', 'name'), p('purchaseId', 'number'), p('paidBy', 'name')]),
    Expense.populate(of('expense'), [p('vendorId', 'name'), p('createdBy', 'name')]),
    AccountEntry.populate(of('entry'), [p('createdBy', 'name')]),
  ]);
  // A ticket a payment was for can be outside this login's own work: it is named, not linked.
  const tickets = await openableIds(ctx, 'service', of('payment').map((x) => x.serviceId?._id));
  const accs = new Map(accounts.map((a) => [String(a._id), { id: String(a._id), name: a.name, kind: a.kind }]));
  const account = (v) => (v ? accs.get(String(v._id || v)) || null : null);
  const ref = (v) => (v && typeof v === 'object' && v._id ? v : null);
  const user = (u) => (ref(u) ? { id: String(u._id), name: u.name } : null);
  return rows.map((r) => {
    const x = r.raw;
    const row = {
      id: String(x._id), source: r.source, date: r.date, dir: r.dir, amount: r.amount, mode: x.mode || null, reference: x.reference || '', note: x.note || '',
      account: account(x.accountId), toAccount: null, links: [], party: null, by: null,
    };
    if (r.source === 'payment') {
      const svc = ref(x.serviceId), doc = ref(x.docId), cust = ref(x.customerId);
      if (svc) row.links.push({ kind: 'ticket', id: String(svc._id), label: `Ticket #${svc.ticketNo}`, ...(tickets.has(String(svc._id)) ? {} : { open: false }) });
      if (doc) row.links.push({ kind: 'doc', id: String(doc._id), label: doc.number, docType: doc.type });
      if (cust) row.party = { kind: 'customer', id: String(cust._id), name: cust.name, phone: cust.phone || '' };
      row.by = user(x.receivedBy);
    } else if (r.source === 'vendor_payment') {
      const pur = ref(x.purchaseId), ven = ref(x.vendorId);
      if (pur) row.links.push({ kind: 'purchase', id: String(pur._id), label: pur.number });
      if (ven) row.party = { kind: 'vendor', id: String(ven._id), name: ven.name };
      row.by = user(x.paidBy);
    } else if (r.source === 'expense') {
      row.links.push({ kind: 'expense', id: String(x._id), label: x.category });
      const ven = ref(x.vendorId);
      row.party = ven ? { kind: 'vendor', id: String(ven._id), name: ven.name } : x.payee ? { kind: 'text', id: null, name: x.payee } : null;
      row.note = x.description || '';
      row.by = user(x.createdBy);
    } else {
      row.entryKind = x.kind;
      row.mode = null;
      row.toAccount = account(x.toAccountId);
      row.party = x.party ? { kind: 'text', id: null, name: x.party } : null;
      row.by = user(x.createdBy);
    }
    return row;
  });
}

export async function timeline(ctx, q) {
  const r = await collect(ctx, q);
  const paging = parsePaging(q, { maxLimit: 100, defaultLimit: 25 });
  const data = await describe(ctx, r.rows.slice(paging.skip, paging.skip + paging.limit));
  return { data, meta: { ...pageMeta(r.rows.length, paging), from: r.from, to: r.to, totals: r.totals, truncated: r.truncated, kinds: r.kinds, branchOnly: r.branchOnly } };
}

const DIR = { in: 'Received', out: 'Paid out', transfer: 'Transfer' };
const hhmm = (d) => new Date(new Date(d).getTime() + 330 * 6e4).toISOString().slice(11, 16);

export async function timelineCsv(ctx, q) {
  const r = await collect(ctx, q);
  const rows = await describe(ctx, r.rows);
  await audit(ctx, 'payments.export', { entity: 'Payment', summary: `Exported ${rows.length} money movements (${r.from || 'start'} to ${r.to})` });
  return {
    name: `money-${r.from || 'start'}-to-${r.to}`,
    csv: toCsv(rows, [
      { label: 'Date', get: (x) => ymdOf(x.date) }, { label: 'Time', get: (x) => hhmm(x.date) }, { label: 'Direction', get: (x) => DIR[x.dir] },
      { label: 'Amount', get: (x) => (x.amount / 100).toFixed(2) }, { label: 'Mode', get: (x) => x.mode || '' },
      { label: 'Linked', get: (x) => x.links.map((l) => l.label).join(' · ') }, { label: 'Party', get: (x) => x.party?.name || '' },
      { label: 'Reference', get: (x) => x.reference }, { label: 'Note', get: (x) => x.note },
      { label: 'Account', get: (x) => x.account?.name || 'No account chosen' }, { label: 'To account', get: (x) => x.toAccount?.name || '' },
      { label: 'By', get: (x) => x.by?.name || '' },
    ]),
  };
}

/** File a payment, vendor payment or expense that was saved without an account. Never moves one that is already filed. */
const FILEABLE = {
  payment: { Model: Payment, perms: ['payments.create', 'accounts.manage'], what: 'payment received' },
  vendor_payment: { Model: VendorPayment, perms: ['purchases.edit', 'accounts.manage'], what: 'vendor payment' },
  expense: { Model: Expense, perms: ['expenses.edit', 'accounts.manage'], what: 'expense' },
};

export async function setAccount(ctx, source, id, accountId) {
  const k = FILEABLE[source];
  if (!k) throw ApiError.notFound();
  if (!k.perms.some((perm) => can(ctx, perm))) throw ApiError.forbidden(`Missing permission: one of ${k.perms.join(', ')}`);
  const doc = await findScoped(k.Model, ctx, id);
  if (doc.accountId) throw ApiError.conflict('This is already filed under an account.');
  const acc = await BillingAccount.findOne({ tenantId: ctx.tenantId, _id: assertId(accountId), active: true });
  if (!acc) throw ApiError.badRequest('Account not found');
  doc.accountId = acc._id;
  await doc.save();
  const amount = source === 'expense' ? doc.total : doc.amount;
  await audit(ctx, 'account.file', { entity: k.Model.modelName, entityId: doc._id, summary: `Filed a ${k.what} of ₹${(amount / 100).toLocaleString('en-IN')} under ${acc.name}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  return { id: String(doc._id), source, account: { id: String(acc._id), name: acc.name, kind: acc.kind } };
}
