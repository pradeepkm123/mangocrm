import { assertId } from '../../middleware/auth.js';
import { parsePaging, pageMeta, escapeRegex } from '../../utils/query.js';
import { addDays } from '../hr/calendar.js';
import { today } from './common.js';
import { Asset, AssetAssignment, AssetRepair, AssetAudit } from './assets-models.js';
import { CATEGORIES, CONDITIONS, categoryLabel, conditionLabel, rupees, niceDay } from './assets-catalog.js';
import { getAssetSettings, lifeFor } from './assets-settings.js';
import { daysBetween, bookValueOf, ageYears } from './assets-calc.js';
import { lookups, sid, displayName } from './assets-common.js';
import { shapeAsset, peopleOf } from './assets-shape.js';
import { statusCounts } from './assets.js';

/**
 * The views and reports of the assets area (docs/HRMS_PLAN.md H6, brief 8.7 and 8.8). Everything is computed from
 * the data on the day it is asked for: nothing is stored, nothing is hardcoded (the windows, the useful lives and
 * the repair thresholds are the company's settings). Values in integer paise. Book values and the replacement plan are
 * ESTIMATES for planning (`estimate: true`) and are never posted to any account.
 */

const REPORT_CAP = 20_000; // assets read for one report; `truncated` says when a company has more than this

const scope = (ctx, { branchId, category } = {}) => ({
  tenantId: ctx.tenantId, ...(branchId ? { branchId: assertId(String(branchId)) } : {}), ...(category ? { category } : {}),
});
const live = (filter) => ({ ...filter, status: { $ne: 'retired' } });

async function readAssets(filter, select) {
  const [rows, total] = await Promise.all([Asset.find(filter).select(select).limit(REPORT_CAP).lean(), Asset.countDocuments(filter)]);
  return { rows, truncated: total > REPORT_CAP, total };
}

// =====================================================================================================
// Dashboard
// =====================================================================================================

export async function dashboard(ctx, { branchId } = {}) {
  const t = today();
  const settings = await getAssetSettings(ctx);
  const windows = [...settings.warrantyAlertDays].sort((a, b) => a - b); // tightest first
  const widest = windows[windows.length - 1];
  const base = scope(ctx, { branchId });
  const [counts, cats, expiredWarranty, repairs, overdue, pending, unacknowledged, openAudits, holding, ...withinWindow] = await Promise.all([
    statusCounts(ctx, branchId ? { branchId: base.branchId } : {}),
    Asset.aggregate([{ $match: base }, { $group: { _id: { c: '$category', s: '$status' }, n: { $sum: 1 } } }]),
    Asset.countDocuments({ ...live(base), warrantyExpiry: { $lt: t, $ne: null } }),
    AssetRepair.countDocuments({ tenantId: ctx.tenantId, open: true }),
    AssetAssignment.countDocuments({ tenantId: ctx.tenantId, open: true, status: 'active', expectedReturn: { $lt: t, $ne: null } }),
    AssetAssignment.countDocuments({ tenantId: ctx.tenantId, status: 'return_pending' }),
    AssetAssignment.countDocuments({ tenantId: ctx.tenantId, open: true, acknowledgedAt: null }),
    AssetAudit.countDocuments({ tenantId: ctx.tenantId, status: 'open' }),
    AssetAssignment.countDocuments({ tenantId: ctx.tenantId, open: true }),
    ...windows.map((w) => Asset.countDocuments({ ...live(base), warrantyExpiry: { $gte: t, $lte: addDays(t, w) } })),
  ]);
  const byCategory = CATEGORIES.map((c) => {
    const rows = cats.filter((r) => r._id.c === c.key);
    const by = Object.fromEntries(rows.map((r) => [r._id.s, r.n]));
    return { key: c.key, label: c.label, code: c.code, total: rows.reduce((a, r) => a + r.n, 0), byStatus: by };
  }).filter((c) => c.total > 0);
  return {
    today: t,
    counts,
    byCategory,
    warranty: {
      windows: windows.map((w, i) => ({ days: w, within: withinWindow[i] })),
      expiring: withinWindow[windows.indexOf(widest)] ?? 0,
      expired: expiredWarranty,
    },
    attention: {
      openRepairs: repairs, returnsWaitingApproval: pending, overdueReturns: overdue, handoversNotAcknowledged: unacknowledged,
      openAudits, missing: counts.missing, quarantine: counts.quarantine,
    },
    holding,
  };
}

// =====================================================================================================
// Condition report
// =====================================================================================================

/** Assets by condition and category (retired ones are not counted: they are out of use). */
export async function conditionReport(ctx, { branchId, category } = {}) {
  const filter = live(scope(ctx, { branchId, category }));
  const rows = await Asset.aggregate([{ $match: filter }, { $group: { _id: { c: '$category', k: '$condition' }, n: { $sum: 1 } } }]);
  const keys = CONDITIONS.map((c) => c.key);
  const totals = Object.fromEntries(keys.map((k) => [k, 0]));
  const byCategory = CATEGORIES.map((c) => {
    const mine = rows.filter((r) => r._id.c === c.key);
    const by = Object.fromEntries(keys.map((k) => [k, mine.find((r) => r._id.k === k)?.n || 0]));
    for (const k of keys) totals[k] += by[k];
    return { key: c.key, label: c.label, total: mine.reduce((a, r) => a + r.n, 0), byCondition: by };
  }).filter((c) => c.total > 0);
  const total = byCategory.reduce((a, c) => a + c.total, 0);
  return {
    conditions: CONDITIONS.map((c) => ({ key: c.key, label: c.label })),
    byCategory, totals, total,
    needAttention: (totals.poor || 0) + (totals.damaged || 0),
  };
}

// =====================================================================================================
// Warranty
// =====================================================================================================

/** Assets whose warranty is ending (within `within` days, default the widest alert window) or has ended, soonest first. */
export async function warrantyReport(ctx, { state, within, category, branchId, q, page, limit } = {}) {
  const t = today();
  const settings = await getAssetSettings(ctx);
  const widest = Math.max(...settings.warrantyAlertDays);
  const horizon = within || widest;
  const filter = live(scope(ctx, { branchId, category }));
  if (q) {
    const rx = { $regex: escapeRegex(q), $options: 'i' };
    filter.$or = [{ assetTag: rx }, { serial: rx }, { brand: rx }, { model: rx }, { name: rx }];
  }
  const range = state === 'expired' ? { $lt: t, $ne: null } : state === 'expiring' ? { $gte: t, $lte: addDays(t, horizon) } : { $ne: null, $lte: addDays(t, horizon) };
  const paging = parsePaging({ page, limit });
  const [items, total, expiring, expired] = await Promise.all([
    Asset.find({ ...filter, warrantyExpiry: range }).sort({ warrantyExpiry: 1, assetTag: 1 }).skip(paging.skip).limit(paging.limit),
    Asset.countDocuments({ ...filter, warrantyExpiry: range }),
    Asset.countDocuments({ ...filter, warrantyExpiry: { $gte: t, $lte: addDays(t, horizon) } }),
    Asset.countDocuments({ ...filter, warrantyExpiry: { $lt: t, $ne: null } }),
  ]);
  const L = await lookups(ctx, { userIds: peopleOf(items), branchIds: items.map((a) => a.branchId) });
  return {
    data: { items: items.map((a) => shapeAsset(a, L, { today: t, settings })), counts: { expiring, expired }, windows: settings.warrantyAlertDays, within: horizon, today: t },
    meta: pageMeta(total, paging),
  };
}

// =====================================================================================================
// Book value (an estimate)
// =====================================================================================================

/** Straight-line book value of every asset still in use: a PLANNING ESTIMATE, never posted to the accounts. */
export async function bookValueReport(ctx, { category, branchId, page, limit } = {}) {
  const t = today();
  const settings = await getAssetSettings(ctx);
  const { rows, truncated } = await readAssets(live(scope(ctx, { branchId, category })), 'assetTag category name brand model status condition purchaseDate purchaseValuePaise usefulLifeYears salvagePercent');
  const totals = { purchasePaise: 0, depreciationPaise: 0, bookValuePaise: 0, assets: rows.length, estimated: 0, notEstimated: 0 };
  const by = new Map();
  const items = [];
  for (const a of rows) {
    const bv = bookValueOf(a, t, settings);
    const slot = by.get(a.category) || { key: a.category, label: categoryLabel(a.category), assets: 0, estimated: 0, purchasePaise: 0, bookValuePaise: 0 };
    slot.assets += 1;
    if (bv.valuePaise === null) totals.notEstimated += 1;
    else {
      totals.estimated += 1; slot.estimated += 1;
      totals.purchasePaise += bv.purchaseValuePaise; totals.depreciationPaise += bv.depreciationPaise; totals.bookValuePaise += bv.valuePaise;
      slot.purchasePaise += bv.purchaseValuePaise; slot.bookValuePaise += bv.valuePaise;
    }
    by.set(a.category, slot);
    items.push({ id: sid(a), tag: a.assetTag, name: displayName(a), category: a.category, categoryLabel: categoryLabel(a.category), status: a.status, purchaseDate: a.purchaseDate || null, bookValue: bv });
  }
  items.sort((x, y) => x.tag.localeCompare(y.tag));
  const paging = parsePaging({ page, limit });
  return {
    data: {
      estimate: true, method: 'straight_line', asOf: t,
      note: 'An estimate for planning: straight-line from the purchase value to the salvage percent over the useful life set in the asset settings. It is not posted to the accounts and is not accounting depreciation.',
      totals, byCategory: [...by.values()].sort((x, y) => x.label.localeCompare(y.label)), items: items.slice(paging.skip, paging.skip + paging.limit), truncated,
    },
    meta: pageMeta(items.length, paging),
  };
}

// =====================================================================================================
// Replacement plan
// =====================================================================================================

// The reasons are read on the screen as they are written here, so money and days are in the words the screens use everywhere else (`rupees` and `niceDay`, assets-catalog.js).

/**
 * Which assets to think of replacing, and WHY (every row carries its reasons in words). The reasons: past its
 * useful life, poor or damaged condition, repaired too many times, repairs that cost more than a share of the
 * purchase value. The thresholds are the company's settings. A suggestion to plan on, never an order.
 */
export async function replacementPlan(ctx, { reason, category, branchId, page, limit } = {}) {
  const t = today();
  const settings = await getAssetSettings(ctx);
  const { rows, truncated } = await readAssets(live(scope(ctx, { branchId, category })), 'assetTag category name brand model serial status condition purchaseDate purchaseValuePaise warrantyExpiry usefulLifeYears salvagePercent branchId assignedTo lastAssignedTo photos notes');
  const done = await AssetRepair.aggregate([
    { $match: { tenantId: ctx.tenantId, status: 'completed', assetId: { $in: rows.map((a) => a._id) } } },
    { $group: { _id: '$assetId', n: { $sum: 1 }, cost: { $sum: { $ifNull: ['$costPaise', 0] } } } },
  ]);
  const repairs = new Map(done.map((r) => [String(r._id), { count: r.n, costPaise: r.cost }]));
  const plan = [];
  for (const a of rows) {
    const reasons = [];
    const life = lifeFor(a, settings);
    if (life && a.purchaseDate && daysBetween(a.purchaseDate, t) >= Math.round(life * 365)) {
      reasons.push({ key: 'past_useful_life', text: `Bought on ${niceDay(a.purchaseDate)}, ${ageYears(a.purchaseDate, t)} years ago: its useful life of ${life} years has ended` });
    }
    if (a.condition === 'poor' || a.condition === 'damaged') reasons.push({ key: 'poor_condition', text: `Its condition is ${conditionLabel(a.condition).toLowerCase()}` });
    const r = repairs.get(sid(a)) || { count: 0, costPaise: 0 };
    if (r.count >= settings.repeatRepairCount) reasons.push({ key: 'repeated_repairs', text: `Repaired ${r.count} times (flagged from ${settings.repeatRepairCount})` });
    if (a.purchaseValuePaise > 0 && r.costPaise * 100 > a.purchaseValuePaise * settings.repairCostPercent) {
      reasons.push({
        key: 'repair_cost',
        text: `Repairs have cost ${rupees(r.costPaise)}, ${Math.round((r.costPaise / a.purchaseValuePaise) * 100)}% of its purchase value of ${rupees(a.purchaseValuePaise)} (flagged above ${settings.repairCostPercent}%)`,
      });
    }
    if (!reasons.length || (reason && !reasons.some((x) => x.key === reason))) continue;
    plan.push({ a, reasons, repairs: r });
  }
  plan.sort((x, y) => y.reasons.length - x.reasons.length || x.a.assetTag.localeCompare(y.a.assetTag));
  const paging = parsePaging({ page, limit });
  const slice = plan.slice(paging.skip, paging.skip + paging.limit);
  const L = await lookups(ctx, { userIds: peopleOf(slice.map((p) => p.a)), branchIds: slice.map((p) => p.a.branchId) });
  const countOf = (k) => plan.filter((p) => p.reasons.some((x) => x.key === k)).length;
  return {
    data: {
      estimate: true, today: t,
      note: 'A suggestion for planning, worked out from the asset records and the thresholds in the asset settings. It does not change anything.',
      thresholds: { repeatRepairCount: settings.repeatRepairCount, repairCostPercent: settings.repairCostPercent, usefulLifeYears: settings.usefulLifeYears },
      counts: {
        total: plan.length, past_useful_life: countOf('past_useful_life'), poor_condition: countOf('poor_condition'), repeated_repairs: countOf('repeated_repairs'), repair_cost: countOf('repair_cost'),
      },
      items: slice.map((p) => ({ ...shapeAsset(p.a, L, { today: t, settings }), reasons: p.reasons, repairs: p.repairs })),
      truncated,
    },
    meta: pageMeta(plan.length, paging),
  };
}
