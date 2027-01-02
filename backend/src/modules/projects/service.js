import { User, Role, Lead, Service, Customer, BillingDoc, Payment, AuditLog, Tenant, FileObject, nextSeq } from '../../models/index.js';
import { branchMatch } from '../../models/plugins.js';
import { effectivePermissions, OVERRIDE_FIELDS, permissionFilter } from '../../services/access.service.js';
import { ApiError } from '../../utils/errors.js';
import { escapeRegex, parsePaging, pageMeta } from '../../utils/query.js';
import { can, hasFeature, scopeFilter, assertId } from '../../middleware/auth.js';
import { findScoped, assertTenantRef } from '../../services/helpers.js';
import { audit, diff } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import { assertFiles, linkFiles, loadFiles } from '../../services/files.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { syncRecordChat, recordPeopleChanged, recordFiles } from '../chat/service.js';
import { Project, ProjectTask, PROJECT_SCOPE, OPEN_PROJECT_STATUSES } from './model.js';

export const FILE_PURPOSE = 'project.file';
// Record visibility of linked records, mirroring lead.service.js and service.service.js.
const LEAD_SCOPE = ['assigneeId', 'ownerId'];
const SERVICE_SCOPE = ['technicianId', 'helperId', 'createdBy'];
const TASK_LABEL = { todo: 'To do', doing: 'Doing', done: 'Done' };
const AUDIT_FIELDS = ['name', 'status', 'customerId', 'siteAddress', 'mapUrl', 'value', 'startDate', 'endDate', 'ownerId', 'scopeNotes'];
const CONTACT = ['name', 'phone', 'email', 'company'];

const sid = (v) => String(v?._id ?? v ?? '');
const blank = (v) => (v === '' ? undefined : v);
const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'project' });
const isMember = (p, userId) => p.members.some((m) => sid(m) === sid(userId));
const leadName = (l) => [l.title, l.firstName, l.lastName].filter(Boolean).join(' ');

/** A project the caller may see (role scope: manager, creator or team member), or 404. */
const load = (ctx, id) => findScoped(Project, ctx, id, PROJECT_SCOPE);

/** Active users of this tenant whose role can open projects. `strict` rejects anyone else with a clear message. */
async function teamUsers(ctx, ids, { strict = true } = {}) {
  const unique = [...new Set(ids.filter(Boolean).map(sid))];
  if (!unique.length) return [];
  const users = await User.find({ tenantId: ctx.tenantId, _id: { $in: unique.map(assertId) }, status: 'active' }).select(`name ${OVERRIDE_FIELDS}`).populate({ path: 'roleId', select: 'key permissions' });
  const ok = users.filter((u) => effectivePermissions(u.roleId, u).has('projects.view'));
  if (strict) {
    if (users.length !== unique.length) throw ApiError.badRequest('One or more people are not active members of your organization');
    const blocked = users.filter((u) => !ok.includes(u));
    if (blocked.length) throw ApiError.badRequest(`${blocked.map((u) => u.name).join(', ')} cannot open projects. Give their role the “projects.view” permission first.`);
  }
  return ok;
}

async function taskCounts(ctx, ids) {
  if (!ids.length) return new Map();
  const rows = await ProjectTask.aggregate([
    { $match: { tenantId: ctx.tenantId, deletedAt: null, projectId: { $in: ids } } },
    { $group: { _id: '$projectId', total: { $sum: 1 }, done: { $sum: { $cond: [{ $eq: ['$status', 'done'] }, 1, 0] } }, doing: { $sum: { $cond: [{ $eq: ['$status', 'doing'] }, 1, 0] } } } },
  ]);
  return new Map(rows.map((r) => [sid(r._id), { total: r.total, done: r.done, doing: r.doing }]));
}

const NO_TASKS = { total: 0, done: 0, doing: 0 };
const brief = (p) => ({ id: sid(p._id), projectNo: p.projectNo, name: p.name, status: p.status });

function card(p, counts) {
  return {
    ...brief(p),
    branchId: p.branchId ? sid(p.branchId) : null,
    customer: p.customerId?._id ? { id: sid(p.customerId._id), name: p.customerId.name, company: p.customerId.company } : null,
    contact: p.contact || {},
    siteAddress: p.siteAddress,
    startDate: p.startDate,
    endDate: p.endDate,
    value: p.value,
    owner: p.ownerId?._id ? { id: sid(p.ownerId._id), name: p.ownerId.name } : null,
    team: (p.members || []).filter((m) => m?._id).map((m) => ({ id: sid(m._id), name: m.name })),
    tasks: counts.get(sid(p._id)) || NO_TASKS,
    fromLead: !!p.leadId,
    fromTicket: p.fromServiceId?._id ? { id: sid(p.fromServiceId._id), ticketNo: p.fromServiceId.ticketNo } : null,
    updatedAt: p.updatedAt,
    createdAt: p.createdAt,
  };
}

// ---------------------------------------------------------------- List and detail

function listFilter(ctx, q) {
  const f = { tenantId: ctx.tenantId, ...scopeFilter(ctx, PROJECT_SCOPE) };
  if (q.status) f.status = q.status;
  else if (q.tab === 'active') f.status = { $in: OPEN_PROJECT_STATUSES };
  else if (q.tab === 'closed') f.status = { $in: ['Completed', 'Cancelled'] };
  if (q.customerId) f.customerId = assertId(q.customerId);
  if (q.q) {
    const rx = new RegExp(escapeRegex(q.q), 'i');
    const or = [{ name: rx }, { 'contact.name': rx }, { 'contact.company': rx }, { 'contact.phone': rx }, { siteAddress: rx }];
    if (/^\d+$/.test(q.q)) or.push({ projectNo: Number(q.q) });
    f.$and = [{ $or: or }];
  }
  return f;
}

export async function list(ctx, q = {}) {
  const f = listFilter(ctx, q);
  const paging = parsePaging(q, { defaultLimit: 24, maxLimit: 100 });
  const [rows, total] = await Promise.all([
    Project.find(f).sort({ updatedAt: -1 }).skip(paging.skip).limit(paging.limit)
      .populate([{ path: 'customerId', select: 'name company' }, { path: 'ownerId', select: 'name' }, { path: 'members', select: 'name' }, { path: 'fromServiceId', select: 'ticketNo' }]),
    Project.countDocuments(f),
  ]);
  const counts = await taskCounts(ctx, rows.map((r) => r._id));
  return { data: rows.map((p) => card(p, counts)), meta: pageMeta(total, paging) };
}

export async function stats(ctx) {
  const rows = await Project.aggregate([
    { $match: { tenantId: ctx.tenantId, deletedAt: null, ...scopeFilter(ctx, PROJECT_SCOPE), ...branchMatch() } },
    { $group: { _id: '$status', n: { $sum: 1 } } },
  ]);
  const byStatus = Object.fromEntries(rows.map((r) => [r._id, r.n]));
  const sum = (list) => list.reduce((a, s) => a + (byStatus[s] || 0), 0);
  return { byStatus, active: sum(OPEN_PROJECT_STATUSES), closed: sum(['Completed', 'Cancelled']), total: rows.reduce((a, r) => a + r.n, 0) };
}

export async function get(ctx, id) {
  const p = await load(ctx, id);
  await p.populate([{ path: 'customerId', select: 'name company phone email address' }, { path: 'ownerId', select: 'name' }, { path: 'createdBy', select: 'name' }, { path: 'fromServiceId', select: 'ticketNo' }]);
  const [members, files, owners, counts, lead] = await Promise.all([
    User.find({ tenantId: ctx.tenantId, _id: { $in: p.members } }).sort({ name: 1 }).select('name title roleId status').populate({ path: 'roleId', select: 'name' }),
    loadFiles(ctx, p.fileIds),
    FileObject.find({ tenantId: ctx.tenantId, _id: { $in: p.fileIds } }).select('ownerId').populate({ path: 'ownerId', select: 'name' }),
    taskCounts(ctx, [p._id]),
    p.leadId && can(ctx, 'leads.view') ? Lead.findOne({ tenantId: ctx.tenantId, _id: p.leadId, ...scopeFilter(ctx, LEAD_SCOPE) }).select('leadNo title firstName lastName stage source') : null,
  ]);
  const uploader = new Map(owners.map((f) => [sid(f._id), { id: sid(f.ownerId), name: f.ownerId?.name || '' }]));
  const member = isMember(p, ctx.userId);
  const c = p.customerId;
  return {
    ...brief(p),
    contact: p.contact || {},
    siteAddress: p.siteAddress,
    mapUrl: p.mapUrl,
    scopeNotes: p.scopeNotes,
    value: p.value,
    startDate: p.startDate,
    endDate: p.endDate,
    completedAt: p.completedAt,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    customer: c?._id ? { id: sid(c._id), name: c.name, company: c.company, phone: c.phone, email: c.email, address: c.address } : null,
    owner: p.ownerId?._id ? { id: sid(p.ownerId._id), name: p.ownerId.name } : null,
    createdBy: p.createdBy?._id ? { id: sid(p.createdBy._id), name: p.createdBy.name } : null,
    fromLead: !!p.leadId,
    fromTicket: p.fromServiceId?._id ? { id: sid(p.fromServiceId._id), ticketNo: p.fromServiceId.ticketNo } : null,
    lead: lead ? { id: sid(lead._id), leadNo: lead.leadNo, name: leadName(lead), stage: lead.stage, source: lead.source || '' } : null,
    members: members.map((u) => ({ id: sid(u._id), name: u.name, title: u.title || '', role: u.roleId?.name || '', active: u.status === 'active' })),
    files: files.map((f) => ({ ...f, mine: uploader.get(f.id)?.id === sid(ctx.userId), by: uploader.get(f.id)?.name || '' })),
    tasks: counts.get(sid(p._id)) || NO_TASKS,
    linked: { services: p.serviceIds.length, docs: p.docIds.length },
    can: { edit: can(ctx, 'projects.edit'), delete: can(ctx, 'projects.delete'), member, addFiles: can(ctx, 'projects.edit') || member },
  };
}

// ---------------------------------------------------------------- Create, update, delete

function checkDates(startDate, endDate) {
  if (startDate && endDate && endDate < startDate) throw ApiError.badRequest('The end date cannot be before the start date');
}

function cleanContact(contact = {}) {
  return Object.fromEntries(CONTACT.filter((k) => contact[k] !== undefined).map((k) => [k, blank(contact[k])]));
}

/**
 * Create a project. `autoMembers` (e.g. the lead's salesperson) join only when their role can open
 * projects; explicit `memberIds` must all be able to. `chatNote` is posted in the project's team
 * chat (e.g. "<X> made this project from lead #12").
 */
export async function create(ctx, input, { extra = {}, autoMembers = [], chatNote } = {}) {
  const { memberIds = [], contact, ...rest } = input;
  const data = Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, blank(v)]));
  if (data.customerId) await assertTenantRef(Customer, ctx, data.customerId, 'Customer');
  checkDates(data.startDate, data.endDate);
  const ownerId = data.ownerId || ctx.userId;
  if (data.ownerId) await teamUsers(ctx, [data.ownerId]);
  const explicit = await teamUsers(ctx, memberIds);
  const auto = await teamUsers(ctx, [ctx.userId, ownerId, ...autoMembers], { strict: false });
  const members = [...new Map([...auto, ...explicit].map((u) => [sid(u._id), u._id])).values()];
  const projectNo = await nextSeq(ctx.tenantId, 'project');
  const p = await Project.create({
    ...data, ...extra, contact: cleanContact(contact), tenantId: ctx.tenantId, projectNo, ownerId, createdBy: ctx.userId, members,
    completedAt: data.status === 'Completed' ? new Date() : null,
  });
  await audit(ctx, 'project.create', { entity: 'Project', entityId: p._id, summary: `Created project #${projectNo} ${p.name}${extra.leadId ? ' from a lead' : extra.serviceIds?.length ? ' from a service ticket' : ''}` });
  for (const m of members) {
    if (sid(m) !== sid(ctx.userId)) await notify(ctx.tenantId, m, { type: 'project.member', title: 'You were added to a project', body: `#${projectNo} ${p.name}`, link: `/projects/${p._id}` });
  }
  await recordPeopleChanged(ctx, 'project', p, { created: true, note: chatNote });
  changed(ctx);
  return p;
}

export async function update(ctx, id, input) {
  const p = await load(ctx, id);
  const before = p.toObject();
  const { contact, ...rest } = input;
  if (rest.customerId) await assertTenantRef(Customer, ctx, rest.customerId, 'Customer');
  let newOwner = false;
  if (rest.ownerId && sid(rest.ownerId) !== sid(p.ownerId)) {
    const [owner] = await teamUsers(ctx, [rest.ownerId]);
    if (!isMember(p, owner._id)) p.members.push(owner._id);
    newOwner = true;
  }
  for (const [k, v] of Object.entries(rest)) {
    if (k === 'ownerId' && !v) continue; // a project always has a manager
    p[k] = k === 'customerId' ? v || null : blank(v);
  }
  if (contact) for (const [k, v] of Object.entries(cleanContact(contact))) p.set(`contact.${k}`, v);
  checkDates(p.startDate, p.endDate);
  if (p.status !== before.status) p.completedAt = p.status === 'Completed' ? new Date() : null;
  await p.save();
  const changes = diff(before, p.toObject(), AUDIT_FIELDS);
  const contactChanged = CONTACT.some((k) => String(before.contact?.[k] ?? '') !== String(p.contact?.[k] ?? ''));
  if (changes || contactChanged) {
    const statusOnly = changes && Object.keys(changes).length === 1 && changes.status && !contactChanged;
    await audit(ctx, statusOnly ? 'project.status' : 'project.update', {
      entity: 'Project', entityId: p._id, changes: { ...changes, ...(contactChanged ? { contact: { from: before.contact, to: p.contact } } : {}) },
      summary: statusOnly ? `Status: ${changes.status.from} → ${changes.status.to}` : `Updated ${[...Object.keys(changes || {}), ...(contactChanged ? ['contact'] : [])].join(', ')}`,
    });
  }
  if (newOwner) await recordPeopleChanged(ctx, 'project', p);
  if (changes?.status?.to === 'Completed') {
    for (const m of p.members) if (sid(m) !== sid(ctx.userId)) await notify(ctx.tenantId, m, { type: 'project.completed', title: 'Project completed', body: `#${p.projectNo} ${p.name}`, link: `/projects/${p._id}` });
  }
  changed(ctx);
  return get(ctx, id);
}

export async function remove(ctx, id) {
  const p = await load(ctx, id);
  const now = new Date();
  p.deletedAt = now;
  p.deletedBy = ctx.userId;
  await p.save();
  await ProjectTask.updateMany({ tenantId: ctx.tenantId, projectId: p._id }, { $set: { deletedAt: now, deletedBy: ctx.userId } });
  await audit(ctx, 'project.delete', { entity: 'Project', entityId: p._id, summary: `Deleted project #${p.projectNo} ${p.name}` });
  changed(ctx);
}

// ---------------------------------------------------------------- From a lead or a service ticket

async function loadSource(ctx, kind, id) {
  if (kind === 'lead') {
    if (!can(ctx, 'leads.view')) throw ApiError.forbidden('You cannot view leads');
    return findScoped(Lead, ctx, id, LEAD_SCOPE);
  }
  if (!can(ctx, 'services.view') || !hasFeature(ctx, 'service')) throw ApiError.forbidden('You cannot view service tickets');
  return findScoped(Service, ctx, id, SERVICE_SCOPE);
}

const sourceFilter = (kind, rec) => (kind === 'lead' ? { leadId: rec._id } : { serviceIds: rec._id });

/** The project linked to a lead or ticket, if any. `hidden` means one exists that the caller cannot see. */
export async function forRecord(ctx, kind, id) {
  const rec = await loadSource(ctx, kind, id);
  const f = { tenantId: ctx.tenantId, ...sourceFilter(kind, rec) };
  const visible = await Project.findOne({ ...f, ...scopeFilter(ctx, PROJECT_SCOPE) }).sort({ createdAt: -1 }).select('projectNo name status');
  if (visible) return { project: brief(visible), hidden: false };
  return { project: null, hidden: !!(await Project.exists(f)) };
}

/** Start a project from a lead or service ticket, copying customer, contact and site details. Returns the existing one if there is one. */
export async function createFromRecord(ctx, kind, id, overrides = {}) {
  const rec = await loadSource(ctx, kind, id);
  const existing = await forRecord(ctx, kind, id);
  if (existing.project) return { project: existing.project, existed: true };
  if (existing.hidden) throw ApiError.conflict(`A project already exists for this ${kind === 'lead' ? 'lead' : 'ticket'}. Ask its project manager to add you to the team.`);
  let input, extra, autoMembers, chatNote;
  if (kind === 'lead') {
    const base = rec.company || leadName(rec);
    input = {
      name: `${base}${rec.interest ? ` – ${rec.interest}` : ''}`.slice(0, 140),
      customerId: rec.customerId ? String(rec.customerId) : undefined,
      contact: { name: leadName(rec), phone: rec.phone || rec.whatsapp, email: rec.email, company: rec.company },
      siteAddress: rec.location,
      value: rec.value || 0,
      scopeNotes: rec.interest ? `Interested in: ${rec.interest}` : undefined,
    };
    extra = { leadId: rec._id };
    autoMembers = [rec.assigneeId];
    chatNote = `${ctx.userName} made this project from lead #${rec.leadNo}`;
  } else {
    const c = await Customer.findOne({ tenantId: ctx.tenantId, _id: rec.customerId });
    input = {
      name: `${c?.company || c?.name || 'Customer'} – ${rec.issueType || rec.kind}`.slice(0, 140),
      customerId: c ? String(c._id) : undefined,
      contact: { name: c?.name, phone: c?.phone, email: c?.email, company: c?.company },
      siteAddress: rec.address || c?.address,
      scopeNotes: rec.description,
    };
    extra = { serviceIds: [rec._id], fromServiceId: rec._id };
    autoMembers = [rec.technicianId, rec.helperId];
    chatNote = `${ctx.userName} made this project from ${rec.kind === 'Job' ? 'job' : 'service ticket'} #${rec.ticketNo}`;
  }
  const p = await create(ctx, { ...input, ...Object.fromEntries(Object.entries(overrides).filter(([, v]) => v !== undefined)) }, { extra, autoMembers, chatNote });
  return { project: brief(p), existed: false };
}

// ---------------------------------------------------------------- Team

export async function candidates(ctx, id) {
  const p = await load(ctx, id);
  const roles = await Role.find({ tenantId: ctx.tenantId }).select('_id name');
  const roleName = new Map(roles.map((r) => [sid(r._id), r.name]));
  const users = await User.find({ tenantId: ctx.tenantId, status: 'active', _id: { $nin: p.members }, ...(await permissionFilter(ctx.tenantId, 'projects.view')) }).sort({ name: 1 }).select('name title roleId');
  return users.map((u) => ({ id: sid(u._id), name: u.name, title: u.title || '', role: roleName.get(sid(u.roleId)) || '' }));
}

export async function setMembers(ctx, id, { add = [], remove = [] }) {
  const p = await load(ctx, id);
  const added = (await teamUsers(ctx, add)).filter((u) => !isMember(p, u._id));
  const removeIds = [...new Set(remove.map(String))].filter((u) => isMember(p, u));
  if (removeIds.includes(sid(p.ownerId))) throw ApiError.badRequest('Choose another project manager before removing this person from the team');
  if (!added.length && !removeIds.length) return get(ctx, id);
  p.members = [...p.members.filter((m) => !removeIds.includes(sid(m))), ...added.map((u) => u._id)];
  await p.save();
  if (removeIds.length) {
    // Open tasks of people who left the team go back to "anyone".
    await ProjectTask.updateMany({ tenantId: ctx.tenantId, projectId: p._id, assigneeId: { $in: removeIds.map(assertId) }, status: { $ne: 'done' } }, { $set: { assigneeId: null } });
  }
  const removedNames = removeIds.length ? (await User.find({ tenantId: ctx.tenantId, _id: { $in: removeIds.map(assertId) } }).select('name')).map((u) => u.name) : [];
  const parts = [added.length && `added ${added.map((u) => u.name).join(', ')}`, removedNames.length && `removed ${removedNames.join(', ')}`].filter(Boolean);
  await audit(ctx, 'project.members', { entity: 'Project', entityId: p._id, summary: `Team: ${parts.join('; ')}` });
  for (const u of added) {
    if (sid(u._id) !== sid(ctx.userId)) await notify(ctx.tenantId, u._id, { type: 'project.member', title: 'You were added to a project', body: `#${p.projectNo} ${p.name}`, link: `/projects/${p._id}` });
  }
  if (added.length) await recordPeopleChanged(ctx, 'project', p);
  if (removeIds.length) await syncRecordChat(ctx, { kind: 'project', id: p._id }, { remove: removeIds });
  changed(ctx);
  return get(ctx, id);
}

// ---------------------------------------------------------------- Tasks

const TASK_POP = [{ path: 'assigneeId', select: 'name' }, { path: 'doneBy', select: 'name' }, { path: 'createdBy', select: 'name' }];

export async function tasks(ctx, id) {
  const p = await load(ctx, id);
  return ProjectTask.find({ tenantId: ctx.tenantId, projectId: p._id }).sort({ order: 1, createdAt: 1 }).populate(TASK_POP);
}

async function nextOrder(ctx, projectId, status) {
  const last = await ProjectTask.findOne({ tenantId: ctx.tenantId, projectId, status }).sort({ order: -1 }).select('order');
  return (last?.order ?? 0) + 1;
}

export async function createTask(ctx, id, input) {
  const p = await load(ctx, id);
  const assigneeId = blank(input.assigneeId) || null;
  if (assigneeId && !isMember(p, assigneeId)) throw ApiError.badRequest('Assign tasks to people on the project team');
  const status = input.status || 'todo';
  const t = await ProjectTask.create({
    tenantId: ctx.tenantId, projectId: p._id, title: input.title, notes: blank(input.notes), assigneeId, dueDate: blank(input.dueDate), status,
    order: await nextOrder(ctx, p._id, status), createdBy: ctx.userId, ...(status === 'done' ? { doneAt: new Date(), doneBy: ctx.userId } : {}),
  });
  await audit(ctx, 'project.task_create', { entity: 'Project', entityId: p._id, summary: `Added task “${t.title}”` });
  if (assigneeId && sid(assigneeId) !== sid(ctx.userId)) await notify(ctx.tenantId, assigneeId, { type: 'project.task', title: 'New project task for you', body: `${t.title} · #${p.projectNo} ${p.name}`, link: `/projects/${p._id}?tab=tasks` });
  changed(ctx);
  return t.populate(TASK_POP);
}

async function loadTask(ctx, taskId) {
  const t = await ProjectTask.findOne({ tenantId: ctx.tenantId, _id: assertId(taskId) });
  if (!t) throw ApiError.notFound('Task not found');
  const p = await load(ctx, t.projectId);
  return { t, p };
}

/** Project editors change anything; the assignee may move their own task between statuses. */
export async function updateTask(ctx, taskId, data) {
  const { t, p } = await loadTask(ctx, taskId);
  if (!can(ctx, 'projects.edit')) {
    const own = t.assigneeId && sid(t.assigneeId) === sid(ctx.userId);
    if (!own || Object.keys(data).some((k) => !['status', 'order'].includes(k))) throw ApiError.forbidden('You can only move tasks assigned to you');
  }
  if ('assigneeId' in data) {
    data.assigneeId = blank(data.assigneeId) || null;
    if (data.assigneeId && !isMember(p, data.assigneeId)) throw ApiError.badRequest('Assign tasks to people on the project team');
  }
  const from = t.status;
  const prevAssignee = sid(t.assigneeId);
  for (const [k, v] of Object.entries(data)) t[k] = k === 'assigneeId' ? v : blank(v);
  if (data.status && data.status !== from) {
    if (data.order === undefined) t.order = await nextOrder(ctx, p._id, data.status);
    t.doneAt = data.status === 'done' ? new Date() : null;
    t.doneBy = data.status === 'done' ? ctx.userId : null;
  }
  await t.save();
  if (data.status && data.status !== from) await audit(ctx, 'project.task_status', { entity: 'Project', entityId: p._id, summary: `Task “${t.title}”: ${TASK_LABEL[from]} → ${TASK_LABEL[t.status]}` });
  else if (Object.keys(data).some((k) => k !== 'order')) await audit(ctx, 'project.task_update', { entity: 'Project', entityId: p._id, summary: `Edited task “${t.title}”` });
  if (t.assigneeId && sid(t.assigneeId) !== prevAssignee && sid(t.assigneeId) !== sid(ctx.userId)) {
    await notify(ctx.tenantId, t.assigneeId, { type: 'project.task', title: 'Project task assigned to you', body: `${t.title} · #${p.projectNo} ${p.name}`, link: `/projects/${p._id}?tab=tasks` });
  }
  changed(ctx);
  return t.populate(TASK_POP);
}

export async function removeTask(ctx, taskId) {
  const { t, p } = await loadTask(ctx, taskId);
  t.deletedAt = new Date();
  t.deletedBy = ctx.userId;
  await t.save();
  await audit(ctx, 'project.task_delete', { entity: 'Project', entityId: p._id, summary: `Deleted task “${t.title}”` });
  changed(ctx);
}

// ---------------------------------------------------------------- Files

export async function addFiles(ctx, id, { fileIds }) {
  const p = await load(ctx, id);
  if (!can(ctx, 'projects.edit') && !isMember(p, ctx.userId)) throw ApiError.forbidden('Only the project team can add files');
  const files = (await assertFiles(ctx, fileIds, { purpose: 'project.' })).filter((f) => !p.fileIds.some((x) => sid(x) === sid(f._id)));
  if (files.length) {
    p.fileIds.push(...files.map((f) => f._id));
    await p.save();
    await linkFiles(ctx, files, { kind: 'project', id: p._id });
    await audit(ctx, 'project.files', { entity: 'Project', entityId: p._id, summary: `Added ${files.map((f) => f.name).join(', ')}` });
    changed(ctx);
  }
  return (await get(ctx, id)).files;
}

/**
 * Files and photos shared in the project's team chat (newest first), for the Files tab next to the
 * files uploaded straight to the project. Needs chat access; empty until someone shares a file.
 */
export async function chatFiles(ctx, id) {
  const p = await load(ctx, id);
  if (!can(ctx, 'chat.use')) return [];
  return recordFiles(ctx, { kind: 'project', id: p._id });
}

export async function removeFile(ctx, id, fileId) {
  const p = await load(ctx, id);
  if (!p.fileIds.some((x) => sid(x) === sid(fileId))) throw ApiError.notFound('File not found on this project');
  const f = await FileObject.findOne({ tenantId: ctx.tenantId, _id: assertId(fileId) });
  if (!can(ctx, 'projects.edit') && sid(f?.ownerId) !== sid(ctx.userId)) throw ApiError.forbidden('Only the uploader or a project editor can remove this file');
  p.fileIds = p.fileIds.filter((x) => sid(x) !== sid(fileId));
  await p.save();
  if (f) {
    f.deletedAt = new Date();
    f.deletedBy = ctx.userId;
    await f.save();
  }
  await audit(ctx, 'project.files', { entity: 'Project', entityId: p._id, summary: `Removed ${f?.name || 'a file'}` });
  changed(ctx);
}

// ---------------------------------------------------------------- Linked tickets and billing

export async function services(ctx, id) {
  const p = await load(ctx, id);
  if (!p.serviceIds.length) return { data: [], hidden: 0 };
  const rows = await Service.find({ tenantId: ctx.tenantId, _id: { $in: p.serviceIds }, ...scopeFilter(ctx, SERVICE_SCOPE) })
    .sort({ createdAt: -1 }).select('-notes -history').populate([{ path: 'technicianId', select: 'name' }, { path: 'customerId', select: 'name' }]);
  return { data: rows, hidden: p.serviceIds.length - rows.length };
}

export async function linkService(ctx, id, serviceId) {
  const p = await load(ctx, id);
  const s = await findScoped(Service, ctx, serviceId, SERVICE_SCOPE);
  if (p.serviceIds.some((x) => sid(x) === sid(s._id))) return services(ctx, id);
  p.serviceIds.push(s._id);
  await p.save();
  await audit(ctx, 'project.link_service', { entity: 'Project', entityId: p._id, summary: `Linked ticket #${s.ticketNo}` });
  changed(ctx);
  return services(ctx, id);
}

export async function unlinkService(ctx, id, serviceId) {
  const p = await load(ctx, id);
  if (!p.serviceIds.some((x) => sid(x) === sid(serviceId))) throw ApiError.notFound('This ticket is not linked to the project');
  p.serviceIds = p.serviceIds.filter((x) => sid(x) !== sid(serviceId));
  await p.save();
  const s = await Service.findOne({ tenantId: ctx.tenantId, _id: assertId(serviceId) }).select('ticketNo');
  await audit(ctx, 'project.unlink_service', { entity: 'Project', entityId: p._id, summary: `Unlinked ticket #${s?.ticketNo ?? ''}` });
  changed(ctx);
}

export async function linkDoc(ctx, id, docId) {
  const p = await load(ctx, id);
  const d = await BillingDoc.findOne({ tenantId: ctx.tenantId, _id: assertId(docId) }).select('number type');
  if (!d) throw ApiError.notFound('Document not found');
  if (!p.docIds.some((x) => sid(x) === sid(d._id))) {
    p.docIds.push(d._id);
    await p.save();
    await audit(ctx, 'project.link_doc', { entity: 'Project', entityId: p._id, summary: `Linked ${d.number}` });
    changed(ctx);
  }
  return finance(ctx, id);
}

export async function unlinkDoc(ctx, id, docId) {
  const p = await load(ctx, id);
  if (!p.docIds.some((x) => sid(x) === sid(docId))) throw ApiError.badRequest('This document is not linked by hand (it comes from the project’s lead or a linked ticket)');
  p.docIds = p.docIds.filter((x) => sid(x) !== sid(docId));
  await p.save();
  const d = await BillingDoc.findOne({ tenantId: ctx.tenantId, _id: assertId(docId) }).select('number');
  await audit(ctx, 'project.unlink_doc', { entity: 'Project', entityId: p._id, summary: `Unlinked ${d?.number || 'a document'}` });
  changed(ctx);
}

/**
 * Money for the project, computed from its documents: those linked by hand, those raised from its
 * lead and those raised against its linked tickets.
 * - quoted: quotations (excluding rejected/cancelled)
 * - invoiced: invoices (excluding cancelled) minus credit notes
 * - received: payments against those invoices or the linked tickets (each payment once)
 * - outstanding: unpaid invoice balances minus credit notes, plus dues on linked tickets that have no invoice
 * Documents and the totals derived from them need billing.view; payments and "received" need payments.view.
 */
export async function finance(ctx, id) {
  const p = await load(ctx, id);
  const seesBills = can(ctx, 'billing.view');
  const showPay = can(ctx, 'payments.view');
  if (!seesBills && !showPay) throw ApiError.forbidden('You need billing or payments access to see project money');
  // No bills to list (or open) for a company whose plan has no billing.
  const showDocs = seesBills && hasFeature(ctx, 'billing');
  const or = [];
  if (p.docIds.length) or.push({ _id: { $in: p.docIds } });
  if (p.leadId) or.push({ leadId: p.leadId });
  if (p.serviceIds.length) or.push({ serviceId: { $in: p.serviceIds } });
  const docs = or.length
    ? await BillingDoc.find({ tenantId: ctx.tenantId, $or: or }).sort({ date: -1 }).limit(500).select('type number status date totals amountPaid serviceId leadId')
    : [];
  const total = (list) => list.reduce((a, d) => a + (d.totals?.grandTotal || 0), 0);
  const quotes = docs.filter((d) => d.type === 'quotation' && !['Rejected', 'Cancelled'].includes(d.status));
  const invoices = docs.filter((d) => d.type === 'invoice' && !['Cancelled', 'Draft'].includes(d.status));
  const credits = docs.filter((d) => d.type === 'credit_note' && d.status !== 'Cancelled');
  const invoicedTickets = new Set(invoices.filter((d) => d.serviceId).map((d) => sid(d.serviceId)));
  const tickets = p.serviceIds.length ? await Service.find({ tenantId: ctx.tenantId, _id: { $in: p.serviceIds }, status: { $ne: 'Cancelled' } }).select('charges discount paid') : [];
  const ticketDue = tickets.filter((s) => !invoicedTickets.has(sid(s._id))).reduce((a, s) => a + Math.max(0, (s.charges || 0) - (s.discount || 0) - (s.paid || 0)), 0);
  const invoiceDue = invoices.reduce((a, d) => a + Math.max(0, (d.totals?.grandTotal || 0) - (d.amountPaid || 0)), 0);
  const manual = new Set(p.docIds.map(sid));
  const payOr = [];
  if (invoices.length) payOr.push({ docId: { $in: invoices.map((d) => d._id) } });
  if (p.serviceIds.length) payOr.push({ serviceId: { $in: p.serviceIds } });
  const payments = showPay && payOr.length
    ? await Payment.find({ tenantId: ctx.tenantId, $or: payOr }).sort({ receivedAt: -1 }).limit(500).populate([{ path: 'docId', select: 'number' }, { path: 'serviceId', select: 'ticketNo' }, { path: 'receivedBy', select: 'name' }])
    : [];
  return {
    summary: {
      quoted: showDocs ? total(quotes) : null,
      invoiced: showDocs ? total(invoices) - total(credits) : null,
      received: showPay ? payments.reduce((a, x) => a + x.amount, 0) : null,
      outstanding: showDocs ? Math.max(0, invoiceDue - total(credits)) + ticketDue : null,
    },
    docs: showDocs
      ? docs.map((d) => ({
        id: sid(d._id), type: d.type, number: d.number, status: d.status, date: d.date, total: d.totals?.grandTotal || 0, paid: d.amountPaid || 0,
        linkedBy: manual.has(sid(d._id)) ? 'manual' : p.leadId && sid(d.leadId) === sid(p.leadId) ? 'lead' : 'ticket',
      }))
      : null,
    payments: showPay ? payments : null,
  };
}

/** Tickets and documents of the project's customer that are not linked yet (for the link pickers). */
export async function linkable(ctx, id) {
  const p = await load(ctx, id);
  if (!p.customerId) return { needsCustomer: true, services: [], docs: [] };
  const [svc, docs] = await Promise.all([
    can(ctx, 'services.view') && hasFeature(ctx, 'service')
      ? Service.find({ tenantId: ctx.tenantId, customerId: p.customerId, _id: { $nin: p.serviceIds }, ...scopeFilter(ctx, SERVICE_SCOPE) }).sort({ createdAt: -1 }).limit(50).select('ticketNo kind issueType status createdAt')
      : [],
    can(ctx, 'billing.view')
      ? BillingDoc.find({ tenantId: ctx.tenantId, customerId: p.customerId, _id: { $nin: p.docIds } }).sort({ date: -1 }).limit(50).select('type number status date totals.grandTotal')
      : [],
  ]);
  return { needsCustomer: false, services: svc, docs };
}

// ---------------------------------------------------------------- History and report

export async function history(ctx, id) {
  const p = await load(ctx, id);
  // Opening the report is audited for the audit log, but it is not a change to the project.
  return AuditLog.find({ tenantId: ctx.tenantId, entity: 'Project', entityId: p._id, action: { $ne: 'project.report' } }).sort({ createdAt: -1 }).limit(200).select('userName action summary createdAt');
}

/** Everything the printable project report shows, limited to what the caller may see. */
export async function report(ctx, id) {
  const project = await get(ctx, id);
  const [taskList, timeline, tickets, money, tenant] = await Promise.all([
    tasks(ctx, id),
    history(ctx, id),
    can(ctx, 'services.view') && hasFeature(ctx, 'service') ? services(ctx, id) : null,
    can(ctx, 'billing.view') || can(ctx, 'payments.view') ? finance(ctx, id) : null,
    Tenant.findById(ctx.tenantId).select('name settings'),
  ]);
  await audit(ctx, 'project.report', { entity: 'Project', entityId: assertId(id), summary: 'Opened the project report' });
  const s = tenant?.settings || {};
  return {
    org: { name: tenant?.name, legalName: s.legalName, address: s.address, phone: s.phone, email: s.email, gstin: s.gstin },
    project,
    tasks: taskList,
    services: tickets?.data ?? null,
    finance: money,
    history: timeline.slice(0, 100),
    generatedAt: new Date(),
    generatedBy: ctx.userName,
  };
}
