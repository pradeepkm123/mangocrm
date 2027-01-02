import { assertId } from '../../middleware/auth.js';
import { TradePartner, TradeTransfer } from '../partners/model.js';
import { RewardAccount, RewardAward, RewardCampaign, RewardCouponUse, RewardEntry, RewardGift, RewardOrder, RewardSettings, ENTRY_KINDS } from '../rewards/model.js';
import { issuedRedeemed, kindSums } from '../rewards/overview.js';
import { dayOf } from '../rewards/engine.js';
import { hasFilters } from '../rewards/audience.js';
import { expiryOn, upcomingFor } from '../rewards/expiry.js';
import { dayText } from '../procure/words.js';
import { ApiError } from '../../utils/errors.js';
import { oid, T, M, N, D, ymd, filterLine, totalsOf } from './kit.js';

/**
 * The reports of Partner Rewards that need money or a second look at the ledger (docs/CHANNEL_NETWORK_PLAN.md
 * phase F, package A/J): every points entry as a line, what the company owes in points, what the
 * programme costs, and how each campaign did. The centre shows them with the others (reports.js).
 *
 * They are worked out from the same records as Partner Rewards > Overview, with the same meaning of
 * "issued" (earned on sales, target bonuses, points added by hand) and "redeemed" (spent on gifts, less
 * the points given back), so a figure here is the figure there. A rupee value of points is shown only
 * when the company has said what a point is worth (Rewards > Settings); it is never guessed.
 */

const NETWORK = ['distributor', 'dealer'];
const def = (key, title, filters, extra = {}) => ({ key, title, group: 'Rewards', perms: ['rewards.view'], filters, partnerKinds: NETWORK, ...extra });

export const REWARD_REPORTS = [
  def('points_tx', 'Points transactions', ['date', 'partner', 'entry']),
  def('reward_cost', 'Reward cost', ['date', 'partner']),
  def('liability', 'Outstanding reward liability', ['partner']),
  def('campaign_perf', 'Campaign performance', ['date'], { partnerKinds: [] }),
  def('points_expiry', 'Points expiry', ['date', 'partner']),
];
/** Reports of how things stand now: the period does not apply. */
export const REWARD_NOW = ['liability'];

const range = (b) => (b.from ? { $gte: b.from, $lt: b.to } : { $lt: b.to });
const KIND = { distributor: 'Distributor', dealer: 'Dealer' };
const nameOf = (p) => (p ? (p.code ? `${p.name} (${p.code})` : p.name) : '—');
const ENTRY = { earned: 'Earned', taken_back: 'Taken back', held: 'Held: unpaid', adjusted: 'By hand', redeemed: 'Redeemed', released: 'Released', target: 'Target bonus', expired: 'Expired' };
const SET_VALUE = 'Set the value of a point in Rewards settings to see rupees';

async function partnerOf(ctx, id) {
  if (!id) return null;
  const p = await TradePartner.findOne({ tenantId: ctx.tenantId, _id: assertId(id), kind: { $in: NETWORK } }).select('kind name code').lean();
  if (!p) throw ApiError.notFound('Partner not found');
  return p;
}
async function namesOf(ctx, ids) {
  const list = [...new Set(ids.filter(Boolean).map(String))];
  if (!list.length) return new Map();
  return new Map((await TradePartner.find({ tenantId: ctx.tenantId, _id: { $in: list.map(oid) } }).select('kind name code').lean()).map((p) => [String(p._id), p]));
}
/** What one point is worth in paise, or null when the company has not said. */
async function pointValue(ctx) {
  return (await RewardSettings.findOne({ tenantId: ctx.tenantId, singleton: true }).select('pointValue').lean())?.pointValue || null;
}
const rupees = (paise) => `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const valueWords = (pv) => (pv ? `A point is worth ${rupees(pv)} (Rewards settings)` : SET_VALUE);

// ------------------------------------------------------------------------------------------------
// Points transactions: one line for every entry in a partner's points

const TX_MAX = 5000;

export async function pointsTx(ctx, b, q) {
  const partner = await partnerOf(ctx, q.partnerId);
  if (q.entry && !ENTRY_KINDS.includes(q.entry)) throw ApiError.badRequest('That kind of entry is not known');
  const f = { tenantId: oid(ctx.tenantId), at: range(b), ...(partner ? { partnerId: partner._id } : {}), ...(q.entry ? { kind: q.entry } : {}) };
  const [rows, [sums]] = await Promise.all([
    RewardEntry.find(f).sort({ at: -1, _id: -1 }).limit(TX_MAX).lean(),
    RewardEntry.aggregate([{ $match: f }, { $group: { _id: null, n: { $sum: 1 }, net: { $sum: '$points' }, in: { $sum: { $cond: [{ $gt: ['$points', 0] }, '$points', 0] } }, out: { $sum: { $cond: [{ $lt: ['$points', 0] }, '$points', 0] } } } }]),
  ]);
  const names = await namesOf(ctx, rows.map((e) => e.partnerId));
  const n = sums?.n || 0;
  return {
    columns: [D('date', 'Date'), T('partner', 'Partner'), T('kind', 'Kind'), T('entry', 'Entry'), T('text', 'What happened'), T('reason', 'Reason'), T('number', 'Sale or order'), T('by', 'Done by'), N('points', 'Points'), N('balance', 'Available after')],
    rows: rows.map((e) => ({
      id: String(e._id), date: ymd(e.at), partner: nameOf(names.get(String(e.partnerId))), kind: KIND[names.get(String(e.partnerId))?.kind] || '', entry: ENTRY[e.kind] || e.kind,
      text: e.text || '', reason: e.note || '', number: e.ref?.number || e.ref?.returnNumber || '', by: e.approval?.byName || e.byName || '', points: e.points, balance: e.balance,
    })),
    totals: { points: sums?.net || 0 },
    scope: filterLine([partner && `${KIND[partner.kind]}: ${nameOf(partner)}`, q.entry && `Entry: ${ENTRY[q.entry]}`]),
    cards: [{ label: 'Points in', value: sums?.in || 0, type: 'num' }, { label: 'Points out', value: -(sums?.out || 0), type: 'num' }, { label: 'Lines', value: n, type: 'num' }],
    notes: `Every change of a partner's points in the period, newest first, as it was written: points out are negative, and "Available after" is what the partner could spend once it was made. A correction is a new line, never a change to an old one. A line made by hand shows its reason.${n > TX_MAX ? ` Showing the newest ${TX_MAX.toLocaleString('en-IN')} of ${n.toLocaleString('en-IN')} lines; the total and the figures above count all of them.` : ''}`,
  };
}

// ------------------------------------------------------------------------------------------------
// Outstanding reward liability: the points partners hold (or are waiting for), as of now

export async function liability(ctx, _b, q) {
  const partner = await partnerOf(ctx, q.partnerId);
  const pv = await pointValue(ctx);
  const accounts = await RewardAccount.find({ tenantId: ctx.tenantId, ...(partner ? { partnerId: partner._id } : {}) }).select('partnerId available waiting reserved').lean();
  const names = await namesOf(ctx, accounts.map((a) => a.partnerId));
  const list = accounts
    .map((a) => ({ a, p: names.get(String(a.partnerId)) }))
    .filter((x) => x.p && NETWORK.includes(x.p.kind) && (x.a.available || 0) + (x.a.waiting || 0) + (x.a.reserved || 0) > 0);
  const rows = list.map(({ a, p }) => {
    const out = (a.available || 0) + (a.waiting || 0) + (a.reserved || 0);
    return { id: String(a.partnerId), name: nameOf(p), kind: KIND[p.kind], available: a.available || 0, waiting: a.waiting || 0, reserved: a.reserved || 0, outstanding: out, ...(pv ? { value: out * pv } : {}) };
  }).sort((x, y) => y.outstanding - x.outstanding || x.name.localeCompare(y.name));
  const sum = (rs, k) => rs.reduce((t, r) => t + (r[k] || 0), 0);
  const keys = ['available', 'waiting', 'reserved', 'outstanding', ...(pv ? ['value'] : [])];
  const totals = Object.fromEntries(keys.map((k) => [k, sum(rows, k)]));
  const columns = [T('name', 'Partner'), T('kind', 'Kind'), N('available', 'Available to spend'), N('waiting', 'Waiting for payment'), N('reserved', 'Reserved for gift requests'), N('outstanding', 'Points outstanding'), ...(pv ? [M('value', 'Value')] : [])];
  const byKind = ['Distributor', 'Dealer'].map((k) => {
    const rs = rows.filter((r) => r.kind === k);
    return { id: k, name: `${k}s`, partners: rs.length, ...Object.fromEntries(keys.map((key) => [key, sum(rs, key)])) };
  });
  return {
    columns, rows, totals,
    scope: filterLine([partner && `${KIND[partner.kind]}: ${nameOf(partner)}`, valueWords(pv)]),
    more: partner ? [] : [{
      title: 'By kind of partner',
      columns: [T('name', 'Partners'), N('partners', 'Holding points'), N('available', 'Available to spend'), N('waiting', 'Waiting for payment'), N('reserved', 'Reserved for gift requests'), N('outstanding', 'Points outstanding'), ...(pv ? [M('value', 'Value')] : [])],
      rows: byKind, totals: null,
    }],
    cards: [{ label: 'Points outstanding', value: totals.outstanding, type: 'num' }, { label: 'Partners holding points', value: rows.length, type: 'num' }, ...(pv ? [{ label: 'Value of those points', value: totals.value, type: 'money' }] : [])],
    notes: `What the company owes its partners in points right now: those partners can spend (available), those waiting for a sale to be paid, and those set aside for gift requests not yet decided. Totals match Partner Rewards > Overview > Now. ${pv ? `Rupees are the points times ${rupees(pv)} a point; it is the company's own figure, set in Rewards settings.` : `${SET_VALUE}: no rupee figure is guessed.`}`,
  };
}

// ------------------------------------------------------------------------------------------------
// Reward cost: what the programme gave in the period

export async function rewardCost(ctx, b, q) {
  const partner = await partnerOf(ctx, q.partnerId);
  const pv = await pointValue(ctx);
  const t = oid(ctx.tenantId);
  const mine = partner ? { partnerId: partner._id } : {};
  const [byKind, uses, sent] = await Promise.all([
    RewardEntry.aggregate([{ $match: { tenantId: t, at: range(b), ...mine } }, { $group: { ...kindSums } }]),
    RewardCouponUse.aggregate([{ $match: { tenantId: t, at: range(b), state: 'used', ...mine } }, { $group: { _id: null, discount: { $sum: '$discount' }, n: { $sum: 1 } } }]),
    giftsSent(ctx, b, partner),
  ]);
  const k = (name, side) => byKind.find((x) => x._id === name)?.[side] || 0;
  const { issued, redeemed } = issuedRedeemed(byKind);
  const worth = (points) => (pv ? points * pv : undefined);
  const row = (id, item, points, extra = {}) => ({ id, item, points, ...(pv && points !== undefined ? { value: worth(points) } : {}), ...extra });
  const rows = [
    { item: 'Points issued', section: true },
    row('earned', 'Earned on sales (less points held while unpaid)', k('earned', 'in') + k('held', 'out'), { indent: true }),
    row('target', 'Target bonuses', k('target', 'in'), { indent: true }),
    row('adjusted', 'Added by hand', k('adjusted', 'in'), { indent: true }),
    { ...row('issued', 'Points issued', issued), bold: true },
    { item: 'Points spent', section: true },
    { ...row('redeemed', 'Redeemed for gifts and coupons (less points given back)', redeemed), bold: true },
    { item: 'Discounts and gifts', section: true },
    { id: 'coupons', item: `Coupon discounts given (${uses[0]?.n || 0} use${uses[0]?.n === 1 ? '' : 's'}, before GST)`, value: uses[0]?.discount || 0 },
    ...(sent ? [{ id: 'gifts', item: `Gifts sent out: cost of ${sent.units} unit${sent.units === 1 ? '' : 's'} at their purchase cost${sent.uncosted ? ` (${sent.uncosted} more with no cost recorded)` : ''}`, value: sent.cost }] : []),
  ];
  return {
    columns: [T('item', 'What'), N('points', 'Points'), M('value', 'Value')],
    rows, totals: null,
    scope: filterLine([partner && `${KIND[partner.kind]}: ${nameOf(partner)}`, valueWords(pv)]),
    cards: [
      { label: 'Points issued', value: issued, type: 'num' }, { label: 'Points redeemed', value: redeemed, type: 'num' }, { label: 'Coupon discounts', value: uses[0]?.discount || 0, type: 'money' },
      ...(pv ? [{ label: 'Value of points issued', value: issued * pv, type: 'money' }] : []),
    ],
    notes: `What Partner Rewards gave in the period. Points are counted when they are issued; the points spent on gifts and coupons are shown beside them and are a part of those, so the two are not added together and there is no grand total. Points issued, and redeemed, are the same figures as on Overview. Coupon discounts are before GST and leave out uses given back. ${pv ? `Points are valued at ${rupees(pv)} each.` : `${SET_VALUE}: points then show as points only.`}${sent ? ' Gift cost is the gift\'s purchase cost as recorded now, for gifts dispatched in the period.' : ''}`,
  };
}

/** Units of gift stock dispatched in the period, and what they cost to buy (only gifts with a recorded cost). Null when gifts have no cost field. */
async function giftsSent(ctx, b, partner) {
  if (!RewardGift.schema.path('purchaseCost')) return null;
  const orders = await RewardOrder.find({ tenantId: ctx.tenantId, giftId: { $ne: null }, state: { $in: ['dispatched', 'delivered'] }, dispatchedAt: range(b), ...(partner ? { partnerId: partner._id } : {}) }).select('giftId qty').lean();
  if (!orders.length) return { units: 0, cost: 0, uncosted: 0 };
  const gifts = new Map((await RewardGift.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(orders.map((o) => String(o.giftId)))].map(oid) } }).select('purchaseCost').lean()).map((g) => [String(g._id), g.purchaseCost || 0]));
  let cost = 0, units = 0, uncosted = 0;
  for (const o of orders) {
    const each = gifts.get(String(o.giftId)) || 0;
    units += o.qty;
    if (each) cost += each * o.qty; else uncosted += o.qty;
  }
  return { units, cost, uncosted };
}

// ------------------------------------------------------------------------------------------------
// Campaign performance

const CAMPAIGN_KIND = { multiplier: 'Multiplied points', bonus: 'Bonus a unit' };
const CAMPAIGN_WHO = { all: 'All distributors and dealers', distributors: 'All distributors', dealers: 'All dealers', distributor: 'One distributor', dealers_of: 'One distributor’s dealers', partners: 'Chosen partners' };
const CAMPAIGN_STATE = { active: 'Running', upcoming: 'Not started', ended: 'Ended', stopped: 'Stopped' };
const lineValue = (l) => (l.taxable != null ? l.taxable : l.qty * l.rate);

export async function campaignPerf(ctx, b) {
  const day = dayOf();
  const f = { tenantId: ctx.tenantId, from: { $lte: b.toYmd }, ...(b.fromYmd ? { to: { $gte: b.fromYmd } } : {}) };
  const camps = await RewardCampaign.find(f).sort({ from: -1, _id: -1 }).limit(500).lean();
  const ids = camps.map((c) => c._id);
  const groups = ids.length ? await RewardAward.aggregate([
    { $match: { tenantId: oid(ctx.tenantId), campaignId: { $in: ids }, state: { $in: ['waiting', 'counted'] }, createdAt: range(b) } },
    { $group: { _id: { c: '$campaignId', t: '$transferId', l: '$line', p: '$partnerId' }, qty: { $sum: { $subtract: ['$qty', { $ifNull: ['$returnedQty', 0] }] } }, points: { $sum: { $subtract: ['$points', '$back'] } } } },
  ]) : [];
  // The value of the sale lines each campaign applied to, before GST, for the units still bought (returns come off).
  const sales = groups.length ? new Map((await TradeTransfer.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(groups.map((g) => String(g._id.t)))].map(oid) } }).select('lines.qty lines.rate lines.taxable').lean()).map((s) => [String(s._id), s])) : new Map();
  const by = new Map();
  for (const g of groups) {
    const key = String(g._id.c);
    if (!by.has(key)) by.set(key, { partners: new Set(), units: 0, value: 0, points: 0 });
    const x = by.get(key);
    const l = sales.get(String(g._id.t))?.lines?.[g._id.l];
    x.partners.add(String(g._id.p));
    x.units += g.qty;
    x.points += g.points;
    if (l && l.qty > 0) x.value += Math.round((lineValue(l) * Math.min(g.qty, l.qty)) / l.qty);
  }
  const state = (c) => (c.stoppedAt ? 'stopped' : day < c.from ? 'upcoming' : day > c.to ? 'ended' : 'active');
  const rows = camps.map((c) => {
    const x = by.get(String(c._id)) || { partners: new Set(), units: 0, value: 0, points: 0 };
    return { id: String(c._id), name: c.name, kind: CAMPAIGN_KIND[c.kind] || c.kind, who: `${CAMPAIGN_WHO[c.who] || c.who}${hasFilters(c) ? ', narrowed' : ''}`, from: c.from, to: c.to, state: CAMPAIGN_STATE[state(c)], partners: x.partners.size, units: x.units, value: x.value, points: x.points, muted: state(c) === 'stopped' };
  });
  return {
    columns: [T('name', 'Campaign'), T('kind', 'Gives'), T('who', 'For'), D('from', 'From'), D('to', 'To'), T('state', 'State'), N('partners', 'Partners reached'), N('units', 'Units'), M('value', 'Purchases generated'), N('points', 'Points given')],
    // Partners, units and value can repeat across campaigns that applied to the same line; the points of one campaign never do.
    rows, totals: { points: rows.reduce((a, r) => a + r.points, 0) }, scope: '',
    cards: [{ label: 'Campaigns', value: rows.length, type: 'num' }, { label: 'Running', value: rows.filter((r) => r.state === 'Running').length, type: 'num' }, { label: 'Points given', value: rows.reduce((a, r) => a + r.points, 0), type: 'num' }],
    notes: 'Campaigns whose dates overlap the period, with what their sales did in it. Partners reached are those that bought something the campaign applied to; purchases generated is the value before GST of those sale lines, less returns; points given are the points on those lines after any multiplier (a multiplier campaign’s points include the base points it multiplied). A line two campaigns both applied to is counted under each, so only the points are totalled.',
  };
}

// ------------------------------------------------------------------------------------------------
// Points expiry: when the points partners can spend lapse (as of now), and those that expired in the period

export async function pointsExpiry(ctx, b, q) {
  const partner = await partnerOf(ctx, q.partnerId);
  const t = oid(ctx.tenantId);
  const mine = partner ? { partnerId: partner._id } : {};
  const gone = { tenantId: t, kind: 'expired', ...mine };
  const s = await RewardSettings.findOne({ tenantId: ctx.tenantId, singleton: true }).select('enabled expiryMonths expirySince').lean();
  const on = expiryOn(s);
  const [accounts, inPeriod, entries, [ever]] = await Promise.all([
    RewardAccount.find({ tenantId: ctx.tenantId, ...mine }).select('partnerId available frozen').lean(),
    RewardEntry.aggregate([{ $match: { ...gone, at: range(b) } }, { $group: { _id: '$partnerId', points: { $sum: '$points' }, n: { $sum: 1 } } }]),
    RewardEntry.find({ ...gone, at: range(b) }).sort({ at: -1, _id: -1 }).limit(TX_MAX).lean(),
    RewardEntry.aggregate([{ $match: gone }, { $group: { _id: null, points: { $sum: '$points' } } }]),
  ]);
  const holding = on ? accounts.filter((a) => a.available > 0 && !a.frozen) : [];
  const coming = holding.length ? await upcomingFor(ctx.tenantId, s, holding.map((a) => a.partnerId)) : new Map();
  const names = await namesOf(ctx, accounts.map((a) => a.partnerId));
  const lapsed = new Map(inPeriod.map((x) => [String(x._id), -x.points]));
  const rows = accounts.flatMap((a) => {
    const id = String(a.partnerId);
    const p = names.get(id);
    if (!p || !NETWORK.includes(p.kind)) return [];
    const c = coming.get(id);
    const list = c?.upcoming || [];
    const within = (from, to) => list.filter((u) => u.daysLeft >= from && u.daysLeft <= to).reduce((n, u) => n + u.points, 0);
    // Points past their day and not yet taken off (the job runs a few times a day) lapse at its next run.
    const row = { id, name: nameOf(p), kind: KIND[p.kind], available: a.available || 0, d30: (c?.due || 0) + within(0, 30), d60: within(31, 60), later: within(61, Infinity), first: c?.due ? dayOf() : list[0]?.day || '', expired: lapsed.get(id) || 0 };
    return row.d30 || row.d60 || row.later || row.expired ? [row] : [];
  }).sort((x, y) => y.d30 - x.d30 || y.d60 - x.d60 || y.expired - x.expired || x.name.localeCompare(y.name));
  const totals = totalsOf(rows, ['available', 'd30', 'd60', 'later', 'expired']);
  const lines = inPeriod.reduce((a, x) => a + x.n, 0);
  const setting = on
    ? `Points expire ${s.expiryMonths} months after they are counted (points already held then count from ${dayText(s.expirySince)}, when this was switched on), the oldest first.`
    : s?.expiryMonths ? 'Nothing expires while the programme is off.' : 'Points do not expire. How long they last is set in Rewards > Settings.';
  return {
    columns: [T('name', 'Partner'), T('kind', 'Kind'), N('available', 'Available now'), N('d30', 'Lapse within 30 days'), N('d60', 'In 31 to 60 days'), N('later', 'Later'), D('first', 'First lapse after'), N('expired', 'Expired in the period')],
    rows, totals,
    scope: filterLine([partner && `${KIND[partner.kind]}: ${nameOf(partner)}`, on ? `Points expire after ${s.expiryMonths} months` : 'Points are not expiring']),
    more: entries.length ? [{
      title: 'Expired in the period',
      columns: [D('date', 'Date'), T('partner', 'Partner'), N('points', 'Points expired'), T('text', 'What happened')],
      rows: entries.map((e) => ({ id: String(e._id), date: ymd(e.at), partner: nameOf(names.get(String(e.partnerId))), points: -e.points, text: e.text || '' })),
      totals: null,
    }] : [],
    cards: [{ label: 'Lapse within 60 days', value: totals.d30 + totals.d60, type: 'num' }, { label: 'Expired in the period', value: totals.expired, type: 'num' }, { label: 'Expired in all', value: -(ever?.points || 0), type: 'num' }],
    notes: `${setting} Points waiting for a sale to be paid, or set aside for a gift request, do not lapse; frozen accounts do not either and show no coming lapse. "Expired in the period" follows the dates chosen; the other figures are as of today.${lines > TX_MAX ? ` The list shows the newest ${TX_MAX.toLocaleString('en-IN')} of ${lines.toLocaleString('en-IN')} expiries; the totals count all of them.` : ''}`,
  };
}

export const REWARD_BUILDERS = {
  points_tx: pointsTx,
  reward_cost: rewardCost,
  liability,
  campaign_perf: campaignPerf,
  points_expiry: pointsExpiry,
};

