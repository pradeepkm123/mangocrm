import { ApiError } from '../../utils/errors.js';
import { can } from '../../middleware/auth.js';
import { FileObject } from '../../models/index.js';
import { findScoped } from '../../services/helpers.js';
import { audit, diff } from '../../services/audit.service.js';
import { assertFiles, filePublic, linkFiles, loadFiles, signedUrl } from '../../services/files.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { once, onceClaimed } from '../../jobs/lease.js';
import { tellStaff } from '../partners/common.js';
import { Vendor } from './model.js';
import { DOC_SOON_DAYS, docsSummary } from './parties.js';
import { addDaysYmd, ymdOf } from './util.js';

/**
 * A vendor's documents (brief §3): GST certificate, PAN card, cancelled cheque, agreement, MSME /
 * Udyam certificate or another, each with its number, expiry day and the file (a PDF or an image,
 * uploaded with purpose vendor.document). Added, replaced and removed by staff who edit vendors,
 * each audited. Once a day the staff who edit vendors are told of a document that expires within 30
 * days and of one that has expired, once per document for each.
 */
export const DOC_LABEL = { gst: 'GST certificate', pan: 'PAN card', cheque: 'Cancelled cheque', agreement: 'Agreement', msme: 'MSME / Udyam certificate', other: 'Document' };
const MAX_DOCS = 50;

const isPdfOrImage = (mime) => /^(application\/pdf|image\/)/.test(mime || '');
const shortDay = (ymd) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);

function stateOf(d, today) {
  if (!d.expiresOn) return 'no_expiry';
  if (d.expiresOn < today) return 'expired';
  return d.expiresOn <= addDaysYmd(today, DOC_SOON_DAYS) ? 'expiring' : 'valid';
}

async function fileFor(ctx, fileId) {
  const [f] = await assertFiles(ctx, [fileId], { purpose: 'vendor.' });
  if (!isPdfOrImage(f.mime)) throw new ApiError(422, 'VALIDATION_ERROR', `${f.name} is not a PDF or an image`, { fieldErrors: { fileId: 'Upload a PDF or a photo' } });
  return f;
}

/**
 * A cancelled cheque shows the whole bank account number: like the number itself (parties.js
 * revealBankAccount), only staff who edit vendors open it, each look audited (openDoc). Its file is never
 * in the list, and its number is shown only to them.
 */
const GUARDED = new Set(['cheque']);

/** The vendor's documents, each with its file (a signed link; a cheque's through openDoc), how it stands and the days left. */
export async function listDocs(ctx, vendorId, now = new Date()) {
  const v = await findScoped(Vendor, ctx, vendorId);
  const docs = [...(v.documents || [])].sort((a, b) => b.addedAt - a.addedAt);
  const files = new Map((await loadFiles(ctx, docs.filter((d) => !GUARDED.has(d.kind)).map((d) => d.fileId))).map((f) => [f.id, f]));
  const today = ymdOf(now);
  const editor = can(ctx, 'vendors.edit');
  return {
    meta: { vendorId: String(v._id), name: v.name, ...docsSummary(docs, now) },
    data: docs.map((d) => {
      const guarded = GUARDED.has(d.kind);
      return {
        id: String(d._id), kind: d.kind, label: DOC_LABEL[d.kind], number: guarded && !editor ? '' : d.number || '', expiresOn: d.expiresOn || null, note: d.note || '',
        state: stateOf(d, today), daysLeft: d.expiresOn ? daysBetween(today, d.expiresOn) : null,
        file: guarded ? null : files.get(String(d.fileId)) || null, guarded, addedAt: d.addedAt, addedByName: d.addedByName || '',
      };
    }),
  };
}

/** How long the link of one look at a guarded document works: long enough to open it, not to pass it on. */
export const LOOK_TTL_MS = 5 * 60_000;

/**
 * A guarded document's file, for staff who edit vendors; each look audited. Its signed link works for
 * a few minutes only (and the file is never cached: files.service.js streamSigned), so the look is
 * asked for, and audited, again rather than reopened from the browser's history.
 */
export async function openDoc(ctx, vendorId, docId) {
  const v = await findScoped(Vendor, ctx, vendorId);
  const d = v.documents?.id(docId);
  if (!d) throw ApiError.notFound('Document not found');
  if (GUARDED.has(d.kind) && !can(ctx, 'vendors.edit')) throw ApiError.forbidden(`Only staff who edit vendors open the ${DOC_LABEL[d.kind].toLowerCase()}`);
  const f = await FileObject.findOne({ tenantId: ctx.tenantId, _id: d.fileId, deletedAt: null });
  if (!f) throw ApiError.notFound('The file of this document is gone');
  await audit(ctx, 'vendor.document.view', { entity: 'Vendor', entityId: v._id, summary: `Opened the ${what(d)} of ${v.name}` });
  return { ...filePublic(f), url: signedUrl(f, LOOK_TTL_MS) };
}

/** A file no document of the vendor keeps any more: deleted, so its links stop working. */
async function dropFile(ctx, v, fileId) {
  if (!fileId || (v.documents || []).some((x) => String(x.fileId) === String(fileId))) return;
  await FileObject.updateOne({ tenantId: ctx.tenantId, _id: fileId, deletedAt: null }, { $set: { deletedAt: new Date(), deletedBy: ctx.userId } });
}

/** A document as audits and notices name it: a cheque without its number (it can be the account number). */
const what = (d) => `${DOC_LABEL[d.kind]}${d.number && !GUARDED.has(d.kind) ? ` ${d.number}` : ''}`;

export async function addDoc(ctx, vendorId, input) {
  const v = await findScoped(Vendor, ctx, vendorId);
  if ((v.documents || []).length >= MAX_DOCS) throw ApiError.conflict(`${v.name} has ${MAX_DOCS} documents: remove one first`);
  const f = await fileFor(ctx, input.fileId);
  if (!v.documents) v.documents = [];
  v.documents.push({ kind: input.kind, number: input.number, expiresOn: input.expiresOn || null, note: input.note, fileId: f._id, addedAt: new Date(), addedByName: ctx.userName });
  await v.save();
  await linkFiles(ctx, [f._id], { kind: 'Vendor', id: v._id });
  const d = v.documents[v.documents.length - 1];
  await audit(ctx, 'vendor.document.add', { entity: 'Vendor', entityId: v._id, summary: `Added the ${what(d)} of ${v.name}${d.expiresOn ? `, expires ${shortDay(d.expiresOn)}` : ''}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'vendors' });
  return listDocs(ctx, vendorId);
}

/** Changes a document's details, or replaces its file; a new expiry or file starts its notices again. */
export async function updateDoc(ctx, vendorId, docId, input) {
  const v = await findScoped(Vendor, ctx, vendorId);
  const d = v.documents?.id(docId);
  if (!d) throw ApiError.notFound('Document not found');
  const before = { kind: d.kind, number: d.number || '', expiresOn: d.expiresOn || '', note: d.note || '', file: String(d.fileId) };
  let file = null;
  if (input.fileId && String(input.fileId) !== String(d.fileId)) file = await fileFor(ctx, input.fileId);
  if (input.kind) d.kind = input.kind;
  if (input.number !== undefined) d.number = input.number || undefined;
  if (input.note !== undefined) d.note = input.note || undefined;
  if (input.expiresOn !== undefined) d.expiresOn = input.expiresOn || null;
  if (file) d.fileId = file._id;
  const after = { kind: d.kind, number: d.number || '', expiresOn: d.expiresOn || '', note: d.note || '', file: String(d.fileId) };
  const changes = diff(before, after, ['kind', 'number', 'expiresOn', 'note', 'file']);
  if (!changes) return listDocs(ctx, vendorId);
  if (changes.expiresOn || changes.file) { d.toldSoonAt = null; d.toldExpiredAt = null; }
  await v.save();
  if (file) {
    await linkFiles(ctx, [file._id], { kind: 'Vendor', id: v._id });
    await dropFile(ctx, v, before.file);
  }
  if (changes.file) changes.file = { from: 'earlier file', to: file.name };
  // A cheque's number can be the account number: the audit says only that it changed, and a cheque given
  // another kind is named without it.
  const wasGuarded = GUARDED.has(before.kind) || GUARDED.has(d.kind);
  if (changes.number && wasGuarded) changes.number = { from: before.number ? 'a number' : null, to: d.number ? 'a new number' : null };
  await audit(ctx, 'vendor.document.update', { entity: 'Vendor', entityId: v._id, summary: `${file ? 'Replaced' : 'Changed'} the ${wasGuarded ? DOC_LABEL[d.kind] : what(d)} of ${v.name}`, changes });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'vendors' });
  return listDocs(ctx, vendorId);
}

export async function removeDoc(ctx, vendorId, docId) {
  const v = await findScoped(Vendor, ctx, vendorId);
  const d = v.documents?.id(docId);
  if (!d) throw ApiError.notFound('Document not found');
  const label = what(d);
  const fileId = d.fileId;
  d.deleteOne();
  await v.save();
  await dropFile(ctx, v, fileId);
  await audit(ctx, 'vendor.document.remove', { entity: 'Vendor', entityId: v._id, summary: `Removed the ${label} of ${v.name}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'vendors' });
  return listDocs(ctx, vendorId);
}

/**
 * The daily look at expiring documents (once per organization per day): a document within 30 days of
 * its expiry, and one past it, is told to the staff who edit vendors, once per document for each stage
 * (claimed on the document itself, so two servers never tell it twice; given back when nobody could be
 * told, so it is told on a later day). The day is claimed only once a run has gone through every
 * document, so a run stopped part-way is finished by the next. Blocked vendors are left out.
 */
export async function remindExpiring({ tenantId, now = new Date() }) {
  const today = ymdOf(now);
  const key = `vendor-docs:${tenantId}:${today}`;
  if (await onceClaimed(key)) return { told: 0, ran: false };
  const soon = addDaysYmd(today, DOC_SOON_DAYS);
  // One document of the vendor within the window ($elemMatch: on the array path itself, $ne null would
  // leave out a vendor that has any document without an expiry).
  const vendors = await Vendor.find({ tenantId, active: { $ne: false }, documents: { $elemMatch: { expiresOn: { $ne: null, $lte: soon } } } }).select('name documents').lean();
  let told = 0;
  for (const v of vendors) {
    for (const d of v.documents || []) {
      if (!d.expiresOn || d.expiresOn > soon) continue;
      const expired = d.expiresOn < today;
      const flag = expired ? 'toldExpiredAt' : 'toldSoonAt';
      if (d[flag]) continue;
      const claimed = await Vendor.updateOne(
        { tenantId, _id: v._id, documents: { $elemMatch: { _id: d._id, [flag]: null } } },
        { $set: { [`documents.$.${flag}`]: now } },
      );
      if (!claimed.modifiedCount) continue;
      const left = daysBetween(today, d.expiresOn);
      const when = expired ? `expired on ${shortDay(d.expiresOn)}` : left === 0 ? 'expires today' : `expires on ${shortDay(d.expiresOn)} (in ${left} day${left === 1 ? '' : 's'})`;
      const sent = await tellStaff(tenantId, 'vendors.edit', {
        type: 'vendor.document', title: `${v.name}: ${what(d)} ${when}`,
        body: `Ask ${v.name} for a new one and replace it in the vendor's documents.`,
        link: `/billing?tab=vendors&vendor=${v._id}&view=documents`,
      });
      if (!sent) {
        // Nobody was told (the notice failed, or no one edits vendors yet): the stage is told on a later day.
        await Vendor.updateOne({ tenantId, _id: v._id, documents: { $elemMatch: { _id: d._id, [flag]: now } } }, { $set: { [`documents.$.${flag}`]: null } });
        continue;
      }
      told += 1;
    }
  }
  await once(key);
  return { told, ran: true };
}
