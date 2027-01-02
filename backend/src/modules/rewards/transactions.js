import { assertId } from '../../middleware/auth.js';
import { ApiError } from '../../utils/errors.js';
import { toCsv } from '../../services/helpers.js';
import { TradePartner } from '../partners/model.js';
import { partnerNames } from '../partners/common.js';
import { RewardEntry } from './model.js';

/**
 * Transaction history (docs/CHANNEL_NETWORK_PLAN.md phase F, package A): every partner's points ledger
 * in one place. The filter is shared by the list (`GET /rewards/ledger`) and the file
 * (`GET /rewards/ledger/export`), so the file is exactly what the screen shows. Entries are never
 * edited: a mistake is put right by a new entry, and a hand entry always carries its reason.
 */

/** A file holds at most this many lines (the reports centre's limit too). */
export const LEDGER_FILE_MAX = 5000;

const IST = 5.5 * 3600_000;
const istStart = (d) => new Date(`${d}T00:00:00+05:30`);
const istEnd = (d) => new Date(new Date(`${d}T00:00:00+05:30`).getTime() + 86400_000);
const rx = (s) => new RegExp(String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');

/**
 * The entries asked for: one partner, or every distributor or every dealer; one kind of entry; points
 * coming in or going out; between two dates (India's days); and a search over the partner's name and
 * code, the text, the reason, the sale, order or return number and the person who did it.
 */
export async function ledgerFilter(ctx, q = {}) {
  const f = { tenantId: ctx.tenantId };
  const and = [];
  if (q.partnerId) and.push({ partnerId: assertId(q.partnerId) });
  if (q.partnerKind) {
    const ids = await TradePartner.find({ tenantId: ctx.tenantId, kind: q.partnerKind }).select('_id').limit(20000).lean();
    and.push({ partnerId: { $in: ids.map((p) => p._id) } });
  }
  if (q.kind) f.kind = q.kind;
  if (q.direction === 'in') f.points = { $gt: 0 };
  if (q.direction === 'out') f.points = { $lt: 0 };
  if (q.from || q.to) f.at = { ...(q.from ? { $gte: istStart(q.from) } : {}), ...(q.to ? { $lt: istEnd(q.to) } : {}) };
  if (q.q) {
    const re = rx(q.q);
    const partners = await TradePartner.find({ tenantId: ctx.tenantId, kind: { $in: ['distributor', 'dealer'] }, $or: [{ name: re }, { code: re }] }).select('_id').limit(500).lean();
    and.push({ $or: [{ text: re }, { note: re }, { 'ref.number': re }, { 'ref.returnNumber': re }, { byName: re }, { 'approval.byName': re }, ...(partners.length ? [{ partnerId: { $in: partners.map((p) => p._id) } }] : [])] });
  }
  if (and.length) f.$and = and;
  return f;
}

/** How many entries match, and the points in and out over all of them (not only the page shown). */
export async function ledgerTotals(filter) {
  const [r] = await RewardEntry.aggregate([
    { $match: filter },
    { $group: { _id: null, n: { $sum: 1 }, in: { $sum: { $cond: [{ $gt: ['$points', 0] }, '$points', 0] } }, out: { $sum: { $cond: [{ $lt: ['$points', 0] }, '$points', 0] } } } },
  ]);
  return { n: r?.n || 0, in: r?.in || 0, out: -(r?.out || 0) };
}

const KIND_TEXT = { earned: 'Earned', taken_back: 'Taken back', held: 'Held: unpaid', adjusted: 'By hand', redeemed: 'Redeemed', released: 'Released', target: 'Target bonus', expired: 'Expired' };
const KIND_OF = { distributor: 'Distributor', dealer: 'Dealer' };
const istStamp = (d) => new Date(new Date(d).getTime() + IST).toISOString().slice(0, 16).replace('T', ' ');

/**
 * The entries asked for as a CSV file, newest first. More than 5,000 are refused with what to narrow
 * by, so a file is never a silently shortened list.
 */
export async function ledgerCsv(ctx, q = {}) {
  const f = await ledgerFilter(ctx, q);
  const { n } = await ledgerTotals(f);
  if (n > LEDGER_FILE_MAX) throw ApiError.badRequest(`${n.toLocaleString('en-IN')} lines match, and a file holds at most ${LEDGER_FILE_MAX.toLocaleString('en-IN')}. Choose fewer dates, one partner or one kind of entry.`);
  const rows = await RewardEntry.find(f).sort({ at: -1, _id: -1 }).limit(LEDGER_FILE_MAX).lean();
  const names = await partnerNames(ctx.tenantId, rows.map((e) => e.partnerId));
  const codes = new Map((await TradePartner.find({ tenantId: ctx.tenantId, _id: { $in: [...names.keys()] } }).select('code').lean()).map((p) => [String(p._id), p.code || '']));
  const csv = toCsv(rows, [
    { label: 'Date and time (IST)', get: (e) => istStamp(e.at) },
    { label: 'Partner', get: (e) => names.get(String(e.partnerId))?.name || '' },
    { label: 'Code', get: (e) => codes.get(String(e.partnerId)) || '' },
    { label: 'Distributor or dealer', get: (e) => KIND_OF[names.get(String(e.partnerId))?.kind] || '' },
    { label: 'Entry', get: (e) => KIND_TEXT[e.kind] || e.kind },
    { label: 'Points', get: (e) => e.points },
    { label: 'Points available after', get: (e) => e.balance },
    { label: 'What happened', get: (e) => e.text || '' },
    { label: 'Reason', get: (e) => e.note || '' },
    { label: 'Sale or order', get: (e) => e.ref?.number || '' },
    { label: 'Return', get: (e) => e.ref?.returnNumber || '' },
    { label: 'Done by', get: (e) => e.approval?.byName || e.byName || '' },
    { label: 'How it was decided', get: (e) => e.approval?.how || '' },
  ]);
  const day = (d) => (d ? String(d) : '');
  return { name: `reward-points-${day(q.from) || 'start'}-to-${day(q.to) || 'today'}`.replace(/[^A-Za-z0-9_-]+/g, '-'), csv, rows: rows.length };
}
