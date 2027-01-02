import mongoose from 'mongoose';
import { Service, Product, User } from '../../models/index.js';
import * as desk from '../../services/service.service.js';
import { moveStock } from '../../services/stock.service.js';
import { openableIds } from '../../services/openable.js';
import { getSetting } from '../../services/settings.service.js';
import { assertTenantRef, findScoped, localDate } from '../../services/helpers.js';
import { branchValue } from '../../models/plugins.js';
import * as advances from '../hr/advances.service.js';
import { audit } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import { can, scopeFilter, assertId } from '../../middleware/auth.js';
import { ApiError } from '../../utils/errors.js';
import { escapeRegex } from '../../utils/query.js';
import { logger } from '../../utils/logger.js';
import { emitToTenant } from '../../realtime/socket.js';
import { MaterialIssue } from './model.js';
import { OPEN_WORK, q3, due, outstanding, loadTicket, assertCrewOr, history, notifyPerm, rupeesText, ticketOwners } from './common.js';

const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'service' });
const ref = (s) => ({ kind: 'Service', id: s._id, label: `Ticket #${s.ticketNo}` });
/** Customer price per unit, GST inclusive, from a catalogue product. */
const inclPrice = (p) => Math.round((p.price || 0) * (1 + (p.gstRate ?? 18) / 100));

async function inTransaction(fn) {
  const session = await mongoose.startSession();
  try {
    let out;
    await session.withTransaction(async () => { out = await fn(session); });
    return out;
  } finally {
    await session.endSession();
  }
}

/**
 * Keep Service.charges in step with a material line: the line contributes used × rate when it is
 * chargeable. Refuses a change that would push the total below what was already paid.
 */
export function applyCharge(s, line) {
  const next = line.chargeable && line.status === 'issued' ? Math.round(line.used * line.rate) : 0;
  const delta = next - (line.charged || 0);
  if (!delta) return;
  if (s.bill?.no) throw ApiError.conflict(`Bill #${s.bill.no} is already made for this ticket. Charges cannot change now.`);
  if (s.charges + delta - s.discount < s.paid) throw ApiError.conflict('This change would make the total less than the amount already paid');
  if (s.charges + delta < s.discount) throw ApiError.conflict('This change would make the total less than the approved discount');
  s.charges += delta;
  line.charged = next;
}

const lineOf = (s, mid) => {
  const line = s.materials.id(assertId(mid));
  if (!line) throw ApiError.notFound('Material line not found');
  return line;
};

function assertMaterialStage(s) {
  if (!OPEN_WORK.includes(s.status)) throw ApiError.badRequest('Materials can only change while the job is assigned, in progress or pending');
}

// ---------------- Requests (technician) ----------------

export async function request(ctx, id, { items }) {
  const s = await loadTicket(ctx, id);
  assertCrewOr(ctx, s, 'materials.approve');
  assertMaterialStage(s);
  for (const it of items) {
    const p = it.productId ? await assertTenantRef(Product, ctx, it.productId, 'Product') : null;
    s.materials.push({
      productId: p?._id, name: p?.name || it.name, unit: p?.unit || 'Nos', status: 'requested', bought: Boolean(it.bought),
      requested: q3(it.qty), rate: p ? inclPrice(p) : 0, gstRate: p?.gstRate ?? 18, unitCost: p?.purchasePrice || 0,
      note: it.note, requestedBy: ctx.userId, requestedByName: ctx.userName, requestedAt: new Date(),
    });
  }
  history(ctx, s, `Material requested: ${items.map((i) => `${i.name || 'item'} × ${i.qty}`).join(', ')}`.slice(0, 500));
  await s.save();
  // The store keepers of the ticket's branch whose role covers the ticket's people (its crew or its creator).
  await notifyPerm(ctx, 'materials.approve', { type: 'materials.request', title: `Material request for #${s.ticketNo}`, body: `${ctx.userName}: ${s.materials.slice(-items.length).map((m) => `${m.name} × ${m.requested}`).join(', ')}`, link: `/services/${s._id}`, ownerId: ticketOwners(s) }, { exclude: [ctx.userId], branchId: s.branchId, limit: 0 });
  changed(ctx);
  return s;
}

/** The requester (or a store keeper) withdraws a request that has not been issued yet. */
export async function cancelRequest(ctx, id, mid) {
  const s = await loadTicket(ctx, id);
  const line = lineOf(s, mid);
  if (line.status !== 'requested') throw ApiError.conflict('Only a waiting request can be withdrawn');
  if (String(line.requestedBy) !== String(ctx.userId) && !can(ctx, 'materials.approve')) throw ApiError.forbidden('Only the person who asked can withdraw this request');
  s.materials.pull(line._id);
  history(ctx, s, line.note === 'Work form at allocation' ? `Removed ${line.name} from the work form` : `Material request withdrawn: ${line.name}`);
  await s.save();
  changed(ctx);
  return s;
}

// ---------------- Issue from stock (store keeper: materials.approve) ----------------

/** Issue catalogue products straight to the job's technician. */
export async function issueDirect(ctx, id, { items }) {
  const scoped = await loadTicket(ctx, id);
  if (!scoped.technicianId) throw ApiError.badRequest('Assign a technician first: issued material goes into their custody');
  assertMaterialStage(scoped);
  await inTransaction(async (session) => {
    const s = await Service.findOne({ tenantId: ctx.tenantId, _id: scoped._id }).session(session);
    for (const it of items) {
      const p = await Product.findOne({ tenantId: ctx.tenantId, _id: assertId(it.productId) }).session(session);
      if (!p) throw ApiError.badRequest('Product not found');
      await moveStock(ctx, { productId: p._id, qty: -q3(it.qty), kind: 'job_issue', ref: ref(s), unitCost: p.purchasePrice || 0, session });
      s.materials.push({
        productId: p._id, name: p.name, unit: p.unit || 'Nos', status: 'issued', requested: q3(it.qty), issued: q3(it.qty),
        rate: it.rate ?? inclPrice(p), gstRate: p.gstRate ?? 18, unitCost: p.purchasePrice || 0, chargeable: it.chargeable ?? true,
        requestedBy: ctx.userId, requestedByName: ctx.userName, requestedAt: new Date(), issuedBy: ctx.userId, issuedByName: ctx.userName, issuedAt: new Date(),
      });
    }
    history(ctx, s, `Material issued: ${items.length} item(s)`);
    await s.save({ session });
  });
  await audit(ctx, 'materials.issue', { entity: 'Service', entityId: scoped._id, summary: `Issued ${items.length} material item(s) for #${scoped.ticketNo}` });
  if (scoped.technicianId && String(scoped.technicianId) !== String(ctx.userId)) await notify(ctx.tenantId, scoped.technicianId, { type: 'materials.issued', title: `Material issued for #${scoped.ticketNo}`, link: `/services/${scoped._id}` });
  changed(ctx);
  return loadTicket(ctx, id);
}

/** Approve a request: take it out of stock (or accept an on-site purchase) and hand it to the technician. */
export async function approve(ctx, id, mid, body) {
  const scoped = await loadTicket(ctx, id);
  assertMaterialStage(scoped);
  let requester;
  await inTransaction(async (session) => {
    const s = await Service.findOne({ tenantId: ctx.tenantId, _id: scoped._id }).session(session);
    const line = lineOf(s, mid);
    if (line.status !== 'requested') throw ApiError.conflict('This request was already handled');
    if (body.productId) {
      const p = await Product.findOne({ tenantId: ctx.tenantId, _id: assertId(body.productId) }).session(session);
      if (!p) throw ApiError.badRequest('Product not found');
      Object.assign(line, { productId: p._id, name: p.name, unit: p.unit || 'Nos', gstRate: p.gstRate ?? 18, unitCost: p.purchasePrice || 0, rate: body.rate ?? inclPrice(p) });
    }
    const qty = q3(body.qty ?? line.requested);
    if (!line.bought) {
      if (!line.productId) throw ApiError.badRequest('Pick the catalogue product to issue from stock, or treat it as bought on site');
      await moveStock(ctx, { productId: line.productId, qty: -qty, kind: 'job_issue', ref: ref(s), unitCost: line.unitCost, session });
    }
    Object.assign(line, { status: 'issued', issued: qty, used: line.bought ? qty : 0, issuedBy: ctx.userId, issuedByName: ctx.userName, issuedAt: new Date(), decisionNote: body.note });
    if (body.rate != null) line.rate = body.rate;
    if (body.chargeable != null) line.chargeable = body.chargeable;
    applyCharge(s, line);
    history(ctx, s, `${line.bought ? 'On-site purchase accepted' : 'Material issued'}: ${line.name} × ${qty}`);
    requester = line.requestedBy;
    await s.save({ session });
  });
  await audit(ctx, 'materials.approve', { entity: 'Service', entityId: scoped._id, summary: `Approved material for #${scoped.ticketNo}` });
  // Told to the person who asked, unless the job has since gone to someone else (ownerId: they no longer read it).
  if (requester && String(requester) !== String(ctx.userId)) await notify(ctx.tenantId, requester, { type: 'materials.approved', title: `Material approved for #${scoped.ticketNo}`, link: `/services/${scoped._id}`, ownerId: ticketOwners(scoped) });
  changed(ctx);
  return loadTicket(ctx, id);
}

export async function reject(ctx, id, mid, { note }) {
  const s = await loadTicket(ctx, id);
  const line = lineOf(s, mid);
  if (line.status !== 'requested') throw ApiError.conflict('This request was already handled');
  line.status = 'rejected';
  line.decisionNote = note;
  history(ctx, s, `Material request declined: ${line.name}${note ? ` (${note})` : ''}`);
  await s.save();
  if (line.requestedBy && String(line.requestedBy) !== String(ctx.userId)) await notify(ctx.tenantId, line.requestedBy, { type: 'materials.rejected', title: `Material request declined for #${s.ticketNo}`, body: note || line.name, link: `/services/${s._id}`, ownerId: ticketOwners(s) });
  changed(ctx);
  return s;
}

// ---------------- Usage, prices, returns ----------------

/** The technician records how much of each issued item was used at the site. */
export async function usage(ctx, id, { items }) {
  const s = await loadTicket(ctx, id);
  assertCrewOr(ctx, s, 'materials.approve');
  if (!['In Progress', 'Work Pending'].includes(s.status)) throw ApiError.badRequest('Usage is recorded while the work is in progress');
  const locked = new Set((await MaterialIssue.find({ tenantId: ctx.tenantId, serviceId: s._id, status: { $ne: 'closed' } }).select('lineId')).map((i) => String(i.lineId)));
  const noted = [];
  for (const it of items) {
    const line = lineOf(s, it.id);
    if (line.status !== 'issued') throw ApiError.badRequest(`${line.name} has not been issued yet`);
    if (line.bought) continue; // on-site purchases are used in full
    if (locked.has(String(line._id))) throw ApiError.conflict(`${line.name} has an open material issue; settle it first`);
    const used = q3(it.used);
    if (used > q3(line.issued - line.returned)) throw ApiError.badRequest(`Only ${q3(line.issued - line.returned)} ${line.unit} of ${line.name} is with you`);
    if (q3(line.used || 0) !== used) noted.push(`${line.name} ${used}/${q3(line.issued - line.returned)}`);
    line.used = used;
    applyCharge(s, line);
  }
  if (noted.length) history(ctx, s, `Materials used: ${noted.join(', ')}`.slice(0, 500));
  await s.save();
  changed(ctx);
  return s;
}

/** Change what the customer pays for a material line, or make it free. */
export async function price(ctx, id, mid, { rate, chargeable }) {
  const s = await loadTicket(ctx, id);
  if (['Resolved', 'Cancelled'].includes(s.status)) throw ApiError.badRequest('This ticket is closed');
  const line = lineOf(s, mid);
  if (rate != null) line.rate = rate;
  if (chargeable != null) line.chargeable = chargeable;
  applyCharge(s, line);
  history(ctx, s, `Price of ${line.name}: ${line.chargeable ? `${rupeesText(line.rate)} per ${line.unit}` : 'free of charge'}`);
  await s.save();
  changed(ctx);
  return s;
}

/** Store keeper receives unused material back from the technician (job_return into stock). */
export async function receiveOnLine(ctx, s, line, qty, session, note) {
  const left = outstanding(line);
  if (qty > left) throw ApiError.badRequest(`Only ${left} ${line.unit} of ${line.name} is outstanding`);
  if (line.productId) await moveStock(ctx, { productId: line.productId, qty: q3(qty), kind: 'job_return', ref: ref(s), unitCost: line.unitCost, session });
  line.returned = q3(line.returned + qty);
  // Returning material also settles an open issue for the same line.
  const issue = await MaterialIssue.findOne({ tenantId: ctx.tenantId, serviceId: s._id, lineId: line._id, status: { $ne: 'closed' } }).session(session);
  if (issue) {
    issue.receivedQty = q3(issue.receivedQty + qty);
    issue.receipts.push({ qty: q3(qty), note, by: ctx.userId, byName: ctx.userName, at: new Date() });
    issue.history.push({ text: `Received back ${qty} ${line.unit}${note ? ` (${note})` : ''}`, by: ctx.userId, byName: ctx.userName });
    if (issue.receivedQty >= issue.qty) Object.assign(issue, { status: 'closed', outcome: 'returned', closedAt: new Date(), decidedBy: ctx.userId, decidedByName: ctx.userName, decidedAt: new Date() });
    await issue.save({ session });
  }
  return issue;
}

export async function returns(ctx, id, { items, note }) {
  const scoped = await loadTicket(ctx, id);
  await inTransaction(async (session) => {
    const s = await Service.findOne({ tenantId: ctx.tenantId, _id: scoped._id }).session(session);
    for (const it of items) await receiveOnLine(ctx, s, lineOf(s, it.id), q3(it.qty), session, note);
    const what = items.map((it) => { const l = lineOf(s, it.id); return `${l.name} ${q3(it.qty)}`; }).join(', ');
    history(ctx, s, `Material received back: ${what}${note ? ` (${note})` : ''}`.slice(0, 500));
    await s.save({ session });
  });
  await audit(ctx, 'materials.return', { entity: 'Service', entityId: scoped._id, summary: `Material returned for #${scoped.ticketNo}` });
  await autoResolve(ctx, scoped._id);
  changed(ctx);
  return loadTicket(ctx, id);
}

// ---------------- Issues ----------------

/**
 * When work is done, whatever is still with the technician becomes a material issue so it is
 * either returned, explained or settled. Returns the issues created.
 */
export async function raiseIssues(ctx, s) {
  const existing = new Set((await MaterialIssue.find({ tenantId: ctx.tenantId, serviceId: s._id }).select('lineId')).map((i) => String(i.lineId)));
  const created = [];
  for (const line of s.materials) {
    const qty = outstanding(line);
    if (!qty || existing.has(String(line._id))) continue;
    created.push(await MaterialIssue.create({
      tenantId: ctx.tenantId, serviceId: s._id, ticketNo: s.ticketNo, customerId: s.customerId, lineId: line._id, productId: line.productId,
      name: line.name, unit: line.unit, qty, unitCost: line.unitCost || line.rate || 0, technicianId: s.technicianId, helperId: s.helperId,
      foundBy: ctx.userId, foundByName: ctx.userName,
      history: [{ text: `${qty} ${line.unit} not used or returned when work was marked done`, by: ctx.userId, byName: ctx.userName }],
    }));
  }
  if (created.length) {
    const body = created.map((i) => `${i.name} × ${i.qty}`).join(', ');
    for (const u of [s.technicianId, s.helperId].filter(Boolean)) await notify(ctx.tenantId, u, { type: 'materials.issue', title: `Return or explain material from #${s.ticketNo}`, body, link: '/issues' });
    await notifyPerm(ctx, 'materials.approve', { type: 'materials.issue', title: `Material outstanding on #${s.ticketNo}`, body, link: '/issues' }, { exclude: [ctx.userId], branchId: s.branchId, limit: 0 });
    emitToTenant(ctx.tenantId, 'changed', { entity: 'materials' });
  }
  return created;
}

/** Resolve a fully paid ticket that was only waiting for its material issues to close. */
export async function autoResolve(ctx, serviceId) {
  const s = await Service.findOne({ tenantId: ctx.tenantId, _id: serviceId });
  if (!s || s.status !== 'Awaiting Payment' || due(s) > 0) return false;
  if (await MaterialIssue.exists({ tenantId: ctx.tenantId, serviceId: s._id, status: { $ne: 'closed' } })) return false;
  try {
    await desk.changeStatus(ctx, s._id, { status: 'Resolved', note: 'Paid in full and material settled' });
    return true;
  } catch (err) {
    logger.warn({ err, serviceId: String(serviceId) }, 'auto-resolve skipped');
    return false;
  }
}

const ISSUE_POP = [
  { path: 'technicianId', select: 'name phone' }, { path: 'helperId', select: 'name phone' },
  { path: 'serviceId', select: 'ticketNo status issueType' }, { path: 'customerId', select: 'name phone' },
];
const issueScope = (ctx) => (can(ctx, 'materials.approve') ? {} : scopeFilter(ctx, ['technicianId', 'helperId']));

export async function listIssues(ctx, { status = 'open', q }) {
  // While one branch is viewed: the issues of its tickets.
  const v = branchValue();
  const tickets = v ? await Service.distinct('_id', { tenantId: ctx.tenantId, branchId: v }) : null;
  const base = { tenantId: ctx.tenantId, ...issueScope(ctx), ...(tickets ? { serviceId: { $in: tickets } } : {}) };
  const f = { ...base, status: status === 'closed' ? 'closed' : { $ne: 'closed' } };
  if (q) {
    const rx = new RegExp(escapeRegex(q), 'i');
    f.$and = [{ $or: [{ name: rx }, ...(/^\d+$/.test(q) ? [{ ticketNo: Number(q) }] : [])] }];
  }
  const [data, open, closed] = await Promise.all([
    MaterialIssue.find(f).sort({ createdAt: -1 }).limit(200).populate(ISSUE_POP),
    MaterialIssue.countDocuments({ ...base, status: { $ne: 'closed' } }),
    MaterialIssue.countDocuments({ ...base, status: 'closed' }),
  ]);
  // Marked on the ticket itself, so the rows stay documents for the other callers.
  const openable = await openableIds(ctx, 'service', data.map((i) => i.serviceId?._id));
  for (const i of data) if (i.serviceId && !openable.has(String(i.serviceId._id))) i.serviceId.set('open', false, { strict: false });
  return { data, counts: { open, closed }, canDecide: can(ctx, 'materials.approve') };
}

const loadIssue = (ctx, id) => findScoped(MaterialIssue, ctx, id, can(ctx, 'materials.approve') ? [] : ['technicianId', 'helperId']);
const issueCrew = (ctx, i) => [i.technicianId, i.helperId].some((u) => u && String(u) === String(ctx.userId));

export async function giveReason(ctx, id, { kind, note }) {
  const issue = await loadIssue(ctx, id);
  if (issue.status === 'closed') throw ApiError.conflict('This issue is closed');
  if (!issueCrew(ctx, issue) && !can(ctx, 'materials.approve')) throw ApiError.forbidden('Only the technician or helper on the job can explain this');
  issue.reason = { kind, note, by: ctx.userId, byName: ctx.userName, at: new Date() };
  issue.status = kind === 'will_return' ? 'with_technician' : 'awaiting_decision';
  issue.history.push({ text: `Reason: ${kind.replace('_', ' ')} — ${note}`, by: ctx.userId, byName: ctx.userName });
  await issue.save();
  if (issue.status === 'awaiting_decision') {
    const ticket = await Service.findOne({ tenantId: ctx.tenantId, _id: issue.serviceId }).setOptions({ allBranches: true }).select('branchId').lean();
    await notifyPerm(ctx, 'materials.approve', { type: 'materials.issue', title: `Decision needed: ${issue.name} from #${issue.ticketNo}`, body: note, link: '/issues' }, { exclude: [ctx.userId], branchId: ticket?.branchId, limit: 0 });
  }
  emitToTenant(ctx.tenantId, 'changed', { entity: 'materials' });
  return issue.populate(ISSUE_POP);
}

export async function receiveIssue(ctx, id, { qty, note }) {
  const issue = await loadIssue(ctx, id);
  if (issue.status === 'closed') throw ApiError.conflict('This issue is closed');
  const left = q3(issue.qty - issue.receivedQty);
  if (q3(qty) > left) throw ApiError.badRequest(`Only ${left} ${issue.unit || ''} is missing`.trim());
  await inTransaction(async (session) => {
    const s = await Service.findOne({ tenantId: ctx.tenantId, _id: issue.serviceId }).session(session);
    if (!s) throw ApiError.notFound('Ticket not found');
    const line = lineOf(s, issue.lineId);
    const after = await receiveOnLine(ctx, s, line, q3(qty), session, note);
    history(ctx, s, `Missing ${line.name} received back: ${qty}${note ? ` (${note})` : ''}${after?.status === 'closed' ? ' — issue closed' : ''}`.slice(0, 500));
    await s.save({ session });
  });
  await audit(ctx, 'materials.receive', { entity: 'MaterialIssue', entityId: issue._id, summary: `Received ${qty} ${issue.unit || ''} of ${issue.name} (ticket #${issue.ticketNo})` });
  await autoResolve(ctx, issue.serviceId);
  emitToTenant(ctx.tenantId, 'changed', { entity: 'materials' });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'service' });
  return (await loadIssue(ctx, id)).populate(ISSUE_POP);
}

/**
 * Manager decision: approve the loss without a salary cut, or recover it from salaries. A salary
 * cut is an HR advance (created through hr/advances.service with ref → this issue) recovered in
 * full in this month's payroll. The issue is claimed first so two managers can't both decide it;
 * if an advance can't be created, the ones already made are removed and the issue reopens.
 */
export async function decide(ctx, id, { action, deductions = [], note }) {
  const issue = await loadIssue(ctx, id);
  if (issue.status === 'closed') throw ApiError.conflict('This issue is already closed');
  const missing = q3(issue.qty - issue.receivedQty);
  const crew = [issue.technicianId, issue.helperId].filter(Boolean).map(String);
  if (action === 'deduct') {
    const seen = new Set();
    for (const d of deductions) {
      if (!crew.includes(String(d.userId))) throw ApiError.badRequest('Deductions can only be made from the technician or helper on the job');
      if (seen.has(String(d.userId))) throw ApiError.badRequest('Each person can appear once');
      seen.add(String(d.userId));
    }
  }
  const names = new Map((await User.find({ tenantId: ctx.tenantId, _id: { $in: crew } }).select('name')).map((u) => [String(u._id), u.name]));
  const now = new Date();
  const decision = { outcome: action === 'deduct' ? 'deducted' : 'written_off', decidedBy: ctx.userId, decidedByName: ctx.userName, decidedAt: now, decisionNote: note, closedAt: now };
  const claimed = await MaterialIssue.findOneAndUpdate({ tenantId: ctx.tenantId, _id: issue._id, status: { $ne: 'closed' } }, { $set: { status: 'closed', ...decision } }, { returnDocument: 'after' });
  if (!claimed) throw ApiError.conflict('This issue is already closed');
  const rows = [];
  if (action === 'deduct') {
    const label = `Ticket #${claimed.ticketNo} · ${claimed.name} × ${missing} missing`.slice(0, 200);
    const givenOn = localDate();
    try {
      for (const d of deductions) {
        const adv = await advances.create(ctx, {
          userId: String(d.userId), amount: d.amount, givenOn, perMonth: d.amount, startMonth: givenOn.slice(0, 7),
          note: `Salary cut: material not returned (${label})`.slice(0, 300), ref: { kind: 'issue', id: claimed._id, label },
        });
        rows.push({ userId: d.userId, name: names.get(String(d.userId)), amount: d.amount, advanceId: adv.id || adv._id });
      }
    } catch (e) {
      for (const r of rows) await advances.remove(ctx, String(r.advanceId)).catch((err) => logger.error({ err }, 'Could not undo a salary-cut advance'));
      await MaterialIssue.updateOne({ tenantId: ctx.tenantId, _id: claimed._id }, { $set: { status: issue.status }, $unset: { outcome: 1, decidedBy: 1, decidedByName: 1, decidedAt: 1, decisionNote: 1, closedAt: 1 } });
      throw e;
    }
  }
  claimed.deductions = rows;
  const outcome = action === 'deduct' ? `Salary cut: ${rows.map((r) => `${r.name} ${rupeesText(r.amount)}`).join(', ')}` : `Approved without a salary cut${note ? ` — ${note}` : ''}`;
  claimed.history.push({ text: outcome, by: ctx.userId, byName: ctx.userName });
  await claimed.save();
  // The ticket's timeline shows how its missing material was settled.
  const t = await Service.findOne({ tenantId: ctx.tenantId, _id: issue.serviceId });
  if (t) {
    history(ctx, t, `Material issue closed: ${issue.name} × ${missing} missing — ${outcome.charAt(0).toLowerCase()}${outcome.slice(1)}`.slice(0, 500));
    await t.save();
  }
  await audit(ctx, 'materials.decide', { entity: 'MaterialIssue', entityId: issue._id, summary: `${action === 'deduct' ? 'Salary cut for' : 'Approved without a salary cut:'} ${issue.name} × ${missing} (ticket #${issue.ticketNo})` });
  for (const u of crew) {
    const d = action === 'deduct' ? deductions.find((x) => String(x.userId) === u) : null;
    if (d) continue; // hr/advances already told this person about the cut, with their salary left
    if (u === String(ctx.userId)) continue; // the one who decided it knows
    await notify(ctx.tenantId, u, {
      type: 'materials.decided',
      title: `Material issue on #${issue.ticketNo} closed`,
      body: `${issue.name} × ${missing} missing${action === 'deduct' ? ' — closed with a salary cut for someone else on the job' : ' — approved without a salary cut'}${note ? ` · ${note}` : ''}`,
      link: '/issues',
    });
  }
  await autoResolve(ctx, issue.serviceId);
  emitToTenant(ctx.tenantId, 'changed', { entity: 'materials' });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'service' });
  return (await loadIssue(ctx, id)).populate(ISSUE_POP);
}

/** Refuse status changes that would lose track of issued material. */
export async function statusGuard(ctx, s, to) {
  if (to === 'Resolved' || to === 'Cancelled') {
    if (s.materials?.some((m) => m.status === 'requested')) throw ApiError.conflict('A material request on this ticket is still waiting. Approve, decline or withdraw it first.');
  }
  if (to === 'Resolved' && await MaterialIssue.exists({ tenantId: ctx.tenantId, serviceId: s._id, status: { $ne: 'closed' } })) {
    throw ApiError.conflict('This ticket has an open material issue. Close it on the Issues page before resolving.');
  }
  if (['Resolved', 'Awaiting Payment', 'Cancelled'].includes(to) && s.materials?.some((m) => outstanding(m) > 0)) {
    const accounted = new Set((await MaterialIssue.find({ tenantId: ctx.tenantId, serviceId: s._id }).select('lineId')).map((i) => String(i.lineId)));
    if (s.materials.some((m) => outstanding(m) > 0 && !accounted.has(String(m._id)))) {
      throw ApiError.conflict(to === 'Cancelled'
        ? 'Material issued for this job is still with the technician. Record its return before cancelling.'
        : 'Material issued for this job is still with the technician. Use "Work done" so the unreturned quantity is recorded, or record its return first.');
    }
  }
}

// ---------------- Lists for store keepers and pickers ----------------

export async function pendingRequests(ctx) {
  const rows = await Service.find({ tenantId: ctx.tenantId, 'materials.status': 'requested' }).sort({ updatedAt: -1 }).limit(100)
    .populate([{ path: 'customerId', select: 'name' }, { path: 'technicianId', select: 'name' }]).select('ticketNo status customerId technicianId materials');
  // A ticket of the branch may still not be this login's to open (nobody from the branch is on it): named, not linked.
  const open = await openableIds(ctx, 'service', rows.map((s) => s._id));
  return rows.flatMap((s) => s.materials.filter((m) => m.status === 'requested').map((m) => ({
    serviceId: String(s._id), ticketNo: s.ticketNo, status: s.status, customer: s.customerId?.name, technician: s.technicianId?.name, line: m.toJSON(),
    ...(open.has(String(s._id)) ? {} : { open: false }),
  })));
}

/** Product picker for job materials: the service shortlist first, then a catalogue search. */
export async function pickProducts(ctx, { q, all }) {
  const { productIds = [] } = await getSetting(ctx, 'service.config', { productIds: [] });
  const short = new Set(productIds.map(String));
  const f = { tenantId: ctx.tenantId, active: true };
  if (q) { const rx = new RegExp(escapeRegex(q), 'i'); f.$or = [{ name: rx }, { sku: rx }, { category: rx }]; }
  else if (all !== 'true' && short.size) f._id = { $in: [...short].map(assertId) };
  const list = await Product.find(f).sort({ name: 1 }).limit(q ? 30 : 60).select('name sku unit price gstRate stock trackStock category');
  return list
    .map((p) => ({ id: String(p._id), name: p.name, sku: p.sku, unit: p.unit, category: p.category, price: p.price, gstRate: p.gstRate, rate: inclPrice(p), stock: p.stock, trackStock: p.trackStock, shortlisted: short.has(String(p._id)) }))
    .sort((a, b) => Number(b.shortlisted) - Number(a.shortlisted));
}
