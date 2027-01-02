import mongoose from 'mongoose';
import { Service, Task, BillingDoc } from '../models/index.js';
import { ApiError } from '../utils/errors.js';
import { scopeFilter } from '../middleware/auth.js';
import { SCOPE as SERVICE_SCOPE } from './service.service.js';
import { NEWS_PREFIX, isConfidentialPurpose, isOldDataPurpose } from './files.service.js';
import { mayReadChat } from '../modules/chat/service.js';
import { mayReadConversation } from '../modules/conversations/service.js';
import { loadThread } from '../modules/whatsapp/common.js';
import { loadSettings as waSettings } from '../modules/whatsapp/config.js';
import { WaMessage } from '../modules/whatsapp/model.js';
import { Attendance } from '../modules/hr/models.js';
import { inScope as attendanceInScope } from '../modules/hr/calendar.js';
import { FieldDay, FieldVisit } from '../modules/field/model.js';
import { teamScope as fieldScope } from '../modules/field/service.js';
import { Project, PROJECT_SCOPE } from '../modules/projects/model.js';
import { WarrantyCase } from '../modules/serviceops/model.js';
import { WARRANTY_SCOPE } from '../modules/serviceops/warranty.service.js';
import { ServiceRequest } from '../modules/mypages/model.js';
import { Purchase } from '../modules/billing-plus/model.js';
import { PurchaseOrder, GoodsReceipt, VendorClaim } from '../modules/procure/models.js';
import { mayOpenNewsFile } from '../modules/hrms/news-files.js';
import { hrPurposes, hrUploadPerms } from '../modules/hrms/file-purposes.js';
import { prepareUpload as prepareOldData } from '../modules/olddata/formats.js';
import { preparePicture } from '../modules/billing-plus/pictures.js';

/**
 * Who may get a link to a stored file by its id (GET /files/:id, DELETE /files/:id): ONE rule per purpose.
 *
 * A file's link is a capability (signature + expiry) that record APIs hand to the people who may see the record
 * (a chat, a ticket, an expense). That stays. What this module closes is the by-id route: file ids run in sequence, so
 * without a rule a signed-in employee could walk through them and be handed a 12-hour link to every chat picture,
 * customer message, payment proof, attendance selfie and receipt of the company.
 *
 * The rule, for every purpose in GUARDS:
 *   - the person who uploaded a file may always ask for it (except HR's and vendors' papers once they are on a record,
 *     which open only through their own audited routes);
 *   - anyone else only once the file is attached to a record (its `ref`, set by the module that owns the record) and only
 *     if they may see that record: each guard asks the same question the record's own API asks;
 *   - a purpose that is not listed here is unknown: only the uploader. A new purpose cannot be forgotten, it stays closed;
 *   - whoever may not is told the file was not found (404), never that it exists (403), so ids cannot be probed. The one
 *     exception: a person who holds the permission to the record (HR for a confidential file, a vendor editor for a
 *     vendor's paper) and is sent to the audited route gets a 403 that says where to go.
 *
 * Purposes used anywhere in the code are checked against this list by tests/file-guards.test.js.
 */

const sid = (v) => String(v?._id ?? v ?? '');
const has = (ctx, ...perms) => perms.some((p) => ctx.permissions?.has(p));
const feature = (ctx, f) => Boolean(ctx.features?.has(f));
const asId = (v) => new mongoose.Types.ObjectId(sid(v));
/** The record a file is attached to, when it is of this kind (or one of these kinds). */
const on = (f, ...kinds) => Boolean(f.ref?.id) && kinds.includes(f.ref.kind);
const exists = (Model, ctx, id, extra = {}) => Model.exists({ tenantId: ctx.tenantId, _id: asId(id), ...extra }).then(Boolean);

/** Result of a guard: the caller may open it, may not (and is told it is not found), or is sent to the audited route (403). */
export const OPEN = 'open';
export const HIDDEN = 'hidden';
export const GUIDED = 'guided';

/**
 * A guard for a file that may be shown to whoever may see the record it is on: `see(ctx, f)` answers for an attached file.
 * `uploader`: 'always' (default) keeps the uploader in, 'never' never trusts the uploader alone.
 */
const ofRecord = (see) => async (ctx, f, { mine, attached }) => (mine || (attached && (await see(ctx, f))) ? OPEN : HIDDEN);
/** Company-wide once attached (profile photos, catalogue pictures). */
const company = (...kinds) => ofRecord(async (_ctx, f) => on(f, ...kinds));
/** Whoever holds the permission (and the plan feature), for a file attached to one of these kinds of record. */
const permitted = (kinds, perms, feat = 'billing') => ofRecord(async (ctx, f) => on(f, ...kinds) && feature(ctx, feat) && has(ctx, ...perms));
/** The uploader only, whatever it is attached to (a list of phone numbers, an email attachment). */
const uploaderOnly = async (_ctx, _f, { mine }) => (mine ? OPEN : HIDDEN);

const seesService = (ctx, f) => on(f, 'Service') && feature(ctx, 'service') && has(ctx, 'services.view') && exists(Service, ctx, f.ref.id, scopeFilter(ctx, SERVICE_SCOPE));
const seesWarranty = (ctx, f) => on(f, 'WarrantyCase') && feature(ctx, 'service') && has(ctx, 'warranty.view') && exists(WarrantyCase, ctx, f.ref.id, scopeFilter(ctx, WARRANTY_SCOPE));
const seesTask = (ctx, f) => on(f, 'task') && has(ctx, 'tasks.view') && exists(Task, ctx, f.ref.id, scopeFilter(ctx, ['assigneeId', 'createdBy']));

/** A WhatsApp chat the caller may open (their numbers, their chats: the inbox's own rule), by its id. */
async function seesThread(ctx, threadId) {
  if (!feature(ctx, 'whatsapp') || !has(ctx, 'whatsapp.view')) return false;
  try {
    await loadThread(ctx, threadId, await waSettings(ctx));
    return true;
  } catch (e) {
    if (e instanceof ApiError) return false;
    throw e;
  }
}

/**
 * The one who uploaded an HR file sees it until it is put on a record (without a link); nobody else is told it exists.
 * Once it is on a record, HR and the uploader are sent to the audited opener (403), everybody else gets 404.
 */
const confidential = async (ctx, f, { mine, attached }) => {
  if (!attached) return mine ? OPEN : HIDDEN;
  return mine || has(ctx, 'hrms.manage') ? GUIDED : HIDDEN;
};
/** A vendor's papers: the same, with the audited opener in the vendor's documents for whoever reads vendors. */
const vendorPaper = async (ctx, f, { mine, attached }) => {
  if (!attached) return mine ? OPEN : HIDDEN;
  return mine || (feature(ctx, 'billing') && has(ctx, 'vendors.view', 'vendors.edit')) ? GUIDED : HIDDEN;
};
/**
 * Old Data papers and spreadsheets (purpose olddata.file): the sender has the file until it is put in an upload (the bytes are never
 * given back, and there is no link); once it is in an upload the sender is told it does not exist, and only Finance and the Super
 * Admin (olddata.manage) are sent to the audited opener of the Old Data page (403). Everybody else: 404.
 */
const oldData = async (ctx, _f, { mine, attached }) => {
  if (!attached) return mine ? OPEN : HIDDEN;
  return has(ctx, 'olddata.manage') ? GUIDED : HIDDEN;
};

/** Announcement and event pictures: HR, and an employee only while the post or event they are on is theirs to read. */
const news = async (ctx, f, { mine }) => (mine || (await mayOpenNewsFile(ctx, f)) ? OPEN : HIDDEN);

/** Who uploads an HR file: what the area that declared the purpose says (modules/hrms/file-purposes.js); a purpose nobody declared is HR's alone. */
const hrUpload = (ctx, purpose) => has(ctx, ...hrUploadPerms(purpose));
/** The HR purposes are whatever the HR areas have declared, each by its own name (read when asked: the areas are loaded after this file). */
const hrNames = () => hrPurposes().map((p) => p.purpose);
const hrOpenToEveryEmployee = () => hrPurposes().filter((p) => p.uploadBy.includes('hrms.self')).map((p) => p.purpose);

/**
 * The registry. `purposes` are the strings the code uses (`prefix: true` entries cover a family: `customer.<id>`),
 * `rule` says in words who may get a link, `check` decides, `upload` (optional) says who may upload with this purpose.
 * `mayDelete` says who may remove the file by its id while it is not attached (default: the uploader).
 */
export const GUARDS = [
  { purposes: ['user.photo'], rule: 'Any person of the company once it is someone’s profile photo (avatars are company-wide); before that only the uploader.', check: company('User') },
  { purposes: ['product.photo'], rule: 'Any person of the company once it is on a product (catalogue pictures are company-wide); before that only the uploader.', check: company('Product') },
  { purposes: ['product.document'], rule: 'Any person of the company once it is on a product (its manuals and installation documents are for everyone who sells it); before that only the uploader.', check: company('Product') },
  // The company's own pictures are printed on every document: only a PNG or JPEG the PDF library can read, and not a huge one (modules/billing-plus/pictures.js).
  { purposes: ['billing.logo'], rule: 'Any person of the company once it is the company logo (it is printed on every document); before that only the uploader. Uploads: a PNG or JPEG picture of up to 2 MB (checked from the file itself).', check: company('BillingSettings'), prepare: preparePicture },
  { purposes: ['billing.signature', 'billing.seal'], rule: 'Holders of billing.view once it is on the billing settings (a signature and a seal can forge a document); before that only the uploader. Uploads: a PNG or JPEG picture of up to 2 MB (checked from the file itself).', check: permitted(['BillingSettings'], ['billing.view']), prepare: preparePicture },
  { purposes: ['billing.delivery'], rule: 'Holders of billing.view, for a delivery photo or signature on a billing document they can open.', check: ofRecord(async (ctx, f) => on(f, 'BillingDoc') && feature(ctx, 'billing') && has(ctx, 'billing.view') && exists(BillingDoc, ctx, f.ref.id)) },
  { purposes: ['chat.media'], rule: 'The people in the chat it was sent in (for a chat on a lead, ticket or project: whoever may see that record); before it is sent, only the uploader.', check: ofRecord(async (ctx, f) => on(f, 'chat') && mayReadChat(ctx, f.ref.id)) },
  { purposes: ['conversation.file', 'portal.message'], rule: 'Staff who may read that conversation (purchases.view for vendors, billing.view for distributors and dealers, warranty.view or services.view for customers); the uploader keeps their own.', check: ofRecord(async (ctx, f) => on(f, 'ConversationMessage') && mayReadConversation(ctx, f.ref.id)) },
  {
    purposes: ['customer.<customerId>'], prefix: 'customer.', examples: ['customer.64b000000000000000000001'],
    rule: 'Staff who may read the conversation it was sent in, or holders of services.view for a service request it is on; before it is sent, nobody but the end customer (the uploader).',
    check: ofRecord(async (ctx, f) => (on(f, 'ConversationMessage') ? mayReadConversation(ctx, f.ref.id) : on(f, 'ServiceRequest') && feature(ctx, 'service') && has(ctx, 'services.view') && exists(ServiceRequest, ctx, f.ref.id))),
  },
  {
    purposes: ['whatsapp.inbound', 'whatsapp.media'],
    rule: 'Holders of whatsapp.view who may open the chat it is in (their numbers and chats), holders of whatsapp.view for a template picture, holders of whatsapp.bulk for a campaign picture; before it is sent, only the uploader.',
    check: ofRecord(async (ctx, f) => {
      if (on(f, 'WaThread')) return seesThread(ctx, f.ref.id);
      if (on(f, 'WaMessage')) {
        const m = await WaMessage.findOne({ tenantId: ctx.tenantId, _id: asId(f.ref.id) }).select('threadId').lean();
        return Boolean(m) && seesThread(ctx, m.threadId);
      }
      if (on(f, 'WaTemplate')) return feature(ctx, 'whatsapp') && has(ctx, 'whatsapp.view');
      if (on(f, 'WaCampaign')) return feature(ctx, 'whatsapp') && has(ctx, 'whatsapp.bulk');
      return false;
    }),
  },
  { purposes: ['whatsapp.audience'], rule: 'Only the uploader (a list of customers’ phone numbers, read once to build a campaign).', check: uploaderOnly },
  { purposes: ['mail.attachment'], rule: 'Only the uploader (a file they attach to their own email).', check: uploaderOnly },
  { purposes: ['payment.proof', 'portal.payment'], rule: 'Holders of payments.verify, for a proof on a payment check; the partner who uploaded a portal proof keeps their own.', check: permitted(['PaymentCheck'], ['payments.verify']) },
  { purposes: ['portal.credit'], rule: 'Holders of billing.view, for a paper on a credit request; the partner who uploaded it keeps their own.', check: permitted(['PartnerCreditRequest'], ['billing.view']) },
  // The vendor's invoice, the inspection photos and the claim photos: the record is asked for too (Model.exists goes through the
  // branch plugin), so an admin held to one branch is not handed a file of another branch's order, receipt or claim by its id
  // while the order, the receipt and the claim themselves are not found for them.
  {
    purposes: ['portal.invoice'],
    rule: 'Holders of purchases.view, for a vendor’s invoice on an order they may open (an admin held to a branch: of their branch); the vendor who uploaded it keeps its own.',
    check: ofRecord(async (ctx, f) => on(f, 'PurchaseOrder') && feature(ctx, 'billing') && has(ctx, 'purchases.view') && exists(PurchaseOrder, ctx, f.ref.id)),
  },
  {
    purposes: ['grn.photo'],
    rule: 'Holders of purchases.view or inventory.view, for an inspection photo on a goods receipt; holders of purchases.view for a photo on a vendor claim; an admin held to a branch: of their branch.',
    check: ofRecord(async (ctx, f) => {
      if (!feature(ctx, 'billing')) return false;
      if (on(f, 'GoodsReceipt')) return has(ctx, 'purchases.view', 'inventory.view') && exists(GoodsReceipt, ctx, f.ref.id);
      return on(f, 'VendorClaim') && has(ctx, 'purchases.view') && exists(VendorClaim, ctx, f.ref.id);
    }),
  },
  { purposes: ['expense.receipt'], rule: 'The person who uploaded it (the submitter) and holders of expenses.view, once it is on an expense.', check: permitted(['Expense'], ['expenses.view']) },
  { purposes: ['purchase.bill'], rule: 'The person who uploaded it and holders of purchases.view, once it is on a purchase they may open (an admin held to a branch: of their branch).', check: ofRecord(async (ctx, f) => on(f, 'Purchase') && feature(ctx, 'billing') && has(ctx, 'purchases.view') && exists(Purchase, ctx, f.ref.id)) },
  { purposes: ['price_list'], rule: 'Holders of price_list.view, once it is the company’s price list.', check: ofRecord(async (ctx, f) => on(f, 'PriceList') && has(ctx, 'price_list.view', 'price_list.manage')) },
  { purposes: ['rewards.gift'], rule: 'Holders of rewards.view or rewards.manage, once it is the picture of a gift.', check: permitted(['RewardGift'], ['rewards.view', 'rewards.manage']) },
  {
    purposes: ['attendance.selfie'], rule: 'The person in the selfie, and holders of attendance.manage or attendance.view_team over them (their team, their branch, or everyone for attendance.manage).',
    check: ofRecord(async (ctx, f) => {
      if (!on(f, 'Attendance') || !feature(ctx, 'attendance')) return false;
      const rec = await Attendance.findOne({ tenantId: ctx.tenantId, _id: asId(f.ref.id) }).select('userId').lean();
      if (!rec) return false;
      if (sid(rec.userId) === sid(ctx.userId)) return true;
      return has(ctx, 'attendance.manage', 'attendance.view_team') && attendanceInScope(ctx, rec.userId);
    }),
  },
  {
    purposes: ['field.photo'], rule: 'The person whose visit or day it is, and holders of field.view_team over them (their team, or everyone by scope).',
    check: ofRecord(async (ctx, f) => {
      if (!feature(ctx, 'field') || !has(ctx, 'field.use', 'field.view_team')) return false;
      const Model = on(f, 'FieldVisit') ? FieldVisit : on(f, 'FieldDay') ? FieldDay : null;
      const rec = Model && await Model.findOne({ tenantId: ctx.tenantId, _id: asId(f.ref.id) }).select('userId').lean();
      if (!rec) return false;
      const ids = fieldScope(ctx);
      return !ids || ids.some((x) => sid(x) === sid(rec.userId));
    }),
  },
  { purposes: ['project.file'], rule: 'The people who may see the project (its manager, creator and members, or everyone by role scope) and hold chat.use; the uploader keeps their own.', check: ofRecord(async (ctx, f) => on(f, 'project') && feature(ctx, 'leads') && has(ctx, 'projects.view') && has(ctx, 'chat.use') && exists(Project, ctx, f.ref.id, scopeFilter(ctx, PROJECT_SCOPE))) },
  { purposes: ['service.photo', 'service.signature', 'service.voice'], rule: 'Holders of services.view who may see that ticket or job (technician, helper, creator, or everyone by role scope).', check: ofRecord(seesService) },
  { purposes: ['warranty.photo', 'warranty.voice'], rule: 'Holders of warranty.view who may see that warranty case (its engineer and creator, or everyone by role scope).', check: ofRecord(seesWarranty) },
  { purposes: ['task.proof', 'task.voice'], rule: 'Holders of tasks.view who may see that to-do (its assignee and giver, or everyone by role scope).', check: ofRecord(seesTask) },
  {
    purposes: ['vendor.document'], prefix: 'vendor.',
    rule: 'Only the uploader until it is on a vendor; after that it opens only from the vendor’s documents (audited), so holders of vendors.view are sent there (403) and nobody else is told it exists.',
    check: vendorPaper,
  },
  {
    // The purposes are declared by the HR areas that own them (modules/hrms/file-purposes.js); any other purpose starting hr. is closed the same way.
    get purposes() { return hrNames(); }, prefix: 'hr.',
    get rule() {
      const open = hrOpenToEveryEmployee();
      return `Only the uploader until it is on an HR record, and never with a link; after that it opens only through that record (audited, minutes-long link), so HR (and the employee who sent it) are sent there (403) and nobody else is told it exists. Uploads: HR only${open.length ? `, except ${open.join(', ')} (every employee, with a quota)` : ''}.`;
    },
    check: confidential,
    upload: hrUpload,
  },
  {
    purposes: ['olddata.file'], prefix: 'olddata.',
    rule: 'Only the uploader until it is in an upload, and never with a link; after that it opens only from the Old Data page (audited, minutes-long link), so Finance and the Super Admin (olddata.manage) are sent there (403) and nobody else, the sender included, is told it exists. Uploads: holders of olddata.upload with the billing plan feature, any file type of the Old Data list (checked from the file itself).',
    check: oldData,
    upload: (ctx, purpose) => purpose === 'olddata.file' && feature(ctx, 'billing') && has(ctx, 'olddata.upload'),
    prepare: prepareOldData,
  },
  {
    purposes: ['news.post', 'news.event'], prefix: NEWS_PREFIX,
    rule: 'HR for any of them; an employee only while the announcement or event it is on is published, addressed to them and not past its last day. Uploads: HR only.',
    check: news,
    upload: (ctx) => has(ctx, 'hrms.manage'),
  },
];

/** The guard for a purpose: an exact entry, else a family by prefix, else nothing (unknown: only the uploader). */
export function guardFor(purpose) {
  const p = String(purpose || '');
  return GUARDS.find((g) => g.purposes.includes(p)) || GUARDS.find((g) => g.prefix && p.startsWith(g.prefix)) || null;
}

/** Every concrete purpose the registry names (family entries give their examples; the HR areas' declarations are read now), for tests and for the documentation. */
export const knownPurposes = () => GUARDS.flatMap((g) => (g.examples || g.purposes.filter((p) => !p.includes('<'))));

/** What the registry says, for documentation: one line per purpose entry. */
export const registry = () => GUARDS.map((g) => ({ purpose: g.prefix && !g.purposes.some((p) => p.includes('<')) ? `${g.purposes.join(', ')} (and any ${g.prefix}…)` : g.purposes.join(', '), rule: g.rule }));

const isMine = (ctx, f) => f.ownerId != null && sid(f.ownerId) === sid(ctx.userId);

/** The verdict for one caller and one file: OPEN, GUIDED (send them to the audited route) or HIDDEN. Unknown purposes: the uploader only. */
export async function verdict(ctx, f) {
  const mine = isMine(ctx, f);
  const attached = Boolean(f.ref?.id);
  const g = guardFor(f.purpose);
  if (!g) return mine ? OPEN : HIDDEN;
  return g.check(ctx, f, { mine, attached });
}

/** Throws unless the caller may get a link to this file by its id: 404 when not, 403 (with the route to use) when a guarded paper. */
export async function assertMayOpen(ctx, f) {
  const v = await verdict(ctx, f);
  if (v === OPEN) return;
  if (v === GUIDED) {
    if (isConfidentialPurpose(f.purpose)) throw ApiError.forbidden('Open this file from the HR record it belongs to');
    if (isOldDataPurpose(f.purpose)) throw ApiError.forbidden('Open this file from the Old Data page');
    throw ApiError.forbidden('Open this file from the vendor’s documents');
  }
  throw ApiError.notFound('File not found');
}

/**
 * Throws unless the caller may remove this file by its id. They must be able to see it at all (404 otherwise); a file that
 * is on a record is taken off through that record, never by its id, except by an administrator (settings.manage); a file
 * that is not on a record may be removed by the one who uploaded it (the forms do, when a person cancels) or an administrator.
 */
export async function assertMayRemove(ctx, f) {
  const v = await verdict(ctx, f);
  if (v === HIDDEN) throw ApiError.notFound('File not found');
  if (v === GUIDED) {
    throw ApiError.forbidden(isConfidentialPurpose(f.purpose) ? 'Remove this file from the HR record it belongs to' : isOldDataPurpose(f.purpose) ? 'Delete the upload it belongs to on the Old Data page' : 'Remove this file from the vendor’s documents');
  }
  const attached = Boolean(f.ref?.id);
  if (f.purpose?.startsWith(NEWS_PREFIX) && attached) throw ApiError.forbidden('Take this file off its announcement or event instead');
  const admin = has(ctx, 'settings.manage');
  if (attached && !admin) throw ApiError.forbidden('This file is on a record: remove it from there');
  if (!isMine(ctx, f) && !admin) throw ApiError.forbidden('Only the uploader or an administrator can delete this file');
}

/** Throws 403 unless the caller may upload a file with this purpose (HR's papers and company news: HR only; a complaint: any employee). */
export function assertMayUpload(ctx, purpose) {
  const g = guardFor(purpose);
  if (g?.upload && !g.upload(ctx, String(purpose))) {
    throw ApiError.forbidden(String(purpose).startsWith(NEWS_PREFIX) ? 'Only HR puts up company news and event pictures' : isOldDataPurpose(purpose) ? 'You cannot send old data' : 'You cannot upload HR files');
  }
}

/**
 * The purpose's own look at an uploaded file, when it has one (`prepare` in its registry entry): checks the file from its bytes,
 * and gives back the clean name and the real type to store it with ({ name, mime }), or throws. `null`: the purpose has no such check,
 * and the general list of types (services/files.service.js ALLOWED_MIME) applies.
 */
export function prepareUpload(ctx, purpose, file) {
  const g = guardFor(purpose);
  return g?.prepare ? g.prepare(ctx, file) : null;
}
