import mongoose from 'mongoose';
import { Service, Tenant, User, Customer, nextSeq } from '../../models/index.js';
import { getSetting, setSetting } from '../../services/settings.service.js';
import { loadFiles } from '../../services/files.service.js';
import { entitlement, platformConfig } from '../../services/plan.service.js';
import { audit } from '../../services/audit.service.js';
import { getBillingSettings } from '../billing-plus/settings.js';
import { can, hasFeature } from '../../middleware/auth.js';
import { sign, safeEqual, randomToken } from '../../utils/crypto.js';
import { runWithTenant } from '../../utils/tenantContext.js';
import { ApiError } from '../../utils/errors.js';
import { emitToTenant } from '../../realtime/socket.js';
import { loadTicket, history } from './common.js';

/**
 * Service report: the customer's no-login page for a finished job, and its settings.
 *
 * Settings (key `service.report`): one "All branches" block and optional per-branch blocks. A branch
 * field left empty falls back to All branches, then to the branch's own phone, then the organisation:
 *   { all: { waNumberId: 'auto'|<id>, complaintPhone, reviewUrl, message },
 *     branches: { <branchId>: { waNumberId: 'inherit'|'auto'|<id>, complaintPhone, reviewUrl, message } } }
 *
 * The report link is `/r/service/<serviceId>.<hmac>`: the HMAC covers the tenant, the ticket and a
 * random per-ticket key (Service.reportKey, never selected by default), so a new key revokes old links.
 */
export const REPORT_KEY = 'service.report';
export const DEFAULT_MESSAGE = 'For any complaint or feedback about this service, call us anytime.';
const FIELDS = ['waNumberId', 'complaintPhone', 'reviewUrl', 'message'];

const Branch = () => mongoose.models.Branch;
const WaNumber = () => mongoose.models.WaNumber;
const clean = (o = {}) => Object.fromEntries(FIELDS.filter((k) => o[k] != null && String(o[k]).trim() !== '').map((k) => [k, String(o[k]).trim()]));
const lower = (v) => String(v || '').toLowerCase();

async function stored(ctx) {
  const s = await getSetting(ctx, REPORT_KEY, { all: {}, branches: {} });
  return { all: s.all || {}, branches: s.branches || {} };
}

// ---------------- Settings ----------------

export async function getReportSettings(ctx) {
  const s = await stored(ctx);
  const [branches, numbers, tenant] = await Promise.all([
    Branch() ? Branch().find({ tenantId: ctx.tenantId }).sort({ active: -1, name: 1 }).lean() : [],
    WaNumber() ? WaNumber().find({ tenantId: ctx.tenantId }).sort({ createdAt: 1 }).lean() : [],
    Tenant.findById(ctx.tenantId).select('settings.phone'),
  ]);
  const blankAll = { waNumberId: 'auto', complaintPhone: '', reviewUrl: '', message: '' };
  const blankBranch = { ...blankAll, waNumberId: 'inherit' };
  return {
    all: { ...blankAll, ...clean(s.all) },
    branches: branches.map((b) => ({
      id: String(b._id), name: b.name, code: b.code || '', phone: b.phone || '', active: b.active,
      ...blankBranch, ...clean(s.branches[String(b._id)]),
      auto: autoNumber(numbers, b),
    })),
    numbers: numbers.map((n) => ({ id: String(n._id), label: n.label, displayNumber: n.displayNumber || '', enabled: n.enabled, ready: isReady(n) })),
    autoAll: autoNumber(numbers, null),
    defaults: { message: DEFAULT_MESSAGE, phone: tenant?.settings?.phone || '' },
  };
}

export async function saveReportSettings(ctx, { all = {}, branches = {} }) {
  const ids = [all.waNumberId, ...Object.values(branches).map((b) => b?.waNumberId)].filter((v) => v && /^[a-f0-9]{24}$/.test(v));
  if (ids.length) {
    const found = WaNumber() ? await WaNumber().countDocuments({ tenantId: ctx.tenantId, _id: { $in: [...new Set(ids)] } }) : 0;
    if (found !== new Set(ids).size) throw ApiError.badRequest('That WhatsApp number is not one of yours');
  }
  const branchIds = Object.keys(branches);
  if (branchIds.length) {
    const found = Branch() ? await Branch().countDocuments({ tenantId: ctx.tenantId, _id: { $in: branchIds } }) : 0;
    if (found !== branchIds.length) throw ApiError.badRequest('Branch not found');
  }
  const next = { all: clean(all), branches: {} };
  for (const [id, b] of Object.entries(branches)) {
    const c = clean(b);
    if (c.waNumberId === 'inherit') delete c.waNumberId;
    if (Object.keys(c).length) next.branches[id] = c;
  }
  await setSetting(ctx, REPORT_KEY, next, { merge: false });
  await audit(ctx, 'service.report_settings', { entity: 'Setting', summary: 'Updated service report settings' });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'service-config' });
  return getReportSettings(ctx);
}

const isReady = (n) => Boolean(n && !n.sample && n.enabled && n.phoneNumberId);
const numberJson = (n) => (n ? { id: String(n._id), label: n.label, displayNumber: n.displayNumber || '', ready: isReady(n) } : null);

/**
 * "Automatic" WhatsApp sender: the enabled number labelled for service ("Service", "Service desk"…),
 * preferring one that also names the branch; otherwise the first enabled number.
 */
function autoNumber(numbers, branch) {
  const live = numbers.filter((n) => n.enabled && !n.deletedAt);
  const service = live.filter((n) => /service/i.test(n.label));
  const names = branch ? [branch.name, branch.code].filter(Boolean).map(lower) : [];
  const own = service.find((n) => names.some((x) => lower(n.label).includes(x)));
  return numberJson(own || service[0] || live[0] || null);
}

/**
 * What a ticket of this branch uses: complaint phone, review link, message and WhatsApp sender.
 * Each field: the branch's own value, else All branches, else the default.
 */
export async function resolveReport(ctx, branchId) {
  const s = await stored(ctx);
  const own = branchId ? s.branches[String(branchId)] || {} : {};
  const [branch, tenant, numbers] = await Promise.all([
    branchId && Branch() ? Branch().findOne({ tenantId: ctx.tenantId, _id: branchId }).lean() : null,
    Tenant.findById(ctx.tenantId).select('name settings'),
    WaNumber() ? WaNumber().find({ tenantId: ctx.tenantId }).sort({ createdAt: 1 }).lean() : [],
  ]);
  const pick = (k) => String(own[k] || '').trim() || String(s.all[k] || '').trim();
  const choice = own.waNumberId && own.waNumberId !== 'inherit' ? own.waNumberId : s.all.waNumberId || 'auto';
  const wa = choice === 'auto' ? autoNumber(numbers, branch) : numberJson(numbers.find((n) => String(n._id) === String(choice) && n.enabled) || null);
  return {
    complaintPhone: pick('complaintPhone') || branch?.phone || tenant?.settings?.phone || '',
    reviewUrl: pick('reviewUrl'),
    message: pick('message') || DEFAULT_MESSAGE,
    wa,
    branch,
    tenant,
  };
}

// ---------------- Report number and link ----------------

const tokenFor = (tenantId, id, key) => `${id}.${sign(`svc-report:${tenantId}:${id}:${key}`)}`;

/** Give a finished ticket its report number and link key (once). Returns the app path of the report. */
export async function ensureReport(ctx, s) {
  const where = { tenantId: ctx.tenantId, _id: s._id };
  let row = await Service.findOne(where).select('+reportKey reportNo');
  if (!row.reportNo || !row.reportKey) {
    // Only fill what is still empty, so two requests at once cannot hand out two numbers or keys.
    if (!row.reportNo) await Service.updateOne({ ...where, reportNo: null }, { $set: { reportNo: await nextSeq(ctx.tenantId, 'servicereport') } });
    if (!row.reportKey) await Service.updateOne({ ...where, reportKey: null }, { $set: { reportKey: randomToken(18) } });
    row = await Service.findOne(where).select('+reportKey reportNo');
  }
  return { no: row.reportNo, path: `/r/service/${tokenFor(ctx.tenantId, s._id, row.reportKey)}` };
}

/** A new link for the report; the old one stops working. */
export async function rotateReportLink(ctx, id) {
  const s = await loadTicket(ctx, id);
  if (!s.doneAt) throw ApiError.badRequest('The report is ready once the work is marked done');
  await Service.updateOne({ tenantId: ctx.tenantId, _id: s._id }, {
    $set: { reportKey: randomToken(18) },
    $push: { history: { from: s.status, to: s.status, by: ctx.userId, byName: ctx.userName, note: 'Service report link replaced (the old link no longer works)' } },
  });
  await audit(ctx, 'service.report_link', { entity: 'Service', entityId: s._id, summary: `New report link for #${s.ticketNo}` });
  return ensureReport(ctx, s);
}

/** A manager approves the customer's rating; only then does the report offer the Google review link. */
export async function approveReview(ctx, id, { approve }) {
  const s = await loadTicket(ctx, id);
  if (!s.review?.rating) throw ApiError.badRequest('There is no customer rating to approve');
  if (approve) Object.assign(s.review, { approvedBy: ctx.userId, approvedByName: ctx.userName, approvedAt: new Date() });
  else Object.assign(s.review, { approvedBy: undefined, approvedByName: undefined, approvedAt: undefined });
  history(ctx, s, approve ? `Rating ${s.review.rating}/5 approved for the report` : 'Rating approval removed');
  await s.save();
  await audit(ctx, 'service.review_approve', { entity: 'Service', entityId: s._id, summary: `${approve ? 'Approved' : 'Unapproved'} the rating on #${s.ticketNo}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'service' });
}

// ---------------- Public page ----------------

const lastAssigned = (s) => [...(s.history || [])].reverse().find((h) => h.to === 'Assigned')?.at;

/** Material the customer got: used catalogue lines and on-site purchases. */
export const usedMaterials = (s) => (s.materials || [])
  .filter((m) => m.status === 'issued' && (m.bought ? m.issued > 0 : m.used > 0))
  .map((m) => ({ name: m.name, qty: m.bought ? m.issued : m.used, unit: m.unit }));

/**
 * The report behind a link, for the no-login page. Any mismatch (bad token, deleted ticket, inactive
 * organisation, plan without the service desk, work not done) is a plain 404.
 */
export async function publicReport(token) {
  const m = /^([a-f0-9]{24})\.([A-Za-z0-9_-]{20,100})$/.exec(String(token || ''));
  const gone = () => ApiError.notFound('This service report link is not valid');
  if (!m) throw gone();
  const s = await Service.findOne({ _id: m[1], deletedAt: null }).setOptions({ crossTenant: true }).select('+reportKey');
  if (!s?.reportKey || !safeEqual(m[2], sign(`svc-report:${s.tenantId}:${s._id}:${s.reportKey}`))) throw gone();
  if (!s.doneAt || s.status === 'Cancelled') throw gone();
  const tenant = await Tenant.findById(s.tenantId);
  if (!tenant || tenant.status !== 'active') throw gone();
  if (!entitlement(tenant, await platformConfig()).modules.includes('service')) throw gone();
  return runWithTenant(s.tenantId, () => buildReport({ tenantId: s.tenantId }, s, tenant));
}

async function buildReport(ctx, s, tenant) {
  const ids = [s.technicianId, s.helperId].filter(Boolean);
  const [people, customer, cfg, billing] = await Promise.all([
    User.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('name').setOptions({ withDeleted: true }),
    Customer.findOne({ tenantId: ctx.tenantId, _id: s.customerId }).setOptions({ withDeleted: true }).select('name phone city address'),
    resolveReport(ctx, s.branchId),
    getBillingSettings(ctx),
  ]);
  const name = (id) => people.find((u) => String(u._id) === String(id))?.name || null;
  const fileIds = [billing.logoId, billing.signatureId, s.signature?.fileId, s.engineerSignature?.fileId].filter(Boolean);
  const files = new Map((await loadFiles(ctx, fileIds)).map((f) => [f.id, f]));
  const url = (id) => (id ? files.get(String(id))?.url || null : null);
  const b = cfg.branch;
  const total = (s.charges || 0) - (s.discount || 0);
  const sig = (x) => (x?.fileId && url(x.fileId) ? { url: url(x.fileId), name: x.name || '', at: x.at } : null);
  return {
    org: {
      name: b?.name || tenant.settings?.legalName || tenant.name,
      address: b?.address || tenant.settings?.address || '',
      phone: b?.phone || tenant.settings?.phone || '',
      gstin: tenant.settings?.gstin || '',
      logo: url(billing.logoId),
    },
    reportNo: s.reportNo || null,
    ticketNo: s.ticketNo,
    kind: s.kind,
    issueType: s.issueType || '',
    paidService: total > 0,
    visitMode: s.visitMode || 'onsite',
    engineer: name(s.technicianId),
    helper: name(s.helperId),
    customer: { name: customer?.name || '', phone: customer?.phone || '', area: customer?.city || customer?.address || s.address || '' },
    times: {
      created: s.createdAt,
      assigned: lastAssigned(s) || null,
      started: s.startedAt || null,
      finished: s.doneAt || null,
      resolved: s.status === 'Resolved' ? s.completedAt || null : null,
    },
    problem: s.description || '',
    workDone: s.resolution || '',
    materials: usedMaterials(s),
    signatures: { engineer: sig(s.engineerSignature), customer: sig(s.signature) },
    feedback: { phone: cfg.complaintPhone, message: cfg.message },
    seal: url(billing.signatureId) ? { url: url(billing.signatureId), name: billing.signName || '' } : null,
    review: s.review?.approvedAt && cfg.reviewUrl ? { url: cfg.reviewUrl } : null,
  };
}

// ---------------- For the ticket page ----------------

/** The WhatsApp number a ticket's chat starts from, or why there is none. */
export async function waFor(ctx, s) {
  if (!hasFeature(ctx, 'whatsapp') || !can(ctx, 'whatsapp.view')) return { available: false };
  const cfg = await resolveReport(ctx, s.branchId);
  return { available: true, number: cfg.wa };
}
