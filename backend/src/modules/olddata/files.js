import { FileObject, AuditLog, Customer } from '../../models/index.js';
import { Vendor } from '../billing-plus/model.js';
import { ApiError } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { audit } from '../../services/audit.service.js';
import { filePublic, confidentialLink, CONFIDENTIAL_LINK_MS } from '../../services/files.service.js';
import { escapeRegex, parsePaging, pageMeta } from '../../utils/query.js';
import { OldUpload } from './models.js';
import { kindLabel } from './catalog.js';
import { sid, findUpload, fileOf, positionOf, saveUpload, describe, namesOf, startOn, REF_KIND } from './common.js';
import { settle, tellSender, handlerView } from './service.js';

/**
 * The files of an upload, for Finance and the Super Admin: opening one (audited, a link of a few minutes, never kept in a cache),
 * filing a paper in the archive with the details a person typed, and searching the archive.
 */

const ended = (up) => {
  if (up.status === 'returned') throw new ApiError(409, 'OLDDATA_RETURNED', 'This upload was returned to its sender, so nothing more can be done with it.');
};

/**
 * Opens a file: checks it is one of this upload's, writes the audit entry FIRST (if it cannot be written the file is not opened),
 * and gives back a link that works for five minutes. The route sends it with `Cache-Control: no-store`. The entry names the upload
 * and the file's place in it, never the file's name (a name can hold a party or an amount).
 */
export async function open(ctx, id, fileId) {
  const up = await findUpload(ctx, id);
  const entry = fileOf(up, fileId);
  const f = await FileObject.findOne({ tenantId: ctx.tenantId, _id: entry.fileId, purpose: 'olddata.file' });
  if (!f) throw ApiError.notFound('File not found');
  try {
    await AuditLog.create({
      tenantId: ctx.tenantId, userId: ctx.userId, userName: ctx.userName, action: 'olddata.file.open', entity: REF_KIND, entityId: up._id,
      summary: `Opened file ${positionOf(up, entry)} of ${up.files.length} of old data: ${describe(up)}`, ip: ctx.ip,
    });
  } catch (err) {
    logger.error({ err }, 'old data file not opened: the audit entry could not be written');
    throw new ApiError(503, 'AUDIT_UNAVAILABLE', 'The file was not opened because the look could not be recorded. Try again.');
  }
  return { ...filePublic(f), url: confidentialLink(f), name: entry.name, ext: entry.ext || null, expiresAt: new Date(Date.now() + CONFIDENTIAL_LINK_MS), expiresInSeconds: CONFIDENTIAL_LINK_MS / 1000 };
}

/** The customer or vendor a paper is linked to must be the company's own. */
async function assertLink(ctx, { customerId, vendorId }) {
  if (customerId && !(await Customer.exists({ tenantId: ctx.tenantId, _id: customerId }))) throw ApiError.badRequest('That customer was not found');
  if (vendorId && !(await Vendor.exists({ tenantId: ctx.tenantId, _id: vendorId }))) throw ApiError.badRequest('That vendor was not found');
}

/**
 * Files a paper: the details a person typed (nothing is read from the file: no OCR, no guessing) make it searchable in the archive.
 * Filing again replaces the details. Any file of an upload can be filed, a spreadsheet as well.
 */
export async function file(ctx, id, fileId, body) {
  const up = await findUpload(ctx, id);
  ended(up);
  const entry = fileOf(up, fileId);
  await assertLink(ctx, body);
  await startOn(ctx, up); // the sender can no longer take the upload back; or it is gone, and nothing is filed
  entry.filed = {
    docDate: body.docDate || null,
    partyName: body.partyName,
    customerId: body.customerId || null,
    vendorId: body.vendorId || null,
    amount: body.amount ?? null,
    reference: body.reference,
    note: body.note,
    by: ctx.userId,
    at: new Date(),
  };
  if (entry.state === 'pending') entry.state = 'filed';
  const now = settle(ctx, up);
  await saveUpload(up);
  await audit(ctx, 'olddata.archive.file', { entity: REF_KIND, entityId: up._id, summary: `Filed file ${positionOf(up, entry)} of ${up.files.length} of old data: ${describe(up)}` });
  if (now) await tellSender(ctx, up, now);
  return handlerView(up, await namesOf(ctx.tenantId, [up.uploaderId, up.handledBy]));
}

/** Takes the filing details off a file again (it goes back to waiting unless it was read into the system). */
export async function unfile(ctx, id, fileId) {
  const up = await findUpload(ctx, id);
  ended(up);
  const entry = fileOf(up, fileId);
  if (!entry.filed) throw ApiError.notFound('This file has not been filed');
  entry.filed = undefined;
  if (entry.state === 'filed') entry.state = 'pending';
  settle(ctx, up);
  await saveUpload(up);
  await audit(ctx, 'olddata.archive.unfile', { entity: REF_KIND, entityId: up._id, summary: `Took the filing details off file ${positionOf(up, entry)} of old data: ${describe(up)}` });
  return handlerView(up, await namesOf(ctx.tenantId, [up.uploaderId, up.handledBy]));
}

// ---------- The archive ----------

/** The filed papers, one row each: searched by kind, party, date, reference and amount. */
export async function archive(ctx, q) {
  // An upload is a candidate when ANY of its files is filed. (`'files.filed': { $ne: null }` on the array would drop an upload with a single unfiled file.)
  const f = { files: { $elemMatch: { filed: { $exists: true, $ne: null } } } };
  const on = {};
  if (q.kind) on.kind = q.kind;
  if (q.from || q.to) on['files.filed.docDate'] = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) };
  if (q.amount !== undefined && q.amount !== null) on['files.filed.amount'] = q.amount;
  const rx = (t) => new RegExp(escapeRegex(t), 'i');
  const and = [];
  if (q.party) and.push({ 'files.filed.partyName': rx(q.party) });
  if (q.reference) and.push({ 'files.filed.reference': rx(q.reference) });
  if (q.q) and.push({ $or: [{ 'files.filed.partyName': rx(q.q) }, { 'files.filed.reference': rx(q.q) }, { 'files.filed.note': rx(q.q) }] });
  const paging = parsePaging(q);
  const match = { tenantId: ctx.tenantId, deletedAt: null, ...f };
  // Rows of the unwound files only (a filed file of an upload whose other files are not filed is still one row).
  const pipeline = [
    { $match: match },
    { $unwind: '$files' },
    { $match: { 'files.filed': { $exists: true, $ne: null }, ...on, ...(and.length ? { $and: and } : {}), ...(q.kind ? { kind: q.kind } : {}) } },
    { $sort: { 'files.filed.docDate': -1, 'files.filed.at': -1, _id: -1 } },
    { $facet: { rows: [{ $skip: paging.skip }, { $limit: paging.limit }], total: [{ $count: 'n' }] } },
  ];
  const [res] = await OldUpload.aggregate(pipeline);
  const rows = res?.rows || [];
  const [people, links] = await Promise.all([
    namesOf(ctx.tenantId, rows.map((r) => r.files.filed.by)),
    linkNames(ctx, rows),
  ]);
  return {
    data: rows.map((r) => ({
      uploadId: sid(r), fileId: sid(r.files.fileId), kind: r.kind, kindLabel: kindLabel(r.kind),
      name: r.files.name, ext: r.files.ext || null, size: r.files.size,
      docDate: r.files.filed.docDate || null, partyName: r.files.filed.partyName || null,
      customerId: r.files.filed.customerId ? sid(r.files.filed.customerId) : null, vendorId: r.files.filed.vendorId ? sid(r.files.filed.vendorId) : null,
      linkedName: links.get(sid(r.files.filed.customerId || r.files.filed.vendorId)) || null,
      amount: r.files.filed.amount ?? null, reference: r.files.filed.reference || null, note: r.files.filed.note || null,
      filedBy: people.get(sid(r.files.filed.by)) || null, filedAt: r.files.filed.at,
    })),
    meta: pageMeta(res?.total?.[0]?.n || 0, paging),
  };
}

/** Names of the customers and vendors the page's papers are linked to. */
async function linkNames(ctx, rows) {
  const cust = rows.map((r) => r.files.filed.customerId).filter(Boolean);
  const vend = rows.map((r) => r.files.filed.vendorId).filter(Boolean);
  const [cs, vs] = await Promise.all([
    cust.length ? Customer.find({ tenantId: ctx.tenantId, _id: { $in: cust } }).setOptions({ withDeleted: true }).select('name company').lean() : [],
    vend.length ? Vendor.find({ tenantId: ctx.tenantId, _id: { $in: vend } }).setOptions({ withDeleted: true }).select('name company').lean() : [],
  ]);
  return new Map([...cs, ...vs].map((x) => [sid(x), x.company || x.name]));
}
