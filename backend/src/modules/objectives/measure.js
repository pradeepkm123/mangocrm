import { BillingDoc, Payment, Lead, Customer, Service } from '../../models/index.js';
import { localDate } from '../../services/helpers.js';
import { MONEY } from './models.js';

/**
 * Live progress of an objective, from the records themselves (never a stored figure):
 *  - sales: invoices dated in the period, not draft or cancelled (the same as Mango's sales figures),
 *    made by the person for a personal objective;
 *  - collections: payments received in the period (received by the person);
 *  - won_leads: enquiries moved to Closed Won in the period (the person's own);
 *  - new_customers: customers added in the period (owned by the person);
 *  - custom: the figure a person typed.
 * A branch objective counts that branch's records; payments belong to the branch of their invoice,
 * ticket or customer, as everywhere else in MangoFlo. Company objectives count every branch.
 */
const DAY = 864e5;
const start = (ymd) => new Date(`${ymd}T00:00:00+05:30`);
const end = (ymd) => new Date(start(ymd).getTime() + DAY);

async function paymentBranch(tenantId, branchId) {
  const t = { tenantId, branchId };
  const [docs, tickets, customers] = await Promise.all([
    BillingDoc.distinct('_id', { ...t, type: 'invoice' }),
    Service.distinct('_id', t),
    Customer.distinct('_id', t),
  ]);
  return { $or: [{ docId: { $in: docs } }, { docId: null, serviceId: { $in: tickets } }, { docId: null, serviceId: null, customerId: { $in: customers } }] };
}

const sumOf = async (Model, match, field) => {
  const [r] = await Model.aggregate([{ $match: match }, { $group: { _id: null, v: { $sum: field ? `$${field}` : 1 }, n: { $sum: 1 } } }]);
  return { value: r?.v || 0, n: r?.n || 0 };
};

export async function actualOf(o) {
  const tenantId = o.tenantId;
  const from = start(o.from);
  const to = end(o.to);
  const branch = o.scope === 'branch' && o.branchId ? { branchId: o.branchId } : {};
  const person = o.scope === 'person' && o.userId ? o.userId : null;
  switch (o.measure) {
    case 'sales':
      return sumOf(BillingDoc, { tenantId, deletedAt: null, ...branch, type: 'invoice', status: { $nin: ['Cancelled', 'Draft'] }, date: { $gte: from, $lt: to }, ...(person ? { createdBy: person } : {}) }, 'totals.grandTotal');
    case 'collections': {
      const pf = o.scope === 'branch' && o.branchId ? await paymentBranch(tenantId, o.branchId) : {};
      return sumOf(Payment, { tenantId, deletedAt: null, ...pf, receivedAt: { $gte: from, $lt: to }, ...(person ? { receivedBy: person } : {}) }, 'amount');
    }
    case 'won_leads':
      return sumOf(Lead, { tenantId, deletedAt: null, ...branch, stage: 'Closed Won', stageChangedAt: { $gte: from, $lt: to }, ...(person ? { ownerId: person } : {}) });
    case 'new_customers':
      return sumOf(Customer, { tenantId, deletedAt: null, ...branch, createdAt: { $gte: from, $lt: to }, ...(person ? { ownerId: person } : {}) });
    default:
      return { value: o.manual || 0, n: null };
  }
}

/**
 * Where an objective stands today: done so far, the share of the period gone, the pace needed for
 * the rest, and whether it is at risk (behind the time gone by more than a fifth, once a quarter of
 * the period has passed, or the period ended short of the target).
 */
export function standing(o, actual, today = localDate()) {
  const days = Math.max(1, Math.round((start(o.to) - start(o.from)) / DAY) + 1);
  const gone = today < o.from ? 0 : today > o.to ? days : Math.round((start(today) - start(o.from)) / DAY) + 1;
  const left = Math.max(0, days - gone);
  const pct = Math.round((actual / o.target) * 1000) / 10;
  const timePct = Math.round((gone / days) * 1000) / 10;
  const remaining = Math.max(0, o.target - actual);
  const ended = today > o.to;
  const reached = actual >= o.target;
  const behind = !reached && (ended || (gone / days >= 0.25 && actual / o.target < 0.8 * (gone / days)));
  return {
    actual, target: o.target, pct, timePct, days, daysGone: gone, daysLeft: left, remaining,
    perDay: left > 0 && remaining > 0 ? Math.ceil(remaining / left) : 0,
    money: MONEY.has(o.measure),
    state: reached ? 'reached' : ended ? 'missed' : behind ? 'at_risk' : today < o.from ? 'not_started' : 'on_track',
  };
}

export async function progressOf(o, today) {
  const a = await actualOf(o);
  return { ...standing(o, a.value, today), count: a.n };
}
