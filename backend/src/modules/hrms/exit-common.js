import mongoose from 'mongoose';
import { AuditLog, FileObject, nextSeq } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { logger } from '../../utils/logger.js';
import { audit } from '../../services/audit.service.js';
import { assertFiles, readFileBuffer } from '../../services/files.service.js';
import { today, sid } from './common.js';
import { tellMany } from './audience.js';
import { managerIds } from './assets-common.js';
import { Resignation, ExitEvent } from './exit-models.js';
import { EVENT_ACTIONS, EXIT_KIND, EXIT_PURPOSE, LIMITS } from './exit-catalog.js';

/** Small pieces the exit files share: finding a case, the history plus audit entry, telling HR, claiming uploaded files. */

export const isSuperAdmin = (ctx) => ctx.roleKey === 'tenant_admin';
export { today, sid };

/** Whole days from one IST day to another (`b` minus `a`). */
export const diffDays = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);
export const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

/**
 * Nobody works, reads or decides their own exit: a person whose own resignation it is (an HR person who is leaving)
 * does not find it, exactly as if it did not exist (404, and it is not in their lists, counts or backup). The Super
 * Admin may do all, their own case included (there is nobody above them).
 */
export const selfFilter = (ctx) => (isSuperAdmin(ctx) ? {} : { userId: { $ne: ctx.userId } });

/** A case of this company the caller may work on; 404 for anything else, including their own. */
export async function findCase(ctx, id) {
  const r = await Resignation.findOne({ tenantId: ctx.tenantId, _id: assertId(String(id)), ...selfFilter(ctx) });
  if (!r) throw ApiError.notFound('Resignation not found');
  return r;
}

/**
 * A look at a case, or any answer that gives the record back, is recorded BEFORE it is given: the case id and the
 * action, never any text of the case. If the entry cannot be written the answer is refused (503).
 */
export async function auditFirst(ctx, action, { entityId, summary, changes } = {}) {
  try {
    await AuditLog.create({ tenantId: ctx.tenantId, userId: ctx.userId, userName: ctx.userName, action, entity: EXIT_KIND, entityId, summary, changes, ip: ctx.ip });
  } catch (err) {
    logger.error({ err, action }, 'exit read refused: the audit entry could not be written');
    throw new ApiError(503, 'AUDIT_UNAVAILABLE', 'It was not opened because the look could not be recorded. Try again.');
  }
}

/**
 * One entry of the case's history AND one audit entry, together: every change writes both. A failing history write
 * is logged and never stops the change that was already made (the audit log works the same way). `summary` is made
 * of facts (a day, a count, a key), never of anything a person typed.
 */
export async function recordEvent(ctx, r, type, { summary, details, changes, at = new Date() } = {}) {
  const text = (summary || type.replace(/_/g, ' ')).slice(0, 300);
  try {
    await ExitEvent.create({ tenantId: ctx.tenantId, resignationId: r._id, type, at, by: ctx.userId || null, summary: text, details, sample: Boolean(r.sample) });
  } catch (err) {
    logger.error({ err, type, caseNo: r.caseNo }, 'exit history entry not written');
  }
  await audit(ctx, `hrms.exit.${EVENT_ACTIONS[type]}`, { entity: EXIT_KIND, entityId: r._id, summary: `${text} (${r.caseNo})`, changes });
}

// ---------- Telling HR ----------

/** Everyone who holds hrms.manage and is an active employee, except the leaver (an HR person who is leaving is told nothing of their own exit) and `except`. */
export async function holders(ctx, r, { except } = {}) {
  const skip = new Set([String(r?.userId || ''), String(except || '')]);
  return (await managerIds(ctx.tenantId)).filter((id) => !skip.has(id));
}

/** A notification to HR (never to the employee, their manager or anyone else). Returns how many were told. */
export async function tellHr(ctx, r, notice, { except, to } = {}) {
  const ids = to ? to.filter((id) => !(String(r?.userId) === id)) : await holders(ctx, r, { except });
  return tellMany(ctx.tenantId, ids, notice);
}

// Who is told that an HR-only page changed (HR and the Super Admin, minus a leaver): common.js, shared with the documents and assets areas.
export { superAdminIds, refreshHr } from './common.js';

// ---------- Numbering ----------

/** EXT-2027-0001: per company and India-time year, from an atomic counter (ten cases recorded at once get ten numbers). */
export async function nextCaseNo(ctx) {
  const year = Number(today().slice(0, 4));
  const seq = await nextSeq(ctx.tenantId, `exit:${year}`);
  return { year, seq, caseNo: `EXT-${year}-${String(seq).padStart(4, '0')}` };
}

// ---------- Uploaded files ----------

/** The first bytes of a PDF or a picture tell what it really is: a paper is checked against its declared type. */
const SIGNATURES = {
  'application/pdf': (b) => b.subarray(0, 5).toString('latin1') === '%PDF-',
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/webp': (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
};
export const EXIT_MIME = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];

/**
 * Takes uploaded files (purpose exactly hr.exit) for a record: the caller's own uploads, a PDF or a picture whose
 * first bytes really are one, not on any record yet. Each is claimed with one atomic update (`ref.id` still empty),
 * so a file cannot be put on two records, and ONLY THE FILES THIS CALL TOOK are put back if a claim comes up short
 * (never another request's: two clicks on the same button must not un-claim the winner's file).
 */
export async function claimFiles(ctx, ids, ref, { max = LIMITS.supportingFiles } = {}) {
  const wanted = [...new Set((ids || []).map(String))];
  if (!wanted.length) return [];
  if (wanted.length > max) throw ApiError.badRequest(`Attach up to ${max} files`);
  const files = await assertFiles(ctx, wanted, { purpose: EXIT_PURPOSE, ownOnly: true });
  for (const f of files) {
    if (f.purpose !== EXIT_PURPOSE) throw ApiError.badRequest(`${f.name} was not uploaded for an exit: upload it with the purpose ${EXIT_PURPOSE}`);
    if (!EXIT_MIME.includes(f.mime)) throw ApiError.badRequest(`${f.name} must be a PDF or a picture (JPEG, PNG or WebP)`);
    if (f.ref?.id) throw ApiError.badRequest(`${f.name} is already attached to a record: upload it again`);
    const { buffer } = await readFileBuffer(ctx, String(f._id));
    if (!SIGNATURES[f.mime]?.(buffer)) throw ApiError.badRequest(`${f.name} is not what its type says. Upload a real PDF or picture.`);
  }
  const taken = [];
  for (const id of wanted) {
    const res = await FileObject.updateOne({ tenantId: ctx.tenantId, _id: new mongoose.Types.ObjectId(id), ownerId: ctx.userId, 'ref.id': null }, { $set: { ref } });
    if (res.modifiedCount !== 1) {
      await releaseFiles(ctx, taken, ref);
      throw ApiError.badRequest('One of the files is already attached to a record: upload it again');
    }
    taken.push(id);
  }
  return wanted;
}

/** Puts claimed files back (a step after the claim failed). Only those named, and only while they still carry this record's claim. */
export const releaseFiles = (ctx, ids, ref) => (ids?.length
  ? FileObject.updateMany({ tenantId: ctx.tenantId, _id: { $in: ids.map((i) => new mongoose.Types.ObjectId(String(i))) }, 'ref.id': ref.id }, { $unset: { ref: 1 } }).catch(() => {})
  : Promise.resolve());

/** File metadata for a page: the id (to open it through the audited opener), the name and the type. Never a link. */
export async function fileMeta(ctx, ids) {
  const list = [...new Set((ids || []).filter(Boolean).map(String))];
  if (!list.length) return [];
  const rows = await FileObject.find({ tenantId: ctx.tenantId, _id: { $in: list } }).select('name mime size createdAt').lean();
  const by = new Map(rows.map((f) => [String(f._id), { id: String(f._id), name: f.name, mime: f.mime, size: f.size, createdAt: f.createdAt }]));
  return list.map((i) => by.get(i)).filter(Boolean);
}

/** A one-line field: line breaks and runs of spaces become single spaces (nothing typed into a one-line field may start a line on a printed form). */
export const oneLine = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : v);
