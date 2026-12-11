import { User, Tenant } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { localDate } from '../../services/helpers.js';
import { getSetting, setSetting } from '../../services/settings.service.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { parsePaging, pageMeta, escapeRegex } from '../../utils/query.js';
import { HrProfile } from '../hr/models.js';
import { birthdayOn } from '../holidays/service.js';
import { relayStatus, sendAsOrganisation } from '../mail/service.js';
import { automationOptions, automatable, sendAutomatedTemplate } from '../whatsapp/bulk.service.js';
import { firstName } from '../whatsapp/config.js';
import { WaTemplate, WaNumber } from '../whatsapp/model.js';
import { BirthdayWish } from './model.js';

/**
 * Birthday Automation: every day at the sending time (company time zone) the people whose
 * birthday it is get a personalised wish on WhatsApp and/or by email, plus "Happy birthday" in
 * the app, and everyone else a heads-up (jobs.js). Dates of birth live on the HR profile.
 * Delivery is real or reported as failed with the reason: nothing is marked sent unless the SMTP
 * server or Meta accepted it.
 */
export const KEY = 'birthdays.automation';
export const CHANNELS = ['whatsapp', 'email'];
export const DEFAULT_MESSAGE = 'Dear {name},\n\nWishing you a wonderful birthday filled with happiness, success and beautiful memories.\n\nThank you for being a valued part of {company}.\n\nWarm wishes,\n{company} Team';
export const DEFAULTS = {
  enabled: true, time: '09:00', timezone: 'Asia/Kolkata',
  channels: { whatsapp: true, email: true },
  subject: 'Happy Birthday, {first_name}!',
  message: DEFAULT_MESSAGE,
  whatsapp: { numberId: null, templateId: null },
};
/** People who get wishes: everyone with an account who has not left (invited people too). */
export const RECIPIENT_STATUS = ['active', 'invited'];

export async function loadAutomation(ctx) {
  const s = await getSetting(ctx, KEY, {});
  return {
    ...DEFAULTS, ...s,
    channels: { ...DEFAULTS.channels, ...s.channels },
    whatsapp: { ...DEFAULTS.whatsapp, ...s.whatsapp },
  };
}

export const companyName = async (ctx) => (await Tenant.findById(ctx.tenantId).select('name'))?.name || 'our company';

/** {name}, {first_name} and {company} filled in. */
export const fill = (text, vars) => String(text || '').replace(/\{(name|first_name|company)\}/g, (m, k) => vars[k] ?? m);
export const varsFor = (person, company) => ({ name: person.name, first_name: firstName(person.name) || person.name, company });

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** The greeting email: the "Happy Birthday!" card with the message below it. */
export function greetingHtml(text) {
  const paras = String(text).trim().split(/\n\s*\n/).map((p) => `<p style="margin:0 0 14px">${esc(p).replace(/\n/g, '<br>')}</p>`).join('');
  return `<!doctype html><html><body style="margin:0;background:#f4f3ff;padding:24px 12px;font-family:Arial,Helvetica,sans-serif">
<div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e6e4fb;border-radius:18px;overflow:hidden">
<div style="background:#5f5ce8;color:#ffffff;padding:30px 24px;text-align:center"><div style="font-size:42px;line-height:1">&#127874;</div><h1 style="margin:12px 0 0;font-size:26px;font-weight:800">Happy Birthday!</h1></div>
<div style="padding:26px 26px 14px;color:#1f1d35;font-size:15px;line-height:1.6">${paras}</div>
</div></body></html>`;
}

const fail = (error) => ({ status: 'failed', error });

/**
 * Send one wish on one channel and record the outcome on its history row (`row`, already
 * created as "sending"). Uses the settings and the person's contact details as they are now.
 */
export async function deliver(ctx, s, { person, company, row }) {
  const vars = varsFor(person, company);
  let to, preview, result;
  if (row.channel === 'email') {
    to = person.email || null;
    const subject = fill(s.subject, vars), text = fill(s.message, vars);
    preview = text;
    result = !to ? fail('No email address on their account') : await sendAsOrganisation(ctx, { to, subject, text, html: greetingHtml(text), fromName: company });
  } else {
    to = person.phone || null;
    if (!to) result = fail('No mobile number on their account (Team → Edit member)');
    else if (!s.whatsapp.numberId || !s.whatsapp.templateId) result = fail('No WhatsApp number and template chosen in Birthday Automation → Settings');
    else result = await sendAutomatedTemplate(ctx, { numberId: s.whatsapp.numberId, templateId: s.whatsapp.templateId, phone: to, name: person.name, values: [vars.first_name, company] });
    preview = result.body || null;
  }
  Object.assign(row, {
    name: person.name, to, status: result.status, error: result.status === 'failed' ? String(result.error).slice(0, 500) : undefined,
    preview: preview ? String(preview).slice(0, 300) : row.preview, ref: result.ref || undefined,
    attempts: (row.attempts || 0) + 1, sentAt: result.status === 'sent' ? new Date() : row.sentAt,
  });
  await row.save();
  return row;
}

// ---------- The page ----------
async function people(ctx) {
  const users = await User.find({ tenantId: ctx.tenantId, status: { $in: RECIPIENT_STATUS } }).sort({ name: 1 }).select('name title email phone status photoFileId');
  const profiles = await HrProfile.find({ tenantId: ctx.tenantId, userId: { $in: users.map((u) => u._id) }, dob: { $type: 'string' } }).select('userId dob birthdayWishedOn');
  const byUser = new Map(profiles.map((p) => [String(p.userId), p]));
  return users.map((u) => ({ u, p: byUser.get(String(u._id)) || null }));
}

const person = (u) => ({ id: String(u._id), name: u.name, title: u.title || null, email: u.email || null, phone: u.phone || null, invited: u.status === 'invited' });

/** Tiles, today's and upcoming birthdays, channel readiness and the settings. */
export async function overview(ctx) {
  const s = await loadAutomation(ctx);
  const today = localDate(s.timezone);
  const y = Number(today.slice(0, 4));
  const [list, company, mail, wa, counts] = await Promise.all([
    people(ctx), companyName(ctx), relayStatus(ctx), automationOptions(ctx),
    BirthdayWish.aggregate([{ $match: { tenantId: ctx.tenantId } }, { $group: { _id: { status: '$status', sample: '$sample' }, n: { $sum: 1 } } }]),
  ]);
  const count = (st, sample) => counts.filter((c) => c._id.status === st && (sample === undefined || Boolean(c._id.sample) === sample)).reduce((a, c) => a + c.n, 0);

  const dated = list.filter((x) => x.p?.dob).map(({ u, p }) => {
    let date = birthdayOn(y, p.dob);
    if (date < today) date = birthdayOn(y + 1, p.dob);
    const inDays = Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 864e5);
    return { user: person(u), date, inDays, wished: p.birthdayWishedOn === today };
  }).sort((a, b) => a.inDays - b.inDays || a.user.name.localeCompare(b.user.name));
  const todayList = dated.filter((d) => d.inDays === 0);
  const rows = todayList.length ? await BirthdayWish.find({ tenantId: ctx.tenantId, date: today, userId: { $in: todayList.map((d) => d.user.id) } }) : [];

  const number = wa.numbers.find((n) => n.id === String(s.whatsapp.numberId || ''));
  const template = wa.templates.find((t) => t.id === String(s.whatsapp.templateId || ''));
  const waProblem = !wa.connected ? 'WhatsApp is not connected yet (WhatsApp → Setup).'
    : !number ? 'Choose the WhatsApp number that sends the wishes.'
      : !number.sendable ? `The ${number.label} number cannot send (${number.sample ? 'it is a sample number' : 'switched off or not finished'}).`
        : !template || template.wabaId !== number.wabaId ? 'Choose an approved template for this number.' : null;
  return {
    settings: s,
    today,
    company,
    tiles: {
      today: todayList.length,
      upcoming: dated.filter((d) => d.inDays > 0 && d.inDays <= 30).length,
      sent: count('sent'),
      failed: count('failed'),
      samples: count('sent', true) + count('failed', true),
    },
    todayList: todayList.map((d) => ({ ...d, deliveries: rows.filter((r) => String(r.userId) === d.user.id).map((r) => r.toJSON()) })),
    upcoming: dated.filter((d) => d.inDays > 0 && d.inDays <= 30),
    missingDob: list.filter((x) => !x.p?.dob).map(({ u }) => person(u)),
    channels: {
      email: { ready: mail.ready, from: mail.fromEmail, problem: mail.ready ? null : 'The organisation mail relay is not set up (Mail → Settings).' },
      whatsapp: { ready: !waProblem, problem: waProblem },
    },
    whatsapp: wa,
  };
}

/** A time zone name the runtime knows, such as Asia/Kolkata. */
export function isTimeZone(tz) {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export async function saveSettings(ctx, input) {
  const wa = { numberId: input.whatsapp?.numberId || null, templateId: input.whatsapp?.templateId || null };
  if (wa.numberId) {
    const number = await WaNumber.findOne({ tenantId: ctx.tenantId, _id: assertId(wa.numberId) });
    if (!number) throw ApiError.badRequest('WhatsApp number not found');
    if (wa.templateId) {
      const tpl = await WaTemplate.findOne({ tenantId: ctx.tenantId, _id: assertId(wa.templateId) });
      if (!automatable(tpl) || tpl.wabaId !== (number.wabaId || '')) throw ApiError.badRequest('Pick an approved template of this number’s WhatsApp account with at most two blanks');
    }
  } else wa.templateId = null;
  const value = {
    enabled: input.enabled, time: input.time, timezone: input.timezone,
    channels: { whatsapp: input.channels.whatsapp, email: input.channels.email },
    subject: input.subject, message: input.message, whatsapp: wa,
    updatedBy: String(ctx.userId), updatedAt: new Date().toISOString(),
  };
  await setSetting(ctx, KEY, value);
  const on = CHANNELS.filter((c) => value.channels[c]).join(' + ') || 'the app only';
  await audit(ctx, 'birthdays.settings', { entity: 'Setting', summary: `Birthday Automation ${value.enabled ? `on at ${value.time} (${value.timezone}), ${on}` : 'switched off'}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'birthdays' });
  return loadAutomation(ctx);
}

/** Delivery history, newest birthday first. */
export async function history(ctx, { page, status, channel, q } = {}) {
  const f = { tenantId: ctx.tenantId };
  if (status) f.status = status;
  if (channel) f.channel = channel;
  if (q) f.$or = [{ name: new RegExp(escapeRegex(q), 'i') }, { to: new RegExp(escapeRegex(q), 'i') }];
  const paging = parsePaging({ page }, { defaultLimit: 25 });
  const [data, total] = await Promise.all([
    BirthdayWish.find(f).sort({ date: -1, createdAt: -1, _id: -1 }).skip(paging.skip).limit(paging.limit),
    BirthdayWish.countDocuments(f),
  ]);
  return { data, meta: pageMeta(total, paging) };
}

/** Send a failed wish again (now, with the current settings and contact details). */
export async function retry(ctx, id) {
  const row = await BirthdayWish.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!row) throw ApiError.notFound('Message not found');
  if (row.sample) throw ApiError.badRequest('This is a sample row from the demo data: nothing was sent for it, so it cannot be sent again');
  if (row.status === 'sent') throw ApiError.badRequest('This wish was already sent');
  if (row.status === 'sending' && Date.now() - new Date(row.updatedAt).getTime() < 10 * 60_000) throw ApiError.conflict('This wish is being sent right now');
  const u = await User.findOne({ tenantId: ctx.tenantId, _id: row.userId, status: { $in: RECIPIENT_STATUS } }).select('name email phone status');
  if (!u) throw ApiError.badRequest('This person no longer has an account');
  row.status = 'sending';
  await row.save();
  await deliver(ctx, await loadAutomation(ctx), { person: u, company: await companyName(ctx), row });
  await audit(ctx, 'birthdays.retry', { entity: 'BirthdayWish', entityId: row._id, summary: `${row.status === 'sent' ? 'Sent' : 'Could not send'} ${u.name}’s birthday wish again (${row.channel === 'email' ? 'email' : 'WhatsApp'})` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'birthdays' });
  return row;
}
