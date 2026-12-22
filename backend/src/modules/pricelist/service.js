import { FileObject, User } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { getSetting, setSetting } from '../../services/settings.service.js';
import { assertFiles, linkFiles, readFileBuffer } from '../../services/files.service.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';

/**
 * Price List: the company's one price list file. Everyone with price_list.view sees it on the Price
 * List page; only the Super Admin (price_list.manage, kept to the Super Admin by SUPER_ADMIN_ONLY)
 * adds, replaces or removes it. The file is stored like every upload (purpose `price_list`); the
 * setting points at the current one. A replaced or removed file is marked deleted, like a removed attachment.
 *
 * Only the types the page can show to everyone are taken (TYPES): a PDF is drawn as it is, an Excel
 * workbook or CSV as a table, a Word file as its text and tables, a picture or a text file as itself.
 * Each file's contents are checked, not just its name.
 */
export const KEY = 'pricelist';
export const PURPOSE = 'price_list';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const zip = (b) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
/** Text: no zero bytes near the start (a binary file renamed .csv or .txt has them). */
const text = (b) => !b.subarray(0, 8192).includes(0);
export const TYPES = {
  'application/pdf': { label: 'PDF', real: (b) => b.subarray(0, 1024).includes('%PDF-') },
  [XLSX]: { label: 'Excel', real: (b) => zip(b) && b.includes('xl/workbook') },
  'text/csv': { label: 'CSV', real: text },
  [DOCX]: { label: 'Word', real: (b) => zip(b) && b.includes('word/document') },
  'image/jpeg': { label: 'JPG picture', real: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  'image/png': { label: 'PNG picture', real: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  'image/webp': { label: 'WebP picture', real: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
  'text/plain': { label: 'text', real: text },
};
const KINDS = 'a PDF, Excel (.xlsx), CSV, Word (.docx), a picture (JPG, PNG or WebP) or a text file';
// Types the browser may show as they are; everything else is sent as an attachment.
const INLINE = /^(application\/pdf|image\/)/;

const NONE = 'No price list has been added yet';
const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'pricelist' });

async function stored(ctx) {
  const s = await getSetting(ctx, KEY);
  if (!s.fileId) return null;
  const file = await FileObject.findOne({ tenantId: ctx.tenantId, _id: s.fileId });
  return file ? { s, file } : null;
}

const retire = (ctx, fileId) => FileObject.updateOne({ tenantId: ctx.tenantId, _id: fileId, deletedAt: null }, { $set: { deletedAt: new Date(), deletedBy: ctx.userId } });

/** The current price list (file name, type, size, when and by whom it was put up), or null. */
export async function current(ctx) {
  const cur = await stored(ctx);
  if (!cur) return null;
  const by = cur.s.updatedBy ? await User.findOne({ tenantId: ctx.tenantId, _id: cur.s.updatedBy }).setOptions({ withDeleted: true }).select('name') : null;
  return {
    id: String(cur.file._id),
    name: cur.file.name,
    mime: cur.file.mime,
    size: cur.file.size,
    updatedAt: cur.s.updatedAt || cur.file.createdAt,
    updatedBy: by ? { id: String(by._id), name: by.name } : null,
  };
}

/** The file itself, for the viewer. Needs the same permission as the page, every time. */
export async function sendFile(ctx, res) {
  const cur = await stored(ctx);
  if (!cur) throw ApiError.notFound(NONE);
  const { buffer } = await readFileBuffer(ctx, cur.file._id);
  const ascii = cur.file.name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  res.setHeader('Content-Type', cur.file.mime);
  res.setHeader('Content-Disposition', `${INLINE.test(cur.file.mime) ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(cur.file.name)}`);
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(buffer);
}

/** Put up a new price list: a file the Super Admin has just uploaded (POST /files, purpose price_list). */
export async function replace(ctx, { fileId }) {
  const [file] = await assertFiles(ctx, [fileId], { purpose: PURPOSE });
  const type = TYPES[file.mime];
  if (!type) throw ApiError.badRequest(`This type of file cannot be shown on the Price List page. Upload ${KINDS}.`);
  const { buffer } = await readFileBuffer(ctx, file._id);
  if (!type.real(buffer)) throw ApiError.badRequest(`This file is not a real ${type.label} file. Save it again and upload it, or upload ${KINDS}.`);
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
