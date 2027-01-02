import mongoose from 'mongoose';
import { AuditLog, FileObject } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { logger } from '../../utils/logger.js';
import { audit } from '../../services/audit.service.js';
import { assertFiles, readFileBuffer } from '../../services/files.service.js';
import { parsePaging, pageMeta, escapeRegex } from '../../utils/query.js';
import { today, peopleNamed, sid } from './common.js';
import { parseWhole } from './numbers.js';
import { openConfidentialFile } from './confidential.js';
import { refreshHr } from './exit-common.js';
import { HrPolicy } from './policies-models.js';
import {
  CATEGORIES, STATUSES, TRANSITIONS, POLICY_PURPOSE, POLICY_KIND, POLICY_MIME, LIMITS, ACTIONS, REACH_NOTE, categoryLabel, statusLabel,
} from './policies-catalog.js';

/**
 * The HR policy library (docs/HRMS_PLAN.md H7): the company's policy papers, with their versions. HR and the Super Admin only
 * (hrms.manage): no employee route, no notification to any employee. A paper is a confidential file (purpose `hr.policy`) that
 * opens only through the audited opener. Every change is ONE atomic update that names the state it was read in (the status,
 * the `rev`, the version counter), so two people acting at once do not both win.
 */

const unprocessable = (field, message) => new ApiError(422, 'VALIDATION_ERROR', message, { formErrors: [], fieldErrors: { [field]: [message] } });
const person = (people, id) => (id ? people.get(String(id)) || { id: String(id), name: 'Former employee', title: null } : null);

/** A policy of this company, or 404. */
async function findPolicy(ctx, id) {
  const p = await HrPolicy.findOne({ tenantId: ctx.tenantId, _id: assertId(String(id)) });
  if (!p) throw ApiError.notFound('Policy not found');
  return p;
}

/**
 * A look at a policy (or at the library's settings overview) is recorded BEFORE it is given: the policy id and the action,
 * never any text of it. If the entry cannot be written the answer is refused (503).
 */
export async function auditFirst(ctx, action, { entityId, summary, changes } = {}) {
  try {
    await AuditLog.create({ tenantId: ctx.tenantId, userId: ctx.userId, userName: ctx.userName, action, entity: POLICY_KIND, entityId, summary, changes, ip: ctx.ip });
  } catch (err) {
    logger.error({ err, action }, 'policy read refused: the audit entry could not be written');
    throw new ApiError(503, 'AUDIT_UNAVAILABLE', 'It was not opened because the look could not be recorded. Try again.');
  }
}

// =====================================================================================================
// Shaping
// =====================================================================================================

const latestOf = (p) => (p.versions || []).reduce((best, v) => (!best || v.n > best.n ? v : best), null);

/** A row of the list: no file, no link, no text of any paper. */
function listItem(p) {
  const v = latestOf(p);
  return {
    id: sid(p), title: p.title, category: p.category, categoryLabel: categoryLabel(p.category), status: p.status, statusLabel: statusLabel(p.status), summary: p.summary || null,
    versionCount: (p.versions || []).length, latestVersion: v ? { n: v.n, effectiveFrom: v.effectiveFrom, fileName: v.fileName || null } : null, rev: p.rev, createdAt: p.createdAt, updatedAt: p.updatedAt,
  };
}

/** The policy with its versions (names of the papers, never their ids or links: a paper opens through `versions/:n/file`). */
async function detail(ctx, p) {
  const people = await peopleNamed(ctx.tenantId, [p.createdBy, p.statusBy, ...(p.versions || []).map((v) => v.addedBy)]);
  const versions = [...(p.versions || [])].sort((a, b) => b.n - a.n).map((v) => ({
    n: v.n, fileName: v.fileName || null, mime: v.mime || null, size: v.size || 0, effectiveFrom: v.effectiveFrom, note: v.note || null, addedBy: person(people, v.addedBy), addedAt: v.addedAt,
  }));
  return {
    ...listItem(p), versions,
    retiredReason: p.status === 'retired' ? p.retiredReason || null : null, statusAt: p.statusAt, statusBy: person(people, p.statusBy), createdBy: person(people, p.createdBy),
    // How a policy reaches employees: by an announcement HR writes, never by this library.
    publishAsAnnouncement: { how: REACH_NOTE, announcementCategory: 'policy', path: '/hrms/announcements', notified: false },
    can: {
      edit: true, addVersion: p.status !== 'retired' && (p.versions || []).length < LIMITS.versions,
      moveTo: (TRANSITIONS[p.status] || []).filter((to) => to !== 'current' || (p.versions || []).length > 0),
    },
  };
}

// =====================================================================================================
// The paper
// =====================================================================================================

/** What a paper's first bytes must be. */
const SIGNATURES = {
  'application/pdf': (b) => b.subarray(0, 5).toString('latin1') === '%PDF-',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': (b) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && [0x03, 0x05, 0x07].includes(b[2]),
};

/**
 * Takes one uploaded paper (purpose exactly hr.policy) for a policy: the caller's own upload, a PDF or a Word file whose first
 * bytes really are one, not on any record yet. It is claimed with one atomic update (`ref.id` still empty), so a file cannot be put
 * on two records. Returns what the version keeps of it.
 */
async function claimPaper(ctx, fileId, ref) {
  const [f] = await assertFiles(ctx, [String(fileId)], { purpose: POLICY_PURPOSE, ownOnly: true });
  if (f.purpose !== POLICY_PURPOSE) throw ApiError.badRequest(`${f.name} was not uploaded for a policy: upload it with the purpose ${POLICY_PURPOSE}`);
  if (!POLICY_MIME.includes(f.mime)) throw ApiError.badRequest(`${f.name} must be a PDF or a Word file (.docx)`);
  if (f.ref?.id) throw ApiError.badRequest(`${f.name} is already attached to a record: upload it again`);
  const { buffer } = await readFileBuffer(ctx, String(f._id));
  if (!SIGNATURES[f.mime]?.(buffer)) throw ApiError.badRequest(`${f.name} is not what its type says. Upload a real PDF or Word file.`);
  const res = await FileObject.updateOne({ tenantId: ctx.tenantId, _id: f._id, ownerId: ctx.userId, 'ref.id': null }, { $set: { ref } });
  if (res.modifiedCount !== 1) throw ApiError.badRequest('That file is already attached to a record: upload it again');
  return { fileId: f._id, fileName: f.name, mime: f.mime, size: f.size };
}

/** Puts a claimed paper back (a step after the claim failed): only while it still carries this policy's claim. */
const releasePaper = (ctx, fileId, ref) => FileObject.updateOne({ tenantId: ctx.tenantId, _id: fileId, 'ref.id': ref.id }, { $unset: { ref: 1 } }).catch(() => {});

// =====================================================================================================
// Reading
// =====================================================================================================

async function counts(ctx) {
  const rows = await HrPolicy.aggregate([{ $match: { tenantId: ctx.tenantId } }, { $group: { _id: '$status', n: { $sum: 1 } } }]);
  const by = Object.fromEntries(STATUSES.map((s) => [s.key, rows.find((r) => r._id === s.key)?.n || 0]));
  return { ...by, all: Object.values(by).reduce((a, b) => a + b, 0) };
}

export async function list(ctx, { status, category, q, page, limit }) {
  const filter = { tenantId: ctx.tenantId, ...(status ? { status } : {}), ...(category ? { category } : {}) };
  if (q) filter.title = { $regex: escapeRegex(q.trim()), $options: 'i' };
  const paging = parsePaging({ page, limit });
  const [rows, total, chips] = await Promise.all([
    HrPolicy.find(filter).sort({ updatedAt: -1, _id: -1 }).skip(paging.skip).limit(paging.limit),
    HrPolicy.countDocuments(filter),
    counts(ctx),
  ]);
  return {
    data: {
      items: rows.map(listItem), counts: chips, categories: CATEGORIES, statuses: STATUSES,
      filePurpose: POLICY_PURPOSE, limits: { versions: LIMITS.versions, title: LIMITS.title, summary: LIMITS.summary, note: LIMITS.note }, reach: REACH_NOTE,
    },
    meta: pageMeta(total, paging),
  };
}

/** One policy. The look is recorded FIRST: no entry, no answer (503). */
export async function get(ctx, id) {
  const p = await findPolicy(ctx, id);
  await auditFirst(ctx, ACTIONS.view, { entityId: p._id, summary: 'Opened a policy' });
  return detail(ctx, p);
}

// =====================================================================================================
// Writing
// =====================================================================================================

/** A new policy, as a draft; with a paper, its first version. */
export async function create(ctx, { title, category, summary, version }) {
  const _id = new mongoose.Types.ObjectId();
  const ref = { kind: POLICY_KIND, id: _id };
  let first = null;
  const versions = [];
  if (version) {
    first = await claimPaper(ctx, version.fileId, ref);
    versions.push({ n: 1, ...first, effectiveFrom: version.effectiveFrom || today(), note: version.note || undefined, addedBy: ctx.userId, addedAt: new Date() });
  }
  let saved;
  try {
    saved = await HrPolicy.create({
      _id, tenantId: ctx.tenantId, title, category, summary: summary || undefined, status: 'draft', versions, versionCount: versions.length, rev: 0, createdBy: ctx.userId, updatedBy: ctx.userId,
    });
  } catch (err) {
    if (first) await releasePaper(ctx, first.fileId, ref);
    throw err;
  }
  await audit(ctx, ACTIONS.create, { entity: POLICY_KIND, entityId: saved._id, summary: 'Created a policy', changes: { category, versions: versions.length } });
  await refreshHr(ctx);
  return detail(ctx, saved);
}

/** The policy itself (title, category, summary), on the `rev` the caller read. */
export async function update(ctx, id, { rev, title, category, summary }) {
  const p = await findPolicy(ctx, id);
  const set = {};
  const changes = {};
  if (title !== undefined && title !== p.title) { set.title = title; changes.title = 'changed'; }
  if (category !== undefined && category !== p.category) { set.category = category; changes.category = { from: p.category, to: category }; }
  if (summary !== undefined && (summary || '') !== (p.summary || '')) { set.summary = summary; changes.summary = 'changed'; }
  if (!Object.keys(set).length) {
    // Nothing changes, but the whole policy is given back: that is a look at it, so it is recorded first like `get` (no entry, no answer).
    await auditFirst(ctx, ACTIONS.view, { entityId: p._id, summary: 'Opened a policy' });
    return detail(ctx, p);
  }
  const res = await HrPolicy.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: p._id, rev },
    { $set: { ...set, updatedBy: ctx.userId }, $inc: { rev: 1 } },
    { returnDocument: 'after' },
  );
  if (!res) throw ApiError.conflict('This policy was changed by someone else a moment ago. Open it again and retry.');
  await audit(ctx, ACTIONS.edit, { entity: POLICY_KIND, entityId: res._id, summary: 'Changed a policy', changes });
  await refreshHr(ctx);
  return detail(ctx, res);
}

/**
 * Adds a version. Its number comes from the policy's own counter: the update that pushes it names the counter it read, so two
 * versions added at the same moment get two numbers (the one that lost retries with the next). When the caller sends the `rev` they
 * read, any change to the policy since is a 409 instead.
 */
export async function addVersion(ctx, id, { fileId, effectiveFrom, note, rev }) {
  let p = await findPolicy(ctx, id);
  if (p.status === 'retired') throw ApiError.conflict('This policy is retired. Move it back to draft before adding a version.');
  if ((p.versions || []).length >= LIMITS.versions) throw ApiError.badRequest(`A policy holds up to ${LIMITS.versions} versions`);
  const ref = { kind: POLICY_KIND, id: p._id };
  const paper = await claimPaper(ctx, fileId, ref);
  for (let attempt = 0; attempt < LIMITS.numberRetries; attempt += 1) {
    const n = p.versionCount + 1;
    const entry = { n, ...paper, effectiveFrom: effectiveFrom || today(), ...(note ? { note } : {}), addedBy: ctx.userId, addedAt: new Date() };
    const res = await HrPolicy.findOneAndUpdate(
      // The last place of the list must still be empty: the limit holds when several versions are added at the same moment, not only at the first look.
      { tenantId: ctx.tenantId, _id: p._id, versionCount: p.versionCount, status: { $ne: 'retired' }, [`versions.${LIMITS.versions - 1}`]: { $exists: false }, ...(rev !== undefined ? { rev } : {}) },
      { $push: { versions: entry }, $inc: { versionCount: 1, rev: 1 }, $set: { updatedBy: ctx.userId } },
      { returnDocument: 'after' },
    );
    if (res) {
      await audit(ctx, ACTIONS.version, { entity: POLICY_KIND, entityId: res._id, summary: `Added version ${n} of a policy`, changes: { version: n, effectiveFrom: entry.effectiveFrom } });
      await refreshHr(ctx);
      return detail(ctx, res);
    }
    const now = await HrPolicy.findOne({ tenantId: ctx.tenantId, _id: p._id });
    if (!now || now.status === 'retired' || (rev !== undefined && now.rev !== rev)) {
      await releasePaper(ctx, paper.fileId, ref);
      if (!now) throw ApiError.notFound('Policy not found');
      throw ApiError.conflict(now.status === 'retired' ? 'This policy was retired a moment ago.' : 'This policy was changed by someone else a moment ago. Open it again and retry.');
    }
    if ((now.versions || []).length >= LIMITS.versions) {
      await releasePaper(ctx, paper.fileId, ref);
      throw ApiError.badRequest(`A policy holds up to ${LIMITS.versions} versions`);
    }
    p = now; // another version was added at the same moment: take the next number
  }
  await releasePaper(ctx, paper.fileId, ref);
  throw ApiError.conflict('Several versions were added at once. Try again.');
}

/** Moves a policy along TRANSITIONS, on the status it was read in. Retiring needs a reason; making one current needs a paper. */
export async function setStatus(ctx, id, { to, reason, rev }) {
  const p = await findPolicy(ctx, id);
  if (to === p.status) throw ApiError.conflict(`The policy is already ${statusLabel(to).toLowerCase()}`);
  if (!(TRANSITIONS[p.status] || []).includes(to)) {
    throw ApiError.conflict(`A ${statusLabel(p.status).toLowerCase()} policy cannot become ${statusLabel(to).toLowerCase()} (it can become: ${(TRANSITIONS[p.status] || []).map((s) => statusLabel(s).toLowerCase()).join(', ') || 'nothing'})`);
  }
  if (to === 'retired' && !reason) throw unprocessable('reason', 'Say why the policy is retired');
  if (to === 'current' && !(p.versions || []).length) throw ApiError.conflict('Add a version (the paper itself) before the policy is made current.');
  const set = { status: to, statusAt: new Date(), statusBy: ctx.userId, updatedBy: ctx.userId };
  const update = { $set: set, $inc: { rev: 1 } };
  if (to === 'retired') set.retiredReason = reason; else update.$unset = { retiredReason: 1 };
  const res = await HrPolicy.findOneAndUpdate({ tenantId: ctx.tenantId, _id: p._id, status: p.status, ...(rev !== undefined ? { rev } : {}) }, update, { returnDocument: 'after' });
  if (!res) throw ApiError.conflict('This policy was changed by someone else a moment ago. Open it again and retry.');
  await audit(ctx, ACTIONS.status, { entity: POLICY_KIND, entityId: res._id, summary: `Changed a policy from ${p.status} to ${to}`, changes: { status: { from: p.status, to } } });
  await refreshHr(ctx);
  return detail(ctx, res);
}

// =====================================================================================================
// Opening a paper, and the history
// =====================================================================================================

/** The paper of one version, through the audited opener (the entry is written first; a five-minute link; never a list). */
export async function openVersion(ctx, id, n) {
  const p = await findPolicy(ctx, id);
  // A version number is plain digits (the strict reader of numbers.js, as typed): not "0x1", "1e0", " 1", "1.0", "-1" or "Infinity", which Number() would read as a number.
  // A number written in some other way is refused in words (400); a well written one that no version has is a 404.
  const wanted = parseWhole(n, { exact: true });
  if (wanted === null || wanted < 1 || wanted > 1_000_000) throw ApiError.badRequest('Write the version number in plain digits, for example 2');
  const v = (p.versions || []).find((x) => x.n === wanted);
  if (!v) throw ApiError.notFound('Version not found');
  const opened = await openConfidentialFile(ctx, v.fileId, { entity: POLICY_KIND, entityId: p._id, summary: `Opened version ${v.n} of a policy`, action: ACTIONS.open, perm: 'hrms.manage', named: false });
  return { ...opened, policy: { id: sid(p), version: v.n } };
}

/** What happened to a policy: read from the audit log (ids and actions; nothing typed). */
export async function history(ctx, id, { page, limit }) {
  const p = await findPolicy(ctx, id);
  const filter = { tenantId: ctx.tenantId, entity: POLICY_KIND, entityId: p._id };
  const paging = parsePaging({ page, limit });
  const [rows, total] = await Promise.all([
    AuditLog.find(filter).sort({ createdAt: -1, _id: -1 }).skip(paging.skip).limit(paging.limit).lean(),
    AuditLog.countDocuments(filter),
  ]);
  return {
    data: { items: rows.map((a) => ({ id: sid(a), action: a.action, summary: a.summary || '', changes: a.changes || null, userName: a.userName || null, userId: a.userId ? String(a.userId) : null, at: a.createdAt })) },
    meta: pageMeta(total, paging),
  };
}
