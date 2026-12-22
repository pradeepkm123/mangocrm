import { FileObject, User } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { getSetting, setSetting } from '../../services/settings.service.js';
import { assertFiles, linkFiles, readFileBuffer } from '../../services/files.service.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';

/**
 * Price List: the company's one price list, a PDF. Everyone with price_list.view sees it on the
 * Price List page; only the Super Admin (price_list.manage, kept to the Super Admin by SUPER_ADMIN_ONLY)
 * adds, replaces or removes it. The PDF is stored like every upload (purpose `price_list`); the setting
 * points at the current one. A replaced or removed PDF is marked deleted, like a removed attachment.
 */
export const KEY = 'pricelist';
export const PURPOSE = 'price_list';

const NONE = 'No price list has been added yet';
const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'pricelist' });
const isPdf = (buffer) => buffer.subarray(0, 1024).includes('%PDF-');

async function stored(ctx) {
  const s = await getSetting(ctx, KEY);
  if (!s.fileId) return null;
  const file = await FileObject.findOne({ tenantId: ctx.tenantId, _id: s.fileId });
  return file ? { s, file } : null;
}

const retire = (ctx, fileId) => FileObject.updateOne({ tenantId: ctx.tenantId, _id: fileId, deletedAt: null }, { $set: { deletedAt: new Date(), deletedBy: ctx.userId } });

/** The current price list (file name, size, when and by whom it was put up), or null. */
export async function current(ctx) {
  const cur = await stored(ctx);
  if (!cur) return null;
  const by = cur.s.updatedBy ? await User.findOne({ tenantId: ctx.tenantId, _id: cur.s.updatedBy }).setOptions({ withDeleted: true }).select('name') : null;
  return {
    id: String(cur.file._id),
    name: cur.file.name,
    size: cur.file.size,
    updatedAt: cur.s.updatedAt || cur.file.createdAt,
    updatedBy: by ? { id: String(by._id), name: by.name } : null,
  };
}

/** The PDF itself, for the viewer. Needs the same permission as the page, every time. */
export async function sendPdf(ctx, res) {
  const cur = await stored(ctx);
  if (!cur) throw ApiError.notFound(NONE);
  const { buffer } = await readFileBuffer(ctx, cur.file._id);
  const ascii = cur.file.name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(cur.file.name)}`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(buffer);
}

/** Put up a new price list: a PDF the Super Admin has just uploaded (POST /files, purpose price_list). */
export async function replace(ctx, { fileId }) {
  const [file] = await assertFiles(ctx, [fileId], { purpose: PURPOSE });
  if (file.mime !== 'application/pdf') throw ApiError.badRequest('The price list must be a PDF file');
  const { buffer } = await readFileBuffer(ctx, file._id);
  if (!isPdf(buffer)) throw ApiError.badRequest('This file is not a PDF. Save the price list as a PDF and upload it again.');
  const prev = await getSetting(ctx, KEY);
  if (prev.fileId && String(prev.fileId) === String(file._id)) return current(ctx);
  await linkFiles(ctx, [file._id], { kind: 'PriceList', id: ctx.tenantId });
  await setSetting(ctx, KEY, { fileId: String(file._id), updatedAt: new Date().toISOString(), updatedBy: String(ctx.userId) }, { merge: false });
  if (prev.fileId) await retire(ctx, prev.fileId);
  await audit(ctx, prev.fileId ? 'price_list.update' : 'price_list.create', {
    entity: 'PriceList',
    entityId: file._id,
    summary: prev.fileId ? `Replaced the price list with ${file.name}` : `Added the price list ${file.name}`,
  });
  changed(ctx);
  return current(ctx);
}

/** Take the price list down. */
export async function remove(ctx) {
  const cur = await stored(ctx);
  if (!cur) throw ApiError.notFound(NONE);
  await setSetting(ctx, KEY, { fileId: null, updatedAt: new Date().toISOString(), updatedBy: String(ctx.userId) }, { merge: false });
  await retire(ctx, cur.file._id);
  await audit(ctx, 'price_list.delete', { entity: 'PriceList', entityId: cur.file._id, summary: `Removed the price list ${cur.file.name}` });
  changed(ctx);
}
