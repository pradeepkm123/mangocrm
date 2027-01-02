import { User } from '../../models/index.js';
import { Asset, AssetAssignment } from './assets-models.js';
import { CATEGORIES, CONDITIONS, STATUSES, categoryLabel, conditionLabel, statusLabel } from './assets-catalog.js';
import { getAssetSettings } from './assets-settings.js';
import { warrantyOf, bookValueOf } from './assets-calc.js';
import { lookups, displayName } from './assets-common.js';
import { Resignation } from './exit-models.js';
import { selfFilter } from './exit-common.js';
import { today } from './common.js';
import { addDays } from '../hr/calendar.js';
import {
  effectiveBranch, countBy, readCapped, limited, slicePage, rupees, personCells, peopleRows, branchUserIds,
} from './reports-common.js';
import { REPORT_LIMITS, VALUE_NOTICE, ESTIMATE_NOTICE } from './reports-catalog.js';

/**
 * The asset reports (docs/HRMS_PLAN.md H7): the inventory, who holds what, what is damaged, missing or not returned, the
 * warranties, and the book value ESTIMATE. Each one reads the asset register as the asset pages do, held to the branch of
 * a branch-locked caller. A purchase value is information only: never an amount to recover from anyone.
 */

const F = {
  branch: { key: 'branchId', type: 'id', label: 'Branch' },
  category: { key: 'category', type: 'enum', label: 'Category', options: CATEGORIES.map((c) => ({ key: c.key, label: c.label })) },
};
const labelled = (counts, list, label) => list.map((k) => ({ key: k, label: label(k), count: counts[k] || 0 }));
const truncNote = (rows) => [`Only the first ${REPORT_LIMITS.readRows} ${rows} were read. Narrow the report by branch or category.`];

/** The assets of the company, narrowed by branch (the caller's own when they are held to one) and category. */
const assetScope = (ctx, f, extra = {}) => {
  const branchId = effectiveBranch(ctx, f);
  return { tenantId: ctx.tenantId, ...(branchId ? { branchId } : {}), ...(f.category ? { category: f.category } : {}), ...extra };
};

// =====================================================================================================
// Inventory
// =====================================================================================================

export const assetInventory = {
  key: 'asset_inventory',
  title: 'Asset inventory',
  counts: 'Every asset of the register with its status, condition, holder and warranty. Retired assets are left out unless you choose the Retired status.',
  filters: [
    F.branch, F.category,
    { key: 'status', type: 'enum', label: 'Status', options: STATUSES.map((s) => ({ key: s.key, label: s.label })) },
    { key: 'condition', type: 'enum', label: 'Condition', options: CONDITIONS.map((c) => ({ key: c.key, label: c.label })) },
    { key: 'held', type: 'bool', label: 'Held by an employee' },
  ],
  columns: () => [
    { key: 'tag', label: 'Asset tag' }, { key: 'category', label: 'Category' }, { key: 'name', label: 'Asset' }, { key: 'status', label: 'Status' }, { key: 'condition', label: 'Condition' },
    { key: 'holder', label: 'Held by' }, { key: 'holderCode', label: 'Employee code' }, { key: 'branch', label: 'Branch' },
    { key: 'warrantyExpiry', label: 'Warranty ends' }, { key: 'warranty', label: 'Warranty' }, { key: 'warrantyDaysLeft', label: 'Warranty days left', type: 'number' }, { key: 'sample', label: 'Sample row', type: 'bool' },
  ],
  async run(ctx, f, paging) {
    const t = today();
    const settings = await getAssetSettings(ctx);
    const filter = assetScope(ctx, f, { status: f.status ? f.status : { $ne: 'retired' } });
    if (f.condition) filter.condition = f.condition;
    if (f.held === true) filter.assignedTo = { $ne: null };
    if (f.held === false) filter.assignedTo = null;
    const { rows: assets, truncated } = await readCapped(Asset.find(filter).select('assetTag category name brand model status condition assignedTo branchId warrantyExpiry sample').sort({ assetTag: 1 }));
    const warranty = assets.map((a) => warrantyOf(a.warrantyExpiry, t, settings.warrantyAlertDays));
    const totals = {
      assets: assets.length, held: assets.filter((a) => a.assignedTo).length,
      byStatus: labelled(countBy(assets, 'status'), STATUSES.map((s) => s.key), statusLabel),
      byCondition: labelled(countBy(assets, 'condition'), CONDITIONS.map((c) => c.key), conditionLabel),
      byCategory: labelled(countBy(assets, 'category'), CATEGORIES.map((c) => c.key), categoryLabel).filter((c) => c.count),
      warranty: { expired: warranty.filter((w) => w.state === 'expired').length, expiring: warranty.filter((w) => w.state === 'expiring').length, none: warranty.filter((w) => w.state === 'none').length },
      sample: assets.filter((a) => a.sample).length,
    };
    const slice = slicePage(assets, paging);
    const L = await lookups(ctx, { userIds: slice.map((a) => a.assignedTo).filter(Boolean).map(String), branchIds: slice.map((a) => a.branchId) });
    const rows = slice.map((a) => {
      const w = warrantyOf(a.warrantyExpiry, t, settings.warrantyAlertDays);
      const holder = L.person(a.assignedTo);
      return {
        assetId: String(a._id), tag: a.assetTag, category: categoryLabel(a.category), name: displayName(a), status: statusLabel(a.status), condition: conditionLabel(a.condition),
        holder: holder?.name || '', holderCode: holder?.employeeCode || '', branch: L.branch(a.branchId)?.name || '', warrantyExpiry: a.warrantyExpiry || '', warranty: w.state === 'none' ? '' : w.state,
        warrantyDaysLeft: w.daysLeft, sample: Boolean(a.sample),
      };
    });
    return { rows, total: assets.length, totals, notes: truncated ? truncNote('assets') : [], truncated };
  },
};

// =====================================================================================================
// Who holds what
// =====================================================================================================

export const employeeAssets = {
  key: 'employee_assets',
  title: 'Assets held by employees',
  counts: 'Every asset that is with an employee now (including a return waiting for approval): who holds it, since when, when it is due back and whether the handover form has been acknowledged.',
  filters: [
    F.branch, F.category,
    { key: 'overdue', type: 'bool', label: 'Only overdue (past the expected return day)' },
    { key: 'notAcknowledged', type: 'bool', label: 'Only handovers not yet acknowledged' },
  ],
  columns: () => [
    { key: 'employee', label: 'Employee' }, { key: 'employeeCode', label: 'Employee code' }, { key: 'department', label: 'Department' }, { key: 'branch', label: 'Employee branch' },
    { key: 'tag', label: 'Asset tag' }, { key: 'category', label: 'Category' }, { key: 'asset', label: 'Asset' }, { key: 'since', label: 'Held since' }, { key: 'expectedReturn', label: 'Expected return' },
    { key: 'overdue', label: 'Overdue', type: 'bool' }, { key: 'state', label: 'State' }, { key: 'acknowledged', label: 'Handover acknowledged', type: 'bool' },
  ],
  async run(ctx, f, paging) {
    const t = today();
    // Who holds what is about people: a caller held to a branch sees the holders of that branch (and the assets they hold, wherever the asset is registered).
    const branchId = effectiveBranch(ctx, f);
    let assetIds = null;
    if (f.category) assetIds = (await limited(Asset.find({ tenantId: ctx.tenantId, category: f.category }).select('_id')).lean()).map((a) => a._id);
    const filter = { tenantId: ctx.tenantId, open: true, ...(assetIds ? { assetId: { $in: assetIds } } : {}), ...(branchId ? { userId: { $in: await branchUserIds(ctx, branchId) } } : {}) };
    if (f.overdue === true) filter.expectedReturn = { $lt: t, $ne: null };
    if (f.notAcknowledged === true) filter.acknowledgedAt = null;
    const { rows: held, truncated } = await readCapped(AssetAssignment.find(filter).select('assetId assetTag userId assignedOn expectedReturn status acknowledgedAt').sort({ assignedOn: 1, _id: 1 }));
    const assets = new Map((await Asset.find({ tenantId: ctx.tenantId, _id: { $in: held.map((h) => h.assetId) } }).select('category name brand model').lean()).map((a) => [String(a._id), a]));
    const overdueOf = (h) => Boolean(h.expectedReturn && h.expectedReturn < t);
    const totals = {
      assets: held.length, employees: new Set(held.map((h) => String(h.userId))).size, overdue: held.filter(overdueOf).length, notAcknowledged: held.filter((h) => !h.acknowledgedAt).length,
      returnWaitingApproval: held.filter((h) => h.status === 'return_pending').length,
      byCategory: labelled(countBy(held, (h) => assets.get(String(h.assetId))?.category), CATEGORIES.map((c) => c.key), categoryLabel).filter((c) => c.count),
    };
    const slice = slicePage(held, paging);
    const names = await peopleRows(ctx, slice.map((h) => h.userId));
    const rows = slice.map((h) => {
      const a = assets.get(String(h.assetId));
      return {
        assignmentId: String(h._id), userId: String(h.userId), ...personCells(names, h.userId), tag: h.assetTag, category: a ? categoryLabel(a.category) : '', asset: a ? displayName(a) : h.assetTag,
        since: h.assignedOn, expectedReturn: h.expectedReturn || '', overdue: overdueOf(h), state: h.status === 'return_pending' ? 'Return waiting for approval' : 'With the employee', acknowledged: Boolean(h.acknowledgedAt),
      };
    });
    return { rows, total: held.length, totals, notes: truncated ? truncNote('assignments') : [], truncated };
  },
};

// =====================================================================================================
// Damaged, missing, lost and not returned
// =====================================================================================================

const DAMAGE_KINDS = [
  { key: 'damaged', label: 'Damaged' },
  { key: 'missing', label: 'Missing or lost' },
  { key: 'accessories_missing', label: 'Accessories not returned' },
  { key: 'unreturned', label: 'Not returned by someone who left or is leaving' },
];

export const assetDamage = {
  key: 'asset_damage',
  // The 'not returned by someone who is leaving' rows come from open exit cases, and the leaver's own case is left out of their own view: a count in the entry of another person's export would tell them they are leaving (see reports-exit.js).
  noRowCountInAudit: true,
  title: 'Damaged, missing and unreturned assets',
  counts: 'Assets in a damaged condition, assets marked missing or lost (the register has one state for both), accessories that were not handed back, and assets still with a person who has left or is leaving. For information only: nothing here is an amount to recover.',
  notice: VALUE_NOTICE,
  filters: [F.branch, F.category, { key: 'kind', type: 'enum', label: 'What', options: DAMAGE_KINDS }],
  columns: () => [
    { key: 'kind', label: 'What' }, { key: 'tag', label: 'Asset tag' }, { key: 'category', label: 'Category' }, { key: 'asset', label: 'Asset' }, { key: 'holder', label: 'Person' }, { key: 'holderCode', label: 'Employee code' },
    { key: 'branch', label: 'Branch' }, { key: 'since', label: 'Since' }, { key: 'condition', label: 'Condition' }, { key: 'detail', label: 'Detail' },
    { key: 'purchaseValue', label: 'Purchase value (Rs, information only: not an amount to recover)', type: 'number' },
  ],
  async run(ctx, f, paging) {
    const want = (k) => !f.kind || f.kind === k;
    const scope = assetScope(ctx, f);
    const items = [];
    const push = (kind, a, { holderId, since, detail }) => items.push({ kind, asset: a, holderId: holderId ? String(holderId) : null, since: since || '', detail: detail || '' });
    let truncated = false;
    if (want('damaged')) {
      const r = await readCapped(Asset.find({ ...scope, condition: 'damaged', status: { $ne: 'retired' } }));
      truncated ||= r.truncated;
      for (const a of r.rows) push('damaged', a, { holderId: a.assignedTo || a.lastAssignedTo, since: '', detail: a.assignedTo ? 'Held by the person named' : a.lastAssignedTo ? 'Last held by the person named' : '' });
    }
    if (want('missing')) {
      const r = await readCapped(Asset.find({ ...scope, status: 'missing' }));
      truncated ||= r.truncated;
      for (const a of r.rows) push('missing', a, { holderId: a.lastAssignedTo, since: a.missingAt ? a.missingAt.toISOString().slice(0, 10) : '', detail: a.lastAssignedTo ? 'Last held by the person named' : '' });
    }
    const assignmentIds = new Map();
    const needAssets = async (rows) => {
      const found = await Asset.find({ ...scope, _id: { $in: rows.map((r) => r.assetId) } }).lean();
      for (const a of found) assignmentIds.set(String(a._id), a);
      return assignmentIds;
    };
    if (want('accessories_missing')) {
      const r = await readCapped(AssetAssignment.find({ tenantId: ctx.tenantId, 'return.missing.0': { $exists: true }, 'return.outcome': { $ne: 'missing' } }).select('assetId userId assignedOn return.missing return.recordedAt'));
      truncated ||= r.truncated;
      const byId = await needAssets(r.rows);
      for (const h of r.rows) {
        const a = byId.get(String(h.assetId));
        if (a) push('accessories_missing', a, { holderId: h.userId, since: h.return?.recordedAt ? new Date(h.return.recordedAt).toISOString().slice(0, 10) : h.assignedOn, detail: `Not given back: ${(h.return?.missing || []).join(', ')}` });
      }
    }
    if (want('unreturned')) {
      const leaving = await limited(Resignation.find({ tenantId: ctx.tenantId, open: true, ...selfFilter(ctx) }).select('userId')).lean();
      const goneRead = await limited(User.find({ tenantId: ctx.tenantId, tradePartnerId: null, status: 'disabled' }).select('_id').sort({ _id: 1 }).limit(REPORT_LIMITS.readRows + 1)).lean();
      // More people who have left than the report reads: it says so (`truncated`), it does not silently look at the first ones only.
      if (goneRead.length > REPORT_LIMITS.readRows) truncated = true;
      const gone = goneRead.slice(0, REPORT_LIMITS.readRows);
      const people = [...new Set([...leaving.map((l) => String(l.userId)), ...gone.map((u) => String(u._id))])];
      const r = people.length ? await readCapped(AssetAssignment.find({ tenantId: ctx.tenantId, open: true, userId: { $in: people } }).select('assetId userId assignedOn status')) : { rows: [], truncated: false };
      truncated ||= r.truncated;
      const byId = await needAssets(r.rows);
      const leavingSet = new Set(leaving.map((l) => String(l.userId)));
      for (const h of r.rows) {
        const a = byId.get(String(h.assetId));
        if (a) push('unreturned', a, { holderId: h.userId, since: h.assignedOn, detail: leavingSet.has(String(h.userId)) ? 'The person is leaving and still holds it' : 'The person has left and it is still on their name' });
      }
    }
    items.sort((x, y) => x.kind.localeCompare(y.kind) || x.asset.assetTag.localeCompare(y.asset.assetTag));
    const totals = {
      rows: items.length, assets: new Set(items.map((i) => String(i.asset._id))).size,
      byKind: DAMAGE_KINDS.map((k) => ({ key: k.key, label: k.label, count: items.filter((i) => i.kind === k.key).length })),
      notice: VALUE_NOTICE,
    };
    const slice = slicePage(items, paging);
    const L = await lookups(ctx, { userIds: slice.map((i) => i.holderId).filter(Boolean), branchIds: slice.map((i) => i.asset.branchId) });
    const rows = slice.map((i) => {
      const who = L.person(i.holderId);
      return {
        assetId: String(i.asset._id), kindKey: i.kind, kind: DAMAGE_KINDS.find((k) => k.key === i.kind).label, tag: i.asset.assetTag, category: categoryLabel(i.asset.category), asset: displayName(i.asset),
        holder: who?.name || '', holderCode: who?.employeeCode || '', branch: L.branch(i.asset.branchId)?.name || '', since: i.since, condition: conditionLabel(i.asset.condition), detail: i.detail,
        purchaseValue: rupees(i.asset.purchaseValuePaise ?? null),
      };
    });
    return { rows, total: items.length, totals, notes: [VALUE_NOTICE, ...(truncated ? truncNote('records') : [])], truncated };
  },
};

// =====================================================================================================
// Warranty
// =====================================================================================================

export const assetWarranty = {
  key: 'asset_warranty',
  title: 'Asset warranties',
  counts: 'Assets whose warranty ends within the window (default: the widest alert window of the asset settings) or has already ended, soonest first. Retired assets are left out.',
  filters: [
    F.branch, F.category,
    { key: 'state', type: 'enum', label: 'Show', options: [{ key: 'expiring', label: 'Ending soon' }, { key: 'expired', label: 'Already ended' }] },
    { key: 'within', type: 'int', label: 'Ending within (days)', min: 1, max: 3650 },
  ],
  columns: () => [
    { key: 'tag', label: 'Asset tag' }, { key: 'category', label: 'Category' }, { key: 'asset', label: 'Asset' }, { key: 'serial', label: 'Serial' }, { key: 'status', label: 'Status' },
    { key: 'holder', label: 'Held by' }, { key: 'branch', label: 'Branch' }, { key: 'warrantyExpiry', label: 'Warranty ends' }, { key: 'state', label: 'Warranty' }, { key: 'daysLeft', label: 'Days left', type: 'number' },
  ],
  async run(ctx, f, paging) {
    const t = today();
    const settings = await getAssetSettings(ctx);
    const horizon = f.within || Math.max(...settings.warrantyAlertDays);
    const range = f.state === 'expired' ? { $lt: t, $ne: null } : f.state === 'expiring' ? { $gte: t, $lte: addDays(t, horizon) } : { $ne: null, $lte: addDays(t, horizon) };
    const { rows: assets, truncated } = await readCapped(Asset.find(assetScope(ctx, f, { status: { $ne: 'retired' }, warrantyExpiry: range }))
      .select('assetTag category name brand model serial status assignedTo branchId warrantyExpiry').sort({ warrantyExpiry: 1, assetTag: 1 }));
    const view = assets.map((a) => ({ a, w: warrantyOf(a.warrantyExpiry, t, settings.warrantyAlertDays) }));
    const totals = { assets: view.length, expiring: view.filter((v) => v.w.daysLeft >= 0).length, expired: view.filter((v) => v.w.daysLeft < 0).length, withinDays: horizon, windows: settings.warrantyAlertDays };
    const slice = slicePage(view, paging);
    const L = await lookups(ctx, { userIds: slice.map((v) => v.a.assignedTo).filter(Boolean).map(String), branchIds: slice.map((v) => v.a.branchId) });
    const rows = slice.map(({ a, w }) => ({
      assetId: String(a._id), tag: a.assetTag, category: categoryLabel(a.category), asset: displayName(a), serial: a.serial || '', status: statusLabel(a.status), holder: L.person(a.assignedTo)?.name || '',
      branch: L.branch(a.branchId)?.name || '', warrantyExpiry: a.warrantyExpiry, state: w.state === 'expired' ? 'ended' : 'ending', daysLeft: w.daysLeft,
    }));
    return { rows, total: view.length, totals, notes: truncated ? truncNote('assets') : [], truncated };
  },
};

// =====================================================================================================
// Book value (an estimate)
// =====================================================================================================

export const assetBookValue = {
  key: 'asset_book_value',
  title: 'Asset book value (Estimate)',
  counts: 'ESTIMATE. A straight-line planning figure for every asset still in use, from its purchase value, salvage percent and useful life. Not posted to any account and not accounting depreciation.',
  estimate: true,
  notice: ESTIMATE_NOTICE,
  filters: [F.branch, F.category],
  columns: () => [
    { key: 'tag', label: 'Asset tag' }, { key: 'category', label: 'Category' }, { key: 'asset', label: 'Asset' }, { key: 'status', label: 'Status' }, { key: 'purchaseDate', label: 'Purchase date' },
    { key: 'purchaseValue', label: 'Purchase value (Rs)', type: 'number' }, { key: 'usefulLifeYears', label: 'Useful life (years)', type: 'number' }, { key: 'salvagePercent', label: 'Salvage (%)', type: 'number' },
    { key: 'depreciation', label: 'Depreciation so far (Estimate, Rs)', type: 'number' }, { key: 'bookValue', label: 'Book value (Estimate, Rs)', type: 'number' }, { key: 'basis', label: 'Why there is no estimate' },
  ],
  async run(ctx, f, paging) {
    const t = today();
    const settings = await getAssetSettings(ctx);
    const { rows: assets, truncated } = await readCapped(Asset.find(assetScope(ctx, f, { status: { $ne: 'retired' } }))
      .select('assetTag category name brand model status purchaseDate purchaseValuePaise usefulLifeYears salvagePercent').sort({ assetTag: 1 }));
    const view = assets.map((a) => ({ a, v: bookValueOf(a, t, settings) }));
    const est = view.filter((x) => x.v.valuePaise !== null);
    const totals = {
      estimate: true, asOf: t, assets: view.length, estimated: est.length, notEstimated: view.length - est.length,
      purchasePaise: est.reduce((n, x) => n + x.v.purchaseValuePaise, 0), depreciationPaise: est.reduce((n, x) => n + x.v.depreciationPaise, 0), bookValuePaise: est.reduce((n, x) => n + x.v.valuePaise, 0),
      notice: ESTIMATE_NOTICE,
    };
    const rows = slicePage(view, paging).map(({ a, v }) => ({
      assetId: String(a._id), tag: a.assetTag, category: categoryLabel(a.category), asset: displayName(a), status: statusLabel(a.status), purchaseDate: a.purchaseDate || '',
      purchaseValue: rupees(a.purchaseValuePaise ?? null), usefulLifeYears: v.usefulLifeYears ?? null, salvagePercent: v.salvagePercent ?? null, depreciation: rupees(v.depreciationPaise ?? null),
      bookValue: rupees(v.valuePaise), basis: v.valuePaise === null ? v.reason : '',
    }));
    return { rows, total: view.length, totals, notes: [ESTIMATE_NOTICE, ...(truncated ? truncNote('assets') : [])], truncated };
  },
};
