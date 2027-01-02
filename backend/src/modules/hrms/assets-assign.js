import mongoose from 'mongoose';
import { User } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { logger } from '../../utils/logger.js';
import { parsePaging, pageMeta, escapeRegex } from '../../utils/query.js';
import { unprocessable } from './refuse.js';
import { Branch } from '../branches/index.js';
import { HrProfile } from '../hr/models.js';
import { today, ymdIST, refreshHr, sid } from './common.js';
import { openVersion, saveGeneratedPdf, employeeOf } from './documents.js';
import { getLettersSettings } from './documents-settings.js';
import { Asset, AssetAssignment, AssetRepair } from './assets-models.js';
import {
  conditionRank, conditionLabel, outcomeLabel, statusForOutcome, statusLabel, niceDay, SCAN_MIME, LIMITS,
} from './assets-catalog.js';
import { getAssetSettings } from './assets-settings.js';
import {
  findAsset, findAssignment, activeEmployee, recordEvent, lookups, claimFiles, releaseFiles, fileMeta, tellManagers, cleanNames, serialKey, isSuperAdmin,
} from './assets-common.js';
import { shapeAssignment, peopleOf } from './assets-shape.js';
import { renderAssetFormPdf } from './assets-pdf.js';
import { openRepair } from './assets-repair.js';

/**
 * Assignment, handover and return (docs/HRMS_PLAN.md H6, brief 8.3 to 8.5). HR and the Super Admin only: the employee
 * has no asset page, so every step is HR recording what happened with the person in front of them.
 *
 *  - ASSIGN: one atomic update (`status: 'available'` in the filter), so two people assigning the same asset at the same
 *    moment cannot both win (the loser gets 409). The employee must be an active internal employee of the company.
 *    A handover form (PDF) is made and stored in the employee's vault (type 'other', "Asset handover AST-LAP-001");
 *    HR prints it, the employee signs it, HR records that (ACKNOWLEDGE: the signed scan, or a note when there is none).
 *  - RETURN: HR inspects the asset against the handover condition and records it (RECORD), which makes a return form
 *    in the vault. The assignment waits (`return_pending`) until a person OTHER than the one who recorded it approves
 *    it, unless that person is the Super Admin. Approval moves the asset to the chosen outcome (available, repair,
 *    quarantine, retired, missing).
 */

const now = () => new Date();
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const FORM_NOTE = 'The terms printed on the form are generic wording, not legal advice. Have them reviewed by your own adviser, or write your own in the asset settings.';

// ---------- The forms (PDF, in the employee's vault) ----------

async function employeeFacts(ctx, user) {
  const [profile, branch] = await Promise.all([
    HrProfile.findOne({ tenantId: ctx.tenantId, userId: user._id }).select('employeeCode').lean(),
    user.branchId ? Branch.findOne({ tenantId: ctx.tenantId, _id: user.branchId }).select('name').lean() : null,
  ]);
  return { name: user.name, title: user.title || null, employeeCode: profile?.employeeCode || null, branch: branch ? { name: branch.name } : null };
}

/**
 * Makes the handover form (or the return form) and stores it through the documents service in the employee's vault
 * (`saveGeneratedPdf`, type 'other'; making it again adds a version). Never throws: the assignment or the return it
 * belongs to is already recorded, so a form that cannot be made (a name the PDF font cannot print) is reported
 * ({ stored: false, reason }) and made again later.
 */
async function storeForm(ctx, kind, assignment, asset) {
  try {
    const user = await employeeOf(ctx, assignment.userId);
    const [employee, letters, settings] = await Promise.all([employeeFacts(ctx, user), getLettersSettings(ctx), getAssetSettings(ctx)]);
    const buffer = await renderAssetFormPdf(ctx, {
      kind, asset, employee, assignment, terms: settings.handoverTerms,
      signatory: letters.signatoryName ? { name: letters.signatoryName, title: letters.signatoryTitle } : null,
    });
    const existing = kind === 'return' ? assignment.return?.formDocumentId : assignment.handoverDocumentId;
    const saved = await saveGeneratedPdf(ctx, {
      userId: user._id, type: 'other', title: `Asset ${kind} ${asset.assetTag}`, buffer, source: 'generated', status: 'approved',
      ...(existing ? { documentId: existing } : {}), note: `${kind === 'return' ? 'Return' : 'Handover'} form of ${asset.assetTag}`,
    });
    await AssetAssignment.updateOne({ tenantId: ctx.tenantId, _id: assignment._id }, { $set: { [kind === 'return' ? 'return.formDocumentId' : 'handoverDocumentId']: saved.id } });
    return { stored: true, documentId: saved.id, version: saved.currentVersion, note: FORM_NOTE };
  } catch (err) {
    // Only a message written for people (an ApiError: a name the PDF font cannot print, a missing signatory) goes to the client. Anything else (a database
    // or file-system error, a bug) is logged with its detail and told in general words: its message can name a collection, a path or a query.
    const known = err instanceof ApiError;
    if (known) logger.warn({ err, assignment: String(assignment._id), kind }, 'asset form not stored');
    else logger.error({ err, assignment: String(assignment._id), kind }, 'asset form not stored: unexpected error');
    return { stored: false, reason: known && err.message ? err.message : 'The form could not be made', note: 'The step itself is recorded. Make the form again once this is put right.' };
  }
}

/** Makes the form again (a new version in the vault), for an assignment whose form was never stored or must be redone. */
export async function makeForm(ctx, id, { stage = 'handover' } = {}) {
  const a = await findAssignment(ctx, id);
  if (stage === 'return' && !a.return) throw ApiError.conflict('No return has been recorded for this assignment yet');
  const asset = await findAsset(ctx, a.assetId);
  const form = await storeForm(ctx, stage, a, asset);
  if (!form.stored) throw ApiError.badRequest(form.reason);
  await recordEvent(ctx, asset, 'edited', { userId: a.userId, assignmentId: a._id, summary: `Made the ${stage} form of ${asset.assetTag} again (version ${form.version})`, details: { stage, version: form.version } });
  return { ...(await getAssignment(ctx, id)), form };
}

/** The audited, five-minute link to the form (the document opener writes the audit entry and the document's access log first). */
export async function openForm(ctx, id, { stage = 'handover' } = {}) {
  const a = await findAssignment(ctx, id);
  const docId = stage === 'return' ? a.return?.formDocumentId : a.handoverDocumentId;
  if (!docId) throw ApiError.notFound(`No ${stage} form has been stored for this assignment. Make it again.`);
  const opened = await openVersion(ctx, String(docId), { mode: 'view' });
  return { ...opened, assignmentId: sid(a), stage };
}

// ---------- Reading ----------

/** The rejected inspections of an assignment with the metadata of their photographs and signed copies (never a link). */
async function rejectedFiles(ctx, a) {
  const ids = (a.rejections || []).flatMap((r) => [...(r.inspection?.photosIn || []), r.inspection?.signedCopyFileId]).filter(Boolean);
  const meta = new Map((await fileMeta(ctx, ids)).map((f) => [f.id, f]));
  return (a.rejections || []).map((r) => ({
    at: r.at,
    photosIn: (r.inspection?.photosIn || []).map((i) => meta.get(String(i))).filter(Boolean),
    signedCopy: r.inspection?.signedCopyFileId ? meta.get(String(r.inspection.signedCopyFileId)) || null : null,
  }));
}

async function assetsOf(ctx, assignments) {
  const rows = await Asset.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(assignments.map((a) => String(a.assetId)))] } });
  return new Map(rows.map((a) => [sid(a), a]));
}

/** One assignment with the asset, the people and the metadata of its photographs and signed scans. */
export async function getAssignment(ctx, id) {
  const a = await findAssignment(ctx, id);
  const [asset, photosOut, photosIn, signedCopy, returnSignedCopy, rejected] = await Promise.all([
    Asset.findOne({ tenantId: ctx.tenantId, _id: a.assetId }),
    fileMeta(ctx, a.photosOut), fileMeta(ctx, a.return?.photosIn), fileMeta(ctx, [a.signedCopyFileId]), fileMeta(ctx, [a.return?.signedCopyFileId]), rejectedFiles(ctx, a),
  ]);
  const L = await lookups(ctx, { userIds: peopleOf([], [a]) });
  return shapeAssignment(a, L, { asset, today: today(), files: { photosOut, photosIn, signedCopy: signedCopy[0] || null, returnSignedCopy: returnSignedCopy[0] || null, rejected } });
}

export async function listAssignments(ctx, { status, userId, assetId, overdue, unacknowledged, q, page, limit }) {
  const t = today();
  const filter = { tenantId: ctx.tenantId };
  if (status) filter.status = status;
  if (userId) filter.userId = assertId(userId);
  if (assetId) filter.assetId = assertId(assetId);
  if (overdue) Object.assign(filter, { status: 'active', expectedReturn: { $lt: t, $ne: null } });
  if (unacknowledged) Object.assign(filter, { open: true, acknowledgedAt: null });
  if (q) {
    const rx = { $regex: escapeRegex(q), $options: 'i' };
    // Every person whose name matches (ids only): a cap here would drop the others' assignments from the list AND from its total, silently.
    const people = await User.find({ tenantId: ctx.tenantId, name: rx, tradePartnerId: null }).select('_id').lean();
    filter.$or = [{ assetTag: rx }, { userId: { $in: people.map((p) => p._id) } }];
  }
  const paging = parsePaging({ page, limit });
  const [items, total, open, pending, unack, late] = await Promise.all([
    AssetAssignment.find(filter).sort({ assignedAt: -1, _id: -1 }).skip(paging.skip).limit(paging.limit),
    AssetAssignment.countDocuments(filter),
    AssetAssignment.countDocuments({ tenantId: ctx.tenantId, open: true }),
    AssetAssignment.countDocuments({ tenantId: ctx.tenantId, status: 'return_pending' }),
    AssetAssignment.countDocuments({ tenantId: ctx.tenantId, open: true, acknowledgedAt: null }),
    AssetAssignment.countDocuments({ tenantId: ctx.tenantId, status: 'active', expectedReturn: { $lt: t, $ne: null } }),
  ]);
  const byAsset = await assetsOf(ctx, items);
  const L = await lookups(ctx, { userIds: peopleOf([], items) });
  return {
    data: { items: items.map((a) => shapeAssignment(a, L, { asset: byAsset.get(String(a.assetId)), today: t })), counts: { holding: open, returnPending: pending, unacknowledged: unack, overdue: late }, today: t },
    meta: pageMeta(total, paging),
  };
}

// ---------- Assigning ----------

const NOT_AVAILABLE = {
  retired: 'A retired asset can never be assigned',
  under_repair: 'This asset is under repair. Complete or cancel the repair first.',
  missing: 'This asset is marked missing. Mark it found before assigning it.',
  quarantine: 'This asset is in quarantine. Release it before assigning it.',
};

/** Why an asset that was not available when the atomic update ran cannot be assigned (it was read again to say so). */
async function refusal(ctx, assetId) {
  const a = await Asset.findOne({ tenantId: ctx.tenantId, _id: assetId });
  if (!a) return ApiError.notFound('Asset not found');
  if (a.status === 'assigned') {
    const holder = a.assignedTo ? (await lookups(ctx, { userIds: [a.assignedTo] })).person(a.assignedTo) : null;
    return ApiError.conflict(`${a.assetTag} is already assigned${holder ? ` to ${holder.name}` : ''}`, { status: a.status });
  }
  return ApiError.conflict(NOT_AVAILABLE[a.status] || 'This asset was just changed by someone else. Open it again.', { status: a.status });
}

/**
 * Gives an available asset to an active employee (service of the route; also used for a temporary replacement).
 * The state change is one atomic update, so of two assignments at the same moment exactly one wins.
 * Returns the assignment as HR reads it, with `handoverForm` saying whether the form was stored in the vault.
 */
export async function assign(ctx, assetId, input, { repairId = null } = {}) {
  const asset = await findAsset(ctx, assetId); // 404 for another company's asset, before the employee is looked at
  const employee = await activeEmployee(ctx, input.userId);
  const conditionOut = input.conditionOut || asset.condition;
  const accessories = cleanNames(input.accessories);
  const t = today();
  if (input.expectedReturn && input.expectedReturn < t) throw ApiError.badRequest('The expected return cannot be in the past');
  const assignmentId = new mongoose.Types.ObjectId();
  const at = now();

  const flipped = await Asset.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: asset._id, status: 'available' },
    { $set: { status: 'assigned', assignedTo: employee._id, currentAssignmentId: assignmentId, condition: conditionOut, updatedBy: ctx.userId } },
    { returnDocument: 'after' },
  );
  if (!flipped) throw await refusal(ctx, asset._id);

  const undo = () => Asset.updateOne(
    { tenantId: ctx.tenantId, _id: asset._id, currentAssignmentId: assignmentId },
    { $set: { status: 'available', assignedTo: null, currentAssignmentId: null, condition: asset.condition } },
  );
  let photos = [];
  let a;
  try {
    photos = await claimFiles(ctx, input.photos, { kind: 'AssetAssignment', id: assignmentId });
    a = await AssetAssignment.create({
      _id: assignmentId, tenantId: ctx.tenantId, assetId: asset._id, assetTag: asset.assetTag, userId: employee._id, assignedAt: at, assignedOn: ymdIST(at), assignedBy: ctx.userId,
      conditionOut, accessoriesOut: accessories, photosOut: photos.map(oid), expectedReturn: input.expectedReturn || null, note: input.note || undefined,
      status: 'active', open: true, repairId, sample: Boolean(asset.sample),
    });
  } catch (err) {
    await releaseFiles(ctx, photos, { id: assignmentId });
    await undo();
    throw err;
  }
  await recordEvent(ctx, flipped, 'assigned', {
    userId: employee._id, assignmentId, at,
    summary: `Assigned ${flipped.assetTag} to ${employee.name}${input.expectedReturn ? ` (expected back ${niceDay(input.expectedReturn)})` : ''}${repairId ? ' as a temporary replacement' : ''}`,
    details: { conditionOut, expectedReturn: input.expectedReturn || null, accessories: accessories.length, photos: photos.length, repairId: repairId ? sid(repairId) : null },
  });
  if (conditionOut !== asset.condition) {
    await recordEvent(ctx, flipped, 'condition_changed', {
      userId: employee._id, assignmentId, at, summary: `Condition of ${flipped.assetTag} recorded at handover: ${conditionLabel(asset.condition)} to ${conditionLabel(conditionOut)}`,
      details: { from: asset.condition, to: conditionOut }, changes: { condition: { from: asset.condition, to: conditionOut } },
    });
  }
  const form = await storeForm(ctx, 'handover', a, flipped);
  await refreshHr(ctx);
  const out = await getAssignment(ctx, sid(a));
  return { ...out, handoverForm: form };
}

/** A temporary replacement for an asset in repair: another available asset to the person who held the repaired one. One per repair. */
export async function issueReplacement(ctx, repairId, { assetId, expectedReturn }) {
  const repair = await AssetRepair.findOne({ tenantId: ctx.tenantId, _id: assertId(String(repairId)) });
  if (!repair) throw ApiError.notFound('Repair not found');
  if (!repair.open) throw ApiError.conflict(`This repair is already ${repair.status}`);
  if (repair.previousStatus !== 'assigned' || !repair.previousAssigneeId) throw ApiError.conflict('The asset was not with an employee, so there is nobody to give a replacement to');
  if (String(assetId) === String(repair.assetId)) throw ApiError.badRequest('Choose another asset as the replacement');
  const claimed = await AssetRepair.findOneAndUpdate({ tenantId: ctx.tenantId, _id: repair._id, open: true, temporaryReplacementAssetId: null }, { $set: { temporaryReplacementAssetId: assertId(String(assetId)) } }, { returnDocument: 'after' });
  if (!claimed) throw ApiError.conflict('This repair already has a temporary replacement');
  let out;
  try {
    out = await assign(ctx, assetId, { userId: String(repair.previousAssigneeId), expectedReturn, note: `Temporary replacement for ${repair.assetTag}` }, { repairId: repair._id });
  } catch (err) {
    await AssetRepair.updateOne({ tenantId: ctx.tenantId, _id: repair._id }, { $set: { temporaryReplacementAssetId: null } });
    throw err;
  }
  await AssetRepair.updateOne({ tenantId: ctx.tenantId, _id: repair._id }, { $set: { temporaryAssignmentId: assertId(out.id) } });
  const repaired = await findAsset(ctx, repair.assetId);
  await recordEvent(ctx, repaired, 'edited', {
    userId: repair.previousAssigneeId, assignmentId: repair.assignmentId,
    summary: `${out.asset.tag} was issued as a temporary replacement while ${repaired.assetTag} is repaired`, details: { repairId: sid(repair), replacementAssetId: sid(assetId) },
  });
  return out;
}

// ---------- The employee's signed copy ----------

/**
 * Records that the employee acknowledged the printed form: HR uploads the signed scan (purpose hr.asset: the caller's
 * own upload, a PDF or a picture, not on any record yet) and sends its id, or records the acknowledgment without a scan
 * and says why in a note (audited as such). Once only: a record of record is not overwritten. `stage` is the handover
 * form or the return form.
 */
export async function acknowledge(ctx, id, { stage, fileId, note }) {
  const a = await findAssignment(ctx, id);
  if (stage === 'return' && !a.return) throw ApiError.conflict('No return has been recorded for this assignment yet');
  const done = stage === 'return' ? a.return.acknowledgedAt : a.acknowledgedAt;
  if (done) throw ApiError.conflict(`The ${stage} form has already been acknowledged`);
  const reason = String(note || '').trim();
  if (!fileId && reason.length < 3) throw ApiError.badRequest('Upload the signed copy, or say in a note why there is none (for example: the employee is on leave and will sign on return)');
  const asset = await findAsset(ctx, a.assetId);
  const mode = fileId ? 'signed_copy' : 'recorded';
  const claimed = fileId ? await claimFiles(ctx, [fileId], { kind: 'AssetAssignment', id: a._id }, { max: 1, mimes: SCAN_MIME, what: 'scan', verify: true }) : [];
  const p = stage === 'return' ? 'return.' : '';
  const at = now();
  const res = await AssetAssignment.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: a._id, [`${p}acknowledgedAt`]: null, ...(stage === 'return' ? { 'return.outcome': { $exists: true } } : {}) },
    {
      $set: {
        [`${p}acknowledgedAt`]: at, [`${p}acknowledgedBy`]: ctx.userId, [`${p}acknowledgementMode`]: mode,
        ...(reason ? { [`${p}acknowledgementNote`]: reason } : {}), ...(claimed.length ? { [`${p}signedCopyFileId`]: oid(claimed[0]) } : {}),
      },
    },
    { returnDocument: 'after' },
  );
  if (!res) {
    await releaseFiles(ctx, claimed, { id: a._id });
    throw ApiError.conflict(`The ${stage} form has already been acknowledged`);
  }
  const employee = (await lookups(ctx, { userIds: [a.userId] })).person(a.userId);
  await recordEvent(ctx, asset, 'acknowledged', {
    userId: a.userId, assignmentId: a._id, at,
    summary: mode === 'signed_copy'
      ? `Recorded the signed ${stage} form of ${asset.assetTag} from ${employee?.name || 'the employee'}`
      : `Recorded that ${employee?.name || 'the employee'} acknowledged the ${stage} of ${asset.assetTag} WITHOUT a signed copy: ${reason}`,
    details: { stage, mode, note: reason || null },
  });
  await refreshHr(ctx);
  return getAssignment(ctx, id);
}

// ---------- Returning ----------

/**
 * The inspection of a returned asset against its handover condition. The accessories handed over are checked off
 * (the ones not given back are worked out, never typed), the serial number is verified, and a change for the worse
 * (or anything missing or damaged, or a serial that does not match, or an asset reported missing) needs a few words.
 */
function inspection(asset, a, body) {
  const lost = body.outcome === 'missing';
  const out = a.accessoriesOut || [];
  const known = new Map(out.map((n) => [n.toLowerCase(), n]));
  const given = lost ? [] : cleanNames(body.accessoriesReturned);
  const unknown = given.filter((n) => !known.has(n.toLowerCase()));
  if (unknown.length) throw ApiError.badRequest(`Not on the handover list: ${unknown.join(', ')}`);
  const returned = given.map((n) => known.get(n.toLowerCase()));
  const missing = out.filter((n) => !returned.includes(n));
  const damaged = lost ? [] : cleanNames(body.damaged);
  if (!lost && !body.conditionIn) throw ApiError.badRequest('Record the condition the asset came back in');
  let serialVerified = null;
  const serialSeen = body.serialSeen || undefined;
  if (asset.serial && !lost) {
    if (serialSeen) serialVerified = serialKey(serialSeen) === asset.serialKey;
    else if (body.serialVerified !== undefined) serialVerified = body.serialVerified;
    else throw ApiError.badRequest('Check the serial number: type the one printed on the asset, or confirm that it matches');
  }
  const worse = !lost && conditionRank(body.conditionIn) > conditionRank(a.conditionOut);
  const note = String(body.note || '').trim();
  if ((lost || worse || damaged.length || missing.length || serialVerified === false) && note.length < 3) {
    throw ApiError.badRequest(lost ? 'Say when and how it was lost' : 'Say what changed: the asset came back worse, or something is missing or damaged, or the serial number does not match');
  }
  checkOutcome(body.outcome, { conditionIn: body.conditionIn, damaged });
  return {
    conditionIn: lost ? null : body.conditionIn, accessoriesReturned: returned, missing, damaged, serialVerified, serialSeen, note: note || undefined, outcome: body.outcome,
  };
}

/** A damaged asset does not go straight back to available stock: it is repaired, kept apart or retired. */
function checkOutcome(outcome, { conditionIn, damaged }) {
  if (outcome === 'available' && (conditionIn === 'damaged' || (damaged || []).length)) {
    throw ApiError.badRequest('A damaged asset cannot go straight back to available stock: choose repair, quarantine or retire');
  }
}

/** Records a return (the inspection). The asset stays with the assignment until another person approves it. */
export async function recordReturn(ctx, id, body) {
  const a = await findAssignment(ctx, id);
  if (a.status === 'return_pending') throw ApiError.conflict('A return has already been recorded and is waiting for approval');
  if (a.status === 'closed') throw ApiError.conflict('This asset has already been returned');
  const asset = await findAsset(ctx, a.assetId);
  if (asset.status === 'under_repair') throw ApiError.conflict('This asset is under repair. Complete or cancel the repair before recording its return.');
  const ins = inspection(asset, a, body);
  const photosIn = await claimFiles(ctx, body.photos, { kind: 'AssetAssignment', id: a._id });
  const at = now();
  const res = await AssetAssignment.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: a._id, status: 'active' },
    { $set: { status: 'return_pending', returnedAt: at, return: { ...ins, photosIn: photosIn.map(oid), recordedBy: ctx.userId, recordedAt: at } } },
    { returnDocument: 'after' },
  );
  if (!res) {
    await releaseFiles(ctx, photosIn, { id: a._id });
    throw ApiError.conflict('This assignment was just changed by someone else. Open it again.');
  }
  const employee = (await lookups(ctx, { userIds: [a.userId] })).person(a.userId);
  const worse = ins.conditionIn && conditionRank(ins.conditionIn) > conditionRank(a.conditionOut);
  await recordEvent(ctx, asset, 'return_recorded', {
    userId: a.userId, assignmentId: a._id, at,
    summary: `Recorded the return of ${asset.assetTag} from ${employee?.name || 'the employee'}: ${ins.conditionIn ? `${conditionLabel(a.conditionOut)} out, ${conditionLabel(ins.conditionIn)} back` : 'reported missing'}; proposed: ${outcomeLabel(ins.outcome)}`,
    details: { conditionOut: a.conditionOut, conditionIn: ins.conditionIn, worse: Boolean(worse), missing: ins.missing, damaged: ins.damaged, serialVerified: ins.serialVerified, outcome: ins.outcome },
  });
  const form = await storeForm(ctx, 'return', res, asset);
  const told = await tellManagers(ctx, { type: 'hrms.asset.return', title: 'A returned asset waits for approval', body: asset.assetTag, link: `/hrms/assets?assignment=${sid(res)}` }, { except: ctx.userId });
  await refreshHr(ctx);
  return { ...(await getAssignment(ctx, sid(res))), returnForm: form, approval: { by: 'another HR person or the Super Admin', notified: told } };
}

/**
 * The approver is neither the person who recorded the return nor the one who is giving the asset back (an HR person
 * can hold an asset too), unless that person is the Super Admin.
 */
function assertMayApprove(ctx, a) {
  if (isSuperAdmin(ctx)) return;
  if (String(a.return?.recordedBy) === String(ctx.userId)) {
    throw ApiError.forbidden('The person who recorded a return cannot approve it. Ask another HR person or the Super Admin.');
  }
  if (String(a.userId) === String(ctx.userId)) {
    throw ApiError.forbidden('You hold this asset yourself, so you cannot approve its return. Ask another HR person or the Super Admin.');
  }
}

/**
 * Approves a recorded return and moves the asset to its outcome. The assignment is claimed first with one atomic
 * update on `return_pending`, so two approvals (or an approval and a rejection) cannot both win. An outcome of
 * `repair` opens a repair request; `missing` keeps the last holder on record; the condition found at return becomes the asset's.
 */
export async function approveReturn(ctx, id, { outcome, note } = {}) {
  const a = await findAssignment(ctx, id);
  if (a.status !== 'return_pending') throw ApiError.conflict(a.status === 'closed' ? 'This return has already been approved' : 'No return is waiting for approval on this assignment');
  assertMayApprove(ctx, a);
  const r = a.return;
  const final = outcome || r.outcome;
  checkOutcome(final, { conditionIn: r.conditionIn, damaged: r.damaged });
  // Changing what the inspection proposed is a decision of its own: the reason is written down, on the server (the screen asks too, but a request that skips the screen is the one that matters).
  if (outcome && outcome !== r.outcome && String(note || '').trim().length < LIMITS.approvalNoteChanged) {
    throw unprocessable('note', `Say why you change the outcome from "${outcomeLabel(r.outcome)}" to "${outcomeLabel(outcome)}" (a note of at least ${LIMITS.approvalNoteChanged} letters).`);
  }
  if (r.serialVerified === false && !(note && note.trim().length >= LIMITS.approvalNoteMismatch)) throw ApiError.badRequest('The serial number did not match. Say in a note why you approve this return.');
  const asset = await findAsset(ctx, a.assetId);
  const at = now();
  const closed = await AssetAssignment.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: a._id, status: 'return_pending' },
    {
      $set: {
        status: 'closed', open: false, closedAt: at, closedReason: final === 'missing' ? 'missing' : 'returned',
        'return.outcome': final, 'return.approvedBy': ctx.userId, 'return.approvedAt': at, ...(note ? { 'return.approvalNote': note } : {}),
      },
    },
    { returnDocument: 'after' },
  );
  if (!closed) throw ApiError.conflict('This return was just approved or sent back by someone else. Open it again.');
  const status = statusForOutcome(final);
  const res = await Asset.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: asset._id, currentAssignmentId: a._id },
    {
      $set: {
        status, assignedTo: null, currentAssignmentId: null, lastAssignedTo: a.userId, lastAssignmentId: a._id, updatedBy: ctx.userId,
        ...(r.conditionIn ? { condition: r.conditionIn } : {}),
        ...(final === 'missing' ? { missingAt: at } : {}),
        ...(final === 'retired' ? { retiredAt: at, retiredReason: `Retired when returned${note ? `: ${note}` : ''}`.slice(0, LIMITS.reason) } : {}),
      },
    },
    { returnDocument: 'after' },
  );
  if (!res) {
    // Someone moved the asset in the meantime: put the return back to waiting rather than leave the two records disagreeing.
    await AssetAssignment.updateOne({ tenantId: ctx.tenantId, _id: a._id }, { $set: { status: 'return_pending', open: true, closedAt: null, closedReason: null, 'return.outcome': r.outcome, 'return.approvedBy': null, 'return.approvedAt': null } });
    throw ApiError.conflict('The asset was changed by someone else while this return was being approved. Open it again.');
  }
  const employee = (await lookups(ctx, { userIds: [a.userId] })).person(a.userId);
  await recordEvent(ctx, res, 'return_approved', {
    userId: a.userId, assignmentId: a._id, at,
    summary: `Approved the return of ${res.assetTag} from ${employee?.name || 'the employee'}: ${outcomeLabel(final)}${note ? `. ${note}` : ''}`,
    details: { outcome: final, proposed: r.outcome, status, conditionIn: r.conditionIn || null }, changes: { status: { from: 'assigned', to: status } },
  });
  let repair = null;
  if (final === 'repair') {
    repair = await openRepair(ctx, res, {
      issue: `Returned by ${employee?.name || 'the employee'}${r.conditionIn ? ` in ${conditionLabel(r.conditionIn).toLowerCase()} condition` : ''}${r.note ? `: ${r.note}` : ''}`.slice(0, LIMITS.issue),
      previousStatus: 'available', previousAssigneeId: null, assignmentId: a._id,
    });
  } else if (final === 'missing') {
    await recordEvent(ctx, res, 'marked_missing', { userId: a.userId, assignmentId: a._id, at, summary: `${res.assetTag} was reported missing on its return by ${employee?.name || 'the employee'}`, details: { via: 'return' } });
  } else if (final === 'retired') {
    await recordEvent(ctx, res, 'retired', { userId: a.userId, assignmentId: a._id, at, summary: `${res.assetTag} was retired when it was returned`, details: { via: 'return' } });
  }
  if (r.conditionIn && r.conditionIn !== asset.condition) {
    await recordEvent(ctx, res, 'condition_changed', {
      userId: a.userId, assignmentId: a._id, at, summary: `Condition of ${res.assetTag} found at return: ${conditionLabel(asset.condition)} to ${conditionLabel(r.conditionIn)}`,
      details: { from: asset.condition, to: r.conditionIn }, changes: { condition: { from: asset.condition, to: r.conditionIn } },
    });
  }
  await refreshHr(ctx);
  const out = await getAssignment(ctx, id);
  return { ...out, assetStatus: { status: res.status, label: statusLabel(res.status) }, repairId: repair ? sid(repair) : null, returnAcknowledged: out.return?.acknowledgement?.acknowledged || false };
}

/** Sends a recorded return back (it was wrong, or the asset is not as recorded): the assignment is active again and the return can be recorded afresh. */
export async function rejectReturn(ctx, id, { reason }) {
  const a = await findAssignment(ctx, id);
  if (a.status !== 'return_pending') throw ApiError.conflict('No return is waiting for approval on this assignment');
  const asset = await findAsset(ctx, a.assetId);
  const res = await AssetAssignment.findOneAndUpdate(
    // The inspection is kept with the rejection (read just now: the filter fails when its acknowledgment changed since).
    { tenantId: ctx.tenantId, _id: a._id, status: 'return_pending', 'return.acknowledgedAt': a.return.acknowledgedAt ?? null },
    { $set: { status: 'active', returnedAt: null }, $unset: { return: 1 }, $push: { rejections: { at: now(), by: ctx.userId, recordedBy: a.return.recordedBy, reason, inspection: a.toObject().return } } },
    { returnDocument: 'after' },
  );
  if (!res) throw ApiError.conflict('This return was just approved or sent back by someone else. Open it again.');
  await recordEvent(ctx, asset, 'return_rejected', { userId: a.userId, assignmentId: a._id, summary: `Sent back the recorded return of ${asset.assetTag}: ${reason}`, details: { reason } });
  await refreshHr(ctx);
  return getAssignment(ctx, id);
}
