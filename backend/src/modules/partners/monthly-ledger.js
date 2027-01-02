import { Customer } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { can } from '../../middleware/auth.js';
import { escapeRegex } from '../../utils/query.js';
import { localDate } from '../../services/helpers.js';
import { asCompany } from '../../utils/tenantContext.js';
import { once } from '../../jobs/lease.js';
import { customerLedger, vendorLedger } from '../billing-plus/parties.js';
import { Vendor } from '../billing-plus/model.js';
import { monthOf, monthBounds } from '../billing-plus/monthly-credit.js';
import { TradePartner } from './model.js';
import { me, idOf, tellSuperAdmins } from './common.js';
import { tellPartner, rs } from './notices.js';

/**
 * The ledger of every distributor, every dealer and every vendor, month by month, worked out by itself from their statements (nothing to
 * type in): for each calendar month (the Indian one) what was owed at the start, what was billed, what was paid, what was
 * credited (credit notes, returns, shortages), and what is owed at the end. It is never a copy: a bill or payment
 * corrected in an old month changes that month and every one after it, so the months always add up to the statement.
 *
 * Two people see it: the company's staff, for every distributor, dealer and vendor (billing.view, vendors.view), and a distributor,
 * a dealer or a vendor, for its own account only. Each is told once when a month closes (tellMonthEnd, on the 1st).
 *
 * The sign of the balance follows the statement it comes from: a distributor's or a dealer's is what it OWES the company, a vendor's is
 * what the company owes the VENDOR.
 */

const IST = 'Asia/Kolkata';
const NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const monthLabel = (ym) => `${NAMES[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const BILLED = new Set(['invoice', 'purchase']);
const nextMonth = (ym) => { const [y, m] = ym.split('-').map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`; };
const prevMonth = (ym) => { const [y, m] = ym.split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`; };

/**
 * The months of one statement (`{ opening, rows }` of customerLedger / vendorLedger, oldest first): every month from the
 * first entry to the current one, with no gap, newest first, at most `months` of them.
 */
export function byMonth(ledger, { now = new Date(), months = 12 } = {}) {
  const rows = ledger.rows || [];
  const current = monthOf(now);
  const inMonth = new Map();
  for (const r of rows) {
    const m = monthOf(r.date);
    if (!inMonth.has(m)) inMonth.set(m, []);
    inMonth.get(m).push(r);
  }
  const first = rows.length ? monthOf(rows[0].date) : current;
  const out = [];
  let carried = ledger.opening || 0;
  for (let m = first > current ? current : first, guard = 0; m <= current && guard < 1200; m = nextMonth(m), guard++) {
    const list = inMonth.get(m) || [];
    let billed = 0, received = 0, credited = 0;
    for (const r of list) {
      if (BILLED.has(r.kind)) billed += r.debit - r.credit;
      else if (r.kind === 'payment') received += r.credit - r.debit;
      else credited += r.credit - r.debit;
    }
    const closing = carried + billed - received - credited;
    out.push({ month: m, label: monthLabel(m), opening: carried, billed, received, credited, closing, entries: list.length, current: m === current });
    carried = closing;
  }
  return out.slice(-Math.max(1, months)).reverse();
}

/** A month 'YYYY-MM' that has begun (a month ahead has nothing to show). */
function assertMonth(ym, now = new Date()) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ym || '')) throw ApiError.badRequest('Pick a month');
  if (ym > monthOf(now)) throw ApiError.badRequest('That month has not started yet');
}

/** The statement of one month: the whole ledger but for the days of that month. */
const monthRange = (ym) => ({ from: `${ym}-01`, to: localDate(IST, new Date(monthBounds(ym).to.getTime() - 1)) });

async function ledgerOf(ctx, kind, id, q) {
  if (kind === 'vendor') return vendorLedger(ctx, id, q);
  return customerLedger(ctx, id, q);
}

/** The statement of one month of one account, with the month's figures on top. */
async function statementOf(ctx, kind, id, ym, sender) {
  assertMonth(ym);
  const [whole, stmt] = await Promise.all([ledgerOf(ctx, kind, id, {}), ledgerOf(ctx, kind, id, monthRange(ym))]);
  const month = byMonth(whole, { months: 1200 }).find((m) => m.month === ym) || { month: ym, label: monthLabel(ym), opening: stmt.opening, billed: 0, received: 0, credited: 0, closing: stmt.closing, entries: 0, current: ym === monthOf() };
  return { kind, month, party: stmt.party, opening: stmt.opening, rows: stmt.rows, closing: stmt.closing, totals: stmt.totals, company: { name: sender || null } };
}

// ------------------------------------------------------------------ the company's staff

async function partyOf(ctx, kind, id) {
  if (kind === 'vendor') {
    if (!can(ctx, 'vendors.view')) throw ApiError.forbidden('You cannot see vendors');
    const v = await Vendor.findOne({ tenantId: ctx.tenantId, _id: id }).select('name').lean();
    if (!v) throw ApiError.notFound('Vendor not found');
    return { kind, id: String(v._id), ledgerId: String(v._id), name: v.name, code: '' };
  }
  const tp = await TradePartner.findOne({ tenantId: ctx.tenantId, _id: id, kind: kind === 'dealer' ? 'dealer' : 'distributor' }).select('name code customerId').lean();
  if (!tp) throw ApiError.notFound(kind === 'dealer' ? 'Dealer not found' : 'Distributor not found');
  if (!tp.customerId) throw ApiError.conflict(`${tp.name} has no billing account yet`);
  return { kind, id: String(tp._id), ledgerId: String(tp.customerId), name: tp.name, code: tp.code || '' };
}

/** Every month of one distributor or vendor. */
export async function partyMonths(ctx, kind, id, { months = 12 } = {}) {
  const who = await partyOf(ctx, kind, id);
  const whole = await ledgerOf(ctx, kind, who.ledgerId, {});
  return { kind, id: who.id, name: who.name, code: who.code, opening: whole.opening, closing: whole.closing, months: byMonth(whole, { months }) };
}

/** One month of one distributor or vendor, entry by entry. */
export async function partyMonth(ctx, kind, id, ym) {
  const who = await partyOf(ctx, kind, id);
  return { ...(await statementOf(ctx, kind, who.ledgerId, ym, ctx.tenantName)), party: { ...who } };
}

/**
 * One month for every distributor and vendor: who was billed what, who paid, and what is owed at the month's end. Newest
 * month by default (the current one); a page of `limit` accounts.
 */
export async function listMonthly(ctx, q = {}) {
  const ym = q.month || monthOf();
  assertMonth(ym);
  const wantV = (!q.kind || q.kind === 'vendor') && can(ctx, 'vendors.view');
  const wantD = !q.kind || q.kind === 'distributor';
  const wantDealers = !q.kind || q.kind === 'dealer';
  const rx = q.q ? new RegExp(escapeRegex(q.q), 'i') : null;
  const partners = (kind) => TradePartner.find({ tenantId: ctx.tenantId, kind, customerId: { $ne: null }, ...(rx ? { name: rx } : {}) }).select('name code customerId status').lean();
  const [dists, dealers, vendors] = await Promise.all([
    wantD ? partners('distributor') : [],
    wantDealers ? partners('dealer') : [],
    wantV ? Vendor.find({ tenantId: ctx.tenantId, ...(rx ? { name: rx } : {}) }).select('name').lean() : [],
  ]);
  // Only accounts this login can read: someone held to a branch does not read another branch's customer (one such row
  // used to fail the whole list).
  const readable = new Set((await Customer.find({ tenantId: ctx.tenantId, _id: { $in: [...dists, ...dealers].map((p) => p.customerId) } }).select('_id').lean()).map((c) => String(c._id)));
  const theirs = (rows) => rows.filter((p) => readable.has(idOf(p.customerId)));
  const all = [
    ...theirs(dists).map((d) => ({ kind: 'distributor', id: String(d._id), ledgerId: idOf(d.customerId), name: d.name, code: d.code || '', status: d.status })),
    ...theirs(dealers).map((d) => ({ kind: 'dealer', id: String(d._id), ledgerId: idOf(d.customerId), name: d.name, code: d.code || '', status: d.status })),
    ...vendors.map((v) => ({ kind: 'vendor', id: String(v._id), ledgerId: String(v._id), name: v.name, code: '', status: 'active' })),
  ].sort((a, b) => a.name.localeCompare(b.name));
  const limit = Math.min(100, q.limit || 25);
  const at = ((q.page || 1) - 1) * limit;
  const items = await Promise.all(all.slice(at, at + limit).map(async (w) => {
    const whole = await ledgerOf(ctx, w.kind, w.ledgerId, {});
    const m = byMonth(whole, { months: 1200 }).find((x) => x.month === ym)
      || { month: ym, label: monthLabel(ym), opening: whole.opening, billed: 0, received: 0, credited: 0, closing: whole.opening, entries: 0, current: ym === monthOf() };
    const { ledgerId: _ledgerId, ...rest } = w;
    return { ...rest, ...m };
  }));
  return { month: ym, label: monthLabel(ym), kinds: can(ctx, 'vendors.view') ? ['distributor', 'dealer', 'vendor'] : ['distributor', 'dealer'], items, total: all.length, page: q.page || 1, limit };
}

// ------------------------------------------------------------------ a distributor or a vendor, its own account

/** A distributor's or dealer's own months with the company (its customer account, read as the company for it only). */
export async function portalTradeMonths(ctx, { months = 12 } = {}) {
  const p = me(ctx, 'distributor', 'dealer');
  if (!p.customerId) throw ApiError.notFound('No account with the company');
  const whole = await asCompany(() => customerLedger(ctx, String(p.customerId), {}));
  return { kind: 'company', with: { id: 'company', name: ctx.tenantName }, opening: whole.opening, closing: whole.closing, months: byMonth(whole, { months }) };
}

export async function portalTradeMonth(ctx, ym) {
  const p = me(ctx, 'distributor', 'dealer');
  if (!p.customerId) throw ApiError.notFound('No account with the company');
  const s = await asCompany(() => statementOf(ctx, 'customer', String(p.customerId), ym, ctx.tenantName));
  return { ...s, party: undefined, with: { id: 'company', name: ctx.tenantName } };
}

/** A vendor's own months: what the company owes it. */
export async function portalVendorMonths(ctx, { months = 12 } = {}) {
  const p = me(ctx, 'vendor');
  const whole = await vendorLedger(ctx, p.vendorId, {});
  return { kind: 'vendor', with: { id: 'company', name: ctx.tenantName }, opening: whole.opening, closing: whole.closing, months: byMonth(whole, { months }) };
}

export async function portalVendorMonth(ctx, ym) {
  const p = me(ctx, 'vendor');
  const s = await statementOf(ctx, 'vendor', p.vendorId, ym, ctx.tenantName);
  return { ...s, party: undefined, with: { id: 'company', name: ctx.tenantName } };
}

// ------------------------------------------------------------------ month end

const owes = (kind, closing) => (kind === 'vendor'
  ? (closing > 0 ? `The company owes you ${rs(closing)}.` : closing < 0 ? `You are ${rs(-closing)} ahead of the company.` : 'Nothing is owed.')
  : (closing > 0 ? `You owe ${rs(closing)}.` : closing < 0 ? `You are ${rs(-closing)} ahead.` : 'Nothing is owed.'));

/**
 * On and after the 1st, the month that has just closed: each distributor, dealer and vendor with a portal login is told once how
 * the month ended (opening, billed, paid, closing), and the Super Admins once how many ledgers are ready. Once per account
 * per month, whichever server runs it first and however often it runs (jobs/lease.js).
 */
export async function tellMonthEnd({ tenantId, now = new Date() }) {
  const ym = prevMonth(monthOf(now));
  const ctx = { tenantId, tenantName: '', userId: null };
  const label = monthLabel(ym);
  const told = { distributors: 0, dealers: 0, vendors: 0 };
  let owedByDistributors = 0;
  let owedByDealers = 0;
  let owedToVendors = 0;
  const [dists, dealers, vendors] = await Promise.all([
    asCompany(() => TradePartner.find({ tenantId, kind: 'distributor', status: 'active', customerId: { $ne: null } }).select('name customerId').lean()),
    asCompany(() => TradePartner.find({ tenantId, kind: 'dealer', status: 'active', customerId: { $ne: null } }).select('name customerId').lean()),
    asCompany(() => Vendor.find({ tenantId }).select('name').lean()),
  ]);
  const tellOne = async (kind, id, which, whole) => {
    const m = byMonth(whole, { now, months: 2 }).find((x) => x.month === ym);
    if (!m) return 0;
    if (kind === 'vendor') owedToVendors += Math.max(0, m.closing);
    else if (kind === 'dealer') owedByDealers += Math.max(0, m.closing);
    else owedByDistributors += Math.max(0, m.closing);
    if (!m.entries && !m.closing) return 0;
    if (!(await once(`ledger:${tenantId}:${kind}:${id}:${ym}`))) return 0;
    const n = await tellPartner(tenantId, which, {
      type: 'portal.ledger', title: `Your ledger for ${label} is ready`,
      body: `Owed at the start ${rs(m.opening)}, billed ${rs(m.billed)}, paid ${rs(m.received)}${m.credited ? `, credited ${rs(m.credited)}` : ''}. ${owes(kind, m.closing)}`,
      link: kind === 'vendor' ? '/portal/payments' : '/portal/money',
    });
    return n ? 1 : 0;
  };
  for (const d of dists) {
    const whole = await asCompany(() => customerLedger({ ...ctx, tenantId }, idOf(d.customerId), {})).catch(() => null);
    if (whole) told.distributors += await tellOne('distributor', String(d._id), { _id: d._id }, whole);
  }
  for (const d of dealers) {
    const whole = await asCompany(() => customerLedger({ ...ctx, tenantId }, idOf(d.customerId), {})).catch(() => null);
    if (whole) told.dealers += await tellOne('dealer', String(d._id), { _id: d._id }, whole);
  }
  for (const v of vendors) {
    const whole = await asCompany(() => vendorLedger({ ...ctx, tenantId }, String(v._id), {})).catch(() => null);
    if (whole) told.vendors += await tellOne('vendor', String(v._id), { vendorId: v._id }, whole);
  }
  if ((dists.length || dealers.length || vendors.length) && (await once(`ledger:${tenantId}:staff:${ym}`))) {
    await tellSuperAdmins(tenantId, {
      type: 'partner.ledger', title: `Monthly ledgers for ${label} are ready`,
      body: `${dists.length} distributor${dists.length === 1 ? '' : 's'}, ${dealers.length} dealer${dealers.length === 1 ? '' : 's'} and ${vendors.length} vendor${vendors.length === 1 ? '' : 's'}. Distributors owe ${rs(owedByDistributors)}; dealers owe ${rs(owedByDealers)}; you owe vendors ${rs(owedToVendors)}.`,
      link: '/partners',
    });
  }
  return told;
}
