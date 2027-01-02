import mongoose from 'mongoose';
import env from '../config/env.js';
import { FileObject } from '../models/index.js';
import { ApiError } from '../utils/errors.js';
import { asCompany } from '../utils/tenantContext.js';
import { saveFile, bucket } from './files.service.js';

/**
 * Uploads from the places that have no company login: a partner's portal (vendor, distributor, dealer: payment proofs, invoices,
 * credit papers, message pictures) and the end customer's pages (photos for a service request, message pictures). POST /files has a
 * per-person quota (files.service.js assertUploadQuota), but these routes take a file of their own and a login that is not one of the
 * company's people, so nothing held them: one partner, or one person who knew a customer's sign-in code, could fill the storage.
 *
 * What is counted, in a rolling 24 hours, on the files' own record (`origin`, set when the file is stored here):
 *   - ONE partner, or ONE end customer: at most PORTAL_UPLOAD_FILES_PER_DAY files and PORTAL_UPLOAD_MB_PER_DAY megabytes;
 *   - ALL of one company's portals and customer pages together: PORTAL_UPLOAD_TENANT_FILES_PER_DAY and PORTAL_UPLOAD_TENANT_MB_PER_DAY,
 *     so many partners or many customers cannot together do what one may not.
 * Another company's uploads, and another partner's or customer's, never count. The numbers are read from the environment each time
 * (config/env.js, docs/API_DOCUMENTATION.md "Upload limits"). Over the limit: 429 UPLOAD_LIMIT with a plain message, nothing stored.
 * Uploads that arrive together all pass the first count before any is stored, so the count is made again once the file is in and the file
 * is taken back when the limit is passed. The last file stored always sees all the others, so no more than the limit ever stays (a burst
 * that all arrive together may lose a few more than it had to: the person simply sends them again).
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const MB = 1024 * 1024;
const toId = (v) => new mongoose.Types.ObjectId(String(v?._id ?? v));

/** The limits now, in files and bytes. */
export const portalQuota = () => ({
  owner: { files: env.PORTAL_UPLOAD_FILES_PER_DAY, bytes: env.PORTAL_UPLOAD_MB_PER_DAY * MB },
  tenant: { files: env.PORTAL_UPLOAD_TENANT_FILES_PER_DAY, bytes: env.PORTAL_UPLOAD_TENANT_MB_PER_DAY * MB },
});

/** The origin of an upload made by a login of a partner's portal, or null for anyone else. */
export const partnerOrigin = (ctx) => (ctx?.partner?.id ? { kind: 'partner', id: ctx.partner.id } : null);
export const customerOrigin = (customerId) => ({ kind: 'customer', id: customerId });

const limit = (message) => new ApiError(429, 'UPLOAD_LIMIT', message);
const megabytes = (bytes) => Math.round((bytes / MB) * 100) / 100;

/**
 * Throws 429 when this upload would take the partner or customer (or their company's portals together) over the limit.
 * `counted`: the file is already stored and already in what is counted (the second look, see savePortalFile).
 */
export async function assertPortalQuota(ctx, origin, size = 0, { counted = false } = {}) {
  if (!origin) return;
  const q = portalQuota();
  const base = { tenantId: toId(ctx.tenantId), deletedAt: null, createdAt: { $gte: new Date(Date.now() - DAY_MS) } };
  const sum = (extra) => asCompany(async () => {
    const [r] = await FileObject.aggregate([{ $match: { ...base, ...extra } }, { $group: { _id: null, files: { $sum: 1 }, bytes: { $sum: '$size' } } }]);
    return { files: r?.files || 0, bytes: r?.bytes || 0 };
  });
  const more = counted ? { files: 0, bytes: 0 } : { files: 1, bytes: size };
  const what = (have, cap) => (have.files + more.files > cap.files ? 'files' : have.bytes + more.bytes > cap.bytes ? 'bytes' : null);

  const mine = await sum({ 'origin.kind': origin.kind, 'origin.id': toId(origin.id) });
  const over = what(mine, q.owner);
  if (over === 'files') throw limit(`You have uploaded as many files as is allowed in the last 24 hours (${q.owner.files} a day). Please try again tomorrow.`);
  if (over === 'bytes') throw limit(`You have uploaded as much as is allowed in the last 24 hours (${megabytes(q.owner.bytes)} MB a day). Please try again tomorrow, or send smaller files.`);

  const everyone = await sum({ 'origin.id': { $exists: true } });
  if (what(everyone, q.tenant)) throw limit('Too many files have been uploaded here today. Please try again later.');
}

/** Takes a file back: its bytes go and its record is closed, as the company (a portal login may not change a file record). */
async function discard(ctx, file) {
  await asCompany(() => FileObject.updateOne({ tenantId: ctx.tenantId, _id: file._id }, { $set: { deletedAt: new Date(), purgedAt: new Date() } }));
  await bucket().delete(file.gridId).catch(() => {});
}

/**
 * Stores a file uploaded from a portal or the customer pages, inside the quota of `origin` (partnerOrigin(ctx) / customerOrigin(id)).
 * With no origin (not a portal login) it is stored as any file is.
 */
export async function savePortalFile(ctx, origin, { buffer, name, mime, purpose }) {
  if (!origin) return saveFile(ctx, { buffer, name, mime, purpose });
  await assertPortalQuota(ctx, origin, buffer?.length || 0);
  const file = await saveFile(ctx, { buffer, name, mime, purpose, origin });
  try {
    await assertPortalQuota(ctx, origin, 0, { counted: true });
  } catch (err) {
    await discard(ctx, file);
    throw err;
  }
  return file;
}
