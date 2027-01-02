import mongoose from 'mongoose';
import { Lead, Customer, User, Tenant, Service, nextSeq } from '../models/index.js';
import { permissionFilter, branchAudience } from './access.service.js';
import { creationBranchId } from '../utils/tenantContext.js';
import { branchMatch } from '../models/plugins.js';
import { leadScoreExpr } from '../utils/leadScore.js';
import { LEAD_STAGES, OPEN_LEAD_STAGES } from '../config/permissions.js';
import { ApiError } from '../utils/errors.js';
import { escapeRegex, parsePaging, parseSort, pageMeta } from '../utils/query.js';
import { scopeFilter, can, hasFeature, assertId } from '../middleware/auth.js';
import { findScoped, assertTenantUser, localDate, resolveRange, toCsv, parseCsv } from './helpers.js';
import { audit, diff } from './audit.service.js';
import { notify } from './notification.service.js';
import { emitToTenant } from '../realtime/socket.js';
import { emitEvent } from '../jobs/events.js';
import { recordPeopleChanged } from '../modules/chat/service.js';

const SCOPE = ['assigneeId', 'ownerId'];
const POP = [{ path: 'assigneeId', select: 'name' }];
const leadName = (l) => [l.firstName, l.lastName].filter(Boolean).join(' ');

function listFilter(ctx, q, tz) {
  const f = { tenantId: ctx.tenantId, ...scopeFilter(ctx, SCOPE) };
  if (q.stage) f.stage = q.stage;
  if (q.priority) f.priority = q.priority;
  if (q.source) f.source = q.source;
  if (q.assigneeId) f.assigneeId = assertId(q.assigneeId);
  // Created between two IST days (inclusive), e.g. the dashboard's "Lead sources · this month" bars.
  if (q.from || q.to) {
    const r = resolveRange({ range: 'custom', from: q.from || '2000-01-01', to: q.to || localDate(tz) }, tz);
    f.createdAt = { $gte: r.from, $lt: r.to };
  }
  // Open leads by follow-up date: due today, overdue (before today), or due = both, which is what
  // the "Follow-ups due" tile counts.
  if (q.due) {
    const today = localDate(tz);
    f.stage = q.stage || { $in: OPEN_LEAD_STAGES };
    f.followUp = q.due === 'today' ? today : q.due === 'overdue' ? { $lt: today } : { $lte: today };
  }
  if (q.q) {
    const rx = new RegExp(escapeRegex(q.q), 'i');
    const or = [{ firstName: rx }, { lastName: rx }, { company: rx }, { email: rx }, { phone: rx }, { location: rx }];
    if (/^\d+$/.test(q.q)) or.push({ leadNo: Number(q.q) });
    f.$and = [...(f.$and || []), { $or: or }];
  }
  return f;
}

export async function list(ctx, q) {
  const tz = 'Asia/Kolkata';
  const filter = listFilter(ctx, q, tz);
  if (q.view === 'board') {
    const items = await Lead.find(filter).sort({ stageChangedAt: -1 }).limit(1000).populate(POP).select('-notes -history');
    return { data: items };
  }
  const paging = parsePaging(q);
  const sort = parseSort(q.sort, ['createdAt', 'updatedAt', 'value', 'followUp', 'leadNo', 'firstName', 'score']);
  const [items, total] = await Promise.all([
    Lead.find(filter).sort(sort).skip(paging.skip).limit(paging.limit).populate(POP).select('-notes -history'),
    Lead.countDocuments(filter),
  ]);
  return { data: items, meta: pageMeta(total, paging) };
}

/**
 * Stores every lead's worked-out score (utils/leadScore.js), for leads saved before MangoFlo worked
 * it out, so sorting by score is right for them too. Only the score field changes ("last updated"
 * stays), across all companies; running it again changes nothing. Returns how many leads changed.
 */
export async function rescoreAll() {
  const expr = leadScoreExpr();
  const r = await Lead.collection.updateMany({ $expr: { $ne: [{ $ifNull: ['$score', null] }, expr] } }, [{ $set: { score: expr } }]);
  return r.modifiedCount;
}

/** Stage counts + pipeline value for the stage tabs, for the branch open at the top (like the list). */
export async function stats(ctx) {
  const match = { tenantId: ctx.tenantId, deletedAt: null, ...scopeFilter(ctx, SCOPE), ...branchMatch() };
  const today = localDate();
  const [byStage, due] = await Promise.all([
    Lead.aggregate([{ $match: match }, { $group: { _id: '$stage', n: { $sum: 1 }, value: { $sum: '$value' } } }]),
    Lead.countDocuments({ ...match, stage: { $in: OPEN_LEAD_STAGES }, followUp: { $lte: today } }),
  ]);
  const stages = Object.fromEntries(LEAD_STAGES.map((s) => [s, { n: 0, value: 0 }]));
  byStage.forEach((s) => { stages[s._id] = { n: s.n, value: s.value }; });
  return { stages, total: byStage.reduce((a, s) => a + s.n, 0), followUpsDue: due };
}

export async function get(ctx, id) {
  const lead = await findScoped(Lead, ctx, id, SCOPE);
  await lead.populate([...POP, { path: 'customerId', select: 'name company phone' }]);
  return lead;
}

export async function findDuplicates(ctx, { phone, email, excludeId }) {
  const or = [];
  if (phone) or.push({ phone }, { whatsapp: phone });
  if (email) or.push({ email });
  if (!or.length) return [];
  const f = { tenantId: ctx.tenantId, $or: or };
  if (excludeId) f._id = { $ne: excludeId };
  return Lead.find(f).limit(5).select('leadNo firstName lastName phone email stage');
}

/** Round-robin auto assignment across active users whose role can work leads in the lead's branch. */
async function autoAssignee(tenantId, branchId) {
  const tenant = await Tenant.findById(tenantId);
  if (tenant?.settings?.leadAutoAssign !== 'round_robin') return null;
  const users = await User.find({ tenantId, status: 'active', $and: [await permissionFilter(tenantId, 'leads.edit'), await branchAudience(tenantId, branchId)] }).sort({ createdAt: 1 }).select('_id');
  if (!users.length) return null;
  const t = await Tenant.findOneAndUpdate({ _id: tenantId }, { $inc: { 'settings.rrCursor': 1 } }, { returnDocument: 'after' });
  return users[(t.settings.rrCursor - 1) % users.length]._id;
}

export async function create(ctx, input, { skipDuplicateCheck = false } = {}) {
  const { note, allowDuplicate, ...data } = input;
  if (!skipDuplicateCheck && !allowDuplicate) {
    const dups = await findDuplicates(ctx, data);
    if (dups.length) throw ApiError.conflict('A lead with this phone or email already exists', { duplicates: dups });
  }
  if (data.assigneeId && !can(ctx, 'leads.assign')) data.assigneeId = ctx.userId;
  if (data.assigneeId) await assertTenantUser(ctx, data.assigneeId, 'Assignee');
  else data.assigneeId = (await autoAssignee(ctx.tenantId, data.branchId || creationBranchId())) || ctx.userId;

  const leadNo = await nextSeq(ctx.tenantId, 'lead');
  const lead = await Lead.create({
    ...data, tenantId: ctx.tenantId, leadNo, ownerId: ctx.userId,
    notes: note ? [{ text: note, by: ctx.userId, byName: ctx.userName }] : [],
    history: [{ from: null, to: data.stage || 'New Enquiry', by: ctx.userId, byName: ctx.userName, note: 'Lead created' }],
  });
  await audit(ctx, 'lead.create', { entity: 'Lead', entityId: lead._id, summary: `Created lead #${leadNo} ${leadName(lead)}` });
  if (String(lead.assigneeId) !== String(ctx.userId)) {
    await notify(ctx.tenantId, lead.assigneeId, { type: 'lead.assigned', title: 'New lead assigned to you', body: `#${leadNo} ${leadName(lead)}`, link: `/leads/${lead._id}` });
  }
  await recordPeopleChanged(ctx, 'lead', lead, { created: true });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'lead' });
  emitEvent('lead.created', ctx, { leadId: String(lead._id) });
  return lead;
}

const AUDIT_FIELDS = ['firstName', 'lastName', 'company', 'email', 'phone', 'source', 'value', 'priority', 'stage', 'followUp', 'assigneeId', 'score'];

export async function update(ctx, id, data) {
  const lead = await findScoped(Lead, ctx, id, SCOPE);
  const before = lead.toObject();
  if ('assigneeId' in data && String(data.assigneeId || '') !== String(lead.assigneeId || '')) {
    if (!can(ctx, 'leads.assign')) throw ApiError.forbidden('You cannot reassign leads');
    await assertTenantUser(ctx, data.assigneeId, 'Assignee');
  }
  if (data.stage && data.stage !== lead.stage) {
    lead.history.push({ from: lead.stage, to: data.stage, by: ctx.userId, byName: ctx.userName });
    lead.stageChangedAt = new Date();
  }
  Object.assign(lead, data);
  await lead.save();
  const changes = diff(before, lead.toObject(), AUDIT_FIELDS);
  if (changes) await audit(ctx, 'lead.update', { entity: 'Lead', entityId: lead._id, summary: `Updated lead #${lead.leadNo}`, changes });
  if (changes?.assigneeId && lead.assigneeId && String(lead.assigneeId) !== String(ctx.userId)) {
    await notify(ctx.tenantId, lead.assigneeId, { type: 'lead.assigned', title: 'Lead assigned to you', body: `#${lead.leadNo} ${leadName(lead)}`, link: `/leads/${lead._id}` });
  }
  if (changes?.assigneeId) await recordPeopleChanged(ctx, 'lead', lead);
  emitToTenant(ctx.tenantId, 'changed', { entity: 'lead' });
  emitEvent('lead.updated', ctx, { leadId: String(lead._id), changes });
  return get(ctx, id);
}

export async function changeStage(ctx, id, { stage, note, lostReason }) {
  const lead = await findScoped(Lead, ctx, id, SCOPE);
  if (lead.stage === stage) return lead;
  if (stage === 'Closed Lost' && !lostReason && !lead.lostReason) throw ApiError.badRequest('Please record why the lead was lost');
  const from = lead.stage;
  lead.history.push({ from, to: stage, by: ctx.userId, byName: ctx.userName, note });
  lead.stage = stage;
  lead.stageChangedAt = new Date();
  if (lostReason) lead.lostReason = lostReason;
  await lead.save();
  await audit(ctx, 'lead.stage', { entity: 'Lead', entityId: lead._id, summary: `#${lead.leadNo}: ${from} → ${stage}`, changes: { stage: { from, to: stage } } });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'lead' });
  emitEvent('lead.stage_changed', ctx, { leadId: String(lead._id), from, to: stage });
  return lead;
}

export async function addNote(ctx, id, text) {
  const lead = await findScoped(Lead, ctx, id, SCOPE);
  lead.notes.push({ text, by: ctx.userId, byName: ctx.userName });
  await lead.save();
  return lead.notes[lead.notes.length - 1];
}

/**
 * Site location: the site pinned on a site visit from the visitor's phone (or cleared). Kept on the
 * lead, noted in its notes, so the technician or the next visitor gets directions.
 */
export async function pinSite(ctx, id, { lat, lng, accuracy }) {
  const lead = await findScoped(Lead, ctx, id, SCOPE);
  lead.siteLocation = { lat, lng, accuracy, at: new Date(), by: ctx.userId, byName: ctx.userName, source: 'manual' };
  lead.notes.push({ text: `Site location pinned (${lat.toFixed(5)}, ${lng.toFixed(5)}${accuracy ? `, ±${Math.round(accuracy)} m` : ''})`, by: ctx.userId, byName: ctx.userName });
  await lead.save();
  await audit(ctx, 'lead.site_pin', { entity: 'Lead', entityId: lead._id, summary: `Pinned the site of lead #${lead.leadNo} ${leadName(lead)}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'lead' });
  return { siteLocation: lead.siteLocation };
}

export async function clearSite(ctx, id) {
  const lead = await findScoped(Lead, ctx, id, SCOPE);
  lead.siteLocation = undefined;
  await lead.save();
  await audit(ctx, 'lead.site_clear', { entity: 'Lead', entityId: lead._id, summary: `Removed the site pin of lead #${lead.leadNo} ${leadName(lead)}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'lead' });
  return { siteLocation: null };
}

export async function remove(ctx, id) {
  const lead = await findScoped(Lead, ctx, id, SCOPE);
  lead.deletedAt = new Date();
  lead.deletedBy = ctx.userId;
  await lead.save();
  await audit(ctx, 'lead.delete', { entity: 'Lead', entityId: lead._id, summary: `Archived lead #${lead.leadNo} ${leadName(lead)}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'lead' });
}

export async function bulk(ctx, { ids, action, assigneeId, stage }) {
  const filter = { tenantId: ctx.tenantId, _id: { $in: ids.map(assertId) }, ...scopeFilter(ctx, SCOPE) };
  let n = 0;
  if (action === 'assign') {
    if (!can(ctx, 'leads.assign')) throw ApiError.forbidden();
    const u = await assertTenantUser(ctx, assigneeId, 'Assignee');
    if (!u) throw ApiError.badRequest('Choose a person to assign to');
    // Counted before the update: the leads that were not theirs yet (a write that changes nothing still counts as "modified").
    const moving = await Lead.countDocuments({ ...filter, assigneeId: { $ne: u._id } });
    n = (await Lead.updateMany(filter, { $set: { assigneeId: u._id } })).modifiedCount;
    // Told only of what really changed hands, and never the person who did it (as when one lead is assigned).
    if (moving > 0 && String(u._id) !== String(ctx.userId)) await notify(ctx.tenantId, u._id, { type: 'lead.assigned', title: `${moving} lead(s) assigned to you`, link: '/leads' });
    for (const l of await Lead.find({ tenantId: ctx.tenantId, _id: filter._id, assigneeId: u._id })) await recordPeopleChanged(ctx, 'lead', l);
  } else if (action === 'stage') {
    if (!stage) throw ApiError.badRequest('Choose a stage');
    if (stage === 'Closed Lost') throw ApiError.badRequest('Mark leads as lost one at a time, with a reason');
    const leads = await Lead.find({ ...filter, stage: { $ne: stage } });
    for (const l of leads) {
      l.history.push({ from: l.stage, to: stage, by: ctx.userId, byName: ctx.userName, note: 'Bulk update' });
      l.stage = stage; l.stageChangedAt = new Date();
      await l.save();
    }
    n = leads.length;
  } else if (action === 'delete') {
    if (!can(ctx, 'leads.delete')) throw ApiError.forbidden();
    n = (await Lead.updateMany(filter, { $set: { deletedAt: new Date(), deletedBy: ctx.userId } })).modifiedCount;
  }
  await audit(ctx, `lead.bulk_${action}`, { entity: 'Lead', summary: `Bulk ${action} on ${n} lead(s)` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'lead' });
  return { updated: n };
}

/**
 * The customer for a lead: an existing one with the same phone or email, else a new one made from
 * the lead's details (in the lead's branch). Used by convert and by "New quotation" on a lead.
 */
async function customerFromLead(ctx, lead, session) {
  const or = [lead.phone && { phone: lead.phone }, lead.email && { email: lead.email }].filter(Boolean);
  const found = or.length ? await Customer.findOne({ tenantId: ctx.tenantId, $or: or }).session(session) : null;
  if (found) return { customer: found, created: false };
  const [customer] = await Customer.create([{
    tenantId: ctx.tenantId, name: [lead.title, leadName(lead)].filter(Boolean).join(' '), company: lead.company, email: lead.email,
    phone: lead.phone, whatsapp: lead.whatsapp, address: lead.location, tags: lead.tags, ownerId: lead.assigneeId, sourceLeadId: lead._id,
    ...(lead.branchId ? { branchId: lead.branchId } : {}),
  }], { session });
  return { customer, created: true };
}

/**
 * Link a customer to a lead without converting it (the stage does not change), e.g. to make a
 * quotation for an open lead. Returns the linked customer when there already is one.
 */
export async function ensureCustomer(ctx, id) {
  const session = await mongoose.startSession();
  let result;
  try {
    await session.withTransaction(async () => {
      const lead = await Lead.findOne({ tenantId: ctx.tenantId, _id: assertId(id), ...scopeFilter(ctx, SCOPE) }).session(session);
      if (!lead) throw ApiError.notFound('Lead not found');
      const linked = lead.customerId ? await Customer.findOne({ tenantId: ctx.tenantId, _id: lead.customerId }).session(session) : null;
      if (linked) { result = { lead, customer: linked, created: false, linked: false }; return; }
      const { customer, created } = await customerFromLead(ctx, lead, session);
      lead.customerId = customer._id;
      await lead.save({ session });
      result = { lead, customer, created, linked: true };
    });
  } finally {
    await session.endSession();
  }
  const { lead, customer, created, linked } = result;
  if (linked) {
    await audit(ctx, 'lead.customer', { entity: 'Lead', entityId: lead._id, summary: `${created ? 'Created' : 'Linked'} customer ${customer.name} for lead #${lead.leadNo}` });
    emitToTenant(ctx.tenantId, 'changed', { entity: 'lead' });
    if (created) emitToTenant(ctx.tenantId, 'changed', { entity: 'customer' });
  }
  return { customer, created };
}

/**
 * Convert a lead into a customer (create or link), optionally opening a service job.
 * Runs in a transaction; a lead can only be converted once.
 */
export async function convert(ctx, id, { customerId, createService, issueType }) {
  const session = await mongoose.startSession();
  let result;
  try {
    await session.withTransaction(async () => {
      const lead = await Lead.findOne({ tenantId: ctx.tenantId, _id: assertId(id), ...scopeFilter(ctx, SCOPE) }).session(session);
      if (!lead) throw ApiError.notFound('Lead not found');
      if (lead.convertedAt) throw ApiError.conflict('This lead has already been converted');
      let customer;
      if (customerId) {
        customer = await Customer.findOne({ tenantId: ctx.tenantId, _id: assertId(customerId) }).session(session);
        if (!customer) throw ApiError.badRequest('Customer not found');
      } else {
        // A customer already linked to the open lead (e.g. for its quotation) is the one it converts to.
        customer = lead.customerId ? await Customer.findOne({ tenantId: ctx.tenantId, _id: lead.customerId }).session(session) : null;
        if (!customer) ({ customer } = await customerFromLead(ctx, lead, session));
      }
      let service = null;
      if (createService && hasFeature(ctx, 'service')) {
        const ticketNo = await nextSeq(ctx.tenantId, 'service');
        [service] = await Service.create([{
          tenantId: ctx.tenantId, ticketNo, kind: 'Job', customerId: customer._id, issueType: issueType || lead.interest, description: `From lead #${lead.leadNo}`,
          charges: lead.value, createdBy: ctx.userId, history: [{ to: 'New', by: ctx.userId, byName: ctx.userName, note: `Created from lead #${lead.leadNo}` }],
        }], { session });
      }
      if (lead.stage !== 'Closed Won') {
        lead.history.push({ from: lead.stage, to: 'Closed Won', by: ctx.userId, byName: ctx.userName, note: 'Converted to customer' });
        lead.stage = 'Closed Won';
        lead.stageChangedAt = new Date();
      }
      lead.convertedAt = new Date();
      lead.customerId = customer._id;
      await lead.save({ session });
      result = { lead, customer, service };
    });
  } finally {
    await session.endSession();
  }
  await audit(ctx, 'lead.convert', { entity: 'Lead', entityId: result.lead._id, summary: `Converted lead #${result.lead.leadNo} to customer ${result.customer.name}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'lead' });
  return result;
}

const CSV_COLS = [
  { label: 'Lead No', get: (l) => l.leadNo },
  { label: 'First name', get: (l) => l.firstName },
  { label: 'Last name', get: (l) => l.lastName },
  { label: 'Company', get: (l) => l.company },
  { label: 'Phone', get: (l) => l.phone },
  { label: 'Email', get: (l) => l.email },
  { label: 'Location', get: (l) => l.location },
  { label: 'Source', get: (l) => l.source },
  { label: 'Interest', get: (l) => l.interest },
  { label: 'Value', get: (l) => (l.value || 0) / 100 },
  { label: 'Priority', get: (l) => l.priority },
  { label: 'Stage', get: (l) => l.stage },
  { label: 'Follow up', get: (l) => l.followUp },
  { label: 'Assigned to', get: (l) => l.assigneeId?.name },
  { label: 'Created', get: (l) => l.createdAt?.toISOString() },
];

export async function exportCsv(ctx, q) {
  const leads = await Lead.find(listFilter(ctx, q, 'Asia/Kolkata')).sort({ leadNo: 1 }).limit(50000).populate(POP);
  await audit(ctx, 'lead.export', { entity: 'Lead', summary: `Exported ${leads.length} leads` });
  return toCsv(leads, CSV_COLS);
}

/** Import from CSV text. Skips rows without a name and rows that duplicate an existing phone/email. */
export async function importCsv(ctx, text) {
  const rows = parseCsv(text);
  if (!rows.length) throw ApiError.badRequest('The file has no data rows');
  if (rows.length > 5000) throw ApiError.badRequest('Import at most 5000 rows at a time');
  const report = { created: 0, duplicates: 0, invalid: 0, errors: [] };
  const pick = (r, ...keys) => keys.map((k) => r[k]).find((v) => v) || undefined;
  for (const [i, r] of rows.entries()) {
    let firstName = pick(r, 'firstname', 'name', 'fullname');
    let lastName = pick(r, 'lastname');
    if (firstName && !lastName && !r.firstname && firstName.includes(' ')) {
      const parts = firstName.split(/\s+/);
      firstName = parts.shift();
      lastName = parts.join(' ');
    }
    const data = {
      firstName, lastName, company: pick(r, 'company', 'organization'), phone: pick(r, 'phone', 'mobile', 'phonenumber'),
      email: pick(r, 'email', 'emailaddress')?.toLowerCase(), location: pick(r, 'location', 'city', 'address'),
      source: pick(r, 'source', 'leadsource') || 'CSV import', interest: pick(r, 'interest', 'interestedin', 'product'),
      value: Math.round(Number(String(pick(r, 'value', 'expectedvalue', 'amount') || 0).replace(/[^0-9.]/g, '')) * 100) || 0,
    };
    if (!data.firstName || (data.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(data.email)) || (data.phone && !/^\+?[0-9\s-]{6,20}$/.test(data.phone))) {
      report.invalid++; report.errors.push({ row: i + 2, error: 'Missing name or invalid phone/email' }); continue;
    }
    if ((await findDuplicates(ctx, data)).length) { report.duplicates++; continue; }
    try { await create(ctx, data, { skipDuplicateCheck: true }); report.created++; }
    catch (e) { report.invalid++; report.errors.push({ row: i + 2, error: e.message }); }
  }
  await audit(ctx, 'lead.import', { entity: 'Lead', summary: `Imported ${report.created} leads (${report.duplicates} duplicates, ${report.invalid} invalid)` });
  report.errors = report.errors.slice(0, 50);
  return report;
}
