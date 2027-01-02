import mongoose from 'mongoose';
import { Service, Customer, Product, User } from '../../models/index.js';
import * as desk from '../../services/service.service.js';
import * as customers from '../../services/customer.service.js';
import { openableIds } from '../../services/openable.js';
import { assertFiles, linkFiles, loadFiles } from '../../services/files.service.js';
import { assertTenantUser, assertTenantRef } from '../../services/helpers.js';
import { audit } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import { recordPeopleChanged } from '../chat/service.js';
import { Chat, ChatMessage } from '../chat/model.js';
import { can, assertId } from '../../middleware/auth.js';
import { ApiError } from '../../utils/errors.js';
import { emitToTenant } from '../../realtime/socket.js';
import { approve as approveMaterial } from './materials.service.js';
import { ensureReport, usedMaterials } from './report.service.js';
import { OPEN_WORK, q3, outstanding, loadTicket, assertCrewOr, history, notifyPerm, ticketOwners } from './common.js';

const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'service' });
const sid = (v) => (v ? String(v._id || v) : '');
const Branch = () => mongoose.models.Branch;
/** Customer price per unit, GST inclusive (same rule as the material requests). */
const inclPrice = (p) => Math.round((p.price || 0) * (1 + (p.gstRate ?? 18) / 100));

/** When the current crew got the ticket: the last move into Assigned. */
export const lastAssignedAt = (s) => [...(s.history || [])].reverse().find((h) => h.to === 'Assigned')?.at || null;

async function branchNames(ctx, ids) {
  const list = [...new Set(ids.filter(Boolean).map(String))];
  if (!list.length || !Branch()) return new Map();
  const rows = await Branch().find({ tenantId: ctx.tenantId, _id: { $in: list } }).select('name').lean();
  return new Map(rows.map((b) => [String(b._id), b.name]));
}

/**
 * Open jobs of other branches that these people are on (technician or helper). A ticket without a
 * branch has no "other branch", so nobody is flagged for it.
 */
async function busyElsewhere(ctx, s, userIds) {
  const ids = userIds.filter(Boolean).map((u) => assertId(String(u)));
  if (!s.branchId || !ids.length) return new Map();
  const rows = await Service.find({
    tenantId: ctx.tenantId, _id: { $ne: s._id }, status: { $in: OPEN_WORK }, branchId: { $nin: [null, s.branchId] },
    $or: [{ technicianId: { $in: ids } }, { helperId: { $in: ids } }],
  }).setOptions({ allBranches: true }).select('ticketNo branchId technicianId helperId status').limit(500).lean();
  const names = await branchNames(ctx, rows.map((r) => r.branchId));
  const out = new Map();
  for (const r of rows) {
    for (const u of [r.technicianId, r.helperId].filter(Boolean).map(String)) {
      if (!ids.some((i) => String(i) === u)) continue;
      if (!out.has(u)) out.set(u, []);
      out.get(u).push({ serviceId: String(r._id), ticketNo: r.ticketNo, status: r.status, branch: names.get(String(r.branchId)) || 'Another branch' });
    }
  }
  return out;
}

// ---------------- Re-allocation ----------------

/** People who can take the job, with their open-job load and any open job in another branch. */
export async function crewOptions(ctx, id) {
  const s = await loadTicket(ctx, id);
  const people = await desk.technicians(ctx);
  const busy = await busyElsewhere(ctx, s, people.map((p) => p.id));
  return {
    branchId: s.branchId ? String(s.branchId) : null,
    technicianId: sid(s.technicianId) || null,
    helperId: sid(s.helperId) || null,
    people: people.map((p) => ({ ...p, elsewhere: busy.get(p.id) || [] })),
  };
}

/** A desk stage's name as the tabs show it ("Pending", "Billing"). */
const stageName = (key) => desk.TABS.find((t) => t.key === key)?.label || key;
const lineSum = (lines = []) => lines.reduce((a, l) => a + Math.round((l.qty || 0) * (l.rate || 0)), 0);

/**
 * Hand the ticket to a new (or the same) crew. The current allocation — who had it, its status, when
 * work started, the pending reason, start point and photos — is kept in `allocations`, the ticket goes
 * back to Assigned, and optional material for the engineer is requested (and issued at once when the
 * caller runs the store). Someone already on an open job of another branch needs `confirmBusy`.
 * Finished work waiting for the office bill (Billing) or for payment (Payment) can go back too, until
 * the bill is made: when and how it was done and how it was being billed are kept with the allocation;
 * amounts, payments, quotation and the report number stay on the ticket.
 */
export async function reallocate(ctx, id, { technicianId, helperId, items = [], confirmBusy, note }) {
  const s = await loadTicket(ctx, id);
  const stage = desk.stageOf(s);
  // Finished work waiting for the office bill (Billing) or for payment (Payment) can go back too,
  // until the office has made the bill: its total then fixes the charges.
  const finished = s.status === 'Awaiting Payment';
  if (!['New', ...OPEN_WORK].includes(s.status) && !(finished && !s.bill?.no)) {
    throw ApiError.badRequest(finished ? 'The bill is made for this ticket: it can only be re-allocated before the bill' : `A ticket that is "${s.status}" cannot be re-allocated`);
  }
  const tech = await assertTenantUser(ctx, technicianId, 'Technician');
  const helper = await assertTenantUser(ctx, helperId, 'Helper');
  const custody = s.materials.some((m) => outstanding(m) > 0);
  if (custody && sid(s.technicianId) !== String(tech._id)) {
    throw ApiError.conflict('Material issued for this job is still with the technician. Record its return before giving the job to someone else.');
  }
  const busy = await busyElsewhere(ctx, s, [tech._id, helper?._id]);
  if (busy.size && !confirmBusy) {
    const who = [tech, helper].filter((u) => u && busy.has(String(u._id)));
    throw ApiError.conflict(`${who.map((u) => u.name).join(' and ')} ${who.length > 1 ? 'are' : 'is'} on an open job of another branch. Confirm to allocate anyway.`, {
      busy: who.map((u) => ({ userId: String(u._id), name: u.name, jobs: busy.get(String(u._id)) })),
    });
  }
  const products = [];
  for (const it of items) products.push({ p: await assertTenantRef(Product, ctx, it.productId, 'Product'), qty: q3(it.qty) });

  const prevTech = sid(s.technicianId), prevHelper = sid(s.helperId);
  const names = new Map((await User.find({ tenantId: ctx.tenantId, _id: { $in: [s.technicianId, s.helperId, s.doneBy].filter(Boolean) } }).select('name')).map((u) => [String(u._id), u.name]));
  if (s.technicianId) {
    s.allocations.push({
      technicianId: s.technicianId, technicianName: names.get(prevTech), helperId: s.helperId || undefined, helperName: names.get(prevHelper),
      status: s.status, stage, assignedAt: lastAssignedAt(s), startedAt: s.startedAt, pendingReason: s.pendingReason,
      startLocation: s.startLocation?.lat != null ? s.startLocation.toObject() : undefined, photos: s.photos.map((p) => p.toObject()), charges: s.charges, paid: s.paid,
      ...(finished ? {
        doneAt: s.doneAt, doneByName: names.get(sid(s.doneBy)), resolution: s.resolution, billing: s.billing,
        quoteTotal: s.quote?.lines?.length ? lineSum(s.quote.lines) : undefined,
      } : {}),
      by: ctx.userId, byName: ctx.userName, at: new Date(),
    });
    s.photos = [];
    s.startedAt = undefined;
    s.startLocation = undefined;
    s.pendingReason = undefined;
    if (finished) {
      s.doneAt = undefined;
      s.doneBy = undefined;
      s.resolution = undefined;
    }
  }
  const from = s.status;
  s.technicianId = tech._id;
  s.helperId = helper?._id || null;
  s.status = 'Assigned';
  const crewText = `${tech.name}${helper ? ` · ${helper.name}` : ''}`;
  const busyText = busy.size ? ' (busy in another branch, confirmed)' : '';
  const prevName = names.get(prevTech) || 'The earlier crew';
  const moved = prevTech
    ? `Re-allocated from "${stageName(stage)}" to ${prevTech === String(tech._id) ? `the same person (${crewText})` : crewText}${busyText} — ${prevName}'s work, amounts and photos kept on the ticket`
    : `Allocated to ${crewText}${busyText}`;
  s.history.push({ from, to: 'Assigned', by: ctx.userId, byName: ctx.userName, note: `${moved}${note ? ` — ${note}` : ''}`.slice(0, 1000) });
  const added = [];
  for (const { p, qty } of products) {
    s.materials.push({
      productId: p._id, name: p.name, unit: p.unit || 'Nos', status: 'requested', requested: qty, rate: inclPrice(p), gstRate: p.gstRate ?? 18,
      unitCost: p.purchasePrice || 0, note: 'Work form at allocation', requestedBy: ctx.userId, requestedByName: ctx.userName, requestedAt: new Date(),
    });
    added.push(s.materials.at(-1)._id);
  }
  if (added.length) history(ctx, s, `Work form: ${products.map(({ p, qty }) => `${p.name} × ${qty}`).join(', ')}`.slice(0, 500));
  await s.save();
  await audit(ctx, 'service.reallocate', { entity: 'Service', entityId: s._id, summary: `#${s.ticketNo} ${prevTech ? 're-allocated' : 'allocated'} to ${crewText}` });

  // Material for the engineer: the store issues it now when the caller can; anything left waits as a request.
  let issued = 0;
  const waiting = [];
  if (added.length && can(ctx, 'materials.approve')) {
    for (const mid of added) {
      try { await approveMaterial(ctx, id, String(mid), {}); issued += 1; } catch (e) { waiting.push(e.message); }
    }
  }
  if (added.length && issued < added.length) {
    await notifyPerm(ctx, 'materials.approve', { type: 'materials.request', title: `Material request for #${s.ticketNo}`, body: `${ctx.userName}: work form for ${tech.name}`, link: `/services/${s._id}`, ownerId: ticketOwners(s) }, { exclude: [ctx.userId], branchId: s.branchId, limit: 0 });
  }

  for (const u of [tech, helper].filter(Boolean)) {
    if (String(u._id) === String(ctx.userId)) continue;
    await notify(ctx.tenantId, u._id, { type: 'service.assigned', title: `Job #${s.ticketNo} allocated to you`, body: s.issueType, link: `/services/${s._id}` });
  }
  // Those who lose the job are told it moved; the ticket itself is no longer theirs to open, so the link is their own job list.
  for (const u of [prevTech, prevHelper].filter((x) => x && x !== String(tech._id) && x !== sid(helper?._id) && x !== String(ctx.userId))) {
    await notify(ctx.tenantId, u, { type: 'service.status', title: `Job #${s.ticketNo} was re-allocated`, body: `Now with ${crewText}`, link: '/jobs' });
  }
  if (prevTech !== String(tech._id) || prevHelper !== sid(helper?._id)) await recordPeopleChanged(ctx, 'service', s);
  changed(ctx);
  return { service: await desk.get(ctx, id), materials: { added: added.length, issued, waiting } };
}

// ---------------- Customer on the ticket ----------------

/** Fix the customer's name or phone from the ticket; the change is noted on the ticket and audited. */
export async function editCustomer(ctx, id, { name, phone }) {
  const s = await loadTicket(ctx, id);
  const before = await Customer.findOne({ tenantId: ctx.tenantId, _id: s.customerId }).select('name phone');
  if (!before) throw ApiError.notFound('Customer not found');
  const after = await customers.update(ctx, String(s.customerId), { name, ...(phone ? { phone } : {}) });
  const parts = [];
  if (before.name !== after.name) parts.push(`name ${before.name} → ${after.name}`);
  if ((before.phone || '') !== (after.phone || '')) parts.push(`phone ${before.phone || '—'} → ${after.phone || '—'}`);
  if (parts.length) {
    await Service.updateOne({ tenantId: ctx.tenantId, _id: s._id }, { $push: { history: { from: s.status, to: s.status, by: ctx.userId, byName: ctx.userName, note: `Customer edited: ${parts.join(', ')}` } } });
    changed(ctx);
  }
  return desk.get(ctx, id);
}

// ---------------- Voice messages ----------------

async function voiceList(ctx, s) {
  const files = new Map((await loadFiles(ctx, s.voiceNotes.map((v) => v.fileId))).map((f) => [f.id, f]));
  return s.voiceNotes.map((v) => files.get(String(v.fileId)) && { ...files.get(String(v.fileId)), seconds: v.seconds || 0, by: sid(v.by), byName: v.byName, at: v.at }).filter(Boolean);
}

/** A voice message on the ticket (up to 5 minutes), for the crew and the desk. */
export async function addVoice(ctx, id, { fileId, seconds }) {
  const s = await loadTicket(ctx, id);
  assertCrewOr(ctx, s, 'services.assign');
  if (s.status === 'Cancelled') throw ApiError.badRequest('This ticket is cancelled');
  if (s.voiceNotes.length >= 20) throw ApiError.badRequest('A ticket can have up to 20 voice messages');
  const [f] = await assertFiles(ctx, [fileId], { purpose: 'service.voice' });
  if (!f.mime.startsWith('audio/')) throw ApiError.badRequest('Only audio can be added here');
  if (s.voiceNotes.some((v) => String(v.fileId) === String(f._id))) throw ApiError.conflict('This voice message is already on the ticket');
  s.voiceNotes.push({ fileId: f._id, seconds: Math.round(Math.min(300, seconds || 0)), by: ctx.userId, byName: ctx.userName, at: new Date() });
  history(ctx, s, 'Voice message added');
  await s.save();
  await linkFiles(ctx, [f], { kind: 'Service', id: s._id });
  for (const u of [s.technicianId, s.helperId, s.createdBy].filter(Boolean).map(String)) {
    if (u === String(ctx.userId)) continue;
    await notify(ctx.tenantId, u, { type: 'service.voice', title: `Voice message on #${s.ticketNo}`, body: `From ${ctx.userName}`, link: `/services/${s._id}` });
  }
  changed(ctx);
  return voiceList(ctx, s);
}

export async function removeVoice(ctx, id, fileId) {
  const s = await loadTicket(ctx, id);
  const v = s.voiceNotes.find((x) => String(x.fileId) === String(fileId));
  if (!v) throw ApiError.notFound('Voice message not found');
  if (String(v.by) !== String(ctx.userId) && !can(ctx, 'services.assign')) throw ApiError.forbidden('Only the person who recorded it can remove it');
  s.voiceNotes = s.voiceNotes.filter((x) => String(x.fileId) !== String(fileId));
  await s.save();
  changed(ctx);
  return voiceList(ctx, s);
}

export { voiceList };

// ---------------- Customer history and past visits ----------------

/** Earlier tickets of the same customer (all branches), newest first. */
export async function previous(ctx, id) {
  const s = await loadTicket(ctx, id);
  const rows = await Service.find({ tenantId: ctx.tenantId, customerId: s.customerId, _id: { $ne: s._id } }).setOptions({ allBranches: true })
    .sort({ createdAt: -1 }).limit(30)
    .populate([{ path: 'technicianId', select: 'name' }, { path: 'helperId', select: 'name' }])
    .select('ticketNo kind issueType description status technicianId helperId createdAt doneAt completedAt resolution charges discount paid materials review photos visitMode branchId allocations');
  const ids = rows.map((r) => r._id);
  // The list covers every branch and crew. What this login can do with a row: `readable` false = the visit below
  // cannot read it (another branch's, for someone held to theirs); `open` false = its ticket page is not theirs.
  const [names, mine, open] = await Promise.all([
    branchNames(ctx, rows.map((r) => r.branchId)),
    Service.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('_id').lean(),
    openableIds(ctx, 'service', ids),
  ]);
  const readable = new Set(mine.map((r) => String(r._id)));
  return rows.map((p) => ({
    ...(readable.has(String(p._id)) ? {} : { readable: false }),
    ...(open.has(String(p._id)) ? {} : { open: false }),
    id: String(p._id), ticketNo: p.ticketNo, kind: p.kind, issueType: p.issueType, description: p.description, status: p.status,
    technician: p.technicianId?.name, helper: p.helperId?.name, createdAt: p.createdAt, doneAt: p.doneAt || p.completedAt, resolution: p.resolution,
    total: p.charges - p.discount, paid: p.paid, rating: p.review?.rating, visitMode: p.visitMode || 'onsite',
    branch: names.get(String(p.branchId)) || null, photos: (p.photos || []).length, allocations: (p.allocations || []).length,
    materials: usedMaterials(p).map((m) => ({ name: m.name, used: m.qty, unit: m.unit })),
  }));
}

/**
 * One earlier visit of this ticket's customer, opened from the customer history. Access follows the
 * ticket being viewed: whoever can see it may read the customer's earlier visits, nothing else.
 */
export async function visit(ctx, id, visitId) {
  const s = await loadTicket(ctx, id);
  const v = await Service.findOne({ tenantId: ctx.tenantId, _id: assertId(visitId), customerId: s.customerId })
    .populate([{ path: 'technicianId', select: 'name phone' }, { path: 'helperId', select: 'name phone' }, { path: 'customerId', select: 'name phone city address' }, { path: 'createdBy', select: 'name' }]);
  if (!v) throw ApiError.notFound('Visit not found');
  const allPhotos = [...v.allocations.flatMap((a) => a.photos), ...v.photos];
  const files = new Map((await loadFiles(ctx, allPhotos.map((p) => p.fileId))).map((f) => [f.id, f]));
  const photos = allPhotos.map((p) => files.get(String(p.fileId)) && { ...files.get(String(p.fileId)), stage: p.stage, at: p.at }).filter(Boolean);
  const names = await branchNames(ctx, [v.branchId]);
  const report = v.doneAt && v.status !== 'Cancelled' ? await ensureReport(ctx, v) : null;
  const signs = await loadFiles(ctx, [v.engineerSignature?.fileId, v.signature?.fileId].filter(Boolean));
  const canOpen = (await openableIds(ctx, 'service', [v._id])).has(String(v._id));
  const sign = (x) => {
    const f = x?.fileId && signs.find((g) => g.id === String(x.fileId));
    return f ? { url: f.url, name: x.name || '', at: x.at || null } : null;
  };
  return {
    canOpen, // whether this login may also open that ticket's own page
    id: String(v._id), ticketNo: v.ticketNo, kind: v.kind, issueType: v.issueType, product: v.product || '', status: v.status, visitMode: v.visitMode || 'onsite',
    branch: names.get(String(v.branchId)) || null,
    customer: { name: v.customerId?.name, phone: v.customerId?.phone, area: v.customerId?.city || v.customerId?.address || v.address || '' },
    times: {
      created: v.createdAt, assigned: lastAssignedAt(v), started: v.startedAt || v.allocations[0]?.startedAt || null,
      finished: v.doneAt || null, resolved: v.status === 'Resolved' ? v.completedAt || null : null,
    },
    engineer: v.technicianId?.name || null, helper: v.helperId?.name || null, createdBy: v.createdBy?.name || null,
    problem: v.description || '', workDone: v.resolution || '', photos,
    materials: usedMaterials(v), total: v.charges - v.discount, paid: v.paid, rating: v.review?.rating || null,
    review: v.review?.rating ? { rating: v.review.rating, engineerRating: v.review.engineerRating || null, comment: v.review.comment || '' } : null,
    signatures: { engineer: sign(v.engineerSignature), customer: sign(v.signature) },
    chat: await visitChat(ctx, v),
    timeline: [...v.history].reverse().map((h) => ({ from: h.from, to: h.to, byName: h.byName, at: h.at, note: h.note })),
    report,
  };
}

/**
 * The team's chat on an earlier visit, read-only, for people who use team chat (null otherwise, and
 * when nobody wrote on that ticket). Reading it does not join that chat.
 */
async function visitChat(ctx, v) {
  if (!can(ctx, 'chat.use')) return null;
  const chat = await Chat.findOne({ tenantId: ctx.tenantId, 'ref.kind': 'service', 'ref.id': v._id }).select('_id');
  if (!chat) return null;
  const msgs = await ChatMessage.find({ tenantId: ctx.tenantId, chatId: chat._id, kind: { $ne: 'system' } }).sort({ _id: 1 }).limit(200).select('userId kind text fileIds createdAt');
  if (!msgs.length) return null;
  const users = new Map((await User.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(msgs.map((m) => String(m.userId)))] } }).select('name')).map((u) => [String(u._id), u.name]));
  return {
    count: msgs.length,
    messages: msgs.map((m) => ({ id: String(m._id), by: users.get(String(m.userId)) || 'Former user', kind: m.kind, text: m.text || '', files: (m.fileIds || []).length, at: m.createdAt })),
  };
}
