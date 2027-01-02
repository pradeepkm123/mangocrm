import { assertId } from '../../middleware/auth.js';
import { ApiError } from '../../utils/errors.js';
import { TradePartner } from '../partners/model.js';
import { RewardEntry, RewardOrder } from '../rewards/model.js';
import { oid, T, N, D, ymd, section, filterLine } from './kit.js';

/**
 * Fraud monitoring (the reports centre, Rewards): patterns in the programme's own records that may be worth
 * a second look. It only lists them: nothing is blocked, changed or told to anyone, and none of them means
 * that something wrong happened, so the words stay neutral.
 */

const NETWORK = ['distributor', 'dealer'];
const KIND = { distributor: 'Distributor', dealer: 'Dealer' };

export const FRAUD_REPORTS = [
  { key: 'reward_fraud', title: 'Fraud monitoring', group: 'Rewards', perms: ['rewards.view'], filters: ['date', 'partner'], partnerKinds: NETWORK },
];

// What is listed (the notes say these figures).
const BURST_REQUESTS = 4; // gift requests by one partner ...
const BURST_HOURS = 24; // ... within this many hours
const TAKE_BACKS = 3; // times points were taken back from one partner
const LARGE_LINE = 5000; // points on one line added or taken by hand
const LARGE_TOTAL = 15000; // or on all of one person's lines together

const range = (b) => (b.from ? { $gte: b.from, $lt: b.to } : { $lt: b.to });
const fmt = (n) => Number(n || 0).toLocaleString('en-IN');
/** The same address written a little differently (case, spaces, commas) is one address; too little text is none. */
const plain = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const addressKey = (a = {}) => (plain(a.address).length >= 6 ? `${plain(a.address)}|${plain(a.pincode) || plain(a.city)}` : null);
const addressText = (a = {}) => [a.address, a.city, a.pincode].filter(Boolean).join(', ');

/** The most requests inside any window of BURST_HOURS (the orders in time order), with that window. */
function busiest(orders) {
  let best = [];
  for (let i = 0, j = 0; i < orders.length; i += 1) {
    while (j < orders.length && orders[j].createdAt - orders[i].createdAt < BURST_HOURS * 3600_000) j += 1;
    if (j - i > best.length) best = orders.slice(i, j);
  }
  return best;
}

export async function rewardFraud(ctx, b, q) {
  const partner = q.partnerId ? await TradePartner.findOne({ tenantId: ctx.tenantId, _id: assertId(q.partnerId), kind: { $in: NETWORK } }).select('kind name code').lean() : null;
  if (q.partnerId && !partner) throw ApiError.notFound('Partner not found');
  const t = oid(ctx.tenantId);
  const only = partner ? { partnerId: partner._id } : {};
  const [orders, takes, hands] = await Promise.all([
    // Every partner's requests: an address shared with the chosen partner is found among the others'.
    RewardOrder.find({ tenantId: ctx.tenantId, kind: 'redemption', createdAt: range(b) }).select('partnerId points address createdAt').sort({ createdAt: 1 }).limit(20000).lean(),
    RewardEntry.aggregate([
      { $match: { tenantId: t, kind: 'taken_back', at: range(b), ...only } },
      { $group: { _id: '$partnerId', n: { $sum: 1 }, points: { $sum: '$points' }, first: { $min: '$at' }, last: { $max: '$at' } } },
      { $match: { n: { $gte: TAKE_BACKS } } },
      { $sort: { n: -1, _id: 1 } },
    ]),
    RewardEntry.aggregate([
      // A reversal corrects an earlier line, so it is not counted as another adjustment.
      { $match: { tenantId: t, kind: 'adjusted', at: range(b), by: { $ne: null }, reversalOf: null, ...only } },
      {
        $group: {
          _id: '$by', byName: { $last: '$byName' }, n: { $sum: 1 }, total: { $sum: { $abs: '$points' } }, largest: { $max: { $abs: '$points' } },
          added: { $sum: { $cond: [{ $gt: ['$points', 0] }, '$points', 0] } }, taken: { $sum: { $cond: [{ $lt: ['$points', 0] }, '$points', 0] } },
          partners: { $addToSet: '$partnerId' }, first: { $min: '$at' }, last: { $max: '$at' },
        },
      },
      { $match: { $or: [{ largest: { $gte: LARGE_LINE } }, { total: { $gte: LARGE_TOTAL } }] } },
      { $sort: { total: -1, _id: 1 } },
    ]),
  ]);
  const earned = new Map((takes.length
    ? await RewardEntry.aggregate([{ $match: { tenantId: t, kind: 'earned', at: range(b), partnerId: { $in: takes.map((x) => x._id) } } }, { $group: { _id: '$partnerId', points: { $sum: '$points' } } }])
    : []).map((x) => [String(x._id), x.points]));

  const byAddress = new Map();
  const byPartner = new Map();
  for (const o of orders) {
    const key = addressKey(o.address);
    if (key) {
      if (!byAddress.has(key)) byAddress.set(key, []);
      byAddress.get(key).push(o);
    }
    const p = String(o.partnerId);
    if (!byPartner.has(p)) byPartner.set(p, []);
    byPartner.get(p).push(o);
  }
  const shared = [...byAddress.values()]
    .map((list) => ({ list, partners: [...new Set(list.map((o) => String(o.partnerId)))] }))
    .filter((x) => x.partners.length > 1 && (!partner || x.partners.includes(String(partner._id))))
    .sort((a, c) => c.partners.length - a.partners.length || c.list.length - a.list.length);
  const bursts = [...byPartner.entries()]
    .filter(([p]) => !partner || p === String(partner._id))
    .map(([p, list]) => ({ partnerId: p, window: busiest(list) }))
    .filter((x) => x.window.length >= BURST_REQUESTS)
    .sort((a, c) => c.window.length - a.window.length);

  const ids = [...new Set([...shared.flatMap((x) => x.partners), ...bursts.map((x) => x.partnerId), ...takes.map((x) => String(x._id)), ...hands.flatMap((x) => x.partners.map(String))])];
  const names = new Map((ids.length ? await TradePartner.find({ tenantId: ctx.tenantId, _id: { $in: ids.map(oid) } }).select('name code').lean() : []).map((p) => [String(p._id), p.name]));
  const nameList = (list) => {
    const all = list.map((id) => names.get(String(id)) || '—').sort((a, c) => a.localeCompare(c));
    return all.length > 5 ? `${all.slice(0, 5).join(', ')} and ${all.length - 5} more` : all.join(', ');
  };
  const sumPoints = (list) => list.reduce((a, o) => a + (o.points || 0), 0);

  const columns = [T('subject', 'Who'), T('detail', 'What was seen'), N('count', 'Times'), N('points', 'Points'), D('first', 'First'), D('last', 'Last')];
  const block = (key, title, rows) => [
    { ...section(columns, title), id: key },
    ...(rows.length ? rows : [{ id: `${key}-none`, subject: 'None in this period', muted: true }]),
  ];
  const rows = [
    ...block('address', 'One delivery address on requests of different partners', shared.map((x, i) => ({
      id: `address-${i}`, subject: nameList(x.partners), detail: `Gift requests to ${addressText(x.list[0].address)}`,
      count: x.list.length, points: sumPoints(x.list), first: ymd(x.list[0].createdAt), last: ymd(x.list.at(-1).createdAt),
    }))),
    ...block('burst', 'Several gift requests in a short time', bursts.map((x) => ({
      id: `burst-${x.partnerId}`, subject: nameList([x.partnerId]), detail: `${x.window.length} gift requests within ${BURST_HOURS} hours`,
      count: x.window.length, points: sumPoints(x.window), first: ymd(x.window[0].createdAt), last: ymd(x.window.at(-1).createdAt),
    }))),
    ...block('taken', 'Points taken back several times', takes.map((x) => ({
      id: `taken-${x._id}`, subject: nameList([x._id]), detail: `Points taken back ${x.n} times; ${fmt(earned.get(String(x._id)))} points earned on sales in the same period`,
      count: x.n, points: Math.abs(x.points), first: ymd(x.first), last: ymd(x.last),
    }))),
    ...block('hand', 'Large points adjustments by one person', hands.map((x) => ({
      id: `hand-${x._id}`, subject: x.byName || 'A user', detail: `Added ${fmt(x.added)} and took ${fmt(-x.taken)} points by hand, the largest line ${fmt(x.largest)}; for ${nameList(x.partners)}`,
      count: x.n, points: x.total, first: ymd(x.first), last: ymd(x.last),
    }))),
  ];
  return {
    columns, rows, totals: null,
    scope: filterLine([partner && `${KIND[partner.kind]}: ${partner.code ? `${partner.name} (${partner.code})` : partner.name}`]),
    cards: [
      { label: 'Shared addresses', value: shared.length, type: 'num' }, { label: 'Bursts of requests', value: bursts.length, type: 'num' },
      { label: 'Partners with points taken back', value: takes.length, type: 'num' }, { label: 'People with large adjustments', value: hands.length, type: 'num' },
    ],
    notes: `Patterns in the records of Partner Rewards that may be worth a second look. Each can have an ordinary reason (two firms of one owner at one address, a festival rush, goods sent back), so none of them is proof of anything wrong, and nothing is blocked or changed. Listed for the period: one delivery address on gift requests (made with points) of two or more partners; ${BURST_REQUESTS} or more gift requests by one partner within ${BURST_HOURS} hours; points taken back ${TAKE_BACKS} or more times from one partner; and points added or taken by hand by one person where a line is ${fmt(LARGE_LINE)} points or more, or all their lines come to ${fmt(LARGE_TOTAL)} or more (reversals left out).`,
  };
}

export const FRAUD_BUILDERS = { reward_fraud: rewardFraud };
