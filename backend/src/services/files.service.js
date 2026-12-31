import { Readable } from 'node:stream';
import mongoose from 'mongoose';
import { FileObject } from '../models/index.js';
import { ApiError } from '../utils/errors.js';
import { assertId, can } from '../middleware/auth.js';
import { sign, safeEqual, sha256Buffer } from '../utils/crypto.js';
import { signedUrl } from '../utils/fileUrl.js';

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

const bucket = () => new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'files' });
const baseMime = (m) => String(m || '').split(';')[0].trim().toLowerCase();

/** Client-facing shape. */
export const filePublic = (f) => (f ? { id: String(f._id), name: f.name, mime: f.mime, size: f.size, purpose: f.purpose, url: signedUrl(f), createdAt: f.createdAt } : null);

/** Store one uploaded buffer. */
export async function saveFile(ctx, { buffer, name, mime, purpose, ref }) {
  const type = baseMime(mime);
  if (!ALLOWED_MIME.includes(type)) throw ApiError.badRequest(`File type ${type || 'unknown'} is not allowed`);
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
  return FileObject.create({ tenantId: ctx.tenantId, gridId, name: safeName, mime: type, size: buffer.length, purpose, ownerId: ctx.userId, sha256: sha256Buffer(buffer), ...(ref ? { ref } : {}) });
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

/** Public, signature-checked download (no session needed; the signature is the capability). */
export async function streamSigned(id, { exp, sig }, res, rangeHeader) {
  const e = Number(exp);
  if (!mongoose.isValidObjectId(id) || !e || !sig || e * 1000 < Date.now() || !safeEqual(sig, sign(`${id}.${e}`))) throw ApiError.forbidden('This file link is invalid or has expired');
  const f = await FileObject.findOne({ _id: id, deletedAt: null }).setOptions({ crossTenant: true });
  if (!f) throw ApiError.notFound('File not found');
  res.setHeader('Content-Type', f.mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox");
  // A vendor's papers (a cancelled cheque shows the bank account) are never kept in the browser's cache.
  res.setHeader('Cache-Control', String(f.purpose || '').startsWith('vendor.') ? 'private, no-store' : 'private, max-age=3600');
  res.setHeader('Content-Disposition', `${INLINE.test(f.mime) ? 'inline' : 'attachment'}; filename="${encodeURIComponent(f.name)}"`);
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
