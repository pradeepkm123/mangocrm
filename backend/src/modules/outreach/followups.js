import mongoose from 'mongoose';
import { Service, User } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId, can } from '../../middleware/auth.js';
import { parsePaging, pageMeta, escapeRegex } from '../../utils/query.js';
import { assertTenantUser, localDate } from '../../services/helpers.js';
import { getSetting, setSetting } from '../../services/settings.service.js';
import { audit } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { systemCtx } from '../whatsapp/config.js';
import { Contact, FollowUp, OutreachMessage, OutreachTemplate } from './model.js';
import { freshen, stoppedPhones } from './contacts.js';
import { channelStatus, loadChannelSettings } from './channels.js';
import { companyInfo } from './fields.js';
import { channelsOf } from './templates.js';
import { messagesFor } from './campaigns.js';

const KEY = 'outreach.automations';
const DAY = 864e5;
const RULE = { enabled: false, assigneeId: null, templateId: null, channels: [] };
export const AUTO_DEFAULTS = {
  installation: { ...RULE, days: 2 },
  maintenance: { ...RULE, months: 6 },
  feedback: { ...RULE, days: 1 },
  warranty_end: { ...RULE, days: 30 },
};
export const KIND_TEXT = { installation: 'Installation check', maintenance: 'Maintenance visit', feedback: 'Feedback after service', warranty_end: 'Warranty ending', custom: 'Follow-up' };
const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'outreach' });
const ymd = (d) => localDate('Asia/Kolkata', new Date(d));

export async function loadAutomations(ctx) {
  const s = await getSetting(ctx, KEY, {});
  return Object.fromEntries(Object.entries(AUTO_DEFAULTS).map(([k, d]) => [k, { ...d, ...(s[k] || {}) }]));
}

export async function saveAutomations(ctx, body) {
  for (const [kind, r] of Object.entries(body)) {
    if (r.assigneeId) await assertTenantUser(ctx, r.assigneeId, 'The person for these follow-ups');
    if (r.templateId) {
      const t = await OutreachTemplate.findOne({ tenantId: ctx.tenantId, _id: assertId(r.templateId) });
      if (!t) throw ApiError.badRequest('That message template was not found');
      if (t.purpose !== 'service') throw ApiError.badRequest(`${KIND_TEXT[kind]}: choose a service template (promotional ones need consent and go in campaigns)`);
      const missing = (r.channels || []).filter((c) => !channelsOf(t).includes(c));
      if (missing.length) throw ApiError.badRequest(`${KIND_TEXT[kind]}: the template has no ${missing.join(' or ')} message`);
      if (!(r.channels || []).length) throw ApiError.badRequest(`${KIND_TEXT[kind]}: choose the channels for its message`);
    }
  }
  await setSetting(ctx, KEY, body);
  await audit(ctx, 'outreach.automations', { entity: 'Setting', summary: `Changed the follow-up automations (${Object.entries(body).map(([k, r]) => `${KIND_TEXT[k]} ${r.enabled ? 'on' : 'off'}`).join(', ')})` });
  return loadAutomations(ctx);
}

// ---------------- The automations (the job) ----------------

/** Add a months count to a date (the same day of month, or its last day). */
function addMonths(d, n) {
  const x = new Date(d);
  const day = x.getUTCDate();
  x.setUTCDate(1);
  x.setUTCMonth(x.getUTCMonth() + n);
  const last = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)).getUTCDate();
  x.setUTCDate(Math.min(day, last));
  return x;
}

/**
 * The follow-ups that are due by the rules, each once (its key): an installation check N days after
 * a unit is sold, a maintenance visit every N months after it, feedback N days after a service job
 * is resolved, and a warranty ending within N days. A rule's message goes as a service message.
 */
export async function runAutomations({ tenantId, now = new Date() }) {
  const ctx = systemCtx(tenantId, 'Customer CRM');
  const rules = await loadAutomations(ctx);
  if (!Object.values(rules).some((r) => r.enabled)) return { created: 0 };
  await freshen(ctx);
  const wanted = [];
  const t = now.getTime();
  const base = { tenantId, gone: false };
  if (rules.installation.enabled) {
    const to = new Date(t - rules.installation.days * DAY);
    const from = new Date(to.getTime() - 30 * DAY);
    for (const c of await Contact.find({ ...base, products: { $elemMatch: { serial: { $type: 'string' }, soldAt: { $gte: from, $lte: to } } } }).select('products').lean()) {
      for (const p of c.products) if (p.serial && p.soldAt >= from && p.soldAt <= to) wanted.push({ kind: 'installation', contactId: c._id, key: `installation:${p.serial}`, dueOn: ymd(new Date(p.soldAt.getTime() + rules.installation.days * DAY)), about: { serial: p.serial, product: p.name, soldAt: p.soldAt } });
    }
  }
  if (rules.maintenance.enabled) {
    const n = rules.maintenance.months;
    for (const c of await Contact.find({ ...base, products: { $elemMatch: { serial: { $type: 'string' }, soldAt: { $lte: addMonths(now, -n) } } } }).select('products').lean()) {
      for (const p of c.products) {
        if (!p.serial || !p.soldAt) continue;
        let k = 0;
        while (addMonths(p.soldAt, (k + 1) * n) <= now) k++;
        if (!k) continue;
        const due = addMonths(p.soldAt, k * n);
        if (t - due.getTime() <= 30 * DAY) wanted.push({ kind: 'maintenance', contactId: c._id, key: `maintenance:${p.serial}:${k}`, dueOn: ymd(due), about: { serial: p.serial, product: p.name, soldAt: p.soldAt } });
      }
    }
  }
  if (rules.warranty_end.enabled) {
    const until = new Date(t + rules.warranty_end.days * DAY);
    for (const c of await Contact.find({ ...base, products: { $elemMatch: { warrantyEndsAt: { $gt: now, $lte: until } } } }).select('products').lean()) {
      for (const p of c.products) if (p.warrantyEndsAt > now && p.warrantyEndsAt <= until) wanted.push({ kind: 'warranty_end', contactId: c._id, key: `warranty_end:${p.serial || p.name}:${ymd(p.warrantyEndsAt)}`, dueOn: ymd(now), about: { serial: p.serial, product: p.name, warrantyEndsAt: p.warrantyEndsAt } });
    }
  }
  if (rules.feedback.enabled) {
    const to = new Date(t - rules.feedback.days * DAY);
    const from = new Date(to.getTime() - 14 * DAY);
    const jobs = await Service.find({ tenantId, status: 'Resolved', $or: [{ doneAt: { $gte: from, $lte: to } }, { doneAt: null, completedAt: { $gte: from, $lte: to } }] }).setOptions({ allBranches: true }).select('customerId ticketNo product doneAt completedAt').lean();
    const contacts = new Map((await Contact.find({ ...base, customerId: { $in: jobs.map((j) => j.customerId) } }).select('customerId').lean()).map((c) => [String(c.customerId), c._id]));
    for (const j of jobs) {
      const cid = contacts.get(String(j.customerId));
      const done = j.doneAt || j.completedAt;
      if (cid) wanted.push({ kind: 'feedback', contactId: cid, key: `feedback:${j._id}`, dueOn: ymd(new Date(done.getTime() + rules.feedback.days * DAY)), about: { serviceId: j._id, ticketNo: j.ticketNo, product: j.product } });
    }
  }
  if (!wanted.length) return { created: 0 };
  const known = new Set((await FollowUp.find({ tenantId, key: { $in: wanted.map((w) => w.key) } }).select('key').lean()).map((f) => f.key));
  const fresh = wanted.filter((w) => !known.has(w.key));
  let created = 0;
  let queued = 0;
  const settings = await loadChannelSettings(ctx);
  const status = await channelStatus(ctx, settings);
  const company = await companyInfo(ctx, settings);
  const tpls = new Map();
  for (const w of fresh) {
    const rule = rules[w.kind];
    let f;
    try {
      f = await FollowUp.create({ ...w, tenantId, title: KIND_TEXT[w.kind] + (w.about.product ? `: ${w.about.product}` : ''), assigneeId: rule.assigneeId || null, auto: true, createdByName: 'Automation' });
    } catch (err) {
      if (err?.code === 11000) continue; // made by another run meanwhile
      throw err;
    }
    created++;
    if (rule.assigneeId) await notify(tenantId, rule.assigneeId, { type: 'outreach.followup', title: `${f.title} is due ${f.dueOn}`, link: `/outreach?tab=followups&followup=${f._id}` });
    if (rule.templateId && rule.channels?.length) {
      const key = String(rule.templateId);
      if (!tpls.has(key)) tpls.set(key, await OutreachTemplate.findOne({ tenantId, _id: rule.templateId }).lean());
      const tpl = tpls.get(key);
      const contact = await Contact.findOne({ tenantId, _id: w.contactId }).select('name phone whatsapp email products lastServiceAt prefs').lean();
      if (tpl && contact) {
        const rows = messagesFor(contact, { channels: rule.channels, rule: 'first', purpose: 'service', content: tpl, event: null, status, rules: settings, stopped: await stoppedPhones(ctx, [contact]), seen: new Set(), company, tenantId, base: { followUpId: f._id, templateId: tpl._id, about: w.about } });
        await OutreachMessage.insertMany(rows.map(({ about: _about, ...r }) => ({ ...r, tenantId, campaignId: null })));
        queued += rows.filter((r) => r.status === 'queued').length;
      }
    }
  }
  if (created) emitToTenant(tenantId, 'changed', { entity: 'outreach' });
  return { created, queued };
}

// ---------------- Working on follow-ups ----------------

const mineOnly = (ctx) => !can(ctx, 'outreach.view');

async function view(ctx, rows) {
  const [contacts, users] = await Promise.all([
    Contact.find({ tenantId: ctx.tenantId, _id: { $in: rows.map((r) => r.contactId) } }).select('name phone whatsapp email city').lean(),
    User.find({ tenantId: ctx.tenantId, _id: { $in: rows.flatMap((r) => [r.assigneeId, r.doneBy]).filter(Boolean) } }).select('name').lean(),
  ]);
  const c = new Map(contacts.map((x) => [String(x._id), x]));
  const u = new Map(users.map((x) => [String(x._id), x.name]));
  return rows.map((f) => {
    const p = c.get(String(f.contactId));
    return {
      id: String(f._id), kind: f.kind, title: f.title || KIND_TEXT[f.kind], dueOn: f.dueOn, status: f.status, outcome: f.outcome, note: f.note || null, auto: f.auto,
      about: { serial: f.about?.serial || null, product: f.about?.product || null, ticketNo: f.about?.ticketNo || null, warrantyEndsAt: f.about?.warrantyEndsAt || null },
      contact: p ? { id: String(p._id), name: p.name, phone: p.phone, whatsapp: p.whatsapp, email: p.email, city: p.city } : null,
      assignee: f.assigneeId ? { id: String(f.assigneeId), name: u.get(String(f.assigneeId)) || null } : null,
      doneAt: f.doneAt || null, doneByName: f.doneByName || null, previousId: f.previousId ? String(f.previousId) : null, nextId: f.nextId ? String(f.nextId) : null,
      createdAt: f.createdAt,
    };
  });
}

export async function listFollowUps(ctx, q = {}) {
  const today = localDate('Asia/Kolkata');
  const f = { tenantId: ctx.tenantId };
  if (mineOnly(ctx) || q.mine) f.assigneeId = ctx.userId;
  else if (q.assigneeId === 'none') f.assigneeId = null;
  else if (q.assigneeId) f.assigneeId = assertId(q.assigneeId);
  if (q.kind) f.kind = q.kind;
  const tab = q.tab || 'due';
  if (tab === 'due') Object.assign(f, { status: 'open', dueOn: { $lte: today } });
  else if (tab === 'upcoming') Object.assign(f, { status: 'open', dueOn: { $gt: today } });
  else if (tab === 'done') f.status = { $in: ['done', 'cancelled'] };
  if (q.q?.trim()) {
    const rx = new RegExp(escapeRegex(q.q.trim()), 'i');
    const ids = await Contact.find({ tenantId: ctx.tenantId, $or: [{ name: rx }, { phone: new RegExp(escapeRegex(q.q.replace(/\D/g, '') || q.q)) }] }).select('_id').limit(500).lean();
    f.$or = [{ contactId: { $in: ids.map((x) => x._id) } }, { title: rx }, { 'about.serial': rx }];
  }
  const paging = parsePaging(q, { defaultLimit: 50, maxLimit: 200 });
  const scope = { tenantId: ctx.tenantId, status: 'open', ...(f.assigneeId !== undefined ? { assigneeId: f.assigneeId } : {}) };
  const [rows, total, due, upcoming, overdue] = await Promise.all([
    FollowUp.find(f).sort(tab === 'done' ? { doneAt: -1, _id: -1 } : { dueOn: 1, _id: 1 }).skip(paging.skip).limit(paging.limit).lean(),
    FollowUp.countDocuments(f),
    FollowUp.countDocuments({ ...scope, dueOn: { $lte: today } }),
    FollowUp.countDocuments({ ...scope, dueOn: { $gt: today } }),
    FollowUp.countDocuments({ ...scope, dueOn: { $lt: today } }),
  ]);
  return { data: await view(ctx, rows), meta: { ...pageMeta(total, paging), counts: { due, upcoming, overdue }, today } };
}

async function loadOne(ctx, id) {
  const f = await FollowUp.findOne({ tenantId: ctx.tenantId, _id: assertId(id), ...(mineOnly(ctx) ? { assigneeId: ctx.userId } : {}) });
  if (!f) throw ApiError.notFound('Follow-up not found');
  return f;
}

export async function getFollowUp(ctx, id) {
  return (await view(ctx, [(await loadOne(ctx, id)).toObject()]))[0];
}

export async function createFollowUp(ctx, body, { previous } = {}) {
  if (!previous && mineOnly(ctx)) throw ApiError.forbidden('Only people who see the customer list add follow-ups by hand');
  const contact = await Contact.findOne({ tenantId: ctx.tenantId, _id: assertId(body.contactId) }).select('name');
  if (!contact) throw ApiError.badRequest('Customer not found');
  if (body.assigneeId) await assertTenantUser(ctx, body.assigneeId, 'The person for this follow-up');
  const f = await FollowUp.create({
    tenantId: ctx.tenantId, contactId: contact._id, kind: body.kind || previous?.kind || 'custom', title: body.title || previous?.title || 'Follow-up', dueOn: body.dueOn,
    about: previous?.about || undefined, assigneeId: body.assigneeId === undefined ? previous?.assigneeId || ctx.userId : body.assigneeId || null,
    note: body.note || undefined, previousId: previous?._id || null, createdBy: ctx.userId, createdByName: ctx.userName,
  });
  if (f.assigneeId && String(f.assigneeId) !== String(ctx.userId)) await notify(ctx.tenantId, f.assigneeId, { type: 'outreach.followup', title: `Follow-up with ${contact.name} on ${f.dueOn}`, body: f.title, link: `/outreach?tab=followups&followup=${f._id}` });
  await audit(ctx, 'outreach.followup_create', { entity: 'FollowUp', entityId: f._id, summary: `Follow-up with ${contact.name} on ${f.dueOn}: ${f.title}` });
  changed(ctx);
  return getFollowUp(ctx, f._id);
}

export async function updateFollowUp(ctx, id, body) {
  const f = await loadOne(ctx, id);
  if (f.status !== 'open') throw ApiError.badRequest('This follow-up is closed');
  if ('assigneeId' in body && String(body.assigneeId || '') !== String(f.assigneeId || '')) {
    if (mineOnly(ctx)) throw ApiError.forbidden('Only people who see the customer list give follow-ups to others');
    if (body.assigneeId) await assertTenantUser(ctx, body.assigneeId, 'The person for this follow-up');
    f.assigneeId = body.assigneeId || null;
    if (f.assigneeId && String(f.assigneeId) !== String(ctx.userId)) await notify(ctx.tenantId, f.assigneeId, { type: 'outreach.followup', title: `Follow-up given to you, due ${f.dueOn}`, body: f.title, link: `/outreach?tab=followups&followup=${f._id}` });
  }
  if (body.dueOn) f.dueOn = body.dueOn;
  if (body.title) f.title = body.title;
  await f.save();
  await audit(ctx, 'outreach.followup_update', { entity: 'FollowUp', entityId: f._id, summary: `Changed the follow-up "${f.title}" (due ${f.dueOn})` });
  changed(ctx);
  return getFollowUp(ctx, f._id);
}

/** Record how it went, and set the next one if there is one. Done once: a second try is refused. */
export async function completeFollowUp(ctx, id, { outcome, note, next }) {
  const f = await loadOne(ctx, id);
  const done = await FollowUp.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: f._id, status: 'open' },
    { $set: { status: 'done', outcome, note: note || undefined, doneAt: new Date(), doneBy: ctx.userId, doneByName: ctx.userName } },
    { returnDocument: 'after' },
  );
  if (!done) throw ApiError.conflict('This follow-up is already closed');
  let nextRow = null;
  if (next?.dueOn) {
    nextRow = await createFollowUp(ctx, { contactId: String(f.contactId), dueOn: next.dueOn, title: next.title, ...(next.assigneeId !== undefined && !mineOnly(ctx) ? { assigneeId: next.assigneeId } : {}) }, { previous: done });
    await FollowUp.updateOne({ tenantId: ctx.tenantId, _id: done._id }, { $set: { nextId: new mongoose.Types.ObjectId(nextRow.id) } });
  }
  await audit(ctx, 'outreach.followup_done', { entity: 'FollowUp', entityId: f._id, summary: `Follow-up "${f.title}": ${outcome.replace('_', ' ')}${note ? ` (${note.slice(0, 80)})` : ''}` });
  changed(ctx);
  return { followUp: await getFollowUp(ctx, f._id), next: nextRow };
}

export async function cancelFollowUp(ctx, id, { note }) {
  const f = await loadOne(ctx, id);
  const done = await FollowUp.findOneAndUpdate({ tenantId: ctx.tenantId, _id: f._id, status: 'open' }, { $set: { status: 'cancelled', note: note || undefined, doneAt: new Date(), doneBy: ctx.userId, doneByName: ctx.userName } }, { returnDocument: 'after' });
  if (!done) throw ApiError.conflict('This follow-up is already closed');
  await OutreachMessage.updateMany({ tenantId: ctx.tenantId, followUpId: f._id, status: 'queued' }, { $set: { status: 'skipped', skip: 'cancelled' } });
  await audit(ctx, 'outreach.followup_cancel', { entity: 'FollowUp', entityId: f._id, summary: `Cancelled the follow-up "${f.title}"` });
  changed(ctx);
  return getFollowUp(ctx, f._id);
}
