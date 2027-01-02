import { Lead, User } from '../../models/index.js';
import { userHasPermission } from '../../services/access.service.js';
import { ApiError } from '../../utils/errors.js';
import { can, assertId, scopeFilter } from '../../middleware/auth.js';
import { localDate, branchPeopleIds } from '../../services/helpers.js';
import { audit } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { escapeRegex } from '../../utils/query.js';
import { LeadList, ITEM_STATUSES } from './model.js';
import { openableIds } from '../../services/openable.js';

const LEAD_SCOPE = ['assigneeId', 'ownerId'];
export const MAX_ITEMS = 1000;
const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'leadlists' });
const LEAD_FIELDS = 'leadNo firstName lastName company phone stage priority followUp location';

function progress(items) {
  const by = Object.fromEntries(ITEM_STATUSES.map((s) => [s, 0]));
  for (const i of items) by[i.status]++;
  return { total: items.length, done: items.length - by.pending, ...by };
}

const listJson = (l) => ({
  id: String(l._id), name: l.name, description: l.description || null,
  assignee: l.assigneeId?.name ? { id: String(l.assigneeId._id), name: l.assigneeId.name } : { id: String(l.assigneeId) },
  createdBy: l.createdBy?.name ? { id: String(l.createdBy._id), name: l.createdBy.name } : null,
  progress: progress(l.items), createdAt: l.createdAt, updatedAt: l.updatedAt,
});

/** Lists the caller can open: every list with lead_lists.manage, otherwise lists given to them. */
async function visibleList(ctx, id) {
  const l = await LeadList.findOne({ tenantId: ctx.tenantId, _id: assertId(id), ...(can(ctx, 'lead_lists.manage') ? {} : { assigneeId: ctx.userId }) });
  if (!l) throw ApiError.notFound('List not found');
  return l;
}

async function manageableList(ctx, id) {
  const l = await LeadList.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!l) throw ApiError.notFound('List not found');
  return l;
}

/** The person a list goes to must be active and able to see leads. */
async function assertAssignee(ctx, userId) {
  const u = await User.findOne({ tenantId: ctx.tenantId, _id: assertId(userId), status: 'active' }).select('name roleId');
  if (!u) throw ApiError.badRequest('This person is not an active member of your organization');
  if (!(await userHasPermission(ctx.tenantId, u._id, 'leads.view'))) throw ApiError.badRequest(`${u.name} cannot see leads`);
  return u;
}

/** Leads matching filters, within the caller's own lead scope. */
function filterQuery(ctx, f = {}) {
  const q = { tenantId: ctx.tenantId, ...scopeFilter(ctx, LEAD_SCOPE) };
  if (f.stage?.length) q.stage = { $in: f.stage };
  if (f.priority) q.priority = f.priority;
  if (f.source) q.source = f.source;
  if (f.assigneeId) q.assigneeId = assertId(f.assigneeId);
  if (f.followUpDue) q.followUp = { $lte: localDate() };
  if (f.withPhone !== false) q.phone = { $nin: [null, ''] };
  if (f.q) {
    const rx = new RegExp(escapeRegex(f.q), 'i');
    q.$and = [{ $or: [{ firstName: rx }, { lastName: rx }, { company: rx }, { phone: rx }, { location: rx }] }];
  }
  return q;
}

export async function preview(ctx, filter) {
  const q = filterQuery(ctx, filter);
  const [n, sample] = await Promise.all([Lead.countDocuments(q), Lead.find(q).sort({ updatedAt: -1 }).limit(20).select(LEAD_FIELDS)]);
  return { count: n, sample };
}

export async function list(ctx) {
  // A manager's view is kept to the lists of the branch picked in the topbar switcher (by assignee).
  const people = can(ctx, 'lead_lists.manage') ? await branchPeopleIds(ctx) : null;
  const f = { tenantId: ctx.tenantId, ...(can(ctx, 'lead_lists.manage') ? (people ? { assigneeId: { $in: people } } : {}) : { assigneeId: ctx.userId }) };
  const items = await LeadList.find(f).sort({ updatedAt: -1 }).limit(200).populate([{ path: 'assigneeId', select: 'name' }, { path: 'createdBy', select: 'name' }]);
  return items.map(listJson);
}

export async function get(ctx, id) {
  const l = await visibleList(ctx, id);
  await l.populate([{ path: 'assigneeId', select: 'name' }, { path: 'createdBy', select: 'name' }, { path: 'items.updatedBy', select: 'name' }]);
  // The list grants its assignee the contact details of its leads, whatever their lead scope.
  const leads = await Lead.find({ tenantId: ctx.tenantId, _id: { $in: l.items.map((i) => i.leadId) } }).select(LEAD_FIELDS);
  const lm = new Map(leads.map((x) => [String(x._id), x]));
  // The contact details are granted by the list; the lead's own page still follows the login's scope.
  const open = await openableIds(ctx, 'lead', leads.map((x) => x._id));
  return {
    ...listJson(l),
    canManage: can(ctx, 'lead_lists.manage'),
    items: l.items.map((i) => {
      const lead = lm.get(String(i.leadId));
      return {
        leadId: String(i.leadId), status: i.status, note: i.note || null, updatedAt: i.updatedAt || null, updatedBy: i.updatedBy?.name || null,
        lead: lead ? { id: String(lead._id), ...(open.has(String(lead._id)) ? {} : { open: false }), leadNo: lead.leadNo, name: [lead.firstName, lead.lastName].filter(Boolean).join(' '), company: lead.company, phone: lead.phone, stage: lead.stage, priority: lead.priority, followUp: lead.followUp, location: lead.location } : null,
      };
    }),
  };
}

async function pickLeads(ctx, { leadIds, filter, limit = 200 }) {
  if (leadIds?.length) {
    const ids = [...new Set(leadIds)].map(assertId);
    const found = await Lead.find({ tenantId: ctx.tenantId, _id: { $in: ids }, ...scopeFilter(ctx, LEAD_SCOPE) }).select('_id');
    if (found.length !== ids.length) throw ApiError.badRequest('Some of the chosen leads were not found');
    return ids;
  }
  if (filter) return (await Lead.find(filterQuery(ctx, filter)).sort({ updatedAt: -1 }).limit(Math.min(limit, MAX_ITEMS)).select('_id')).map((l) => l._id);
  return [];
}

export async function create(ctx, { name, description, assigneeId, leadIds, filter, limit }) {
  const u = await assertAssignee(ctx, assigneeId);
  const ids = await pickLeads(ctx, { leadIds, filter, limit });
  if (!ids.length) throw ApiError.badRequest('No leads match. Choose leads or change the filters.');
  if (ids.length > MAX_ITEMS) throw ApiError.badRequest(`A list can hold at most ${MAX_ITEMS} leads`);
  const l = await LeadList.create({ tenantId: ctx.tenantId, name, description, assigneeId: u._id, createdBy: ctx.userId, items: ids.map((leadId) => ({ leadId })) });
  await audit(ctx, 'lead_list.create', { entity: 'LeadList', entityId: l._id, summary: `Created calling list "${name}" with ${ids.length} leads for ${u.name}` });
  if (String(u._id) !== String(ctx.userId)) await notify(ctx.tenantId, u._id, { type: 'lead_list.assigned', title: 'A calling list was given to you', body: `${name} · ${ids.length} leads`, link: `/calls?tab=lists&list=${l._id}` });
  changed(ctx);
  return get(ctx, l._id);
}

export async function update(ctx, id, data) {
  const l = await manageableList(ctx, id);
  let reassigned = null;
  if (data.assigneeId && String(data.assigneeId) !== String(l.assigneeId)) {
    reassigned = await assertAssignee(ctx, data.assigneeId);
    l.assigneeId = reassigned._id;
  }
  if (data.name !== undefined) l.name = data.name;
  if (data.description !== undefined) l.description = data.description;
  await l.save();
  await audit(ctx, 'lead_list.update', { entity: 'LeadList', entityId: l._id, summary: `Updated calling list "${l.name}"${reassigned ? `, now with ${reassigned.name}` : ''}` });
  if (reassigned && String(reassigned._id) !== String(ctx.userId)) await notify(ctx.tenantId, reassigned._id, { type: 'lead_list.assigned', title: 'A calling list was given to you', body: l.name, link: `/calls?tab=lists&list=${l._id}` });
  changed(ctx);
  return get(ctx, l._id);
}

export async function addItems(ctx, id, body) {
  const l = await manageableList(ctx, id);
  const ids = await pickLeads(ctx, body);
  const have = new Set(l.items.map((i) => String(i.leadId)));
  const fresh = ids.filter((x) => !have.has(String(x)));
  if (l.items.length + fresh.length > MAX_ITEMS) throw ApiError.badRequest(`A list can hold at most ${MAX_ITEMS} leads`);
  l.items.push(...fresh.map((leadId) => ({ leadId })));
  await l.save();
  await audit(ctx, 'lead_list.update', { entity: 'LeadList', entityId: l._id, summary: `Added ${fresh.length} leads to calling list "${l.name}"` });
  changed(ctx);
  return { added: fresh.length, ...(await get(ctx, l._id)) };
}

export async function removeItem(ctx, id, leadId) {
  const l = await manageableList(ctx, id);
  const before = l.items.length;
  l.items = l.items.filter((i) => String(i.leadId) !== String(leadId));
  if (l.items.length === before) throw ApiError.notFound('This lead is not on the list');
  await l.save();
  changed(ctx);
  return get(ctx, l._id);
}

/** Progress on one lead of the list (the assignee or a list manager). A note also goes on the lead. */
export async function setItem(ctx, id, leadId, { status, note }) {
  const l = await visibleList(ctx, id);
  const item = l.items.find((i) => String(i.leadId) === String(leadId));
  if (!item) throw ApiError.notFound('This lead is not on the list');
  item.status = status;
  if (note !== undefined) item.note = note;
  item.updatedAt = new Date();
  item.updatedBy = ctx.userId;
  await l.save();
  if (note) {
    const label = { pending: 'To call', called: 'Called', not_reachable: 'Not reachable', interested: 'Interested', not_interested: 'Not interested' }[status];
    await Lead.updateOne({ tenantId: ctx.tenantId, _id: item.leadId }, { $push: { notes: { text: `Calling list "${l.name}" · ${label} — ${note}`, by: ctx.userId, byName: ctx.userName, at: new Date() } } });
  }
  changed(ctx);
  return { leadId: String(item.leadId), status: item.status, note: item.note || null, updatedAt: item.updatedAt, progress: progress(l.items) };
}

export async function remove(ctx, id) {
  const l = await manageableList(ctx, id);
  l.deletedAt = new Date(); l.deletedBy = ctx.userId;
  await l.save();
  await audit(ctx, 'lead_list.delete', { entity: 'LeadList', entityId: l._id, summary: `Deleted calling list "${l.name}"` });
  changed(ctx);
}
