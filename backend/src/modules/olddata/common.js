import mongoose from 'mongoose';
import { User, FileObject } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { logger } from '../../utils/logger.js';
import { OldUpload } from './models.js';
import { kindLabel } from './catalog.js';

export const sid = (v) => String(v?._id ?? v ?? '');
export const DELETED_NAME = 'Deleted user';
/** The kind of record a file of an upload is put on (FileObject.ref.kind). */
export const REF_KIND = 'OldUpload';

const bucket = () => new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'files' });

/** An upload of the company (404 when it is not one, or has been withdrawn or deleted). `mine`: and the caller's own. */
export async function findUpload(ctx, id, { mine = false } = {}) {
  const up = await OldUpload.findOne({ tenantId: ctx.tenantId, _id: assertId(id), ...(mine ? { uploaderId: ctx.userId } : {}) });
  if (!up) throw ApiError.notFound('Upload not found');
  return up;
}

/**
 * Finance is about to store something for an upload (rows of the register, customers, the details of a filed paper). The sender may take an
 * upload back only while it is "received", so it is put in review first, in one step: from then on a withdrawal is refused ("Finance has
 * started"), and when it was taken back a moment ago nothing is stored and Finance is told it is gone. So nothing is ever left that belongs
 * to an upload that no longer exists (rows nobody could undo) and no success is answered for a paper that was just withdrawn.
 */
export async function startOn(ctx, up) {
  await OldUpload.updateOne({ tenantId: ctx.tenantId, _id: up._id, status: 'received' }, { $set: { status: 'in_review', handledBy: ctx.userId, handledAt: new Date() } });
  if (!(await OldUpload.exists({ tenantId: ctx.tenantId, _id: up._id }))) throw ApiError.notFound('Upload not found');
}

/** One file of an upload, by the id of the stored file. */
export function fileOf(up, fileId) {
  const id = sid(assertId(fileId));
  const entry = up.files.find((f) => sid(f.fileId) === id);
  if (!entry) throw ApiError.notFound('File not found');
  return entry;
}

/** The position of a file in its upload (1-based), for the audit trail (never its name). */
export const positionOf = (up, entry) => up.files.indexOf(entry) + 1;

/** Saves an upload; two people changing it at the same moment is told, not lost. */
export async function saveUpload(up) {
  try {
    await up.save();
  } catch (err) {
    if (err instanceof mongoose.Error.VersionError) throw ApiError.conflict('Someone else changed this upload a moment ago. Open it again and repeat what you did.');
    throw err;
  }
  return up;
}

/** Names of people by id (a map). */
export async function namesOf(tenantId, ids) {
  const list = [...new Set(ids.filter(Boolean).map(sid))];
  if (!list.length) return new Map();
  const rows = await User.find({ tenantId, _id: { $in: list } }).setOptions({ withDeleted: true, withPartners: true }).select('name').lean();
  return new Map(rows.map((u) => [sid(u), u.name]));
}

/** A short phrase for the audit trail: what kind and how many files. Never a file name, a party or an amount. */
export const describe = (up) => `${kindLabel(up.kind)}, ${up.files.length} file${up.files.length === 1 ? '' : 's'}`;

/**
 * Takes the stored bytes of files away for good (a withdrawn or deleted upload): the file record is marked deleted and the bytes
 * leave the file store. Best effort on the bytes: a missing blob must not stop the rest.
 */
export async function dropStoredFiles(ctx, fileIds) {
  const ids = fileIds.map((i) => new mongoose.Types.ObjectId(sid(i)));
  if (!ids.length) return;
  const rows = await FileObject.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('gridId').lean();
  await FileObject.updateMany({ tenantId: ctx.tenantId, _id: { $in: ids } }, { $set: { deletedAt: new Date(), deletedBy: ctx.userId } });
  for (const r of rows) await bucket().delete(r.gridId).catch((err) => logger.warn({ err, fileId: sid(r._id) }, 'the bytes of an old-data file could not be deleted'));
}
