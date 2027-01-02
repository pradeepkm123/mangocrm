import mongoose from 'mongoose';
import { FileObject, User } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertFiles } from '../../services/files.service.js';
import { audit } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import { permissionFilter } from '../../services/access.service.js';
import { escapeRegex, parsePaging, pageMeta } from '../../utils/query.js';
import { OldUpload, OldImport } from './models.js';
import { KINDS, STATUSES, LIMITS, kindLabel, NOTICE_TYPES } from './catalog.js';
import { ACCEPTED_EXTENSIONS, ACCEPTED_TEXT, FORMATS, extOf, isReadableMime } from './formats.js';
import { sid, findUpload, saveUpload, namesOf, describe, dropStoredFiles, REF_KIND, DELETED_NAME } from './common.js';

/**
 * Old Data: the uploads. A staff login sends in files (already stored with the purpose olddata.file, which only the sender can
 * touch until they are put in an upload) and sees what they sent; Finance and the Super Admin (olddata.manage) receive them.
 */

export const STATUS_LABELS = { received: 'Received', in_review: 'In review', filed: 'Filed', imported: 'Imported', returned: 'Returned' };
const PURPOSE = 'olddata.file';
const canHandle = (ctx) => Boolean(ctx.permissions?.has('olddata.manage'));

// ---------- What the screens need to know ----------

export function meta(ctx) {
  const groups = [...new Set(FORMATS.map((f) => f.group))].map((label) => ({ label, extensions: FORMATS.filter((f) => f.group === label).map((f) => f.ext) }));
  return {
    kinds: KINDS.map((k) => ({ key: k.key, label: k.label, reads: k.register ? 'register' : k.live ? 'live' : null })),
    statuses: STATUSES.map((key) => ({ key, label: STATUS_LABELS[key] })),
    formats: {
      extensions: ACCEPTED_EXTENSIONS,
      groups,
      /** Read by the server into the system: .xlsx, .xlsm and .csv. Everything else is filed (a person types its details). */
      readable: ['xlsx', 'xlsm', 'csv'],
      text: ACCEPTED_TEXT,
      refused: 'Web pages and scripts (html, svg, js), programs (exe, bat, sh, dll) and archives (zip, rar, 7z) are never accepted.',
    },
    limits: { files: LIMITS.files, fileBytes: LIMITS.fileBytes, partyName: LIMITS.partyName, period: LIMITS.period, note: LIMITS.note, reason: LIMITS.reason, reference: LIMITS.reference },
    /** How to send one file: POST /files with these multipart fields (the file, the purpose, and its own name), then POST /old-data with the ids. */
    upload: { purpose: PURPOSE, fileField: 'file', nameField: 'name' },
    canHandle: canHandle(ctx),
    dedupe: 'An old record is skipped when the register already has one with the same kind, date, number, party and amount (a line with no number is also told apart by its description).',
    liveBooks: 'The register of old records is read only. It never changes the live invoices, payments, stock, GST filings, customer balances or accounts; those change only through the normal Billing screens.',
  };
}

// ---------- How an upload is shown ----------

/** What the person who sent it sees: names, sizes and where it stands; nothing they could use to read it back. */
export function ownerView(up) {
  return {
    id: sid(up),
    kind: up.kind,
    kindLabel: kindLabel(up.kind),
    partyName: up.partyName || null,
    period: up.period || null,
    note: up.note || null,
    status: up.status,
    statusLabel: STATUS_LABELS[up.status],
    returnReason: up.status === 'returned' ? up.returnReason || null : null,
    canWithdraw: up.status === 'received',
    createdAt: up.createdAt,
    updatedAt: up.updatedAt,
    files: up.files.map((f) => ({ name: f.name, ext: f.ext || null, mime: f.mime || null, size: f.size })),
  };
}

const importView = (i) => ({ batchId: sid(i.batchId), target: i.target, counts: i.counts || {}, at: i.at, undone: Boolean(i.undoneAt) });
/** What Finance sees of one file. */
export function fileView(f) {
  return {
    id: sid(f.fileId),
    name: f.name,
    ext: f.ext || null,
    mime: f.mime || null,
    size: f.size,
    state: f.state,
    readable: Boolean(f.readable),
    readError: f.readError || null,
    filed: f.filed
      ? {
        docDate: f.filed.docDate || null, partyName: f.filed.partyName || null, customerId: f.filed.customerId ? sid(f.filed.customerId) : null, vendorId: f.filed.vendorId ? sid(f.filed.vendorId) : null,
        amount: f.filed.amount ?? null, reference: f.filed.reference || null, note: f.filed.note || null, by: f.filed.by ? sid(f.filed.by) : null, at: f.filed.at,
      }
      : null,
    imports: (f.imports || []).map(importView),
  };
}

/** What Finance and the Super Admin see of an upload. `names`: people by id. */
export function handlerView(up, names = new Map()) {
  const count = (s) => up.files.filter((f) => f.state === s).length;
  return {
    id: sid(up),
    kind: up.kind,
    kindLabel: kindLabel(up.kind),
    partyName: up.partyName || null,
    period: up.period || null,
    note: up.note || null,
    status: up.status,
    statusLabel: STATUS_LABELS[up.status],
    returnReason: up.returnReason || null,
    uploader: { id: sid(up.uploaderId), name: names.get(sid(up.uploaderId)) || up.uploaderName || DELETED_NAME },
    handledBy: up.handledBy ? { id: sid(up.handledBy), name: names.get(sid(up.handledBy)) || DELETED_NAME } : null,
    handledAt: up.handledAt || null,
    createdAt: up.createdAt,
    updatedAt: up.updatedAt,
    summary: { files: up.files.length, pending: count('pending'), filed: count('filed'), imported: count('imported') },
    files: up.files.map(fileView),
  };
}

// ---------- Sending ----------

/** Who is told that something came in: everyone who holds olddata.manage (Finance, the Super Admin), except the sender. */
async function tellHandlers(ctx, up) {
  const holders = await User.find({ tenantId: ctx.tenantId, status: 'active', _id: { $ne: ctx.userId }, ...(await permissionFilter(ctx.tenantId, 'olddata.manage')) }).select('_id').lean();
  const n = up.files.length;
  for (const h of holders) await notify(ctx.tenantId, h._id, { type: NOTICE_TYPES.received, title: `${n} file(s) of old data were uploaded`, link: '/old-data' });
}

/** Why a spreadsheet the server does not read is only filed (said on the page), or nothing for a paper that is not a spreadsheet. */
function unreadableWhy(f) {
  if (isReadableMime(f.mime)) return undefined;
  const ext = extOf(f.name);
  if (['xlsx', 'xlsm'].includes(ext)) return 'This workbook is password-protected and cannot be read. Open it, remove the password, save it as .xlsx or .csv and send that one. It can still be filed as a document.';
  if (['xls', 'ods'].includes(ext)) return 'The server does not read old .xls or .ods spreadsheets. Open it and save it as .xlsx or .csv to import it. It can still be filed as a document.';
  return undefined;
}

export async function create(ctx, body) {
  const ids = [...new Set(body.fileIds)];
  if (ids.length !== body.fileIds.length) throw ApiError.badRequest('The same file is listed twice');
  const files = await assertFiles(ctx, ids, { purpose: PURPOSE, ownOnly: true });
  for (const f of files) if (f.ref?.id) throw ApiError.conflict('One of these files is already part of an upload');
  const up = new OldUpload({
    tenantId: ctx.tenantId,
    uploaderId: ctx.userId,
    uploaderName: ctx.userName,
    kind: body.kind,
    partyName: body.partyName,
    period: body.period,
    note: body.note,
    files: files.map((f) => ({ fileId: f._id, name: f.name, ext: extOf(f.name), mime: f.mime, size: f.size, sha256: f.sha256, readable: isReadableMime(f.mime), readError: unreadableWhy(f) })),
  });
  await up.save();
  // The files are claimed in one step that only succeeds for files nobody else has taken: a double press, or the same files sent from two
  // windows, makes one upload and tells the other.
  const claimed = await FileObject.updateMany(
    { tenantId: ctx.tenantId, _id: { $in: ids.map((i) => new mongoose.Types.ObjectId(i)) }, ownerId: ctx.userId, 'ref.id': null },
    { $set: { ref: { kind: REF_KIND, id: up._id } } },
  );
  if (claimed.modifiedCount !== ids.length) {
    await FileObject.updateMany({ tenantId: ctx.tenantId, 'ref.kind': REF_KIND, 'ref.id': up._id }, { $unset: { ref: 1 } });
    await OldUpload.deleteOne({ tenantId: ctx.tenantId, _id: up._id });
    throw ApiError.conflict('One of these files is already part of an upload');
  }
  await audit(ctx, 'olddata.upload.create', { entity: REF_KIND, entityId: up._id, summary: `Sent old data: ${describe(up)}` });
  await tellHandlers(ctx, up);
  return ownerView(up);
}

export async function mine(ctx, { status, page, limit } = {}) {
  const filter = { tenantId: ctx.tenantId, uploaderId: ctx.userId, ...(status ? { status } : {}) };
  const paging = parsePaging({ page, limit });
  const [rows, total] = await Promise.all([OldUpload.find(filter).sort({ createdAt: -1, _id: -1 }).skip(paging.skip).limit(paging.limit), OldUpload.countDocuments(filter)]);
  return { data: rows.map(ownerView), meta: pageMeta(total, paging) };
}

/** The sender takes an upload back, while Finance has not touched it: it is gone, files and all. */
export async function withdraw(ctx, id) {
  const up = await findUpload(ctx, id, { mine: true });
  const done = await OldUpload.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: up._id, uploaderId: ctx.userId, status: 'received' },
    { $set: { deletedAt: new Date(), deletedBy: ctx.userId } },
    { returnDocument: 'after' },
  );
  if (!done) {
    // Gone already (a second press, or a second window, took it back first): not found, not "started".
    if (!(await OldUpload.exists({ tenantId: ctx.tenantId, _id: up._id }))) throw ApiError.notFound('Upload not found');
    throw new ApiError(409, 'OLDDATA_STARTED', 'This upload can no longer be withdrawn: Finance has already started on it.');
  }
  await dropStoredFiles(ctx, up.files.map((f) => f.fileId));
  await audit(ctx, 'olddata.upload.withdraw', { entity: REF_KIND, entityId: up._id, summary: `Withdrew old data: ${describe(up)}` });
  return { id: sid(up), withdrawn: true };
}

// ---------- Finance and the Super Admin ----------

export async function inbox(ctx, q) {
  const filter = { tenantId: ctx.tenantId };
  if (q.status) filter.status = q.status;
  if (q.kind) filter.kind = q.kind;
  if (q.uploaderId) filter.uploaderId = new mongoose.Types.ObjectId(q.uploaderId);
  if (q.from || q.to) filter.createdAt = { ...(q.from ? { $gte: new Date(`${q.from}T00:00:00+05:30`) } : {}), ...(q.to ? { $lt: new Date(new Date(`${q.to}T00:00:00+05:30`).getTime() + 86_400_000) } : {}) };
  if (q.q) {
    const rx = new RegExp(escapeRegex(q.q), 'i');
    filter.$or = [{ partyName: rx }, { period: rx }, { note: rx }, { uploaderName: rx }];
  }
  const paging = parsePaging(q);
  const [rows, total, counts] = await Promise.all([
    OldUpload.find(filter).sort({ createdAt: -1, _id: -1 }).skip(paging.skip).limit(paging.limit),
    OldUpload.countDocuments(filter),
    OldUpload.aggregate([{ $match: { tenantId: ctx.tenantId, deletedAt: null } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
  ]);
  const names = await namesOf(ctx.tenantId, rows.flatMap((u) => [u.uploaderId, u.handledBy]));
  const byStatus = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  for (const c of counts) byStatus[c._id] = c.n;
  return { data: rows.map((u) => handlerView(u, names)), meta: { ...pageMeta(total, paging), counts: byStatus } };
}

export async function detail(ctx, id) {
  const up = await findUpload(ctx, id);
  return handlerView(up, await namesOf(ctx.tenantId, [up.uploaderId, up.handledBy]));
}

/** Tells the sender, in the app only and without a file name or an amount, where their upload stands. */
export async function tellSender(ctx, up, status) {
  const words = { returned: 'returned', filed: 'filed', imported: 'imported' }[status];
  if (!words || String(up.uploaderId) === String(ctx.userId)) return;
  await notify(ctx.tenantId, up.uploaderId, { type: NOTICE_TYPES.handled, title: `Your upload was ${words}`, link: '/old-data' });
}

/**
 * Works out where an upload stands after one of its files changed: every file filed or read → filed (imported when any file was read);
 * something still waiting → in review (or received, when nobody has touched it). A returned upload does not move. Returns the new
 * status when it changed.
 */
export function settle(ctx, up) {
  if (up.status === 'returned') return null;
  const before = up.status;
  const states = up.files.map((f) => f.state);
  if (states.every((s) => s !== 'pending')) up.status = states.includes('imported') ? 'imported' : 'filed';
  else up.status = 'in_review';
  up.handledBy = ctx.userId;
  up.handledAt = new Date();
  return up.status !== before ? up.status : null;
}

export async function setStatus(ctx, id, body) {
  const up = await findUpload(ctx, id);
  if (up.status === 'returned') throw new ApiError(409, 'OLDDATA_RETURNED', 'This upload was already returned to its sender.');
  if (body.status === 'in_review') {
    if (up.status === 'filed' || up.status === 'imported') throw new ApiError(409, 'OLDDATA_DONE', 'This upload is already dealt with.');
    if (up.status === 'in_review') return handlerView(up, await namesOf(ctx.tenantId, [up.uploaderId, up.handledBy]));
    up.status = 'in_review';
    up.handledBy = ctx.userId;
    up.handledAt = new Date();
    await saveUpload(up);
    await audit(ctx, 'olddata.upload.review', { entity: REF_KIND, entityId: up._id, summary: `Started on old data: ${describe(up)}` });
  } else {
    if (up.status === 'filed' || up.status === 'imported') throw new ApiError(409, 'OLDDATA_DONE', 'This upload is already dealt with, so it cannot be returned.');
    if (await OldImport.exists({ tenantId: ctx.tenantId, uploadId: up._id, active: true })) throw new ApiError(409, 'OLDDATA_IN_USE', 'Something of this upload has been read into the system. Undo that first, or keep the upload.');
    up.status = 'returned';
    up.returnReason = body.reason;
    up.handledBy = ctx.userId;
    up.handledAt = new Date();
    await saveUpload(up);
    await audit(ctx, 'olddata.upload.return', { entity: REF_KIND, entityId: up._id, summary: `Returned old data: ${describe(up)}` });
    await tellSender(ctx, up, 'returned');
  }
  return handlerView(up, await namesOf(ctx.tenantId, [up.uploaderId, up.handledBy]));
}

/** Deletes an upload and its files, unless its spreadsheet still stands in the register (undo that first). */
export async function remove(ctx, id) {
  const up = await findUpload(ctx, id);
  if (await OldImport.exists({ tenantId: ctx.tenantId, uploadId: up._id, target: 'register', active: true })) {
    throw new ApiError(409, 'OLDDATA_IN_USE', 'The old records read from this upload are still in the register. Undo that import first, then delete the upload.');
  }
  const done = await OldUpload.findOneAndUpdate({ tenantId: ctx.tenantId, _id: up._id }, { $set: { deletedAt: new Date(), deletedBy: ctx.userId } }, { returnDocument: 'after' });
  if (!done) throw ApiError.notFound('Upload not found');
  await dropStoredFiles(ctx, up.files.map((f) => f.fileId));
  await audit(ctx, 'olddata.upload.delete', { entity: REF_KIND, entityId: up._id, summary: `Deleted old data: ${describe(up)}` });
}

/** The sender's account is deleted: their uploads stay with Finance, and their name goes (modules/data eraseUser). */
export async function eraseFor(tenantId, userId) {
  await OldUpload.updateMany({ tenantId, uploaderId: userId }, { $set: { uploaderName: DELETED_NAME } }).setOptions({ withDeleted: true });
}
