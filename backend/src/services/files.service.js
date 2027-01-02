import { Readable } from 'node:stream';
import mongoose from 'mongoose';
import { FileObject } from '../models/index.js';
import { ApiError } from '../utils/errors.js';
import { assertId, can } from '../middleware/auth.js';
import { sign, safeEqual, sha256Buffer } from '../utils/crypto.js';
import { signedUrl } from '../utils/fileUrl.js';
import { logger } from '../utils/logger.js';
import { isTightQuotaPurpose } from '../modules/hrms/file-purposes.js';

export { signedUrl };

/**
 * File storage on MongoDB GridFS.
 * - Uploads are tenant-owned FileObject rows; bytes go to the `files` bucket.
 * - Downloads use short-lived signed URLs (`/api/v1/files/:id/raw?exp=&sig=`) so <img>/<audio>
 *   tags work without an Authorization header, while links cannot be guessed or reused forever.
 */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const ALLOWED_MIME = [
  'image/jpeg', 'image/png', 'image/webp', 'image/gif',
  'application/pdf',
  'audio/webm', 'audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/wav',
  'video/mp4', 'video/webm',
  'text/csv', 'text/plain',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
];
// Types the browser may render inline. Everything else is served as an attachment.
const INLINE = /^(image\/(jpeg|png|webp|gif)|application\/pdf|audio\/|video\/)/;

export const bucket = () => new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'files' });
const baseMime = (m) => String(m || '').split(';')[0].trim().toLowerCase();

/**
 * Confidential files: a purpose starting `hr.` (employee documents, grievance attachments, payslips, exit
 * papers: docs/HRMS_PLAN.md). They are never listed with a link, `GET /files/:id` gives none, and the only
 * way to open one is a module's own audited, permission-checked opener (modules/hrms/confidential.js),
 * which hands out a link that works for a few minutes. Announcement and event pictures use `news.`
 * instead, which every employee may open.
 */
export const CONFIDENTIAL_PREFIX = 'hr.';
export const NEWS_PREFIX = 'news.';
export const CONFIDENTIAL_LINK_MS = 5 * 60_000;
export const isConfidentialPurpose = (purpose) => String(purpose || '').startsWith(CONFIDENTIAL_PREFIX);

/**
 * Old Data files (purpose `olddata.file`, modules/olddata): the papers and spreadsheets staff send in for Finance. Like the
 * confidential files they carry no link in any listing and open only through the module's own audited opener, with a link that
 * works for a few minutes; and they are never kept in a cache and never shown in the browser (always a download).
 */
export const OLDDATA_PREFIX = 'olddata.';
export const isOldDataPurpose = (purpose) => String(purpose || '').startsWith(OLDDATA_PREFIX);
/** Files that only a module's audited opener links to, and only for a few minutes. */
const closedPurpose = (purpose) => isConfidentialPurpose(purpose) || isOldDataPurpose(purpose);

/** Client-facing shape. A confidential file carries no link at all (see CONFIDENTIAL_PREFIX). */
export const filePublic = (f) => (f ? { id: String(f._id), name: f.name, mime: f.mime, size: f.size, purpose: f.purpose, url: closedPurpose(f.purpose) ? null : signedUrl(f), createdAt: f.createdAt } : null);

/**
 * What one person may upload through POST /files (storage abuse: the route takes any purpose, and nothing deletes a file
 * that is never put on a record). Unattached = not on any record yet (no `ref`: every module that takes a file sets it).
 * A file left unattached for more than STALE_DAYS no longer counts, so an abandoned form never locks a person out for good.
 * The complaint attachments (hr.grievance, declared with `tightQuota` by the complaints area) are the one purpose an ordinary employee may upload into HR, so they are held tighter.
 */
export const STALE_DAYS = 7;
export const UPLOAD_QUOTA = {
  unattached: { files: 150, bytes: 600 * 1024 * 1024 },
  grievance: { day: { files: 30, bytes: 150 * 1024 * 1024 }, unattached: { files: 10, bytes: 100 * 1024 * 1024 } },
  // Old Data: a batch of up to 20 files may wait for its upload to be sent (two batches at most), and a day holds a few hundred files.
  olddata: { day: { files: 500, bytes: 2048 * 1024 * 1024 }, unattached: { files: 40, bytes: 400 * 1024 * 1024 } },
};
const DAY_MS = 24 * 60 * 60 * 1000;
const toId = (v) => new mongoose.Types.ObjectId(String(v?._id ?? v));

/**
 * Throws 429 when this upload would take the caller over their quota (count or bytes, in the window that applies).
 * `counted`: the file is already stored and already in what is counted (the second look, see the upload route).
 */
export async function assertUploadQuota(ctx, purpose, size = 0, { counted = false } = {}) {
  const base = { tenantId: toId(ctx.tenantId), ownerId: toId(ctx.userId), deletedAt: null };
  const sum = async (extra) => {
    const [r] = await FileObject.aggregate([{ $match: { ...base, ...extra } }, { $group: { _id: null, files: { $sum: 1 }, bytes: { $sum: '$size' } } }]);
    return { files: r?.files || 0, bytes: r?.bytes || 0 };
  };
  const more = counted ? { files: 0, bytes: 0 } : { files: 1, bytes: size };
  const over = (have, cap) => have.files + more.files > cap.files || have.bytes + more.bytes > cap.bytes;
  const stale = new Date(Date.now() - STALE_DAYS * DAY_MS);
  const tooMany = (what) => new ApiError(429, 'UPLOAD_LIMIT', `You have uploaded a lot of ${what} that are not on anything yet. Attach them to what they are for, or remove the ones you do not need.`);
  if (over(await sum({ 'ref.id': null, createdAt: { $gte: stale } }), UPLOAD_QUOTA.unattached)) throw tooMany('files');
  if (isTightQuotaPurpose(purpose)) { // the HR purpose an ordinary employee may upload (declared by its area: modules/hrms/file-purposes.js)
    const q = UPLOAD_QUOTA.grievance;
    if (over(await sum({ purpose, createdAt: { $gte: new Date(Date.now() - DAY_MS) } }), q.day)) throw new ApiError(429, 'UPLOAD_LIMIT', 'You have attached a lot of files to complaints in the last 24 hours. Please try again tomorrow.');
    if (over(await sum({ purpose, 'ref.id': null, createdAt: { $gte: stale } }), q.unattached)) throw new ApiError(429, 'UPLOAD_LIMIT', 'You have files waiting for a complaint that was not sent. Send it, or remove them, before adding more.');
  }
  if (isOldDataPurpose(purpose)) {
    const q = UPLOAD_QUOTA.olddata;
    if (over(await sum({ purpose, createdAt: { $gte: new Date(Date.now() - DAY_MS) } }), q.day)) throw new ApiError(429, 'UPLOAD_LIMIT', 'You have sent a lot of old data in the last 24 hours. Please try again tomorrow.');
    if (over(await sum({ purpose, 'ref.id': null, createdAt: { $gte: stale } }), q.unattached)) throw new ApiError(429, 'UPLOAD_LIMIT', 'You have old-data files waiting that were not sent. Send them, or remove them, before adding more.');
  }
}

/**
 * Store one uploaded buffer. `verified`: a purpose's own check (services/file-guards.js `prepare`) has already worked the type out
 * from the file's bytes and allowed it, so the general list of types does not apply (Old Data takes more kinds of file).
 * `origin`: { kind: 'partner' | 'customer', id } for an upload from a portal or the customer pages (services/portal-uploads.js counts it).
 */
export async function saveFile(ctx, { buffer, name, mime, purpose, ref, origin, verified = false }) {
  const type = baseMime(mime);
  if (!verified && !ALLOWED_MIME.includes(type)) throw ApiError.badRequest(`File type ${type || 'unknown'} is not allowed`);
  if (!buffer?.length) throw ApiError.badRequest('The file is empty');
  if (buffer.length > MAX_FILE_BYTES) throw ApiError.badRequest('Files must be 10 MB or smaller');
  if (!/^[a-z][a-z0-9_.-]{1,39}$/.test(purpose || '')) throw ApiError.badRequest('A valid purpose is required');
  const safeName = String(name || 'file').replace(/[\\/\0\r\n"]/g, '_').slice(0, 200);
  const gridId = new mongoose.Types.ObjectId();
  await new Promise((resolve, reject) => {
    Readable.from(buffer)
      .pipe(bucket().openUploadStreamWithId(gridId, safeName, { metadata: { tenantId: ctx.tenantId, mime: type } }))
      .on('finish', resolve).on('error', reject);
  });
  try {
    return await FileObject.create({ tenantId: ctx.tenantId, gridId, name: safeName, mime: type, size: buffer.length, purpose, ownerId: ctx.userId, sha256: sha256Buffer(buffer), ...(ref ? { ref } : {}), ...(origin ? { origin } : {}) });
  } catch (err) {
    // The bytes are in, the record is not: nothing would ever point at them, so they go (services/file-cleanup.js takes care of the rest).
    await bucket().delete(gridId).catch(() => {});
    throw err;
  }
}

/**
 * Validate file ids sent by a client for attaching to a record: each must exist in the caller's
 * tenant. Optionally restrict to the caller's own uploads and to a purpose prefix.
 */
export async function assertFiles(ctx, ids = [], { purpose, ownOnly = true } = {}) {
  if (!ids?.length) return [];
  const unique = [...new Set(ids.map(String))];
  const files = await FileObject.find({ tenantId: ctx.tenantId, _id: { $in: unique.map(assertId) } });
  if (files.length !== unique.length) throw ApiError.badRequest('One or more files were not found');
  for (const f of files) {
    if (ownOnly && String(f.ownerId) !== String(ctx.userId)) throw ApiError.badRequest('You can only attach files you uploaded');
    if (purpose && !f.purpose.startsWith(purpose)) throw ApiError.badRequest(`File ${f.name} was not uploaded for this purpose`);
    // A paper that only its own audited opener may link to (an HR paper, an Old Data paper) goes only where its own purpose is asked for:
    // a caller that asks for no purpose (an email's attachments) cannot take it onto another record, which would move it out of its upload.
    if (!purpose && closedPurpose(f.purpose)) throw ApiError.badRequest('This file cannot be attached here');
  }
  return unique.map((id) => files.find((f) => String(f._id) === id));
}

/** Link files to the record that now owns them. */
export async function linkFiles(ctx, ids, ref) {
  if (!ids?.length) return;
  await FileObject.updateMany({ tenantId: ctx.tenantId, _id: { $in: ids.map((i) => assertId(String(i._id || i))) } }, { $set: { ref } });
}

/** Load files by id for responses (tenant-scoped, keeps the given order). */
export async function loadFiles(ctx, ids = []) {
  if (!ids?.length) return [];
  const files = await FileObject.find({ tenantId: ctx.tenantId, _id: { $in: ids } });
  const byId = new Map(files.map((f) => [String(f._id), f]));
  return ids.map((i) => filePublic(byId.get(String(i)))).filter(Boolean);
}

export async function getFile(ctx, id) {
  const f = await FileObject.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!f) throw ApiError.notFound('File not found');
  return f;
}

export async function removeFile(ctx, id) {
  const f = await getFile(ctx, id);
  if (String(f.ownerId) !== String(ctx.userId) && !can(ctx, 'settings.manage')) throw ApiError.forbidden('Only the uploader or an administrator can delete this file');
  f.deletedAt = new Date(); f.deletedBy = ctx.userId;
  await f.save();
  // A file that is on no record was never used: its bytes go with it, so deleting and uploading again cannot grow the storage
  // past what assertUploadQuota counts. One on a record keeps its bytes (the record's history may still point at it).
  if (!f.ref?.id) await bucket().delete(f.gridId).catch((err) => logger.warn({ err, fileId: String(f._id) }, 'the bytes of a removed file could not be deleted'));
}

/**
 * The one byte range a player asks for: "bytes=100-199", "bytes=100-" or the last n "bytes=-n".
 * Returns { start, end } (inclusive), undefined to send the whole file (no range, several ranges,
 * or one that makes no sense), or null when the range starts past the end of the file.
 */
export function byteRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!m || (!m[1] && !m[2]) || !size) return undefined;
  if (!m[1]) {
    const n = Number(m[2]);
    return n ? { start: Math.max(0, size - n), end: size - 1 } : null;
  }
  const start = Number(m[1]);
  if (start >= size) return null;
  const end = m[2] ? Number(m[2]) : size - 1;
  return end < start ? undefined : { start, end: Math.min(end, size - 1) };
}

/** The short-lived link a confidential file is opened with (after the caller's permission was checked and the look audited). */
export const confidentialLink = (f) => signedUrl(f, CONFIDENTIAL_LINK_MS);

/** Public, signature-checked download (no session needed; the signature is the capability). */
export async function streamSigned(id, { exp, sig }, res, rangeHeader) {
  const e = Number(exp);
  if (!mongoose.isValidObjectId(id) || !e || !sig || e * 1000 < Date.now() || !safeEqual(sig, sign(`${id}.${e}`))) throw ApiError.forbidden('This file link is invalid or has expired');
  const f = await FileObject.findOne({ _id: id, deletedAt: null }).setOptions({ crossTenant: true });
  if (!f) throw ApiError.notFound('File not found');
  // Whatever made the link, a confidential file's must be a short one (confidentialLink): a 12-hour link to it is refused.
  if (closedPurpose(f.purpose) && e * 1000 > Date.now() + CONFIDENTIAL_LINK_MS + 10_000) throw ApiError.forbidden('This file link is too long-lived for a confidential file');
  res.setHeader('Content-Type', f.mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox");
  // A vendor's papers (a cancelled cheque shows the bank account) and HR's confidential files are never kept in the browser's cache.
  res.setHeader('Cache-Control', String(f.purpose || '').startsWith('vendor.') || closedPurpose(f.purpose) ? 'private, no-store' : 'private, max-age=3600');
  // Old Data files are only ever downloaded: a stranger's PDF or picture is not shown in the browser.
  res.setHeader('Content-Disposition', `${INLINE.test(f.mime) && !isOldDataPurpose(f.purpose) ? 'inline' : 'attachment'}; filename="${encodeURIComponent(f.name)}"`);
  // The website shows and plays these links, and it may be on another address than the API.
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  // Players fetch audio and video in parts: to seek, and Safari (every iPhone browser) to play at all.
  res.setHeader('Accept-Ranges', 'bytes');
  const range = byteRange(rangeHeader, f.size);
  if (range === null) {
    res.status(416).setHeader('Content-Range', `bytes */${f.size}`);
    res.end();
    return;
  }
  if (range) {
    res.status(206).setHeader('Content-Range', `bytes ${range.start}-${range.end}/${f.size}`);
    res.setHeader('Content-Length', range.end - range.start + 1);
  } else {
    res.setHeader('Content-Length', f.size);
  }
  // GridFS reads up to, not including, `end`.
  const stream = bucket().openDownloadStream(f.gridId, range ? { start: range.start, end: range.end + 1 } : undefined);
  await new Promise((resolve, reject) => stream.on('error', reject).on('end', resolve).pipe(res));
}

/** Read a stored file fully into memory (for sending to providers, e.g. WhatsApp media upload). */
export async function readFileBuffer(ctx, id) {
  const f = await getFile(ctx, id);
  const chunks = [];
  await new Promise((resolve, reject) => bucket().openDownloadStream(f.gridId).on('data', (c) => chunks.push(c)).on('error', reject).on('end', resolve));
  return { file: f, buffer: Buffer.concat(chunks) };
}
