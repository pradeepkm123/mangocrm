import mongoose from 'mongoose';
import { User, FileObject, AuditLog } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { logger } from '../../utils/logger.js';
import { audit, diff } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import { saveFile, assertFiles, readFileBuffer } from '../../services/files.service.js';
import { sha256Buffer } from '../../utils/crypto.js';
import * as mailer from '../../utils/mailer.js';
import { parsePaging, pageMeta, escapeRegex } from '../../utils/query.js';
import { Branch } from '../branches/index.js';
import { HrProfile } from '../hr/models.js';
import { salaryMode } from '../hr/payroll.service.js';
import { addDays } from '../hr/calendar.js';
import { today, refreshHr, sid, peopleNamed, COUNT_LIMITS } from './common.js';
import { openConfidentialFile } from './confidential.js';
import {
  typeOf, typeLabel, DOC_PURPOSE, UPLOAD_TYPES, UPLOAD_MIME, SALARY_TYPES, PLACEHOLDERS, DOC_TYPES,
} from './documents-catalog.js';
import { EmployeeDocument, DocumentTemplate, DocumentAccessLog } from './documents-models.js';
import { getLettersSettings, nextReference } from './documents-settings.js';
import { parsePlaceholders, extraName, renderText } from './documents-templates.js';
import { renderLetterPdf, loadLetterhead, printable, letterDate } from './documents-pdf.js';

/**
 * Employee documents (docs/HRMS_PLAN.md H3): the vault, letters made from approved templates, scanned papers
 * and the access log. HR and the Super Admin only (hrms.manage); an employee has no page for these. Every open
 * goes through openConfidentialFile (audit first, a link that lasts five minutes), every touch is written to the
 * document's access log as well as the audit log, and lists never carry a file or a link.
 *
 * A letter's life: generate (a draft version, with a DRAFT watermark) → approve (the version is made again
 * without the watermark; not by the one who generated it, unless the Super Admin) → release (frozen; the
 * employee is told it is ready with HR, and may be emailed). Making a letter again after release adds version
 * n+1 and puts the document back to draft. HR can revoke a document with a reason. Version history is kept.
 */

const KIND = 'EmployeeDocument';
const PDF = 'application/pdf';
export const isSuperAdmin = (ctx) => ctx.roleKey === 'tenant_admin';
const money = (p) => `Rs. ${((p || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const currentOf = (doc) => doc.versions.find((v) => v.n === doc.currentVersion) || null;
/**
 * A paper ABOUT the caller (an HR person's own offer letter or salary revision) is approved and released by the Super Admin only: the same
 * shape as the rule for whoever made it, so that nobody decides a paper that is about themselves. Anyone else in HR may still make it.
 */
function assertNotAboutYou(ctx, doc, done) {
  if (String(doc.userId) === String(ctx.userId) && !isSuperAdmin(ctx)) {
    throw ApiError.forbidden(`A document about you can be ${done} by the Super Admin only. Ask the Super Admin.`);
  }
}

// ---------- Finding things ----------

/** A person of the company (never a partner login): the owner of a document. */
export async function employeeOf(ctx, userId) {
  const u = await User.findOne({ tenantId: ctx.tenantId, _id: assertId(String(userId)), tradePartnerId: null });
  if (!u) throw ApiError.notFound('Employee not found');
  return u;
}

/**
 * Nobody reads or decides their own full and final settlement (phase H5): the statement of the caller's own settlement is
 * not found by them (an HR person who is leaving), exactly as the settlement itself is not. The Super Admin may.
 */
/**
 * Tells the open pages that a document changed: only the people who hold hrms.manage, never the whole company (a tenant-wide
 * "HR changed something" would tell every connected employee, at that moment, that a letter was made or released). The statement
 * of a settlement also leaves out the person it is about, unless they are the Super Admin: an HR person who is leaving is told
 * nothing of their own exit.
 */
const docChanged = (ctx, doc) => refreshHr(ctx, doc?.type === 'fnf_statement' ? { leaver: doc.userId } : {});

const ownStatement = (ctx) => (isSuperAdmin(ctx) ? null : { type: 'fnf_statement', userId: ctx.userId });

export async function findDoc(ctx, id, { text = false } = {}) {
  const q = EmployeeDocument.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (text) q.select('+versions.text +versions.values');
  const doc = await q;
  if (!doc || (doc.type === 'fnf_statement' && ownStatement(ctx) && String(doc.userId) === String(ctx.userId))) throw ApiError.notFound('Document not found');
  return doc;
}

// ---------- The access log ----------

/**
 * One line in the document's own history, in addition to the audit log. For a look at the file it must be
 * written (strict: if it cannot be, the file is not handed out); for everything else it is best effort, as the
 * audit log is, because the change itself has already been made.
 */
export async function logAccess(ctx, doc, action, { versionN, note, strict = false } = {}) {
  try {
    await DocumentAccessLog.create({
      tenantId: ctx.tenantId, docId: doc._id, employeeId: doc.userId, userId: ctx.userId, userName: ctx.userName,
      action, versionN: versionN ?? doc.currentVersion ?? null, at: new Date(), ip: ctx.ip, ...(note ? { note } : {}),
    });
  } catch (err) {
    logger.error({ err, action }, 'document access log not written');
    if (strict) throw new ApiError(503, 'AUDIT_UNAVAILABLE', 'The document was not opened because the look could not be recorded. Try again.');
  }
}

export async function accessLog(ctx, id, { page, limit }) {
  const doc = await findDoc(ctx, id);
  const filter = { tenantId: ctx.tenantId, docId: doc._id };
  const paging = parsePaging({ page, limit }, { defaultLimit: 50 });
  const [rows, total] = await Promise.all([
    DocumentAccessLog.find(filter).sort({ at: -1, _id: -1 }).skip(paging.skip).limit(paging.limit).lean(),
    DocumentAccessLog.countDocuments(filter),
  ]);
  await audit(ctx, 'hrms.document.access_log', { entity: KIND, entityId: doc._id, summary: `Read the access log of ${doc.title}` });
  const owner = (await peopleNamed(ctx.tenantId, [doc.userId])).get(String(doc.userId));
  return {
    data: {
      document: { id: sid(doc), title: doc.title, type: doc.type, typeLabel: typeLabel(doc.type), referenceNo: doc.referenceNo || null, employee: owner || null },
      items: rows.map((a) => ({ id: sid(a), action: a.action, versionN: a.versionN ?? null, userId: a.userId ? sid(a.userId) : null, userName: a.userName || null, at: a.at, ip: a.ip || null, note: a.note || null })),
    },
    meta: pageMeta(total, paging),
  };
}

// ---------- Shaping ----------

/** `valid`, `expiring` (within the settings' warning days) or `expired`, from the dates; null when there is no last day. */
export function expiryOf(validUntil, t = today(), warnDays = 30) {
  if (!validUntil) return null;
  if (validUntil < t) return 'expired';
  return validUntil <= addDays(t, warnDays) ? 'expiring' : 'valid';
}

/** Documents as HR sees them: metadata only. A file's id or link is never part of it. */
async function shape(ctx, docs) {
  if (!docs.length) return [];
  const people = await peopleNamed(ctx.tenantId, docs.flatMap((d) => [d.userId, d.createdBy, d.approvedBy, d.releasedBy, d.revokedBy, ...d.versions.flatMap((v) => [v.createdBy, v.approvedBy, v.releasedBy])]));
  const who = (id) => (id ? people.get(String(id)) || null : null);
  const [profiles, templates, settings] = await Promise.all([
    HrProfile.find({ tenantId: ctx.tenantId, userId: { $in: docs.map((d) => d.userId) } }).select('userId employeeCode').lean(),
    DocumentTemplate.find({ tenantId: ctx.tenantId, _id: { $in: docs.map((d) => d.templateId).filter(Boolean) } }).select('name version').lean(),
    getLettersSettings(ctx),
  ]);
  const code = new Map(profiles.map((p) => [String(p.userId), p.employeeCode || null]));
  const tpl = new Map(templates.map((t) => [String(t._id), t.name]));
  const t = today();
  return docs.map((d) => {
    const owner = who(d.userId);
    return {
      id: sid(d), userId: sid(d.userId), employee: owner ? { ...owner, employeeCode: code.get(String(d.userId)) || null } : null,
      type: d.type, typeLabel: typeLabel(d.type), title: d.title, referenceNo: d.referenceNo || null, period: d.period || null,
      status: d.status, source: d.source, currentVersion: d.currentVersion,
      template: d.templateId ? { id: sid(d.templateId), name: tpl.get(String(d.templateId)) || null } : null,
      validUntil: d.validUntil || null, expiry: d.status === 'revoked' ? null : expiryOf(d.validUntil, t, settings.expiryWarnDays),
      approvedAt: d.approvedAt, approvedBy: who(d.approvedBy), releasedAt: d.releasedAt, releasedBy: who(d.releasedBy),
      revokedAt: d.revokedAt, revokedBy: who(d.revokedBy), revokedReason: d.revokedReason || null,
      versions: d.versions.map((v) => ({
        n: v.n, current: v.n === d.currentVersion, createdAt: v.createdAt, createdBy: who(v.createdBy), note: v.note || null,
        mime: v.mime || null, size: v.size || 0, sha256: v.sha256 || null, final: Boolean(v.final), letterDate: v.letterDate || null,
        subject: v.subject || null, templateVersion: v.templateVersion ?? null,
        approvedAt: v.approvedAt, approvedBy: who(v.approvedBy), releasedAt: v.releasedAt, releasedBy: who(v.releasedBy),
      })),
      createdBy: who(d.createdBy), createdAt: d.createdAt, updatedAt: d.updatedAt,
    };
  });
}

export const shapeOne = async (ctx, doc) => (await shape(ctx, [doc]))[0];

// ---------- Reading ----------

const COUNT_STATUSES = ['draft', 'approved', 'released', 'revoked'];

export async function list(ctx, { userId, type, status, source, q, expiry, page, limit }) {
  const and = [];
  if (userId) and.push({ userId: assertId(userId) });
  if (type) and.push({ type });
  if (status) and.push({ status });
  if (source) and.push({ source });
  if (q) {
    const rx = { $regex: escapeRegex(q), $options: 'i' };
    // Every person whose name matches (ids only): a cap here would drop the papers of the others from the list AND from its total, silently.
    const people = await User.find({ tenantId: ctx.tenantId, name: rx, tradePartnerId: null }).select('_id').lean();
    and.push({ $or: [{ title: rx }, { referenceNo: rx }, { userId: { $in: people.map((p) => p._id) } }] });
  }
  if (expiry) {
    const t = today();
    const settings = await getLettersSettings(ctx);
    and.push({ status: { $ne: 'revoked' } });
    and.push(expiry === 'expired' ? { validUntil: { $lt: t } } : { validUntil: { $gte: t, $lte: addDays(t, settings.expiryWarnDays) } });
  }
  const own = ownStatement(ctx);
  if (own) and.push({ $nor: [own] });
  const filter = { tenantId: ctx.tenantId, ...(and.length ? { $and: and } : {}) };
  const paging = parsePaging({ page, limit });
  const [docs, total, byStatus] = await Promise.all([
    EmployeeDocument.find(filter).sort({ updatedAt: -1, _id: -1 }).skip(paging.skip).limit(paging.limit),
    EmployeeDocument.countDocuments(filter),
    EmployeeDocument.aggregate([{ $match: { tenantId: ctx.tenantId, ...(own ? { $nor: [own] } : {}) } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
  ]);
  const counts = Object.fromEntries(COUNT_STATUSES.map((s) => [s, byStatus.find((r) => r._id === s)?.n || 0]));
  return {
    data: { items: await shape(ctx, docs), counts, types: DOC_TYPES.map((t) => ({ key: t.key, label: t.label, how: t.how })), today: today() },
    meta: pageMeta(total, paging),
  };
}

/** One document with its versions. `include: 'data'` also returns what version `version` said (the merged text and the placeholder values, salary included): audited, and written to the access log as a look. */
export async function get(ctx, id, { include, version } = {}) {
  const doc = await findDoc(ctx, id, { text: include === 'data' });
  const out = await shapeOne(ctx, doc);
  if (include === 'data') {
    const v = doc.versions.find((x) => x.n === (version || doc.currentVersion));
    if (!v) throw ApiError.notFound('Version not found');
    await audit(ctx, 'hrms.document.view_data', { entity: KIND, entityId: doc._id, summary: `Viewed the details behind ${doc.title} version ${v.n}` });
    await logAccess(ctx, doc, 'view', { versionN: v.n, note: 'details of the letter', strict: true });
    out.data = { version: v.n, text: v.text || null, values: v.values || null };
  }
  return out;
}

/** The people who have a document of `types` that counts (approved or released; a draft or a revoked one does not), per person. */
export async function documentFacts(ctx, userIds) {
  const out = new Map(userIds.map((u) => [String(u), { count: 0, present: new Set(), expired: 0 }]));
  if (!userIds.length) return out;
  // The leaver's own settlement statement is not counted for them (the same leaver exclusion as findDoc and the lists): an HR person who is leaving
  // must not learn from a count in the directory that a statement of theirs exists. The Super Admin counts everything.
  const own = ownStatement(ctx);
  const rows = await EmployeeDocument.aggregate([
    { $match: { tenantId: ctx.tenantId, userId: { $in: userIds }, status: { $ne: 'revoked' }, ...(own ? { $nor: [own] } : {}) } },
    { $group: { _id: { u: '$userId', t: '$type', s: '$status', expired: { $cond: [{ $and: [{ $ne: ['$validUntil', null] }, { $lt: ['$validUntil', today()] }] }, 1, 0] } }, n: { $sum: 1 } } },
  ]);
  for (const r of rows) {
    const f = out.get(String(r._id.u));
    if (!f) continue;
    f.count += r.n;
    f.expired += r._id.expired * r.n;
    if (r._id.s === 'approved' || r._id.s === 'released') f.present.add(r._id.t);
  }
  return out;
}

const withLabel = (types) => types.map((key) => ({ type: key, label: typeLabel(key) }));

/** An employee's vault: every document, what the company requires and what of that is missing, and what has expired. */
export async function vault(ctx, userId) {
  const user = await employeeOf(ctx, userId);
  const [settings, docs, profile, branch] = await Promise.all([
    getLettersSettings(ctx),
    EmployeeDocument.find({ tenantId: ctx.tenantId, userId: user._id, ...(ownStatement(ctx) && String(user._id) === String(ctx.userId) ? { type: { $ne: 'fnf_statement' } } : {}) }).sort({ updatedAt: -1, _id: -1 }),
    HrProfile.findOne({ tenantId: ctx.tenantId, userId: user._id }).select('employeeCode department joinDate').lean(),
    user.branchId ? Branch.findOne({ tenantId: ctx.tenantId, _id: user.branchId }).select('name').lean() : null,
  ]);
  const items = await shape(ctx, docs);
  const present = new Set(docs.filter((d) => ['approved', 'released'].includes(d.status)).map((d) => d.type));
  const missing = settings.requiredTypes.filter((t) => !present.has(t));
  return {
    employee: {
      id: sid(user), name: user.name, title: user.title || null, status: user.status, branch: branch ? { id: sid(branch), name: branch.name } : null,
      employeeCode: profile?.employeeCode || null, department: profile?.department || null, joinDate: profile?.joinDate || null,
    },
    required: withLabel(settings.requiredTypes),
    missing: withLabel(missing),
    expired: items.filter((d) => d.expiry === 'expired').map((d) => ({ id: d.id, type: d.type, typeLabel: d.typeLabel, title: d.title, validUntil: d.validUntil })),
    counts: { documents: items.filter((d) => d.status !== 'revoked').length, missing: missing.length },
    documents: items,
    types: DOC_TYPES.map((t) => ({ key: t.key, label: t.label, how: t.how })),
  };
}

/** Who is missing which of the required documents: employees with something missing, paged. */
export async function missingReport(ctx, { type, q, branchId, page, limit }) {
  const settings = await getLettersSettings(ctx);
  const required = type ? settings.requiredTypes.filter((t) => t === type) : settings.requiredTypes;
  const filter = { tenantId: ctx.tenantId, status: 'active', tradePartnerId: null, ...(branchId ? { branchId: assertId(branchId) } : {}) };
  if (q) filter.name = { $regex: escapeRegex(q), $options: 'i' };
  // Read from the first COUNT_LIMITS.documentPeople employees (by name); `summary.truncated` and `summary.cap` say when the company has more, and the page says so.
  const found = await User.find(filter).sort({ name: 1, _id: 1 }).select('name title branchId').limit(COUNT_LIMITS.documentPeople + 1).lean();
  const truncated = found.length > COUNT_LIMITS.documentPeople;
  const people = truncated ? found.slice(0, COUNT_LIMITS.documentPeople) : found;
  const facts = await documentFacts(ctx, people.map((p) => p._id));
  const rows = people
    .map((p) => ({ p, missing: required.filter((t) => !facts.get(String(p._id)).present.has(t)) }))
    .filter((r) => r.missing.length);
  const paging = parsePaging({ page, limit });
  const slice = rows.slice(paging.skip, paging.skip + paging.limit);
  const [profiles, branches] = await Promise.all([
    HrProfile.find({ tenantId: ctx.tenantId, userId: { $in: slice.map((r) => r.p._id) } }).select('userId employeeCode department').lean(),
    Branch.find({ tenantId: ctx.tenantId, _id: { $in: slice.map((r) => r.p.branchId).filter(Boolean) } }).select('name').lean(),
  ]);
  const prof = new Map(profiles.map((x) => [String(x.userId), x]));
  const br = new Map(branches.map((b) => [String(b._id), b.name]));
  return {
    data: {
      required: withLabel(settings.requiredTypes),
      summary: { employees: people.length, incomplete: rows.length, complete: people.length - rows.length, truncated, cap: COUNT_LIMITS.documentPeople },
      items: slice.map(({ p, missing }) => ({
        employee: { id: sid(p), name: p.name, title: p.title || null, employeeCode: prof.get(String(p._id))?.employeeCode || null, department: prof.get(String(p._id))?.department || null, branch: p.branchId ? br.get(String(p.branchId)) || null : null },
        missing: withLabel(missing),
        have: facts.get(String(p._id)).count,
      })),
    },
    meta: pageMeta(rows.length, paging),
  };
}

// ---------- Opening a version ----------

/**
 * A short-lived link to one version's PDF (the current one unless `version` says another), through the audited
 * opener: the audit entry is written first, the access log next (a look that cannot be recorded hands out nothing).
 * `mode` says whether it is a look or a download; a draft opens as the watermarked preview.
 */
export async function openVersion(ctx, id, { version, mode = 'view' } = {}) {
  const doc = await findDoc(ctx, id);
  const v = doc.versions.find((x) => x.n === (version || doc.currentVersion));
  if (!v) throw ApiError.notFound('Version not found');
  const owner = (await peopleNamed(ctx.tenantId, [doc.userId])).get(String(doc.userId));
  const download = mode === 'download';
  const opened = await openConfidentialFile(ctx, v.fileId, {
    entity: KIND, entityId: doc._id, action: download ? 'hrms.document.download' : 'hrms.document.open',
    summary: `${download ? 'Downloaded' : 'Opened'} ${doc.title} version ${v.n} of ${owner?.name || 'an employee'}`,
  });
  await logAccess(ctx, doc, download ? 'download' : 'view', { versionN: v.n, strict: true });
  return { ...opened, id: sid(doc), document: { id: sid(doc), title: doc.title, version: v.n, status: doc.status, preview: !v.final && doc.source === 'generated' } };
}

// ---------- Making versions ----------

/** Removes a file we saved when the step after it failed. */
export const dropFile = (file) => FileObject.updateOne({ _id: file._id }, { $set: { deletedAt: new Date() } }).catch(() => {});

/** The version record of a PDF we are about to store. */
export const versionOf = (file, buffer, extra) => ({ fileId: file._id, mime: PDF, size: buffer.length, sha256: sha256Buffer(buffer), ...extra });

/**
 * Adds version n+1 to a document, atomically against the version it was read at: someone else's change in
 * between is a 409, not a lost update. The document goes to `status` (a letter back to draft, a payslip or a
 * scanned paper to approved) and the stamps of approval, release and revocation of the old version are cleared
 * from the document (each version keeps its own).
 */
export async function pushVersion(ctx, doc, { file, version, status, set = {} }) {
  const n = doc.currentVersion + 1;
  const res = await EmployeeDocument.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: doc._id, currentVersion: doc.currentVersion },
    {
      $push: { versions: { ...version, n, fileId: file._id, createdAt: new Date(), createdBy: ctx.userId } },
      $set: { currentVersion: n, status, approvedAt: null, approvedBy: null, releasedAt: null, releasedBy: null, revokedAt: null, revokedBy: null, revokedReason: null, updatedBy: ctx.userId, ...set },
    },
    { returnDocument: 'after' },
  ).catch(async (err) => {
    await dropFile(file);
    // Back to draft while another draft of the same type is waiting for the same person (the one-draft index).
    if (err?.code === 11000) throw ApiError.conflict('This person already has another draft of this type. Open that one and make it again, or revoke it first.');
    throw err;
  });
  if (!res) { await dropFile(file); throw ApiError.conflict('This document was changed by someone else a moment ago. Open it again and retry.'); }
  return res;
}

// ---------- Letters from templates ----------

/** The approved template to make a letter from: the one asked for, or the only approved one of the type. */
async function pickTemplate(ctx, type, templateId, preferId) {
  const load = (id) => DocumentTemplate.findOne({ tenantId: ctx.tenantId, _id: assertId(String(id)) });
  if (templateId) {
    const t = await load(templateId);
    if (!t) throw ApiError.notFound('Template not found');
    if (t.type !== type) throw ApiError.badRequest(`That template is for the ${typeLabel(t.type).toLowerCase()}, not the ${typeLabel(type).toLowerCase()}`);
    if (t.status !== 'approved') throw ApiError.conflict('Only an approved template makes a letter. Approve it in Document templates first.');
    return t;
  }
  if (preferId) {
    const t = await load(preferId);
    if (t && t.status === 'approved' && t.type === type) return t;
  }
  const approved = await DocumentTemplate.find({ tenantId: ctx.tenantId, type, status: 'approved' }).sort({ approvedAt: -1 });
  if (!approved.length) throw ApiError.conflict(`There is no approved template for the ${typeLabel(type).toLowerCase()}. Approve one in Document templates first.`);
  if (approved.length > 1) throw new ApiError(400, 'BAD_REQUEST', `There is more than one approved template for the ${typeLabel(type).toLowerCase()}. Choose which one to use.`, { templates: approved.map((t) => ({ id: sid(t), name: t.name })) });
  return approved[0];
}

/** The placeholder values of one employee, `undefined` where the company has not recorded the thing. Salary figures only for the types that print them. */
async function valuesFor(ctx, user, type, head, settings) {
  const [profile, branch] = await Promise.all([
    HrProfile.findOne({ tenantId: ctx.tenantId, userId: user._id }).select('employeeCode department joinDate salary').lean(),
    user.branchId ? Branch.findOne({ tenantId: ctx.tenantId, _id: user.branchId }).select('name').lean() : null,
  ]);
  const filled = (v) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const values = {
    employee_name: filled(user.name), employee_code: filled(profile?.employeeCode), job_title: filled(user.title), department: filled(profile?.department),
    branch: filled(branch?.name), join_date: profile?.joinDate ? letterDate(profile.joinDate) : undefined, today: letterDate(today()),
    company_name: filled(head.company.name), signatory_name: filled(settings.signatoryName), signatory_title: filled(settings.signatoryTitle),
  };
  if (SALARY_TYPES.includes(type)) {
    const s = profile?.salary || {};
    const amount = (p) => (p > 0 ? money(p) : undefined);
    // A person paid one monthly salary keeps the basic, HRA and allowances of an earlier structure on the profile; they are not their pay now, so a letter never prints them.
    const structured = salaryMode(s) === 'structured';
    Object.assign(values, {
      salary_monthly: amount(s.gross), salary_basic: structured ? amount(s.basic) : undefined, salary_hra: structured ? amount(s.hra) : undefined, salary_allowances: structured ? amount(s.allowances) : undefined,
    });
  }
  return values;
}

const LABELS = Object.fromEntries(PLACEHOLDERS.map((p) => [p.key, p.label.toLowerCase()]));

/**
 * Makes a letter for one employee from an approved template: the merged text, a reference number from the
 * type's series (kept when `doc` is given) and a draft PDF (with the DRAFT watermark). Everything the template
 * uses must be recorded: a missing detail is a 422 naming it, never a blank in a letter.
 */
async function makeLetter(ctx, { user, type, templateId, extra = {}, title, note, doc = null }) {
  const meta = typeOf(type);
  if (!meta || meta.how !== 'template') throw ApiError.badRequest(`${typeLabel(type)} is not made from a template`);
  const template = await pickTemplate(ctx, type, templateId, doc?.templateId);
  const settings = await getLettersSettings(ctx);
  if (!settings.signatoryName.trim()) throw new ApiError(409, 'LETTER_SETTINGS_MISSING', 'Set who signs the letters (Letter settings) before making one.');
  if (!doc && await EmployeeDocument.exists({ tenantId: ctx.tenantId, userId: user._id, type, status: 'draft' })) {
    throw ApiError.conflict(`${user.name} already has a draft ${typeLabel(type).toLowerCase()}. Open it and make it again, or revoke it first.`);
  }
  const head = await loadLetterhead(ctx);
  const values = await valuesFor(ctx, user, type, head, settings);

  const used = [...new Set([...parsePlaceholders(template.subject).keys, ...parsePlaceholders(template.body).keys])];
  const missing = [];
  for (const key of used) {
    const name = extraName(key);
    if (name !== null) {
      const v = typeof extra[name] === 'string' ? extra[name].trim() : '';
      if (v) values[key] = v; else missing.push({ key, label: `${name.replace(/_/g, ' ')} (type it when making the letter)` });
    } else if (key !== 'reference_no' && !values[key]) {
      missing.push({ key, label: LABELS[key] || key });
    }
  }
  if (missing.length) {
    throw new ApiError(422, 'MISSING_DETAILS', `This letter cannot be made yet. ${user.name} has no ${missing.map((m) => m.label).join(', ')}. Fill them in (the employee directory, the salary, the letter settings) and try again.`, { missing });
  }
  // Every value is checked before a number is taken from the series: a letter that cannot be printed uses none.
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) continue;
    if (/\{\{|\}\}/.test(value)) throw ApiError.badRequest(`The ${LABELS[key] || key} contains "{{" or "}}", which a letter cannot print`);
    printable(value, { what: `The ${LABELS[key] || key}` });
  }
  const referenceNo = doc?.referenceNo || await nextReference(ctx, type);
  values.reference_no = referenceNo;
  const text = renderText(template.body, values);
  const subject = renderText(template.subject, values);
  // Kept as the letter used them; the `extra.` ones nested, because a stored key may not hold a dot.
  const stored = { extra: {} };
  for (const k of used) {
    if (values[k] === undefined) continue;
    const name = extraName(k);
    if (name !== null) stored.extra[name] = values[k]; else stored[k] = values[k];
  }
  const signatory = { name: settings.signatoryName, title: settings.signatoryTitle, signed: settings.placeSignature && Boolean(head.signature) };
  const date = today();
  const buffer = await renderLetterPdf(ctx, { draft: true, referenceNo, letterDate: date, subject, text, signatory, letterhead: head });
  const docId = doc?._id || new mongoose.Types.ObjectId();
  const n = (doc?.currentVersion || 0) + 1;
  const file = await saveFile(ctx, { buffer, name: `${referenceNo.replace(/\//g, '-')}-v${n}-draft.pdf`, mime: PDF, purpose: DOC_PURPOSE, ref: { kind: KIND, id: docId } });
  const version = versionOf(file, buffer, {
    final: false, note: note || undefined, templateId: template._id, templateVersion: template.version, letterDate: date, subject, signatory, text, values: stored,
  });
  let saved;
  try {
    if (doc) saved = await pushVersion(ctx, doc, { file, version, status: 'draft', set: { templateId: template._id } });
    else {
      saved = await EmployeeDocument.create({
        _id: docId, tenantId: ctx.tenantId, userId: user._id, type, title: title || meta.label, referenceNo, status: 'draft', source: 'generated',
        templateId: template._id, versions: [{ ...version, n: 1, createdBy: ctx.userId, createdAt: new Date() }], currentVersion: 1, createdBy: ctx.userId, updatedBy: ctx.userId,
      });
    }
  } catch (err) {
    await dropFile(file);
    // Two letters of one type for one person made at the same moment: the second finds the first one's draft (the one-draft index).
    if (!doc && err?.code === 11000 && err.keyPattern?.referenceNo === undefined) throw ApiError.conflict(`${user.name} already has a draft ${typeLabel(type).toLowerCase()}. Open it and make it again, or revoke it first.`);
    throw err;
  }
  await audit(ctx, 'hrms.document.generate', { entity: KIND, entityId: saved._id, summary: `Made ${meta.label.toLowerCase()} ${referenceNo} for ${user.name} (version ${saved.currentVersion}, draft)` });
  await logAccess(ctx, saved, 'generate', { versionN: saved.currentVersion });
  await docChanged(ctx, saved);
  return shapeOne(ctx, saved);
}

/**
 * Service for other phases and for the route: a draft letter of `type` for one employee, from an approved
 * template. `extra` carries the values of the template's `{{extra.name}}` placeholders (a last working day, an
 * effective date). Returns the document record (status draft, a watermarked preview as its first version).
 */
export async function generateForEmployee(ctx, { userId, type, templateId, extra, title, note }) {
  const user = await employeeOf(ctx, userId);
  return makeLetter(ctx, { user, type, templateId, extra, title, note });
}

/** Makes a document's letter again (a new version, the document back to draft), optionally from another approved template or with other `extra` values. */
export async function regenerate(ctx, id, { templateId, extra, note } = {}) {
  const doc = await findDoc(ctx, id);
  if (doc.source !== 'generated' || typeOf(doc.type)?.how !== 'template') throw ApiError.conflict('Only a letter made from a template can be made again here. Add a new scan to a filed paper; payslips are made from the Payslips page.');
  if (doc.status === 'revoked') throw ApiError.conflict('A revoked document cannot be changed. Make a new one.');
  const user = await employeeOf(ctx, doc.userId);
  return makeLetter(ctx, { user, type: doc.type, templateId, extra, note, doc });
}

// ---------- Approve, release, revoke ----------

/**
 * Approves a draft: not by the one who made its current version, and not by the person it is about (`assertNotAboutYou`), unless the
 * Super Admin. A letter is made again without the DRAFT watermark from the very text that was previewed (the preview file is dropped).
 */
export async function approve(ctx, id) {
  const doc = await findDoc(ctx, id, { text: true });
  if (doc.status !== 'draft') throw ApiError.conflict(`Only a draft can be approved. This one is ${doc.status}.`);
  // The statement of a settlement is approved by its settlement (the final copy is saved approved when the payment is recorded), never here: a draft
  // made before the payment could otherwise be approved and released to the employee by a second person, round the payment and the approvals.
  if (doc.type === 'fnf_statement' && await mongoose.models.Settlement?.exists({ tenantId: ctx.tenantId, 'statement.documentId': doc._id })) {
    throw ApiError.conflict('The statement of a settlement is approved by its settlement when the payment is recorded, not here. Open the settlement.');
  }
  assertNotAboutYou(ctx, doc, 'approved');
  const cur = currentOf(doc);
  if (String(cur.createdBy) === String(ctx.userId) && !isSuperAdmin(ctx)) {
    throw ApiError.forbidden('The person who made a document cannot approve it. Ask another HR person or the Super Admin.');
  }
  let file = null;
  let buffer = null;
  if (cur.text) {
    buffer = await renderLetterPdf(ctx, { draft: false, referenceNo: doc.referenceNo, letterDate: cur.letterDate, subject: cur.subject, text: cur.text, signatory: cur.signatory?.toObject ? cur.signatory.toObject() : cur.signatory });
    file = await saveFile(ctx, { buffer, name: `${String(doc.referenceNo || doc.title).replace(/\//g, '-')}-v${cur.n}.pdf`, mime: PDF, purpose: DOC_PURPOSE, ref: { kind: KIND, id: doc._id } });
  }
  const now = new Date();
  const set = {
    status: 'approved', approvedAt: now, approvedBy: ctx.userId, updatedBy: ctx.userId,
    'versions.$[v].approvedAt': now, 'versions.$[v].approvedBy': ctx.userId,
    ...(file ? { 'versions.$[v].fileId': file._id, 'versions.$[v].size': buffer.length, 'versions.$[v].sha256': sha256Buffer(buffer), 'versions.$[v].final': true, 'versions.$[v].mime': PDF } : {}),
  };
  const res = await EmployeeDocument.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: doc._id, status: 'draft', currentVersion: cur.n },
    { $set: set },
    { returnDocument: 'after', arrayFilters: [{ 'v.n': cur.n }] },
  );
  if (!res) { if (file) await dropFile(file); throw ApiError.conflict('This document was changed by someone else a moment ago. Open it again and retry.'); }
  if (file) await dropFile({ _id: cur.fileId });
  await audit(ctx, 'hrms.document.approve', { entity: KIND, entityId: doc._id, summary: `Approved ${doc.title}${doc.referenceNo ? ` ${doc.referenceNo}` : ''} version ${cur.n}` });
  await logAccess(ctx, res, 'approve', { versionN: cur.n });
  await docChanged(ctx, res);
  return shapeOne(ctx, res);
}

/**
 * What a release says about the email, plainly. `delivered` means the mail server accepted the message; `attached` is true only
 * when it was delivered with the PDF; `status` is one of: not requested, mail not configured, delivered, not delivered
 * (`reason` and `note` say why). Nothing here ever claims a send that did not happen.
 */
const NO_EMAIL = { requested: false, delivered: false, status: 'not requested', attached: false, reason: null, note: null };

/** Why a send that did not throw was not delivered, in words for HR. */
const MAIL_REASONS = { RECIPIENT_REJECTED: 'the mail server refused the address' };

async function emailEmployee(ctx, user, doc, cur) {
  const base = { requested: true, delivered: false, status: 'not delivered', attached: false, reason: null, note: null };
  const handOver = 'The employee was told in the app only. HR hands the document over.';
  if (!mailer.mailConfigured()) {
    return { ...base, status: 'mail not configured', reason: 'mail not configured', note: 'Mail is not set up, so nothing was emailed. Hand the document over in person or by print.' };
  }
  if (!user.email) return { ...base, reason: 'no email address', note: 'The employee has no email address on record.' };
  // Only a PDF is emailed (the mailer refuses anything else): a filed scan that is a picture is handed over.
  if (cur.mime !== PDF) return { ...base, reason: 'only PDF files are emailed', note: `This paper is not a PDF, so it was not emailed. ${handOver}` };
  // The send is recorded BEFORE the file leaves (the employee id and the document id, no address and no text); if it cannot be recorded nothing is read or sent.
  try {
    await AuditLog.create({
      tenantId: ctx.tenantId, userId: ctx.userId, userName: ctx.userName, action: 'hrms.document.email', entity: KIND, entityId: doc._id,
      summary: `Emailing version ${cur.n} of document ${doc._id} as a PDF to employee ${user._id}`, ip: ctx.ip,
    });
  } catch (err) {
    logger.error({ err }, 'release: the email was not sent because the send could not be recorded');
    return { ...base, reason: 'the send could not be recorded', note: `Nothing was emailed because the send could not be recorded. ${handOver}` };
  }
  try {
    const { buffer } = await readFileBuffer(ctx, String(cur.fileId));
    const r = await mailer.sendMail({
      to: user.email,
      subject: `A document is ready with HR: ${doc.title}`,
      text: `Hello ${user.name},\n\nThe document "${doc.title}"${doc.referenceNo ? ` (${doc.referenceNo})` : ''} is ready with HR. It is attached to this email as a PDF.\n\nThis is an automated message.`,
      attachments: [{ filename: `${String(doc.referenceNo || doc.title).replace(/[\\/]/g, '-')}.pdf`, content: buffer, contentType: PDF }],
    });
    if (r.delivered) return { ...base, delivered: true, status: 'delivered', attached: true };
    if (r.reason === 'SMTP_NOT_CONFIGURED') return { ...base, status: 'mail not configured', reason: 'mail not configured', note: 'Mail is not set up, so nothing was emailed. Hand the document over in person or by print.' };
    return { ...base, reason: MAIL_REASONS[r.reason] || 'the mail was not accepted', note: `The mail system did not take the message. ${handOver}` };
  } catch (err) {
    logger.error({ err }, 'release: the email could not be sent');
    // A PDF the mailer refuses (too large, not a real PDF) says so; any other failure is the mail system's.
    if (err?.code === 'MAIL_ATTACHMENT_REFUSED') return { ...base, reason: 'the PDF cannot be emailed', note: `${err.message}. ${handOver}` };
    return { ...base, reason: 'the mail could not be sent', note: `The mail system refused the message. ${handOver}` };
  }
}

/**
 * Releases an approved document (not by the person it is about, unless the Super Admin): the version is frozen, the employee is told in the app that a document is
 * ready with HR (they have no page for their documents), and with `emailEmployee` the PDF goes to their registered
 * address as an attachment, when mail is set up. The reply says exactly what happened (delivered with the PDF, mail
 * not configured, or not delivered and why), and the audit entries carry no address.
 */
export async function release(ctx, id, { emailEmployee: wantEmail = false } = {}) {
  const doc = await findDoc(ctx, id);
  if (doc.status !== 'approved') throw ApiError.conflict(doc.status === 'draft' ? 'Approve the document before releasing it.' : `Only an approved document can be released. This one is ${doc.status}.`);
  assertNotAboutYou(ctx, doc, 'released');
  const cur = currentOf(doc);
  const now = new Date();
  const res = await EmployeeDocument.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: doc._id, status: 'approved', currentVersion: cur.n },
    { $set: { status: 'released', releasedAt: now, releasedBy: ctx.userId, updatedBy: ctx.userId, 'versions.$[v].releasedAt': now, 'versions.$[v].releasedBy': ctx.userId } },
    { returnDocument: 'after', arrayFilters: [{ 'v.n': cur.n }] },
  );
  if (!res) throw ApiError.conflict('This document was changed by someone else a moment ago. Open it again and retry.');
  const user = await User.findOne({ tenantId: ctx.tenantId, _id: doc.userId }).setOptions({ withDeleted: true });
  const note = await notify(ctx.tenantId, doc.userId, { type: 'hrms.document.ready', title: 'A document is ready with HR', body: `${doc.title} is ready. Please ask HR for your copy.` });
  const email = wantEmail && user ? await emailEmployee(ctx, user, doc, cur) : NO_EMAIL;
  await audit(ctx, 'hrms.document.release', {
    entity: KIND, entityId: doc._id,
    summary: `Released ${doc.title}${doc.referenceNo ? ` ${doc.referenceNo}` : ''} version ${cur.n} to ${user?.name || 'the employee'} (${wantEmail ? `email ${email.status}` : 'no email'})`,
  });
  await logAccess(ctx, res, 'release', { versionN: cur.n, note: wantEmail ? `email ${email.status}` : undefined });
  await docChanged(ctx, res);
  return { document: await shapeOne(ctx, res), notified: Boolean(note), email };
}

/** Revokes a document (any that is not revoked yet), with a reason. The record stays, every version in it. */
export async function revoke(ctx, id, { reason }) {
  const doc = await findDoc(ctx, id);
  if (doc.status === 'revoked') throw ApiError.conflict('This document is already revoked.');
  const res = await EmployeeDocument.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: doc._id, status: { $ne: 'revoked' } },
    { $set: { status: 'revoked', revokedAt: new Date(), revokedBy: ctx.userId, revokedReason: reason, updatedBy: ctx.userId } },
    { returnDocument: 'after' },
  );
  if (!res) throw ApiError.conflict('This document is already revoked.');
  await audit(ctx, 'hrms.document.revoke', { entity: KIND, entityId: doc._id, summary: `Revoked ${doc.title}${doc.referenceNo ? ` ${doc.referenceNo}` : ''} (was ${doc.status}): ${reason}`, changes: { status: { from: doc.status, to: 'revoked' } } });
  await logAccess(ctx, res, 'revoke', { note: reason });
  await docChanged(ctx, res);
  return shapeOne(ctx, res);
}

// ---------- Scanned papers ----------

const SIGNATURES = [
  { mime: 'application/pdf', test: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-' },
  { mime: 'image/png', test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: 'image/jpeg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/webp', test: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
];

/**
 * Takes a scanned paper HR uploaded (purpose hr.doc) for a record: the caller's own upload, not on any record yet,
 * a PDF or a picture whose bytes really are one. The file is claimed for the document with one atomic update,
 * so it cannot be attached twice. Returns the file; `release` puts it back if what follows fails.
 */
async function claimUpload(ctx, fileId, docId) {
  const [file] = await assertFiles(ctx, [fileId], { purpose: DOC_PURPOSE, ownOnly: true });
  if (file.purpose !== DOC_PURPOSE) throw ApiError.badRequest('Upload the paper as an HR document (purpose hr.doc)');
  if (!UPLOAD_MIME.includes(file.mime)) throw ApiError.badRequest('A scanned paper is a PDF or a picture (JPEG, PNG or WebP)');
  const { buffer } = await readFileBuffer(ctx, String(file._id));
  if (!SIGNATURES.find((s) => s.mime === file.mime)?.test(buffer)) throw ApiError.badRequest('The file is not what its type says. Upload a real PDF or picture.');
  const res = await FileObject.updateOne({ tenantId: ctx.tenantId, _id: file._id, ownerId: ctx.userId, 'ref.id': null }, { $set: { ref: { kind: KIND, id: docId } } });
  if (!res.matchedCount) throw ApiError.badRequest('This file is already attached to a record');
  return { file, buffer };
}
const unclaim = (file) => FileObject.updateOne({ _id: file._id }, { $unset: { ref: 1 } }).catch(() => {});

/** A last day for a paper: a real day within the guard years. */
function checkValidUntil(validUntil) {
  if (!validUntil) return null;
  if (validUntil > addDays(today(), 366 * 50)) throw ApiError.badRequest('That last day is too far ahead');
  return validUntil;
}

/** Files a scanned paper in an employee's vault. It is filed approved (HR is the one who filed it); there is no draft step for a scan. */
export async function upload(ctx, { userId, type, title, fileId, validUntil, note }) {
  if (!UPLOAD_TYPES.includes(type)) throw ApiError.badRequest(`A ${typeLabel(type).toLowerCase()} is made by the system, not filed as a scan`);
  const user = await employeeOf(ctx, userId);
  const last = checkValidUntil(validUntil);
  const docId = new mongoose.Types.ObjectId();
  const { file, buffer } = await claimUpload(ctx, fileId, docId);
  let doc;
  try {
    doc = await EmployeeDocument.create({
      _id: docId, tenantId: ctx.tenantId, userId: user._id, type, title, status: 'approved', source: 'uploaded', validUntil: last,
      versions: [{ n: 1, fileId: file._id, mime: file.mime, size: buffer.length, sha256: sha256Buffer(buffer), final: true, createdAt: new Date(), createdBy: ctx.userId, note: note || undefined }],
      currentVersion: 1, createdBy: ctx.userId, updatedBy: ctx.userId,
    });
  } catch (err) { await unclaim(file); throw err; }
  await audit(ctx, 'hrms.document.upload', { entity: KIND, entityId: doc._id, summary: `Filed ${typeLabel(type).toLowerCase()} "${title}" for ${user.name}` });
  await logAccess(ctx, doc, 'modify', { versionN: 1, note: 'scanned paper filed' });
  await docChanged(ctx, doc);
  return shapeOne(ctx, doc);
}

/** A corrected or newer scan of a filed paper: version n+1 (the document stays approved). */
export async function addScan(ctx, id, { fileId, note }) {
  const doc = await findDoc(ctx, id);
  if (doc.source !== 'uploaded') throw ApiError.conflict('Only a filed paper takes a new scan. Make a letter again with Regenerate.');
  if (doc.status === 'revoked') throw ApiError.conflict('A revoked document cannot be changed. File a new one.');
  const { file, buffer } = await claimUpload(ctx, fileId, doc._id);
  let saved;
  try { saved = await pushVersion(ctx, doc, { file, version: { mime: file.mime, size: buffer.length, sha256: sha256Buffer(buffer), final: true, note: note || undefined }, status: 'approved' }); }
  catch (err) { await unclaim(file); throw err; }
  await audit(ctx, 'hrms.document.version', { entity: KIND, entityId: doc._id, summary: `Added a new scan (version ${saved.currentVersion}) to ${doc.title}` });
  await logAccess(ctx, saved, 'modify', { versionN: saved.currentVersion, note: 'new scan' });
  await docChanged(ctx, saved);
  return shapeOne(ctx, saved);
}

/** Changes a document's title, or a filed paper's last day (null clears it). */
export async function update(ctx, id, input) {
  const doc = await findDoc(ctx, id);
  if (doc.status === 'revoked') throw ApiError.conflict('A revoked document cannot be changed.');
  const set = {};
  if (input.title !== undefined) set.title = input.title;
  if (input.validUntil !== undefined) {
    if (doc.source !== 'uploaded') throw ApiError.badRequest('Only a filed paper has a last day');
    set.validUntil = checkValidUntil(input.validUntil);
  }
  if (!Object.keys(set).length) throw ApiError.badRequest('Nothing to change');
  const changes = diff(doc, { ...doc.toObject(), ...set }, Object.keys(set));
  const res = await EmployeeDocument.findOneAndUpdate({ tenantId: ctx.tenantId, _id: doc._id, status: { $ne: 'revoked' } }, { $set: { ...set, updatedBy: ctx.userId } }, { returnDocument: 'after' });
  if (!res) throw ApiError.conflict('This document was changed by someone else a moment ago. Open it again and retry.');
  await audit(ctx, 'hrms.document.update', { entity: KIND, entityId: doc._id, summary: `Changed the details of ${doc.title}`, changes });
  await logAccess(ctx, res, 'modify', { note: Object.keys(set).join(', ') });
  await docChanged(ctx, res);
  return shapeOne(ctx, res);
}

// ---------- Services for the other phases ----------

/**
 * Stores a PDF another phase made (the full and final statement, a payslip file…) as a document of the vault:
 * a draft, or approved when that phase has its own approval. `documentId` adds a version to a document it made
 * before. A reference number is not taken unless the type has a series and `referenceNo` says so: pass the one
 * the caller printed (allocate it with allocateReference). Returns the document record.
 */
export async function saveGeneratedPdf(ctx, { userId, type, title, buffer, source = 'generated', status = 'draft', referenceNo, documentId, note, period }) {
  if (!typeOf(type)) throw ApiError.badRequest('Unknown document type');
  if (!['generated', 'payslip'].includes(source)) throw ApiError.badRequest('source is generated or payslip');
  if (!['draft', 'approved'].includes(status)) throw ApiError.badRequest('status is draft or approved');
  if (!Buffer.isBuffer(buffer) || buffer.subarray(0, 5).toString('latin1') !== '%PDF-') throw ApiError.badRequest('That is not a PDF');
  const user = await employeeOf(ctx, userId);
  if (documentId) {
    const doc = await findDoc(ctx, documentId);
    if (String(doc.userId) !== String(user._id) || doc.type !== type) throw ApiError.badRequest('That document belongs to another person or another type');
    if (doc.status === 'revoked') throw ApiError.conflict('A revoked document cannot be changed.');
    const file = await saveFile(ctx, { buffer, name: `${String(doc.referenceNo || doc.title).replace(/\//g, '-')}-v${doc.currentVersion + 1}.pdf`, mime: PDF, purpose: DOC_PURPOSE, ref: { kind: KIND, id: doc._id } });
    const saved = await pushVersion(ctx, doc, { file, version: { ...versionOf(file, buffer, { final: true, note: note || undefined }) }, status });
    await audit(ctx, 'hrms.document.generate', { entity: KIND, entityId: doc._id, summary: `Stored version ${saved.currentVersion} of ${doc.title} for ${user.name}` });
    await logAccess(ctx, saved, 'generate', { versionN: saved.currentVersion });
    await docChanged(ctx, saved);
    return shapeOne(ctx, saved);
  }
  const docId = new mongoose.Types.ObjectId();
  const file = await saveFile(ctx, { buffer, name: `${String(referenceNo || title).replace(/[\\/]/g, '-')}-v1.pdf`, mime: PDF, purpose: DOC_PURPOSE, ref: { kind: KIND, id: docId } });
  let doc;
  try {
    doc = await EmployeeDocument.create({
      _id: docId, tenantId: ctx.tenantId, userId: user._id, type, title, status, source, ...(referenceNo ? { referenceNo } : {}), ...(period ? { period } : {}),
      versions: [{ ...versionOf(file, buffer, { final: true, note: note || undefined }), n: 1, createdAt: new Date(), createdBy: ctx.userId }], currentVersion: 1, createdBy: ctx.userId, updatedBy: ctx.userId,
    });
  } catch (err) {
    await dropFile(file);
    if (err?.code === 11000 && err.keyPattern?.referenceNo === undefined && err.keyPattern?.period === undefined) throw ApiError.conflict(`${user.name} already has a draft ${typeLabel(type).toLowerCase()}. Add a version to it instead.`);
    if (err?.code === 11000) throw ApiError.conflict('This document is already in the vault (same reference number, or the same payslip month). Add a version to it instead.');
    throw err;
  }
  await audit(ctx, 'hrms.document.generate', { entity: KIND, entityId: doc._id, summary: `Stored ${typeLabel(type).toLowerCase()} "${title}" for ${user.name} (${status})` });
  await logAccess(ctx, doc, 'generate', { versionN: 1 });
  await docChanged(ctx, doc);
  return shapeOne(ctx, doc);
}

export { nextReference as allocateReference } from './documents-settings.js';
