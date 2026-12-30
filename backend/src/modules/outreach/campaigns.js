import mongoose from 'mongoose';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { parsePaging, pageMeta, escapeRegex } from '../../utils/query.js';
import { audit } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { runWithTenant } from '../../utils/tenantContext.js';
import { logger } from '../../utils/logger.js';
import env from '../../config/env.js';
import { WaMessage, WaThread } from '../whatsapp/model.js';
import { systemCtx } from '../whatsapp/config.js';
import { monthlyUsage as waUsage, assertTemplateAllowance } from '../whatsapp/limits.service.js';
import { Contact, OutreachCampaign, OutreachMessage, OutreachReply, OutreachTemplate, CHANNELS } from './model.js';
import { audienceIds, reach, stoppedPhones, resolveFilters } from './contacts.js';
import { channelStatus, loadChannelSettings, monthlyUsage, send } from './channels.js';
import { companyInfo, pageUrl, render, valuesFor } from './fields.js';
import { channelsOf, loadTemplate } from './templates.js';

const JOB_EVERY_MS = 20_000;
const MAX_SCHEDULE_MS = 90 * 864e5;
const CONTACT_FIELDS = 'name phone whatsapp email products lastServiceAt prefs';
const fmt = (n) => Number(n).toLocaleString('en-IN');
const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'outreach' });
const kick = (tenantId) => {
  if (!env.isTest) setImmediate(() => runWithTenant(tenantId, () => runOutreach({ tenantId })).catch((err) => logger.error({ err }, 'outreach kick failed')));
};
export const SKIP_TEXT = {
  no_address: 'No number or email for this channel',
  said_no: 'Said no to these messages',
  no_consent: 'Has not agreed to promotional messages',
  stopped: 'Replied STOP on WhatsApp',
  not_ready: 'Channel not set up',
  duplicate: 'Same number or email already in this campaign',
  no_value: 'A field the message needs is empty for this person',
  cancelled: 'Campaign cancelled before sending',
};

/** The WhatsApp template's text with its blanks filled, to show and keep. */
const waText = (body, vars) => String(body || '').replace(/\{\{(\d+)\}\}/g, (m, i) => vars[Number(i) - 1] ?? m);

/**
 * One person's messages for these channels: queued rows, or skipped ones that say why. `first`
 * keeps only the first channel they can get (then nothing is recorded for the others).
 */
export function messagesFor(contact, { channels, rule, purpose, content, event, status, rules, stopped, seen, company, tenantId, base }) {
  const rows = [];
  for (const ch of channels) {
    const _id = new mongoose.Types.ObjectId();
    const row = { _id, ...base, contactId: contact._id, channel: ch, purpose, name: contact.name };
    if (!status[ch]?.ready) { rows.push({ ...row, status: 'skipped', skip: 'not_ready', error: status[ch]?.problem }); continue; }
    const r = reach(contact, ch, purpose, { promoDefault: rules.promoDefault, stopped });
    if (r.skip) { rows.push({ ...row, status: 'skipped', skip: r.skip }); continue; }
    row.to = r.to;
    const key = `${ch}:${r.to}`;
    if (seen.has(key)) { rows.push({ ...row, status: 'skipped', skip: 'duplicate' }); continue; }
    const values = valuesFor(contact, { company, event, about: base.about, link: pageUrl(tenantId, _id) });
    let filled;
    if (ch === 'whatsapp') {
      const vars = (content.whatsapp.fields || []).map((k) => String(values[k] ?? '').trim());
      const gap = (content.whatsapp.fields || []).find((k, i) => !vars[i]);
      filled = gap ? { missing: gap } : { vars, body: waText(content.whatsapp.body, vars) };
    } else if (ch === 'sms') {
      const t = render(content.sms.text, values);
      filled = t.missing ? t : { body: t.text };
    } else {
      const s = render(content.email.subject, values);
      const t = render(content.email.body, values);
      filled = s.missing || t.missing ? { missing: s.missing || t.missing } : { subject: s.text, body: t.text };
    }
    if (filled.missing) { rows.push({ ...row, status: 'skipped', skip: 'no_value', error: `No {${filled.missing}} for this person` }); continue; }
    seen.add(key);
    rows.push({ ...row, ...filled, status: 'queued' });
  }
  if (rule === 'first') {
    const first = rows.find((r) => r.status === 'queued');
    if (first) return [first];
  }
  return rows;
}

/** Everything a campaign needs before it is saved: the template, the people, every message row. */
async function build(ctx, input) {
  const tpl = await loadTemplate(ctx, input.templateId);
  const offered = channelsOf(tpl);
  const channels = (input.channels?.length ? input.channels : offered).filter((c, i, a) => a.indexOf(c) === i);
  const missing = channels.filter((c) => !offered.includes(c));
  if (missing.length) throw ApiError.badRequest(`The template has no ${missing.map((c) => (c === 'sms' ? 'SMS' : c === 'email' ? 'email' : 'WhatsApp')).join(' or ')} message`);
  if (!channels.length) throw ApiError.badRequest('Choose at least one channel');
  const usesEvent = /\{event_(date|place)\}/.test(`${tpl.sms?.text} ${tpl.email?.subject} ${tpl.email?.body}`) || (tpl.whatsapp?.fields || []).some((f) => f.startsWith('event_'));
  const event = input.event?.date || input.event?.place ? { date: input.event.date ? new Date(input.event.date) : undefined, place: input.event.place || undefined } : null;
  if (usesEvent && (!event?.date || ((`${tpl.sms?.text}${tpl.email?.body}${tpl.whatsapp?.fields}`).includes('event_place') && !event.place))) throw ApiError.badRequest('This message uses the event date and place: enter them');
  const audience = input.audience || {};
  const ids = await audienceIds(ctx, audience);
  const settings = await loadChannelSettings(ctx);
  const status = await channelStatus(ctx, settings);
  const company = await companyInfo(ctx, settings);
  const content = { sms: tpl.sms, email: tpl.email, whatsapp: tpl.whatsapp };
  const rows = [];
  const seen = new Set();
  for (let i = 0; i < ids.length; i += 1000) {
    const contacts = await Contact.find({ tenantId: ctx.tenantId, _id: { $in: ids.slice(i, i + 1000) } }).select(CONTACT_FIELDS).lean();
    const stopped = await stoppedPhones(ctx, contacts);
    for (const c of contacts) rows.push(...messagesFor(c, { channels, rule: input.rule || 'each', purpose: tpl.purpose, content, event, status, rules: settings, stopped, seen, company, tenantId: ctx.tenantId, base: {} }));
  }
  const by = Object.fromEntries(channels.map((ch) => [ch, { ...status[ch], queued: 0, skipped: {} }]));
  for (const r of rows) {
    const b = by[r.channel];
    if (r.status === 'queued') b.queued++;
    else b.skipped[r.skip] = (b.skipped[r.skip] || 0) + 1;
  }
  return { tpl, channels, event, rows, by, people: ids.length, settings, content };
}

/** What a campaign would send: per channel, who gets it and who is left out and why, and the first messages. */
export async function preview(ctx, input) {
  const { channels, rows, by, people, settings } = await build(ctx, input);
  const usage = await monthlyUsage(ctx, settings);
  const wa = channels.includes('whatsapp') ? (await waUsage(ctx)).template : null;
  return {
    people,
    queued: rows.filter((r) => r.status === 'queued').length,
    channels: by,
    limits: { sms: usage.sms, email: usage.email, whatsapp: wa ? { limit: wa.limit, sent: wa.sent, left: wa.left } : null },
    sample: channels.map((ch) => rows.find((r) => r.channel === ch && r.status === 'queued')).filter(Boolean).map((r) => ({ channel: r.channel, name: r.name, to: r.to, subject: r.subject || null, body: r.body })),
    skipText: SKIP_TEXT,
  };
}

async function waitingWhatsApp(ctx) {
  return OutreachMessage.countDocuments({ tenantId: ctx.tenantId, channel: 'whatsapp', status: 'queued' });
}

/** Create a campaign and queue its messages, now or at a time. Refuses a channel that is not set up and a month's limit. */
export async function create(ctx, input) {
  const { tpl, channels, event, rows, by, people, settings, content } = await build(ctx, input);
  const notReady = channels.filter((ch) => !by[ch].ready);
  if (notReady.length) throw new ApiError(409, 'CHANNEL_NOT_READY', notReady.map((ch) => by[ch].problem).join(' '));
  const queued = rows.filter((r) => r.status === 'queued');
  if (!queued.length) throw ApiError.badRequest('Nobody in this audience can get this message on the chosen channels. The preview says why.');
  const later = input.when === 'later';
  const at = later ? new Date(input.scheduledAt) : null;
  if (later && (!at || Number.isNaN(at.getTime()) || at.getTime() < Date.now() + 60_000)) throw ApiError.badRequest('Pick a time at least one minute from now');
  if (later && at.getTime() > Date.now() + MAX_SCHEDULE_MS) throw ApiError.badRequest('A campaign can be scheduled up to 90 days ahead');
  const usage = await monthlyUsage(ctx, settings);
  for (const ch of ['sms', 'email']) {
    const n = queued.filter((r) => r.channel === ch).length;
    const u = usage[ch];
    if (n && u.sent + u.waiting + n > u.limit) {
      throw new ApiError(409, 'MONTHLY_LIMIT', `This needs ${fmt(n)} ${ch === 'sms' ? 'SMS' : 'emails'}, but only ${fmt(Math.max(0, u.limit - u.sent - u.waiting))} of this month’s ${fmt(u.limit)} are left. Choose fewer people, or ask the Super Admin to raise the limit in Customer CRM › Settings.`, { channel: ch, limit: u.limit, left: Math.max(0, u.limit - u.sent - u.waiting), needed: n });
    }
  }
  const waN = queued.filter((r) => r.channel === 'whatsapp').length;
  if (waN) await assertTemplateAllowance(ctx, waN + (await waitingWhatsApp(ctx)));
  const today = new Date().toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' });
  const c = await OutreachCampaign.create({
    tenantId: ctx.tenantId, name: input.name || `${tpl.name} · ${today}`, category: tpl.category, purpose: tpl.purpose,
    channels, rule: input.rule || 'each',
    audience: { groupId: input.audience?.groupId || null, filters: input.audience?.contactIds?.length ? undefined : await resolveFilters(ctx, input.audience || {}), contactIds: input.audience?.contactIds || [], label: input.audience?.label },
    templateId: tpl._id, content, event: event || undefined,
    status: later ? 'scheduled' : 'sending', scheduledAt: at || undefined, startedAt: later ? undefined : new Date(),
    ratePerMinute: settings.ratePerMinute || 30, people, total: rows.length, createdBy: ctx.userId, createdByName: ctx.userName,
  });
  for (let i = 0; i < rows.length; i += 2000) {
    await OutreachMessage.insertMany(rows.slice(i, i + 2000).map((r) => ({ ...r, tenantId: ctx.tenantId, campaignId: c._id })), { ordered: false });
  }
  await audit(ctx, later ? 'outreach.campaign_schedule' : 'outreach.campaign_create', {
    entity: 'OutreachCampaign', entityId: c._id,
    summary: `${later ? 'Scheduled' : 'Started'} the campaign "${c.name}": ${fmt(queued.length)} messages to ${fmt(people)} customers on ${channels.join(', ')}`,
  });
  changed(ctx);
  if (!later) kick(ctx.tenantId);
  return view(c, await results(ctx, [c._id]));
}

// ---------------- Results ----------------

const cond = (expr) => ({ $sum: { $cond: [expr, 1, 0] } });
const EMPTY = { total: 0, queued: 0, sent: 0, failed: 0, skipped: 0, delivered: 0, read: 0, replied: 0 };

/** Counts per campaign and channel, from the message rows (delivered and read come from WhatsApp). */
export async function results(ctx, ids, match = {}) {
  const rows = await OutreachMessage.aggregate([
    { $match: { tenantId: new mongoose.Types.ObjectId(String(ctx.tenantId)), ...(ids ? { campaignId: { $in: ids.map((x) => new mongoose.Types.ObjectId(String(x))) } } : {}), ...match } },
    {
      $group: {
        _id: { c: '$campaignId', ch: '$channel' },
        total: { $sum: 1 },
        queued: cond({ $in: ['$status', ['queued', 'sending']] }),
        sent: cond({ $eq: ['$status', 'sent'] }),
        failed: cond({ $eq: ['$status', 'failed'] }),
        skipped: cond({ $eq: ['$status', 'skipped'] }),
        delivered: cond({ $in: ['$delivery', ['delivered', 'read']] }),
        read: cond({ $eq: ['$delivery', 'read'] }),
        replied: cond({ $ne: [{ $ifNull: ['$repliedAt', null] }, null] }),
      },
    },
  ]);
  const out = new Map();
  for (const r of rows) {
    const k = String(r._id.c);
    if (!out.has(k)) out.set(k, { all: { ...EMPTY }, channels: {} });
    const o = out.get(k);
    const { _id, ...n } = r;
    o.channels[_id.ch] = n;
    for (const f of Object.keys(EMPTY)) o.all[f] += n[f];
  }
  return out;
}

async function replyCounts(ctx, ids) {
  const rows = await OutreachReply.aggregate([
    { $match: { tenantId: new mongoose.Types.ObjectId(String(ctx.tenantId)), campaignId: { $in: ids.map((x) => new mongoose.Types.ObjectId(String(x))) } } },
    { $group: { _id: { c: '$campaignId', k: '$kind', a: '$answer' }, n: { $sum: 1 }, guests: { $sum: { $ifNull: ['$guests', 0] } } } },
  ]);
  const out = new Map();
  for (const r of rows) {
    const k = String(r._id.c);
    if (!out.has(k)) out.set(k, { attending: 0, notAttending: 0, interested: 0, guests: 0, enquiries: 0, unsubscribes: 0 });
    const o = out.get(k);
    if (r._id.k === 'rsvp') {
      if (r._id.a === 'attending') { o.attending += r.n; o.guests += r.guests; } else if (r._id.a === 'not_attending') o.notAttending += r.n;
      else if (r._id.a === 'interested') o.interested += r.n;
    } else if (r._id.k === 'enquiry') o.enquiries += r.n;
    else if (r._id.k === 'unsubscribe') o.unsubscribes += r.n;
  }
  return out;
}

function view(c, res, replies = new Map()) {
  const r = res.get(String(c._id)) || { all: { ...EMPTY }, channels: {} };
  return {
    id: String(c._id), name: c.name, category: c.category, purpose: c.purpose, channels: c.channels, rule: c.rule, status: c.status,
    scheduledAt: c.scheduledAt || null, startedAt: c.startedAt || null, finishedAt: c.finishedAt || null, stoppedAt: c.stoppedAt || null, lastError: c.lastError || null,
    event: c.event?.date || c.event?.place ? { date: c.event.date || null, place: c.event.place || null } : null,
    people: c.people, total: c.total, createdByName: c.createdByName, createdAt: c.createdAt, audience: { label: c.audience?.label || null, picked: c.audience?.contactIds?.length || 0, groupId: c.audience?.groupId ? String(c.audience.groupId) : null },
    stats: r.all, byChannel: r.channels,
    replies: replies.get(String(c._id)) || { attending: 0, notAttending: 0, interested: 0, guests: 0, enquiries: 0, unsubscribes: 0 },
  };
}

export async function list(ctx, { status } = {}) {
  const f = { tenantId: ctx.tenantId };
  if (status === 'stopped') f.status = { $in: ['stopped', 'cancelled'] };
  else if (['scheduled', 'sending', 'sent'].includes(status)) f.status = status;
  const items = await OutreachCampaign.find(f).sort({ createdAt: -1 }).limit(200).lean();
  const ids = items.map((c) => c._id);
  const [res, replies, all] = await Promise.all([results(ctx, ids), replyCounts(ctx, ids), OutreachCampaign.find({ tenantId: ctx.tenantId }).select('status').lean()]);
  const n = (s) => all.filter((c) => s.includes(c.status)).length;
  return { items: items.map((c) => view(c, res, replies)), counts: { all: all.length, scheduled: n(['scheduled']), sending: n(['sending']), sent: n(['sent']), stopped: n(['stopped', 'cancelled']) } };
}

const MSG_FILTER = {
  queued: { status: { $in: ['queued', 'sending'] } }, sent: { status: 'sent' }, failed: { status: 'failed' }, skipped: { status: 'skipped' },
  delivered: { delivery: { $in: ['delivered', 'read'] } }, read: { delivery: 'read' }, replied: { repliedAt: { $ne: null } },
};

export async function get(ctx, id, q = {}) {
  const c = await OutreachCampaign.findOne({ tenantId: ctx.tenantId, _id: assertId(id) }).lean();
  if (!c) throw ApiError.notFound('Campaign not found');
  const [res, replies] = await Promise.all([results(ctx, [c._id]), replyCounts(ctx, [c._id])]);
  const f = { tenantId: ctx.tenantId, campaignId: c._id, ...(MSG_FILTER[q.result] || {}), ...(CHANNELS.includes(q.channel) ? { channel: q.channel } : {}) };
  if (q.q) f.$or = [{ name: new RegExp(escapeRegex(q.q), 'i') }, { to: new RegExp(escapeRegex(q.q.replace(/^\+/, '')), 'i') }];
  const paging = parsePaging(q, { defaultLimit: 50, maxLimit: 200 });
  const [rows, total, skips] = await Promise.all([
    OutreachMessage.find(f).sort({ _id: 1 }).skip(paging.skip).limit(paging.limit).lean(),
    OutreachMessage.countDocuments(f),
    OutreachMessage.aggregate([{ $match: { tenantId: new mongoose.Types.ObjectId(String(ctx.tenantId)), campaignId: c._id, status: 'skipped' } }, { $group: { _id: { ch: '$channel', s: '$skip' }, n: { $sum: 1 } } }]),
  ]);
  const answers = await OutreachReply.find({ tenantId: ctx.tenantId, messageId: { $in: rows.map((r) => r._id) } }).select('messageId kind answer guests').lean();
  const ans = new Map();
  for (const a of answers) {
    const k = String(a.messageId);
    if (!ans.has(k)) ans.set(k, []);
    ans.get(k).push({ kind: a.kind, answer: a.answer, guests: a.guests });
  }
  return {
    campaign: { ...view(c, res, replies), content: c.content, templateId: c.templateId ? String(c.templateId) : null },
    skipped: skips.map((s) => ({ channel: s._id.ch, reason: s._id.s, text: SKIP_TEXT[s._id.s] || s._id.s, n: s.n })),
    messages: {
      data: rows.map((m) => ({ id: String(m._id), contactId: String(m.contactId), name: m.name, channel: m.channel, to: m.to || null, status: m.status, skip: m.skip, error: m.error || null, delivery: m.delivery, sentAt: m.sentAt || null, deliveredAt: m.deliveredAt || null, readAt: m.readAt || null, repliedAt: m.repliedAt || null, replies: ans.get(String(m._id)) || [] })),
      meta: pageMeta(total, paging),
    },
  };
}

async function load(ctx, id) {
  const c = await OutreachCampaign.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!c) throw ApiError.notFound('Campaign not found');
  return c;
}
const one = async (ctx, c) => view(c, await results(ctx, [c._id]), await replyCounts(ctx, [c._id]));

export async function stop(ctx, id) {
  const c = await load(ctx, id);
  if (c.status !== 'sending') throw ApiError.badRequest(c.status === 'scheduled' ? 'This campaign has not started yet. Cancel it instead.' : 'Only a sending campaign can be stopped');
  const done = await OutreachCampaign.findOneAndUpdate({ tenantId: ctx.tenantId, _id: c._id, status: 'sending' }, { $set: { status: 'stopped', stoppedAt: new Date() } }, { returnDocument: 'after' });
  if (!done) throw ApiError.conflict('The campaign has just finished');
  await audit(ctx, 'outreach.campaign_stop', { entity: 'OutreachCampaign', entityId: c._id, summary: `Stopped the campaign "${c.name}"` });
  changed(ctx);
  return one(ctx, done);
}

export async function resume(ctx, id) {
  const c = await load(ctx, id);
  if (c.status !== 'stopped') throw ApiError.badRequest('Only a stopped campaign can be resumed');
  const status = await channelStatus(ctx);
  const left = await OutreachMessage.aggregate([{ $match: { tenantId: new mongoose.Types.ObjectId(String(ctx.tenantId)), campaignId: c._id, status: 'queued' } }, { $group: { _id: '$channel', n: { $sum: 1 } } }]);
  const notReady = left.filter((l) => !status[l._id]?.ready);
  if (notReady.length) throw new ApiError(409, 'CHANNEL_NOT_READY', notReady.map((l) => status[l._id].problem).join(' '));
  const set = left.length ? { status: 'sending', stoppedAt: null, lastError: null } : { status: 'sent', finishedAt: new Date() };
  const done = await OutreachCampaign.findOneAndUpdate({ tenantId: ctx.tenantId, _id: c._id, status: 'stopped' }, { $set: set }, { returnDocument: 'after' });
  if (!done) throw ApiError.conflict('The campaign changed meanwhile. Open it again.');
  await audit(ctx, 'outreach.campaign_resume', { entity: 'OutreachCampaign', entityId: c._id, summary: `Resumed the campaign "${c.name}"` });
  changed(ctx);
  if (done.status === 'sending') kick(ctx.tenantId);
  return one(ctx, done);
}

export async function cancel(ctx, id) {
  const c = await load(ctx, id);
  if (c.status !== 'scheduled') throw ApiError.badRequest('Only a scheduled campaign that has not started can be cancelled');
  const done = await OutreachCampaign.findOneAndUpdate({ tenantId: ctx.tenantId, _id: c._id, status: 'scheduled' }, { $set: { status: 'cancelled', cancelledAt: new Date() } }, { returnDocument: 'after' });
  if (!done) throw ApiError.conflict('The campaign has just started. Stop it instead.');
  await OutreachMessage.updateMany({ tenantId: ctx.tenantId, campaignId: c._id, status: 'queued' }, { $set: { status: 'skipped', skip: 'cancelled' } });
  await audit(ctx, 'outreach.campaign_cancel', { entity: 'OutreachCampaign', entityId: c._id, summary: `Cancelled the scheduled campaign "${c.name}"` });
  changed(ctx);
  return one(ctx, done);
}

// ---------------- Sending (the job) ----------------

/**
 * Send one claimed message: consent is checked again (it may have changed since the campaign was
 * made), then the channel's send. Returns { stop: reason } when the campaign must stop (a channel
 * gone, a month's limit reached) and the message goes back in the queue.
 */
async function sendOne(ctx, m, { content, status, usage, wa, settings, company }) {
  if (!status[m.channel]?.ready) return { stop: status[m.channel]?.problem || 'A channel is not set up any more' };
  if (m.channel === 'sms' || m.channel === 'email') {
    const u = usage[m.channel];
    if (u.sent >= u.limit) return { stop: `This month’s limit of ${fmt(u.limit)} ${m.channel === 'sms' ? 'SMS' : 'emails'} is reached` };
  } else if (wa.sent >= wa.limit) return { stop: `This month’s limit of ${fmt(wa.limit)} WhatsApp template messages is reached` };
  const contact = await Contact.findOne({ tenantId: ctx.tenantId, _id: m.contactId }).select(CONTACT_FIELDS).lean();
  const r = contact ? reach(contact, m.channel, m.purpose, { promoDefault: settings.promoDefault, stopped: await stoppedPhones(ctx, [contact]) }) : { skip: 'no_address' };
  if (r.skip) return { set: { status: 'skipped', skip: r.skip } };
  let out;
  if (m.channel === 'whatsapp') out = await send.whatsapp(ctx, { numberId: content.whatsapp.numberId, templateId: content.whatsapp.templateId, to: m.to, name: m.name, vars: m.vars });
  else if (m.channel === 'sms') out = await send.sms(ctx, { to: m.to, text: m.body, templateId: content.sms?.dltTemplateId });
  else out = await send.email(ctx, { to: m.to, subject: m.subject, text: m.body, prefsUrl: pageUrl(ctx.tenantId, m._id), company: company.name });
  if (out.status === 'sent') {
    if (m.channel === 'whatsapp') wa.sent++;
    else usage[m.channel].sent++;
    await Contact.updateOne({ tenantId: ctx.tenantId, _id: m.contactId }, { $set: { lastMessageAt: new Date() } });
    return { set: { status: 'sent', sentAt: new Date(), ref: m.channel === 'whatsapp' ? out.messageId : out.ref || null, threadId: m.channel === 'whatsapp' ? out.ref : null, error: null } };
  }
  return { set: { status: 'failed', error: String(out.error || 'Sending failed').slice(0, 500), ...(out.messageId ? { ref: out.messageId } : {}) } };
}

const claim = (tenantId, filter) => OutreachMessage.findOneAndUpdate({ tenantId, status: 'queued', ...filter }, { $set: { status: 'sending', claimedAt: new Date() } }, { sort: { _id: 1 }, returnDocument: 'after' }).lean();

/**
 * Every 20 seconds (and right after a campaign starts): start scheduled campaigns that are due, then
 * send each sending campaign's next batch at its rate, then follow-up messages. A claim is atomic,
 * so two runs never send one message twice. A campaign that reaches a limit stops with the reason.
 */
export async function runOutreach({ tenantId, now = new Date(), everyMs = JOB_EVERY_MS }) {
  const ctx = systemCtx(tenantId, 'Customer CRM');
  await OutreachMessage.updateMany({ tenantId, status: 'sending', claimedAt: { $lt: new Date(now.getTime() - 10 * 60_000) } }, { $set: { status: 'failed', error: 'Sending was interrupted; the result is unknown' } });
  const due = await OutreachCampaign.find({ tenantId, status: 'scheduled', scheduledAt: { $lte: now } }).select('_id');
  for (const d of due) {
    const c = await OutreachCampaign.findOneAndUpdate({ tenantId, _id: d._id, status: 'scheduled' }, { $set: { status: 'sending', startedAt: now } }, { returnDocument: 'after' });
    if (c?.createdBy) await notify(tenantId, c.createdBy, { type: 'outreach.campaign', title: `Campaign "${c.name}" started`, body: 'Its time has come; the messages are going out now.', link: `/outreach?tab=campaigns&campaign=${c._id}` });
  }
  const camps = await OutreachCampaign.find({ tenantId, status: 'sending' }).lean();
  const followUps = await OutreachMessage.exists({ tenantId, status: 'queued', campaignId: null });
  if (!camps.length && !followUps) return { sent: 0 };
  const settings = await loadChannelSettings(ctx);
  const [status, usage, waU, company] = await Promise.all([channelStatus(ctx, settings), monthlyUsage(ctx, settings), waUsage(ctx), companyInfo(ctx, settings)]);
  const wa = { sent: waU.template.sent, limit: waU.template.limit };
  const shared = { status, usage, wa, settings, company };
  let sent = 0;
  for (const c of camps) {
    const batch = Math.max(1, Math.ceil(((c.ratePerMinute || 30) * everyMs) / 60_000));
    let stopReason = null;
    for (let i = 0; i < batch; i++) {
      if (i && i % 10 === 0 && (await OutreachCampaign.findOne({ tenantId, _id: c._id }).select('status').lean())?.status !== 'sending') break;
      const m = await claim(tenantId, { campaignId: c._id });
      if (!m) break;
      const r = await sendOne(ctx, m, { ...shared, content: c.content });
      if (r.stop) {
        stopReason = r.stop;
        await OutreachMessage.updateOne({ tenantId, _id: m._id }, { $set: { status: 'queued', claimedAt: null } });
        break;
      }
      await OutreachMessage.updateOne({ tenantId, _id: m._id }, { $set: r.set });
      if (r.set.status === 'sent') sent++;
    }
    if (stopReason) {
      const s = await OutreachCampaign.findOneAndUpdate({ tenantId, _id: c._id, status: 'sending' }, { $set: { status: 'stopped', stoppedAt: now, lastError: stopReason } });
      if (s?.createdBy) await notify(tenantId, s.createdBy, { type: 'outreach.campaign', title: `Campaign "${c.name}" stopped`, body: stopReason, link: `/outreach?tab=campaigns&campaign=${c._id}` });
      continue;
    }
    if (!(await OutreachMessage.exists({ tenantId, campaignId: c._id, status: { $in: ['queued', 'sending'] } }))) {
      const done = await OutreachCampaign.findOneAndUpdate({ tenantId, _id: c._id, status: 'sending' }, { $set: { status: 'sent', finishedAt: new Date() } });
      if (done?.createdBy) await notify(tenantId, done.createdBy, { type: 'outreach.campaign', title: `Campaign "${c.name}" finished`, link: `/outreach?tab=campaigns&campaign=${c._id}` });
    }
  }
  // Messages of follow-ups (automations): each reads its template; a channel not set up fails it with the reason.
  if (followUps) {
    const tpls = new Map();
    for (let i = 0; i < Math.max(1, Math.ceil(((settings.ratePerMinute || 30) * everyMs) / 60_000)); i++) {
      const m = await claim(tenantId, { campaignId: null });
      if (!m) break;
      const key = String(m.templateId);
      if (!tpls.has(key)) tpls.set(key, await OutreachTemplate.findOne({ tenantId, _id: m.templateId }).lean());
      const t = tpls.get(key);
      const r = t ? await sendOne(ctx, m, { ...shared, content: { sms: t.sms, email: t.email, whatsapp: t.whatsapp } }) : { set: { status: 'failed', error: 'Its template was removed' } };
      await OutreachMessage.updateOne({ tenantId, _id: m._id }, { $set: r.stop ? { status: 'failed', error: r.stop } : r.set });
      if (r.set?.status === 'sent') sent++;
    }
  }
  if (sent || due.length) emitToTenant(tenantId, 'changed', { entity: 'outreach' });
  return { sent };
}

/**
 * Every minute: delivered, read and failed for WhatsApp messages of the last 7 days, copied from
 * what Meta reported on the chat message, and a reply in the chat after the message.
 */
export async function syncWhatsApp({ tenantId, now = new Date() }) {
  const ms = await OutreachMessage.find({ tenantId, channel: 'whatsapp', status: 'sent', ref: { $type: 'string' }, sentAt: { $gte: new Date(now.getTime() - 7 * 864e5) }, $or: [{ delivery: { $ne: 'read' } }, { repliedAt: null }] }).select('ref threadId sentAt delivery repliedAt').limit(2000).lean();
  if (!ms.length) return { updated: 0 };
  const ids = ms.map((m) => m.ref).filter((x) => mongoose.isValidObjectId(x));
  const [waMsgs, threads] = await Promise.all([
    WaMessage.find({ tenantId, _id: { $in: ids } }).select('status deliveredAt readAt failedAt error').lean(),
    WaThread.find({ tenantId, _id: { $in: ms.map((m) => m.threadId).filter(Boolean) } }).select('lastInboundAt').lean(),
  ]);
  const byId = new Map(waMsgs.map((w) => [String(w._id), w]));
  const thread = new Map(threads.map((t) => [String(t._id), t]));
  let updated = 0;
  for (const m of ms) {
    const w = byId.get(m.ref);
    const set = {};
    if (w?.status === 'failed') Object.assign(set, { status: 'failed', error: `WhatsApp could not deliver it: ${w.error?.message || 'failed'}`.slice(0, 500) });
    else if (w?.status === 'read' && m.delivery !== 'read') Object.assign(set, { delivery: 'read', readAt: w.readAt || now, deliveredAt: w.deliveredAt || w.readAt || now });
    else if (w?.status === 'delivered' && !m.delivery) Object.assign(set, { delivery: 'delivered', deliveredAt: w.deliveredAt || now });
    const t = m.threadId && thread.get(String(m.threadId));
    if (!m.repliedAt && t?.lastInboundAt && t.lastInboundAt > m.sentAt) set.repliedAt = t.lastInboundAt;
    if (Object.keys(set).length) {
      await OutreachMessage.updateOne({ tenantId, _id: m._id }, { $set: set });
      updated++;
    }
  }
  if (updated) emitToTenant(tenantId, 'changed', { entity: 'outreach' });
  return { updated };
}

/** Analytics for a period: per channel, and the campaigns made in it. */
export async function analytics(ctx, { from, to }) {
  const match = { createdAt: { $gte: from, $lt: to } };
  const res = await results(ctx, null, match);
  const byChannel = Object.fromEntries(CHANNELS.map((ch) => [ch, { ...EMPTY }]));
  for (const r of res.values()) for (const [ch, n] of Object.entries(r.channels)) for (const f of Object.keys(EMPTY)) byChannel[ch][f] += n[f];
  const replies = await OutreachReply.aggregate([
    { $match: { tenantId: new mongoose.Types.ObjectId(String(ctx.tenantId)), createdAt: { $gte: from, $lt: to } } },
    { $group: { _id: '$kind', n: { $sum: 1 } } },
  ]);
  const rep = Object.fromEntries(replies.map((r) => [r._id, r.n]));
  const camps = await OutreachCampaign.find({ tenantId: ctx.tenantId, createdAt: { $gte: from, $lt: to } }).sort({ createdAt: -1 }).limit(50).lean();
  const [cres, creps] = await Promise.all([results(ctx, camps.map((c) => c._id)), replyCounts(ctx, camps.map((c) => c._id))]);
  return {
    from, to, byChannel,
    replies: { rsvp: rep.rsvp || 0, enquiries: rep.enquiry || 0, unsubscribes: rep.unsubscribe || 0, chats: Object.values(byChannel).reduce((s, c) => s + c.replied, 0) },
    campaigns: camps.map((c) => view(c, cres, creps)),
  };
}
