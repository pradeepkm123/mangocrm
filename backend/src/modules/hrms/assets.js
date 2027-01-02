import mongoose from 'mongoose';
import { FileObject, nextSeq } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { diff } from '../../services/audit.service.js';
import { parsePaging, pageMeta, escapeRegex } from '../../utils/query.js';
import { Branch } from '../branches/index.js';
import { addDays } from '../hr/calendar.js';
import { today, refreshHr, sid } from './common.js';
import { openConfidentialFile } from './confidential.js';
import { employeeOf } from './documents.js';
import { Asset, AssetAssignment, AssetRepair, AssetEvent } from './assets-models.js';
import {
  categoryOf, statusLabel, conditionLabel, MANUAL_MOVES, LIMITS,
} from './assets-catalog.js';
import { getAssetSettings, formOptions } from './assets-settings.js';
import {
  findAsset, recordEvent, lookups, claimFiles, releaseFiles, fileMeta, serialKey, displayName,
} from './assets-common.js';
import { shapeAsset, shapeAssignment, shapeRepair, shapeEvent, peopleOf } from './assets-shape.js';

/**
 * The register of company assets (docs/HRMS_PLAN.md H6, brief 8.1 and 8.2): registering, listing, one asset with
 * its history, editing, the manual moves of status, photographs, and the audited opener of a file. HR and the
 * Super Admin only (hrms.manage). Every state change writes a history entry AND an audit entry (recordEvent).
 */

const KIND = 'Asset';
const now = () => new Date();
const oid = (id) => new mongoose.Types.ObjectId(String(id));

/** The next asset tag of a category: AST-LAP-001, from a per-company, per-category series taken with one atomic update. */
async function nextTag(ctx, category) {
  const key = `asset:${category.code}`;
  const take = () => nextSeq(ctx.tenantId, key);
  // Two first-ever requests can both try to create the counter row: the loser simply asks again.
  const seq = await take().catch((err) => { if (err?.code === 11000) return take(); throw err; });
  return `AST-${category.code}-${String(seq).padStart(3, '0')}`;
}

/** Throws 409 naming the asset that already has this serial number. */
async function assertSerialFree(ctx, serial, exceptId) {
  if (!serial) return;
  const dup = await Asset.findOne({ tenantId: ctx.tenantId, serialKey: serialKey(serial), ...(exceptId ? { _id: { $ne: exceptId } } : {}) }).select('assetTag').lean();
  if (dup) throw ApiError.conflict(`The serial number ${serial} is already registered as ${dup.assetTag}`, { assetId: sid(dup), tag: dup.assetTag });
}

async function assertBranch(ctx, branchId) {
  if (!branchId) return;
  if (!(await Branch.exists({ tenantId: ctx.tenantId, _id: assertId(String(branchId)) }))) throw ApiError.badRequest('Branch not found');
}

function assertDates(purchaseDate, warrantyExpiry) {
  if (purchaseDate && warrantyExpiry && warrantyExpiry < purchaseDate) throw ApiError.badRequest('The warranty cannot end before the purchase date');
}

const base = async (ctx) => ({ settings: await getAssetSettings(ctx), today: today() });

// =====================================================================================================
// Register
// =====================================================================================================

/** Registers an asset: its tag comes from the category's series. `sample` marks the demo company's rows. */
export async function register(ctx, input, { sample = false } = {}) {
  const category = categoryOf(input.category);
  if (!category) throw ApiError.badRequest('Choose what kind of asset this is');
  const name = input.name || null;
  const brand = input.brand || null;
  const model = input.model || null;
  const serial = input.serial || null;
  if (!name && !brand && !model) throw ApiError.badRequest('Give the asset a name, a brand or a model, so that it can be told apart');
  if (category.needsSerial && !serial) throw ApiError.badRequest(`${category.label} needs a serial number or a service tag`);
  assertDates(input.purchaseDate, input.warrantyExpiry);
  await assertBranch(ctx, input.branchId);
  await assertSerialFree(ctx, serial);

  const _id = new mongoose.Types.ObjectId();
  const photos = await claimFiles(ctx, input.photos, { kind: KIND, id: _id });
  let asset;
  try {
    const assetTag = await nextTag(ctx, category);
    asset = await Asset.create({
      _id, tenantId: ctx.tenantId, assetTag, category: category.key, name, brand, model, serial, serialKey: serial ? serialKey(serial) : undefined,
      purchaseDate: input.purchaseDate || null, purchaseValuePaise: input.purchaseValue ?? null, warrantyExpiry: input.warrantyExpiry || null,
      location: input.location || undefined, branchId: input.branchId || null, condition: input.condition || 'good', status: 'available',
      photos: photos.map(oid), notes: input.notes || undefined, usefulLifeYears: input.usefulLifeYears ?? null, salvagePercent: input.salvagePercent ?? null,
      sample, createdBy: ctx.userId, updatedBy: ctx.userId,
    });
  } catch (err) {
    await releaseFiles(ctx, photos, { id: _id });
    if (err?.code === 11000 && /serialKey/.test(JSON.stringify(err.keyPattern || err.message))) throw ApiError.conflict(`The serial number ${serial} is already registered`);
    throw err;
  }
  await recordEvent(ctx, asset, 'registered', {
    summary: `Registered ${asset.assetTag}: ${displayName(asset)}`,
    details: { category: asset.category, condition: asset.condition, serial: asset.serial || null },
  });
  await refreshHr(ctx);
  return detail(ctx, asset);
}

// =====================================================================================================
// Reading
// =====================================================================================================

const LIST_SORTS = { tag: { assetTag: 1 }, newest: { createdAt: -1, _id: -1 }, warranty: { warrantyExpiry: 1, assetTag: 1 }, purchase: { purchaseDate: -1, assetTag: 1 }, name: { brand: 1, model: 1, assetTag: 1 } };

/** The filter of a list; also what the replacement plan and the warranty report build on. */
async function listFilter(ctx, q, { t, settings }) {
  const and = [];
  const f = { tenantId: ctx.tenantId };
  if (q.status) f.status = q.status;
  if (q.category) f.category = q.category;
  if (q.condition) f.condition = q.condition;
  if (q.branchId) f.branchId = assertId(q.branchId);
  if (q.assigneeId) f.assignedTo = assertId(q.assigneeId);
  if (q.q) {
    const rx = { $regex: escapeRegex(q.q), $options: 'i' };
    and.push({ $or: [{ assetTag: rx }, { serial: rx }, { brand: rx }, { model: rx }, { name: rx }] });
  }
  if (q.warranty === 'expiring') {
    and.push({ status: { $ne: 'retired' }, warrantyExpiry: { $gte: t, $lte: addDays(t, Math.max(...settings.warrantyAlertDays)) } });
  } else if (q.warranty === 'expired') {
    and.push({ status: { $ne: 'retired' }, warrantyExpiry: { $lt: t } });
  }
  if (q.overdue) {
    const late = await AssetAssignment.distinct('assetId', { tenantId: ctx.tenantId, open: true, status: 'active', expectedReturn: { $lt: t, $ne: null } });
    and.push({ _id: { $in: late } });
  }
  return and.length ? { ...f, $and: and } : f;
}
export { listFilter };

const emptyCounts = () => Object.fromEntries(['available', 'assigned', 'under_repair', 'missing', 'quarantine', 'retired'].map((s) => [s, 0]));

export async function statusCounts(ctx, extra = {}) {
  const rows = await Asset.aggregate([{ $match: { tenantId: ctx.tenantId, ...extra } }, { $group: { _id: '$status', n: { $sum: 1 } } }]);
  const out = emptyCounts();
  for (const r of rows) out[r._id] = r.n;
  return { ...out, total: Object.values(out).reduce((a, b) => a + b, 0) };
}

export async function list(ctx, q) {
  const ctxBase = await base(ctx);
  const filter = await listFilter(ctx, q, { t: ctxBase.today, settings: ctxBase.settings });
  const paging = parsePaging(q);
  const [items, total, counts] = await Promise.all([
    Asset.find(filter).sort(LIST_SORTS[q.sort] || LIST_SORTS.tag).skip(paging.skip).limit(paging.limit),
    Asset.countDocuments(filter),
    statusCounts(ctx),
  ]);
  const L = await lookups(ctx, { userIds: peopleOf(items), branchIds: items.map((a) => a.branchId) });
  return {
    data: { items: items.map((a) => shapeAsset(a, L, ctxBase)), counts, today: ctxBase.today, estimate: true, options: formOptions() },
    meta: pageMeta(total, paging),
  };
}

/** One asset with who holds it, its assignments, repairs and recent history. */
async function detail(ctx, asset) {
  const ctxBase = await base(ctx);
  const [assignments, repairs, events, eventTotal, photos] = await Promise.all([
    AssetAssignment.find({ tenantId: ctx.tenantId, assetId: asset._id }).sort({ assignedAt: -1, _id: -1 }).limit(20),
    AssetRepair.find({ tenantId: ctx.tenantId, assetId: asset._id }).sort({ raisedAt: -1, _id: -1 }).limit(20),
    AssetEvent.find({ tenantId: ctx.tenantId, assetId: asset._id }).sort({ at: -1, _id: -1 }).limit(50).lean(),
    AssetEvent.countDocuments({ tenantId: ctx.tenantId, assetId: asset._id }),
    fileMeta(ctx, asset.photos),
  ]);
  const L = await lookups(ctx, {
    userIds: [...peopleOf([asset], assignments, repairs), ...events.flatMap((e) => [e.by, e.userId])].filter(Boolean).map(String),
    branchIds: [asset.branchId],
  });
  const current = assignments.find((a) => a.open);
  const currentFiles = current ? {
    photosOut: await fileMeta(ctx, current.photosOut),
    photosIn: await fileMeta(ctx, current.return?.photosIn),
    signedCopy: (await fileMeta(ctx, [current.signedCopyFileId]))[0] || null,
    returnSignedCopy: (await fileMeta(ctx, [current.return?.signedCopyFileId]))[0] || null,
  } : undefined;
  return {
    ...shapeAsset(asset, L, ctxBase),
    photos,
    currentAssignment: current ? shapeAssignment(current, L, { asset, today: ctxBase.today, files: currentFiles }) : null,
    assignments: assignments.map((a) => shapeAssignment(a, L, { asset, today: ctxBase.today })),
    repairs: repairs.map((r) => shapeRepair(r, L, { asset })),
    history: events.map((e) => shapeEvent(e, L)),
    historyTotal: eventTotal,
    options: formOptions(),
  };
}

export async function get(ctx, id) {
  return detail(ctx, await findAsset(ctx, id));
}

export async function history(ctx, id, { type, page, limit }) {
  const asset = await findAsset(ctx, id);
  const filter = { tenantId: ctx.tenantId, assetId: asset._id, ...(type ? { type } : {}) };
  const paging = parsePaging({ page, limit }, { defaultLimit: 50 });
  const [rows, total] = await Promise.all([
    AssetEvent.find(filter).sort({ at: -1, _id: -1 }).skip(paging.skip).limit(paging.limit).lean(),
    AssetEvent.countDocuments(filter),
  ]);
  const L = await lookups(ctx, { userIds: rows.flatMap((e) => [e.by, e.userId]).filter(Boolean).map(String) });
  return {
    data: { asset: { id: sid(asset), tag: asset.assetTag, name: displayName(asset), status: asset.status, statusLabel: statusLabel(asset.status) }, items: rows.map((e) => shapeEvent(e, L)) },
    meta: pageMeta(total, paging),
  };
}

// =====================================================================================================
// Editing
// =====================================================================================================

/** The fields PATCH can change. The category (the tag depends on it), the status and who holds it are never edited here. */
const EDITABLE = ['name', 'brand', 'model', 'serial', 'purchaseDate', 'purchaseValue', 'warrantyExpiry', 'location', 'branchId', 'condition', 'notes', 'usefulLifeYears', 'salvagePercent'];
const SNAPSHOT = { purchaseValue: 'purchaseValuePaise' };

/** Edits an asset. A retired asset is frozen (409). An assigned asset keeps its status: only its details change. */
export async function update(ctx, id, input) {
  const asset = await findAsset(ctx, id);
  const given = EDITABLE.filter((k) => input[k] !== undefined);
  if (!given.length) throw ApiError.badRequest('Nothing to change');
  if (asset.status === 'retired') throw ApiError.conflict('A retired asset is a record of record and cannot be changed');
  const set = {};
  for (const k of given) {
    const field = SNAPSHOT[k] || k;
    const v = input[k];
    set[field] = v === '' ? null : v;
  }
  const next = { ...asset.toObject(), ...set };
  const category = categoryOf(asset.category);
  if ('serial' in set) {
    if (category.needsSerial && !set.serial) throw ApiError.badRequest(`${category.label} needs a serial number or a service tag`);
    await assertSerialFree(ctx, set.serial, asset._id);
    set.serialKey = set.serial ? serialKey(set.serial) : null;
  }
  if (!next.name && !next.brand && !next.model) throw ApiError.badRequest('An asset needs a name, a brand or a model');
  assertDates(next.purchaseDate, next.warrantyExpiry);
  if ('branchId' in set) await assertBranch(ctx, set.branchId);
  if ('warrantyExpiry' in set && set.warrantyExpiry !== asset.warrantyExpiry) set.warrantyNotified = { window: null, expiry: null, at: null };
  const unset = {};
  if ('serialKey' in set && set.serialKey === null) { delete set.serialKey; unset.serialKey = 1; } // a null would collide on the unique index: leave the field out

  const fields = Object.keys(set).filter((k) => !['serialKey', 'warrantyNotified'].includes(k));
  const before = asset.toObject();
  let saved;
  try {
    saved = await Asset.findOneAndUpdate(
      { tenantId: ctx.tenantId, _id: asset._id, status: { $ne: 'retired' } },
      { $set: { ...set, updatedBy: ctx.userId }, ...(Object.keys(unset).length ? { $unset: unset } : {}) },
      { returnDocument: 'after', runValidators: true },
    );
  } catch (err) {
    if (err?.code === 11000) throw ApiError.conflict(`The serial number ${set.serial} is already registered`);
    throw err;
  }
  if (!saved) throw ApiError.conflict('This asset was just changed or retired. Open it again.');
  const changes = diff(before, saved.toObject(), fields);
  if (changes?.condition) {
    await recordEvent(ctx, saved, 'condition_changed', {
      summary: `Changed the condition of ${saved.assetTag} from ${conditionLabel(changes.condition.from)} to ${conditionLabel(changes.condition.to)}`,
      details: { from: changes.condition.from, to: changes.condition.to }, changes: { condition: changes.condition },
    });
  }
  const other = changes ? Object.fromEntries(Object.entries(changes).filter(([k]) => k !== 'condition')) : null;
  if (other && Object.keys(other).length) {
    await recordEvent(ctx, saved, 'edited', { summary: `Changed ${Object.keys(other).join(', ')} of ${saved.assetTag}`, details: { fields: Object.keys(other) }, changes: other });
  }
  await refreshHr(ctx);
  return detail(ctx, saved);
}

// =====================================================================================================
// Moving the status by hand
// =====================================================================================================

const MOVE_REFUSED = {
  assigned: 'An assigned asset leaves its holder by recording its return, or it is marked missing',
  under_repair: 'An asset under repair is moved by its repair: complete or cancel the repair first',
  retired: 'A retired asset can never be used again',
};

/**
 * Marks an asset missing, keeping the last holder on record. An assigned asset's loan is closed as lost (claimed
 * first with one atomic update, so a return approved at the same moment and this cannot both win). Used by the
 * manual move and by an audit run that is closed with applyMissing.
 */
export async function markMissing(ctx, asset, { note, via = 'move', auditId = null } = {}) {
  const at = now();
  let assignment = null;
  if (asset.status === 'assigned') {
    assignment = await AssetAssignment.findOneAndUpdate(
      { tenantId: ctx.tenantId, _id: asset.currentAssignmentId, open: true },
      { $set: { status: 'closed', open: false, closedAt: at, closedReason: 'missing' } },
      { returnDocument: 'after' },
    );
    if (!assignment) throw ApiError.conflict('This asset was just returned or changed. Open it again.');
  }
  const holder = assignment ? (await lookups(ctx, { userIds: [assignment.userId] })).person(assignment.userId) : null;
  const res = await Asset.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: asset._id, status: asset.status, ...(assignment ? { currentAssignmentId: assignment._id } : {}) },
    {
      $set: {
        status: 'missing', missingAt: at, assignedTo: null, currentAssignmentId: null, updatedBy: ctx.userId,
        ...(assignment ? { lastAssignedTo: assignment.userId, lastAssignmentId: assignment._id } : {}),
      },
    },
    { returnDocument: 'after' },
  );
  if (!res) throw ApiError.conflict('This asset was just changed by someone else. Open it again.');
  await recordEvent(ctx, res, 'marked_missing', {
    userId: assignment?.userId || null, assignmentId: assignment?._id || null, at,
    summary: `Marked ${res.assetTag} missing${assignment ? ` (last held by ${holder?.name || 'an employee'})` : ''}${note ? `: ${note}` : ''}`,
    details: { from: asset.status, note: note || null, via, auditId: auditId ? sid(auditId) : null },
  });
  return res;
}

/** The moves HR makes by hand (MANUAL_MOVES): to quarantine, back to available (found), retired or missing, each with a note. */
export async function setStatus(ctx, id, { to, note }) {
  const asset = await findAsset(ctx, id);
  const allowed = MANUAL_MOVES[asset.status] || [];
  if (!allowed.includes(to)) {
    throw ApiError.conflict(MOVE_REFUSED[asset.status] || `A ${statusLabel(asset.status).toLowerCase()} asset can go to: ${allowed.map((s) => statusLabel(s).toLowerCase()).join(', ')}`);
  }
  if (to === 'missing') {
    const res = await markMissing(ctx, asset, { note });
    await refreshHr(ctx);
    return detail(ctx, res);
  }
  const at = now();
  const set = { status: to, updatedBy: ctx.userId, ...(asset.status === 'missing' ? { missingAt: null } : {}), ...(to === 'retired' ? { retiredAt: at, retiredReason: note } : {}) };
  const res = await Asset.findOneAndUpdate({ tenantId: ctx.tenantId, _id: asset._id, status: asset.status }, { $set: set }, { returnDocument: 'after' });
  if (!res) throw ApiError.conflict('This asset was just changed by someone else. Open it again.');
  const type = to === 'retired' ? 'retired' : asset.status === 'missing' ? 'found' : 'moved';
  const verb = { retired: 'Retired', found: 'Found', moved: 'Moved' }[type];
  await recordEvent(ctx, res, type, {
    userId: asset.status === 'missing' ? asset.lastAssignedTo : null, at,
    summary: `${verb} ${res.assetTag}: ${statusLabel(asset.status)} to ${statusLabel(to)}. ${note}`,
    details: { from: asset.status, to, note },
    changes: { status: { from: asset.status, to } },
  });
  await refreshHr(ctx);
  return detail(ctx, res);
}

// =====================================================================================================
// Photographs and files
// =====================================================================================================

export async function addPhotos(ctx, id, fileIds) {
  const asset = await findAsset(ctx, id);
  if (asset.status === 'retired') throw ApiError.conflict('A retired asset is a record of record and cannot be changed');
  if ((asset.photos || []).length + new Set(fileIds).size > LIMITS.photos) throw ApiError.badRequest(`An asset holds up to ${LIMITS.photos} photographs`);
  const claimed = await claimFiles(ctx, fileIds, { kind: KIND, id: asset._id });
  // The limit is part of the update itself (`photos.<limit - n>` must not exist: the list has at most limit - n entries), so two requests
  // that each passed the check above cannot both add their files; a retirement in between is refused the same way.
  const saved = await Asset.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: asset._id, status: { $ne: 'retired' }, [`photos.${LIMITS.photos - claimed.length}`]: { $exists: false } },
    { $push: { photos: { $each: claimed.map(oid) } }, $set: { updatedBy: ctx.userId } },
    { returnDocument: 'after' },
  );
  if (!saved) {
    await releaseFiles(ctx, claimed, { id: asset._id });
    const now = await Asset.findOne({ tenantId: ctx.tenantId, _id: asset._id }).select('status').lean();
    if (now?.status === 'retired') throw ApiError.conflict('A retired asset is a record of record and cannot be changed');
    throw ApiError.badRequest(`An asset holds up to ${LIMITS.photos} photographs`);
  }
  await recordEvent(ctx, saved, 'edited', { summary: `Added ${claimed.length} photograph${claimed.length === 1 ? '' : 's'} to ${saved.assetTag}`, details: { photosAdded: claimed.length } });
  await refreshHr(ctx);
  return detail(ctx, saved);
}

export async function removePhoto(ctx, id, fileId) {
  const asset = await findAsset(ctx, id);
  if (asset.status === 'retired') throw ApiError.conflict('A retired asset is a record of record and cannot be changed');
  const fid = assertId(String(fileId));
  const saved = await Asset.findOneAndUpdate({ tenantId: ctx.tenantId, _id: asset._id, photos: fid }, { $pull: { photos: fid }, $set: { updatedBy: ctx.userId } }, { returnDocument: 'after' });
  if (!saved) throw ApiError.notFound('Photograph not found');
  await FileObject.updateOne({ tenantId: ctx.tenantId, _id: fid }, { $set: { deletedAt: now(), deletedBy: ctx.userId } });
  await recordEvent(ctx, saved, 'edited', { summary: `Removed a photograph from ${saved.assetTag}`, details: { photoRemoved: true } });
  await refreshHr(ctx);
  return detail(ctx, saved);
}

/** Does this file belong to the asset (its photographs, or a photograph or signed scan of one of its assignments, a return that was sent back included)? */
async function fileBelongs(ctx, asset, fileId) {
  if ((asset.photos || []).some((p) => String(p) === String(fileId))) return true;
  const fid = assertId(String(fileId));
  return Boolean(await AssetAssignment.exists({
    tenantId: ctx.tenantId, assetId: asset._id,
    $or: [{ photosOut: fid }, { 'return.photosIn': fid }, { signedCopyFileId: fid }, { 'return.signedCopyFileId': fid }, { 'rejections.inspection.photosIn': fid }, { 'rejections.inspection.signedCopyFileId': fid }],
  }));
}

/** A five-minute link to one file of an asset, through the audited opener (the audit entry is written first). */
export async function openFile(ctx, id, fileId) {
  const asset = await findAsset(ctx, id);
  if (!(await fileBelongs(ctx, asset, fileId))) throw ApiError.notFound('File not found');
  return openConfidentialFile(ctx, fileId, { entity: KIND, entityId: asset._id, action: 'hrms.asset.file', summary: `Opened a file of ${asset.assetTag}` });
}

// =====================================================================================================
// One employee's assets
// =====================================================================================================

/** What HR sees of one employee: the assets they hold now, the ones they last held that are now missing, and the history of what they have had. */
export async function employeeAssets(ctx, userId, { page, limit } = {}) {
  const user = await employeeOf(ctx, userId);
  const ctxBase = await base(ctx);
  const paging = parsePaging({ page, limit });
  const [open, lost, closed, closedTotal] = await Promise.all([
    AssetAssignment.find({ tenantId: ctx.tenantId, userId: user._id, open: true }).sort({ assignedAt: -1 }),
    Asset.find({ tenantId: ctx.tenantId, lastAssignedTo: user._id, status: 'missing' }).sort({ missingAt: -1 }),
    AssetAssignment.find({ tenantId: ctx.tenantId, userId: user._id, open: false }).sort({ assignedAt: -1, _id: -1 }).skip(paging.skip).limit(paging.limit),
    AssetAssignment.countDocuments({ tenantId: ctx.tenantId, userId: user._id, open: false }),
  ]);
  const assetIds = [...new Set([...open, ...closed].map((a) => String(a.assetId)))];
  const assets = await Asset.find({ tenantId: ctx.tenantId, _id: { $in: assetIds } });
  const byId = new Map(assets.map((a) => [String(a._id), a]));
  const L = await lookups(ctx, { userIds: [user._id, ...peopleOf(lost, [...open, ...closed])].map(String), branchIds: [user.branchId, ...lost.map((a) => a.branchId)] });
  return {
    data: {
      employee: { ...L.person(user._id), branch: L.branch(user.branchId), status: user.status },
      current: open.map((a) => shapeAssignment(a, L, { asset: byId.get(String(a.assetId)), today: ctxBase.today })),
      missing: lost.map((a) => shapeAsset(a, L, ctxBase)),
      history: closed.map((a) => shapeAssignment(a, L, { asset: byId.get(String(a.assetId)), today: ctxBase.today })),
      counts: { holding: open.length, missing: lost.length, returned: closedTotal },
      estimate: true,
    },
    meta: pageMeta(closedTotal, paging),
  };
}
