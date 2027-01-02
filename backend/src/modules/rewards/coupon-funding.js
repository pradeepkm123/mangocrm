import { assertId } from '../../middleware/auth.js';
import { audit } from '../../services/audit.service.js';
import { ApiError } from '../../utils/errors.js';
import { asCompany } from '../../utils/tenantContext.js';
import { TradePartner, TradeTransfer, ReturnNote } from '../partners/model.js';
import { CREDITED } from '../partners/downstream.js';
import { me, partnerNames } from '../partners/common.js';
import { rs, tellPartner } from '../partners/notices.js';
import { D, M, N, T, filterLine, totalsOf, ymd } from '../netreports/kit.js';
import { RewardCouponUse } from './model.js';

/**
 * Who pays a coupon's discount (spec section 4): the seller (default), the company, or shared (the company pays a percentage).
 * On the company's own sales it is the company's discount either way. On a distributor's bill the company's part is recorded with
 * the coupon's use (`owed`, paise) and is a reimbursement until staff mark it settled, saying how (a credit note or a payment
 * reference): nothing is posted to the books or to GST. Goods that come back (returns accepted, shortages credited) take their
 * part off it; a cancelled sale cancels it.
 */

export const STATE_WORDS = { due: 'To reimburse', waiting: 'Waiting for dispatch', settled: 'Settled', cancelled: 'Cancelled' };
export const METHOD_WORDS = { credit_note: 'Credit note', payment: 'Payment' };
const CAP = 5000;

/** The company's share (percent) of a coupon's discount on a distributor's bill. */
export const shareOf = (c) => (c.fundedBy === 'company' ? 100 : c.fundedBy === 'shared' ? c.companyShare || 0 : 0);
export const owedOf = (discount, share) => Math.round((discount * share) / 100);

/** What came back on each sale (paise of the coupon's discount before GST, and units): returns accepted and shortages credited. */
async function returnedBySale(tenantId, transferIds) {
  const notes = transferIds.length ? await ReturnNote.find({ tenantId, transferId: { $in: transferIds }, ...CREDITED }).select('transferId state lines foundSerials').lean() : [];
  const out = new Map();
  for (const n of notes) {
    // A shortage said delivered was credited only for its units found in the company's stock.
    const found = n.state === 'declined' ? new Set(n.foundSerials || []) : null;
    const x = out.get(String(n.transferId)) || { discount: 0, qty: 0 };
    for (const l of n.lines) {
      const qty = found ? (l.serials || []).filter((s) => found.has(s)).length : l.qty;
      x.qty += qty;
      x.discount += Math.round((Math.round(qty * (l.rate || 0)) * (l.discountPct || 0)) / 100);
    }
    out.set(String(n.transferId), x);
  }
  return out;
}

/** Each use the company owes something on, with what came back taken off and where it stands. */
async function viewsOf(ctx, uses) {
  const ids = uses.map((u) => u.transferId);
  const [sales, back] = await Promise.all([
    TradeTransfer.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('state lines.qty').lean(),
    returnedBySale(ctx.tenantId, ids),
  ]);
  const saleBy = new Map(sales.map((t) => [String(t._id), t]));
  return uses.map((u) => {
    const t = saleBy.get(String(u.transferId));
    const r = back.get(String(u.transferId));
    const all = r && t && r.qty >= t.lines.reduce((a, l) => a + l.qty, 0);
    const returned = r ? Math.min(u.owed, all ? u.owed : owedOf(r.discount, u.companyShare || 0)) : 0;
    const gone = u.state === 'given_back' || t?.state === 'cancelled';
    const amount = gone ? 0 : u.owed - returned;
    // A packed sale can still be cancelled, so it is settled only once it is dispatched.
    const state = u.settled ? 'settled' : gone || amount <= 0 ? 'cancelled' : t?.state === 'packed' ? 'waiting' : 'due';
    return { u, returned, amount, state, over: u.settled ? Math.max(0, u.settled.amount - amount) : 0 };
  });
}

function totalsFor(views) {
  const t = { toPay: 0, waiting: 0, settled: 0, recover: 0 };
  for (const v of views) {
    if (v.state === 'due') t.toPay += v.amount;
    else if (v.state === 'waiting') t.waiting += v.amount;
    else if (v.state === 'settled') { t.settled += v.u.settled.amount; t.recover += v.over; }
  }
  return t;
}

async function itemsOf(ctx, views, { staff = true } = {}) {
  const names = await partnerNames(ctx.tenantId, views.flatMap(({ u }) => [u.sellerId, u.partnerId]));
  const pn = (x) => ({ id: String(x), name: names.get(String(x))?.name || '—' });
  return views.map(({ u, returned, amount, state, over }) => ({
    id: String(u._id), at: u.at, number: u.number || '', transferId: String(u.transferId), code: u.code || '',
    distributor: pn(u.sellerId), dealer: pn(u.partnerId), discount: u.discount, share: u.companyShare, owed: u.owed, returned, amount, state,
    settled: u.settled ? { at: u.settled.at, method: u.settled.method, reference: u.settled.reference, note: u.settled.note || '', amount: u.settled.amount, ...(staff ? { byName: u.settled.byName || '' } : {}) } : null,
    over,
  }));
}

// ------------------------------------------------------------------ staff

export async function listReimbursements(ctx, q) {
  const f = { tenantId: ctx.tenantId, owed: { $gt: 0 }, ...(q.partnerId ? { sellerId: assertId(q.partnerId) } : {}) };
  const uses = await RewardCouponUse.find(f).sort({ at: -1, _id: -1 }).limit(CAP).lean();
  const all = await viewsOf(ctx, uses);
  const rows = q.state && q.state !== 'all' ? all.filter((v) => v.state === q.state) : all;
  const page = q.page || 1;
  const limit = q.limit || 25;
  return { items: await itemsOf(ctx, rows.slice((page - 1) * limit, page * limit)), total: rows.length, page, limit, totals: totalsFor(all) };
}

export async function settleReimbursement(ctx, id, { method, reference, note }) {
  const use = await RewardCouponUse.findOne({ tenantId: ctx.tenantId, _id: assertId(id), owed: { $gt: 0 } }).lean();
  if (!use) throw ApiError.notFound('Reimbursement not found');
  const [v] = await viewsOf(ctx, [use]);
  if (v.state === 'settled') throw ApiError.conflict('This reimbursement is already settled');
  if (v.state === 'cancelled') throw ApiError.conflict(`Nothing is owed on ${use.number}: the sale was cancelled or its goods came back`);
  if (v.state === 'waiting') throw ApiError.conflict(`Sale ${use.number} is not dispatched yet, so it can still be cancelled: settle it after the dispatch`);
  const settled = { at: new Date(), by: ctx.userId, byName: ctx.userName, method, reference, note: note || undefined, amount: v.amount };
  // `settled: null` also matches a use never settled: the first of two people wins.
  const done = await RewardCouponUse.findOneAndUpdate({ tenantId: ctx.tenantId, _id: use._id, state: 'used', settled: null }, { $set: { settled } }, { new: true }).lean();
  if (!done) throw ApiError.conflict('This reimbursement has just changed: open the list again');
  const how = `${METHOD_WORDS[method].toLowerCase()} ${reference}`;
  await audit(ctx, 'rewards.coupon_reimbursement', { entity: 'RewardCouponUse', entityId: use._id, summary: `Marked the ${rs(v.amount)} coupon reimbursement of sale ${use.number} (${use.code}) settled by ${how}` });
  await tellPartner(ctx.tenantId, { _id: use.sellerId }, { type: 'portal.rewards', title: `Coupon reimbursement settled: ${rs(v.amount)}`, body: `For coupon ${use.code} on your sale ${use.number}: ${how}.`, link: '/portal/rewards?tab=coupons' });
  return (await itemsOf(ctx, await viewsOf(ctx, [done])))[0];
}

// ------------------------------------------------------------------ the distributor's portal

/** What the company owes the signed-in distributor for the coupons it funds, with no staff names: the latest 50, and the totals of all. */
export async function distributorReimbursements(ctx) {
  const p = me(ctx, 'distributor');
  return asCompany(async () => {
    const uses = await RewardCouponUse.find({ tenantId: ctx.tenantId, sellerId: p.id, owed: { $gt: 0 } }).sort({ at: -1, _id: -1 }).limit(CAP).lean();
    const views = await viewsOf(ctx, uses);
    return { items: await itemsOf(ctx, views.slice(0, 50), { staff: false }), totals: totalsFor(views) };
  });
}

// ------------------------------------------------------------------ the Reports centre

export async function reimbursementReport(ctx, b, q) {
  const partner = q.partnerId ? await TradePartner.findOne({ tenantId: ctx.tenantId, _id: assertId(q.partnerId) }).select('name code').lean() : null;
  if (q.partnerId && !partner) throw ApiError.notFound('Partner not found');
  const at = b.from ? { $gte: b.from, $lt: b.to } : { $lt: b.to };
  const uses = await RewardCouponUse.find({ tenantId: ctx.tenantId, at, owed: { $gt: 0 }, ...(partner ? { sellerId: partner._id } : {}) }).sort({ at: -1, _id: -1 }).limit(CAP).lean();
  const views = await viewsOf(ctx, uses);
  const rows = (await itemsOf(ctx, views)).map((x) => ({
    id: x.id, date: ymd(x.at), number: x.number, code: x.code, distributor: x.distributor.name, dealer: x.dealer.name, discount: x.discount, share: x.share,
    owed: x.owed, returned: x.returned, amount: x.amount, state: STATE_WORDS[x.state], settledOn: x.settled ? ymd(x.settled.at) : '',
    how: x.settled ? `${METHOD_WORDS[x.settled.method]} ${x.settled.reference}` : '', muted: x.state === 'cancelled',
  }));
  const t = totalsFor(views);
  return {
    columns: [D('date', 'Date'), T('number', 'Sale'), T('code', 'Coupon'), T('distributor', 'Distributor'), T('dealer', 'Dealer'), M('discount', 'Discount'), N('share', 'Company pays (%)'),
      M('owed', "Company's share"), M('returned', 'Less returns'), M('amount', 'Amount'), T('state', 'State'), D('settledOn', 'Settled on'), T('how', 'Settled by')],
    rows,
    totals: totalsOf(rows.filter((r) => !r.muted), ['discount', 'owed', 'returned', 'amount']),
    scope: filterLine([partner && `Distributor: ${partner.code ? `${partner.name} (${partner.code})` : partner.name}`]),
    cards: [{ label: 'To reimburse', value: t.toPay, type: 'money' }, { label: 'Waiting for dispatch', value: t.waiting, type: 'money' }, { label: 'Settled', value: t.settled, type: 'money' }],
    notes: "Coupons the company funds, used on distributors' sales in the period. Returned goods take their part off; a cancelled sale is cancelled. Marking one settled records the credit note or payment reference only: nothing is posted to the books or GST.",
  };
}
