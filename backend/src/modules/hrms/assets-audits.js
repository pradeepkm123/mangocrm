import mongoose from 'mongoose';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { audit } from '../../services/audit.service.js';
import { parsePaging, pageMeta, escapeRegex } from '../../utils/query.js';
import { Branch } from '../branches/index.js';
import { today, refreshHr, sid } from './common.js';
import { employeeOf } from './documents.js';
import { Asset, AssetAssignment, AssetAudit, AssetEvent } from './assets-models.js';
import { categoryLabel, statusLabel, AUDIT_RESULTS, AUDIT_NOTE_RESULTS, LIMITS } from './assets-catalog.js';
import { lookups, recordEvent, displayName } from './assets-common.js';
import { markMissing } from './assets.js';

/**
 * Physical verification (docs/HRMS_PLAN.md H6, brief 8.7): HR starts an audit run for all assets, one branch or one
 * category. Every asset in scope (retired ones are not counted) becomes a line with what the system EXPECTS, HR marks
 * each one found, missing, in the wrong place or damaged, and closing the run computes the summary. Nothing about an
 * asset changes until HR closes the run and says so: `applyMissing` flips the assets marked missing to status
 * `missing` (an assigned one keeps its last holder on record), `applyFound` brings back an asset that was marked
 * missing and has now been found. What could not be applied is listed with the reason, never hidden.
 *
 * Also here: the reconciliation of one employee ("what does the system say you hold?"), a checklist HR goes through
 * with the person in front of them.
 */

const now = () => new Date();
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const RESULT_TEXT = { found: 'found', missing: 'not found', wrong_place: 'found in the wrong place', damaged: 'found damaged', not_checked: 'not checked' };

async function findRun(ctx, id) {
  const run = await AssetAudit.findOne({ tenantId: ctx.tenantId, _id: assertId(String(id)) });
  if (!run) throw ApiError.notFound('Audit not found');
  return run;
}

/** How many lines of a run have each result (always over every line, whatever page or filter is shown). */
function tally(lines) {
  const by = Object.fromEntries(AUDIT_RESULTS.map((r) => [r, 0]));
  for (const l of lines) by[l.result] = (by[l.result] || 0) + 1;
  return {
    total: lines.length, found: by.found, missing: by.missing, wrongPlace: by.wrong_place, damaged: by.damaged, notChecked: by.not_checked,
  };
}

const progress = (s) => ({ ...s, checked: s.total - s.notChecked, percent: s.total ? Math.round(((s.total - s.notChecked) / s.total) * 100) : 0 });

// ---------- Starting a run ----------

/** Starts a run: the lines are made from the assets in scope, as the system knows them now. */
export async function create(ctx, input, { sample = false } = {}) {
  const filter = { tenantId: ctx.tenantId, status: { $ne: 'retired' } };
  let scopeText = 'all assets';
  if (input.scope === 'branch') {
    if (!input.branchId) throw ApiError.badRequest('Choose the branch to audit');
    const branch = await Branch.findOne({ tenantId: ctx.tenantId, _id: assertId(String(input.branchId)) }).select('name').lean();
    if (!branch) throw ApiError.badRequest('Branch not found');
    filter.branchId = branch._id;
    scopeText = `branch ${branch.name}`;
  } else if (input.scope === 'category') {
    if (!input.category) throw ApiError.badRequest('Choose the category to audit');
    filter.category = input.category;
    scopeText = categoryLabel(input.category).toLowerCase();
  }
  const total = await Asset.countDocuments(filter);
  if (!total) throw ApiError.conflict('There are no assets in this scope to audit');
  if (total > LIMITS.auditLines) throw ApiError.badRequest(`This scope has ${total} assets. Audit up to ${LIMITS.auditLines} at a time: choose one branch or one category.`);
  const assets = await Asset.find(filter).sort({ assetTag: 1 }).select('assetTag category name brand model status assignedTo sample').lean();
  const lines = assets.map((a) => ({
    assetId: a._id, tag: a.assetTag, name: displayName(a), expectedStatus: a.status, expectedAssigneeId: a.assignedTo || null, result: 'not_checked',
  }));
  const run = await AssetAudit.create({
    tenantId: ctx.tenantId, title: input.title || `Asset audit of ${scopeText}, ${today()}`, scope: input.scope, branchId: filter.branchId || null, category: input.scope === 'category' ? input.category : null,
    status: 'open', lines, startedAt: now(), startedBy: ctx.userId, sample,
  });
  await audit(ctx, 'hrms.asset.audit.start', { entity: 'AssetAudit', entityId: run._id, summary: `Started the asset audit "${run.title}" (${lines.length} assets)` });
  await refreshHr(ctx);
  return get(ctx, sid(run), { limit: 50 });
}

// ---------- Reading ----------

export async function list(ctx, { status, page, limit }) {
  const match = { tenantId: ctx.tenantId, ...(status ? { status } : {}) };
  const paging = parsePaging({ page, limit });
  const [rows, total] = await Promise.all([
    AssetAudit.aggregate([
      { $match: match }, { $sort: { startedAt: -1, _id: -1 } }, { $skip: paging.skip }, { $limit: paging.limit },
      {
        $project: {
          title: 1, scope: 1, branchId: 1, category: 1, status: 1, startedAt: 1, startedBy: 1, closedAt: 1, closedBy: 1, summary: 1, applied: 1, sample: 1,
          total: { $size: '$lines' },
          notChecked: { $size: { $filter: { input: '$lines', as: 'l', cond: { $eq: ['$$l.result', 'not_checked'] } } } },
        },
      },
    ]),
    AssetAudit.countDocuments(match),
  ]);
  const L = await lookups(ctx, { userIds: rows.flatMap((r) => [r.startedBy, r.closedBy]).filter(Boolean).map(String), branchIds: rows.map((r) => r.branchId) });
  const open = await AssetAudit.countDocuments({ tenantId: ctx.tenantId, status: 'open' });
  return {
    data: {
      items: rows.map((r) => ({
        id: sid(r), title: r.title, scope: r.scope, category: r.category || null, categoryLabel: r.category ? categoryLabel(r.category) : null, branch: L.branch(r.branchId), status: r.status,
        startedAt: r.startedAt, startedBy: L.person(r.startedBy), closedAt: r.closedAt || null, closedBy: L.person(r.closedBy),
        progress: progress({ total: r.total, notChecked: r.notChecked }), summary: r.summary || null, sample: Boolean(r.sample),
      })),
      open,
    },
    meta: pageMeta(total, paging),
  };
}

/** One run with its lines (filtered by result and a search of tag or name, paged: a run can hold thousands). */
export async function get(ctx, id, { result, q, page, limit } = {}) {
  const run = await findRun(ctx, id);
  const paging = parsePaging({ page, limit }, { maxLimit: 200, defaultLimit: 100 });
  const needle = q ? new RegExp(escapeRegex(q), 'i') : null;
  const lines = run.lines.filter((l) => (!result || l.result === result) && (!needle || needle.test(l.tag) || needle.test(l.name || '')));
  const slice = lines.slice(paging.skip, paging.skip + paging.limit);
  const L = await lookups(ctx, { userIds: [run.startedBy, run.closedBy, ...slice.flatMap((l) => [l.expectedAssigneeId, l.checkedBy])].filter(Boolean).map(String), branchIds: [run.branchId] });
  const counts = tally(run.lines);
  return {
    data: {
      id: sid(run), title: run.title, scope: run.scope, category: run.category || null, categoryLabel: run.category ? categoryLabel(run.category) : null, branch: L.branch(run.branchId),
      status: run.status, startedAt: run.startedAt, startedBy: L.person(run.startedBy), closedAt: run.closedAt || null, closedBy: L.person(run.closedBy),
      progress: progress(counts), counts, summary: run.summary || null, applied: run.applied || null, sample: Boolean(run.sample),
      lines: slice.map((l) => ({
        assetId: sid(l.assetId), tag: l.tag, name: l.name || null, expectedStatus: l.expectedStatus, expectedStatusLabel: statusLabel(l.expectedStatus),
        expectedAssignee: L.person(l.expectedAssigneeId), result: l.result, note: l.note || null, checkedAt: l.checkedAt || null, checkedBy: L.person(l.checkedBy),
      })),
    },
    meta: pageMeta(lines.length, paging),
  };
}

// ---------- Marking ----------

/**
 * Marks assets in an open run. One atomic update for the whole batch (array filters on the lines), refused when the
 * run has been closed. An asset that is not in the run is refused, and a note is required where something is wrong
 * (found in the wrong place, damaged).
 */
export async function mark(ctx, id, { marks }) {
  const run = await findRun(ctx, id);
  if (run.status !== 'open') throw ApiError.conflict('This audit has been closed. Start a new one.');
  const inRun = new Set(run.lines.map((l) => String(l.assetId)));
  const last = new Map();
  for (const m of marks) last.set(String(m.assetId), m); // the last mark of an asset in the batch wins
  const list = [...last.values()];
  const strangers = list.filter((m) => !inRun.has(String(m.assetId)));
  if (strangers.length) throw ApiError.badRequest(`${strangers.length} of these assets are not part of this audit`);
  const noNote = list.filter((m) => AUDIT_NOTE_RESULTS.includes(m.result) && !(m.note && m.note.trim().length >= 3));
  if (noNote.length) throw ApiError.badRequest('Say in a note where it was found, or what is wrong, for every asset in the wrong place or damaged');
  const at = now();
  const set = {};
  const arrayFilters = [];
  list.forEach((m, i) => {
    const key = `m${i}`;
    arrayFilters.push({ [`${key}.assetId`]: oid(m.assetId) });
    const checked = m.result !== 'not_checked';
    set[`lines.$[${key}].result`] = m.result;
    set[`lines.$[${key}].note`] = m.note ? m.note.trim() : null;
    set[`lines.$[${key}].checkedAt`] = checked ? at : null;
    set[`lines.$[${key}].checkedBy`] = checked ? ctx.userId : null;
  });
  const res = await AssetAudit.updateOne({ tenantId: ctx.tenantId, _id: run._id, status: 'open' }, { $set: set }, { arrayFilters });
  if (!res.matchedCount) throw ApiError.conflict('This audit was just closed by someone else.');
  await refreshHr(ctx);
  return get(ctx, id, { limit: 50 });
}

// ---------- Closing ----------

/**
 * Why an asset marked missing in the run cannot be flipped, or null when it can. A run is a snapshot that can stay
 * open for days, and the check of an asset is only true of the asset as it was then: one whose status or holder is not
 * what the run expected (it was returned and given to someone else, say) is left alone and listed, so that the new
 * holder is not made to lose what a check found missing in the hands of the one before.
 */
function cannotMark(asset, line) {
  if (!asset) return 'the asset no longer exists';
  if (asset.status === 'missing') return 'already marked missing';
  if (asset.status === 'retired') return 'retired';
  if (asset.status === 'under_repair') return 'under repair: complete or cancel the repair first';
  if (asset.status !== line.expectedStatus) return `changed since the run began (${statusLabel(line.expectedStatus)} then, ${statusLabel(asset.status)} now): check it again`;
  if (String(asset.assignedTo || '') !== String(line.expectedAssigneeId || '')) return 'it passed to another holder since the run began: check it again';
  return null;
}

/** Why an asset found in the run must not be brought back from missing, or null: it was reported lost AFTER the check that found it. */
function foundBeforeLost(asset, line) {
  const lostAt = asset.missingAt ? new Date(asset.missingAt).getTime() : 0;
  const checkedAt = line.checkedAt ? new Date(line.checkedAt).getTime() : 0;
  return lostAt > checkedAt ? 'it was reported missing after the check that found it: check it again' : null;
}

/**
 * Closes the run. The run is claimed first with one atomic update (so it closes once), the summary is computed from
 * its lines, and then, only if HR asked for it, the changes are applied: assets marked missing become `missing`
 * (through the same step as marking one missing by hand), assets marked found that were missing become available.
 * Each checked line also writes an entry in the asset's history.
 */
export async function close(ctx, id, { applyMissing = false, applyFound = false } = {}) {
  const found = await findRun(ctx, id);
  const at = now();
  const run = await AssetAudit.findOneAndUpdate({ tenantId: ctx.tenantId, _id: found._id, status: 'open' }, { $set: { status: 'closed', closedAt: at, closedBy: ctx.userId } }, { returnDocument: 'after' });
  if (!run) throw ApiError.conflict('This audit has already been closed.');
  const summary = tally(run.lines);
  const applied = { missing: [], found: [], skipped: [] };

  if (applyMissing || applyFound) {
    const wanted = run.lines.filter((l) => (applyMissing && l.result === 'missing') || (applyFound && l.result === 'found'));
    const assets = await Asset.find({ tenantId: ctx.tenantId, _id: { $in: wanted.map((l) => l.assetId) } });
    const byId = new Map(assets.map((a) => [sid(a), a]));
    for (const line of wanted) {
      const asset = byId.get(String(line.assetId));
      if (line.result === 'missing') {
        const why = cannotMark(asset, line);
        if (why) { applied.skipped.push({ tag: line.tag, reason: why }); continue; }
        try {
          await markMissing(ctx, asset, { note: line.note || `Not found in the audit "${run.title}"`, via: 'audit', auditId: run._id });
          applied.missing.push(line.tag);
        } catch (err) {
          if (!(err instanceof ApiError)) throw err;
          applied.skipped.push({ tag: line.tag, reason: 'changed by someone else while the audit was closing' });
        }
      } else if (asset?.status === 'missing') { // marked found, and the system had it as missing: it is back
        const why = foundBeforeLost(asset, line);
        if (why) { applied.skipped.push({ tag: line.tag, reason: why }); continue; }
        const res = await Asset.findOneAndUpdate({ tenantId: ctx.tenantId, _id: asset._id, status: 'missing', missingAt: asset.missingAt ?? null }, { $set: { status: 'available', missingAt: null, updatedBy: ctx.userId } }, { returnDocument: 'after' });
        if (!res) { applied.skipped.push({ tag: line.tag, reason: 'changed by someone else while the audit was closing' }); continue; }
        await recordEvent(ctx, res, 'found', {
          userId: asset.lastAssignedTo, at, summary: `Found ${res.assetTag} in the audit "${run.title}": missing to available`, details: { from: 'missing', to: 'available', auditId: sid(run) }, changes: { status: { from: 'missing', to: 'available' } },
        });
        applied.found.push(line.tag);
      }
    }
  }

  const checked = run.lines.filter((l) => l.result !== 'not_checked');
  if (checked.length) {
    const sampleOf = new Map((await Asset.find({ tenantId: ctx.tenantId, _id: { $in: checked.map((l) => l.assetId) } }).select('sample').lean()).map((a) => [sid(a), Boolean(a.sample)]));
    await AssetEvent.insertMany(checked.map((l) => ({
      tenantId: ctx.tenantId, assetId: l.assetId, type: 'audited', at, by: ctx.userId, userId: l.expectedAssigneeId || null,
      summary: `Audit "${run.title}": ${l.tag} ${RESULT_TEXT[l.result]}${l.note ? ` (${l.note})` : ''}`.slice(0, 300),
      details: { auditId: sid(run), result: l.result, expectedStatus: l.expectedStatus, note: l.note || null }, sample: sampleOf.get(String(l.assetId)) || false,
    })), { ordered: false }).catch(() => {});
  }
  const saved = await AssetAudit.findOneAndUpdate({ tenantId: ctx.tenantId, _id: run._id }, { $set: { summary, applied } }, { returnDocument: 'after' });
  await audit(ctx, 'hrms.asset.audit.close', {
    entity: 'AssetAudit', entityId: run._id,
    summary: `Closed the asset audit "${run.title}": ${summary.found} found, ${summary.missing} missing, ${summary.wrongPlace} in the wrong place, ${summary.damaged} damaged, ${summary.notChecked} not checked${applied.missing.length || applied.found.length ? `; marked ${applied.missing.length} missing and ${applied.found.length} found` : ''}`,
  });
  await refreshHr(ctx);
  const out = await get(ctx, sid(saved), { limit: 50 });
  return { ...out, data: { ...out.data, appliedNow: { applyMissing, applyFound } } };
}

// ---------- One employee's reconciliation ----------

/**
 * What the system says one employee holds, to go through with them: every open assignment (with the serial number
 * to compare), and the assets they last held that are now missing. Reading it is audited (it names a person's assets).
 */
export async function reconcile(ctx, userId) {
  const user = await employeeOf(ctx, userId);
  const [open, lost] = await Promise.all([
    AssetAssignment.find({ tenantId: ctx.tenantId, userId: user._id, open: true }).sort({ assignedAt: 1 }),
    Asset.find({ tenantId: ctx.tenantId, lastAssignedTo: user._id, status: 'missing' }).sort({ missingAt: -1 }),
  ]);
  const assets = await Asset.find({ tenantId: ctx.tenantId, _id: { $in: open.map((a) => a.assetId) } });
  const byId = new Map(assets.map((a) => [sid(a), a]));
  const L = await lookups(ctx, { userIds: [user._id] });
  const t = today();
  await audit(ctx, 'hrms.asset.reconcile', { entity: 'User', entityId: user._id, summary: `Reconciled the assets held by ${user.name}` });
  return {
    data: {
      employee: { ...L.person(user._id), status: user.status },
      holds: open.map((a) => {
        const asset = byId.get(String(a.assetId));
        return {
          assignmentId: sid(a), asset: asset ? { id: sid(asset), tag: asset.assetTag, name: displayName(asset), category: asset.category, categoryLabel: categoryLabel(asset.category), serial: asset.serial || null, status: asset.status, statusLabel: statusLabel(asset.status) } : { id: sid(a.assetId), tag: a.assetTag },
          since: a.assignedOn, accessories: a.accessoriesOut || [], expectedReturn: a.expectedReturn || null, overdue: Boolean(a.status === 'active' && a.expectedReturn && a.expectedReturn < t), assignmentStatus: a.status,
        };
      }),
      missing: lost.map((a) => ({ id: sid(a), tag: a.assetTag, name: displayName(a), category: a.category, categoryLabel: categoryLabel(a.category), serial: a.serial || null, missingAt: a.missingAt || null })),
      note: 'This is what the system says. Ask the employee to show each item and compare the serial numbers; anything that differs is for HR to look into.',
    },
  };
}
