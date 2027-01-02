import { Lead, Customer } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { can, assertId, scopeFilter } from '../../middleware/auth.js';
import { findScoped, parseCsv, toCsv, resolveRange } from '../../services/helpers.js';
import { assertFiles, linkFiles, loadFiles, readFileBuffer } from '../../services/files.service.js';
import { parsePaging, pageMeta, escapeRegex } from '../../utils/query.js';
import { audit } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { runWithTenant } from '../../utils/tenantContext.js';
import { logger } from '../../utils/logger.js';
import env from '../../config/env.js';
import { WaCampaign, WaRecipient, WaTemplate, WaOptOut, WaNumber, WaMessage, WaThread } from './model.js';
import { loadSettings, loadConfig, requireReady, normalizePhone, systemCtx, firstName, withName, WINDOW_MS } from './config.js';
import { visibleNumbers, findOrCreateThread, windowOpen, threadScope } from './common.js';
import { assertSendable, checkTemplateParams, dispatch, renderTemplate, templatePayload, templatePhoto } from './send.service.js';
import { monthlyUsage, assertBulkAllowance, assertTemplateAllowance } from './limits.service.js';
import * as graph from './graph.js';

export const MAX_RECIPIENTS = 5000;
const JOB_EVERY_MS = 20_000;
const MAX_SCHEDULE_MS = 90 * 864e5;
const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'whatsapp' });
const kick = (ctx) => {
  if (!env.isTest) setImmediate(() => runWithTenant(ctx.tenantId, () => runBulk({ tenantId: ctx.tenantId })).catch((err) => logger.error({ err }, 'bulk kick failed')));
};

/** Fields a template blank can be filled from, per audience source. */
export const FIELDS = {
  leads: ['name', 'firstName', 'company', 'location', 'interest', 'stage', 'source', 'phone'],
  customers: ['name', 'firstName', 'company', 'city', 'phone'],
  campaign: ['name', 'firstName', 'phone'],
  csv: ['name', 'firstName', 'phone'], // plus every CSV column
  paste: ['name', 'firstName', 'phone'], // plus every column of an attached CSV
};

const PHONE_COLS = ['phone', 'mobile', 'number', 'whatsapp', 'phonenumber', 'mobilenumber', 'contact'];

async function csvRows(ctx, fileId) {
  const [file] = await assertFiles(ctx, [fileId], { purpose: 'whatsapp.' });
  if (!/^text\/(csv|plain)$/.test(file.mime)) throw ApiError.badRequest('The audience file must be a .csv file');
  const { buffer } = await readFileBuffer(ctx, file._id);
  const rows = parseCsv(buffer.toString('utf8'));
  if (rows.length && !PHONE_COLS.some((k) => k in rows[0])) throw ApiError.badRequest('The CSV needs a column named Phone (or Mobile / WhatsApp)');
  return rows.slice(0, MAX_RECIPIENTS + 1).map((r) => {
    const name = r.name || r.fullname || r.customername || [r.firstname, r.lastname].filter(Boolean).join(' ');
    return { raw: r.phone || r.mobile || r.whatsapp || r.number || r.phonenumber || r.mobilenumber || r.contact, name, fields: { ...r, name, firstName: r.firstname || firstName(name), phone: r.phone || r.mobile || r.whatsapp } };
  });
}

const looksLikePhone = (s) => /^\+?[\d\s().-]+$/.test(s) && s.replace(/\D/g, '').length >= 6;

/**
 * Pasted audience: one person per line, "Name, number" or just a number (a tab or ";" also
 * separates; "Name 98400 12345" works too). Lines without a usable number count as wrong numbers.
 */
export function parsePasted(text) {
  return String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, MAX_RECIPIENTS + 1).map((line) => {
    const parts = line.split(/[,;\t]/).map((p) => p.trim()).filter(Boolean);
    let i = -1;
    for (let k = parts.length - 1; k >= 0; k--) {
      if (looksLikePhone(parts[k])) { i = k; break; }
    }
    let raw = line;
    let name = '';
    if (i >= 0) {
      raw = parts[i];
      name = parts.filter((_, k) => k !== i).join(' ');
    } else {
      const m = line.match(/^(.*?[^\d\s+().-])\s*(\+?\d[\d\s().-]{5,})$/);
      if (m) [, name, raw] = m;
    }
    name = name.trim().slice(0, 120);
    return { raw, name, fields: { name, firstName: firstName(name), phone: raw } };
  });
}

/** People matching the audience, before phone checks. */
async function audienceRows(ctx, a) {
  if (a.source === 'leads') {
    if (!can(ctx, 'leads.view')) throw ApiError.forbidden('You cannot see leads');
    const f = { tenantId: ctx.tenantId, ...scopeFilter(ctx, ['assigneeId', 'ownerId']) };
    if (a.stages?.length) f.stage = { $in: a.stages };
    if (a.priorities?.length) f.priority = { $in: a.priorities };
    if (a.sources?.length) f.source = { $in: a.sources };
    if (a.assigneeId) f.assigneeId = assertId(a.assigneeId);
    const rows = await Lead.find(f).sort({ createdAt: -1 }).limit(MAX_RECIPIENTS + 1).select('firstName lastName company phone whatsapp location interest stage source');
    return rows.map((l) => {
      const name = [l.firstName, l.lastName].filter(Boolean).join(' ');
      return { raw: l.whatsapp || l.phone, name, leadId: l._id, fields: { name, firstName: l.firstName, company: l.company, location: l.location, interest: l.interest, stage: l.stage, source: l.source, phone: l.phone } };
    });
  }
  if (a.source === 'customers') {
    if (!can(ctx, 'customers.view')) throw ApiError.forbidden('You cannot see customers');
    const f = { tenantId: ctx.tenantId };
    if (a.tag) f.tags = a.tag;
    if (a.city?.trim()) {
      const rx = new RegExp(escapeRegex(a.city.trim()), 'i');
      f.$or = [{ city: rx }, { address: rx }]; // "Area / city": the city field or an area in the address
    }
    const rows = await Customer.find(f).sort({ createdAt: -1 }).limit(MAX_RECIPIENTS + 1).select('name company phone whatsapp city');
    return rows.map((c) => ({ raw: c.whatsapp || c.phone, name: c.name, customerId: c._id, fields: { name: c.name, firstName: firstName(c.name), company: c.company, city: c.city, phone: c.phone } }));
  }
  if (a.source === 'campaign') {
    if (!a.campaignId) throw ApiError.badRequest('Choose the earlier campaign');
    const prev = await WaCampaign.findOne({ tenantId: ctx.tenantId, _id: assertId(a.campaignId) });
    if (!prev) throw ApiError.badRequest('Earlier campaign not found');
    const f = { tenantId: ctx.tenantId, campaignId: prev._id };
    if (a.who === 'no_reply') Object.assign(f, { status: 'sent', repliedAt: null });
    else if (a.who === 'read_no_reply') Object.assign(f, { msgStatus: 'read', repliedAt: null });
    else if (a.who === 'failed') f.status = 'failed';
    const rows = await WaRecipient.find(f).limit(MAX_RECIPIENTS + 1);
    return rows.map((r) => ({ raw: `+${r.phone}`, name: r.name, leadId: r.leadId, customerId: r.customerId, fields: { name: r.name, firstName: firstName(r.name), phone: r.phone } }));
  }
  if (a.source === 'csv') {
    if (!a.csvFileId) throw ApiError.badRequest('Upload a CSV file with a phone column');
    return csvRows(ctx, a.csvFileId);
  }
  if (a.source === 'paste') {
    const rows = parsePasted(a.pasted);
    if (a.csvFileId) rows.push(...(await csvRows(ctx, a.csvFileId)));
    return rows;
  }
  throw ApiError.badRequest('Choose who should get the campaign');
}

function resolveVars(mapping, fields) {
  const vars = [];
  for (const [i, m] of mapping.entries()) {
    let v = m.kind === 'text' ? m.text : fields?.[m.field];
    v = String(v ?? '').trim() || String(m.fallback ?? '').trim();
    if (!v) return { missing: i + 1 };
    vars.push(v.slice(0, 1000));
  }
  return { vars };
}

/**
 * Normalise, de-duplicate and check every person; resolve the template blanks for each. Free text
 * (kind 'text') only goes to people whose 24-hour chat window with the number is open; the others
 * are skipped and counted. `complete: false` (live preview) allows a message that is not chosen yet.
 */
async function build(ctx, input, { complete = true } = {}) {
  const settings = await loadSettings(ctx);
  const numbers = await visibleNumbers(ctx);
  const number = numbers.find((n) => String(n._id) === String(input.numberId));
  if (!number) throw ApiError.notFound('WhatsApp number not found');
  const kind = input.kind === 'text' ? 'text' : 'template';
  const text = String(input.text || '').trim();
  let tpl = null;
  if (kind === 'template' && (input.templateId || complete)) {
    tpl = input.templateId ? await WaTemplate.findOne({ tenantId: ctx.tenantId, _id: assertId(input.templateId), wabaId: number.wabaId || '__none__', status: 'APPROVED' }) : null;
    if (!tpl) throw ApiError.badRequest('Choose an approved template of this number’s WhatsApp account');
    if (tpl.header?.format && !['TEXT', 'IMAGE'].includes(tpl.header.format)) throw ApiError.badRequest('Templates with a video, document or location header cannot be sent from the CRM yet');
  }
  if (kind === 'text' && complete && !text) throw ApiError.badRequest('Write the message');
  const mapping = input.mapping || [];
  const blanks = tpl ? tpl.headerParamCount + tpl.paramCount : 0;
  const mapped = Boolean(tpl) && mapping.length === blanks;
  if (tpl && complete && !mapped) throw ApiError.badRequest(`Say how to fill each of the ${blanks} blank(s)`);

  const audience = input.audience || {};
  const rows = await audienceRows(ctx, audience);
  if (rows.length > MAX_RECIPIENTS) throw ApiError.badRequest(`A campaign can reach at most ${MAX_RECIPIENTS} people. Narrow the filters.`);
  const seen = new Set();
  const out = [];
  const stats = { total: rows.length, duplicates: 0, invalid: 0, optedOut: 0, missing: 0, windowClosed: 0, count: 0 };
  const phones = [...new Set(rows.map((r) => normalizePhone(r.raw, settings.defaultCountryCode)).filter(Boolean))];
  const opted = new Set((await WaOptOut.find({ tenantId: ctx.tenantId, phone: { $in: phones } }).select('phone')).map((o) => o.phone));
  let leadPhones = null;
  if (complete && audience.source !== 'leads') {
    const ls = await Lead.find({ tenantId: ctx.tenantId, $or: [{ phone: { $nin: [null, ''] } }, { whatsapp: { $nin: [null, ''] } }] }).select('phone whatsapp').limit(100000);
    leadPhones = new Set(ls.flatMap((l) => [normalizePhone(l.phone, settings.defaultCountryCode), normalizePhone(l.whatsapp, settings.defaultCountryCode)]).filter(Boolean));
  }
  let open = null;
  if (kind === 'text') {
    const ts = await WaThread.find({ tenantId: ctx.tenantId, numberId: number._id, phone: { $in: phones }, lastInboundAt: { $gt: new Date(Date.now() - WINDOW_MS) } }).select('phone');
    open = new Set(ts.map((t) => t.phone));
  }
  for (const r of rows) {
    const phone = normalizePhone(r.raw, settings.defaultCountryCode);
    if (!phone) { stats.invalid++; continue; }
    if (seen.has(phone)) { stats.duplicates++; continue; }
    seen.add(phone);
    const base = { phone, name: r.name || undefined, leadId: r.leadId, customerId: r.customerId, wasLead: audience.source === 'leads' || Boolean(r.leadId) || Boolean(leadPhones?.has(phone)) };
    if (opted.has(phone)) { stats.optedOut++; out.push({ ...base, status: 'skipped', error: 'Opted out (replied STOP)' }); continue; }
    if (kind === 'text') {
      if (!open.has(phone)) { stats.windowClosed++; out.push({ ...base, status: 'skipped', error: 'No open 24-hour chat, so free text cannot be sent' }); continue; }
      out.push({ ...base, vars: [], status: 'queued' });
      stats.count++;
      continue;
    }
    if (mapped) {
      const { vars, missing } = resolveVars(mapping, r.fields);
      if (missing) { stats.missing++; out.push({ ...base, status: 'skipped', error: `No value for blank {{${missing}}}` }); continue; }
      out.push({ ...base, vars, status: 'queued' });
    } else out.push({ ...base, vars: [], status: 'queued' });
    stats.count++;
  }
  return { number, tpl, kind, text, mapped, recipients: out, stats };
}

const render = (tpl, vars) => renderTemplate(tpl, vars.slice(tpl.headerParamCount), vars.slice(0, tpl.headerParamCount));

/**
 * Live audience summary and the first messages exactly as they will be sent. Works without a
 * connection and before a template is chosen (then only the audience is counted).
 */
export async function preview(ctx, input) {
  const { tpl, kind, text, mapped, recipients, stats } = await build(ctx, input, { complete: false });
  const queued = recipients.filter((r) => r.status === 'queued');
  const usage = await monthlyUsage(ctx);
  return {
    ...stats,
    names: queued.slice(0, 6).map((r) => r.name || `+${r.phone}`),
    more: Math.max(0, queued.length - 6),
    sample: queued.slice(0, 5).map((r) => ({
      phone: r.phone, name: r.name, vars: r.vars,
      text: kind === 'text' ? (text ? withName(text, r.name) : null) : mapped ? render(tpl, r.vars) : null,
    })),
    skipped: recipients.filter((r) => r.status === 'skipped').slice(0, 5).map((r) => ({ phone: r.phone, name: r.name, reason: r.error })),
    fields: FIELDS[input.audience?.source] || [],
    limits: { bulk: usage.bulk, template: usage.template, resetsOn: usage.resetsOn },
  };
}

// ---------- Automations (Birthday Automation) ----------
/** An approved template the CRM can fill by itself from a person's fields: no header blanks or photo. */
export const fillable = (tpl) => Boolean(tpl) && tpl.status === 'APPROVED' && !tpl.headerParamCount && (!tpl.header?.format || tpl.header.format === 'TEXT');
/** The same, with at most two body blanks (Birthday Automation fills a name and the company). */
export const automatable = (tpl) => fillable(tpl) && tpl.paramCount <= 2;

/** Numbers and the approved templates an automation may use (Birthday Automation → Settings; Customer CRM with anyBlanks). */
export async function automationOptions(ctx, { anyBlanks = false } = {}) {
  const [cfg, numbers] = await Promise.all([loadConfig(ctx), WaNumber.find({ tenantId: ctx.tenantId }).sort({ label: 1 })]);
  const accounts = [...new Set(numbers.map((n) => n.wabaId).filter(Boolean))];
  const templates = accounts.length ? await WaTemplate.find({ tenantId: ctx.tenantId, wabaId: { $in: accounts }, status: 'APPROVED' }).sort({ name: 1 }) : [];
  return {
    connected: cfg.ready,
    numbers: numbers.map((n) => ({ id: String(n._id), label: n.label, display: n.displayNumber || null, wabaId: n.wabaId || '', sample: Boolean(n.sample), sendable: Boolean(n.enabled && !n.sample && n.phoneNumberId) })),
    templates: templates.filter(anyBlanks ? fillable : automatable).map((t) => ({ id: String(t._id), name: t.name, language: t.language, wabaId: t.wabaId, category: t.category, body: t.body, paramCount: t.paramCount })),
  };
}

/**
 * One template message the CRM sends by itself, through the same path as every other send: a
 * real, switched-on number, an approved template, the do-not-message list and the monthly
 * template limit, then Meta's answer. Blanks are filled in order from `values`. anyBlanks allows any
 * number of body blanks (Customer CRM). Never throws: returns { status: 'sent' | 'failed', error?,
 * ref? (the chat), messageId? (its WaMessage, for the delivery reports), body? }.
 */
export async function sendAutomatedTemplate(ctx, { numberId, templateId, phone, name, values = [], anyBlanks = false }) {
  try {
    const settings = await loadSettings(ctx);
    const number = numberId ? await WaNumber.findOne({ tenantId: ctx.tenantId, _id: assertId(numberId) }) : null;
    assertSendable(number);
    const cfg = await requireReady(ctx);
    const tpl = templateId ? await WaTemplate.findOne({ tenantId: ctx.tenantId, _id: assertId(templateId), wabaId: number.wabaId || '__none__', status: 'APPROVED' }) : null;
    if (!(anyBlanks ? fillable : automatable)(tpl)) throw ApiError.badRequest(anyBlanks ? 'The chosen WhatsApp template is not approved for this number (or has a header the CRM cannot fill). Pick another in the Customer CRM template.' : 'The chosen WhatsApp template is not approved for this number (or has blanks the CRM cannot fill). Pick another in Birthday Automation → Settings.');
    const params = values.slice(0, tpl.paramCount);
    checkTemplateParams(tpl, params, []);
    const e164 = normalizePhone(phone, settings.defaultCountryCode);
    if (!e164) throw ApiError.badRequest(`${phone} is not a valid mobile number`);
    if (await WaOptOut.exists({ tenantId: ctx.tenantId, phone: e164 })) throw ApiError.conflict('This number is on the do-not-message list (they replied STOP)');
    await assertTemplateAllowance(ctx, 1);
    const { thread } = await findOrCreateThread(ctx, number, e164, { name });
    const m = new WaMessage({
      tenantId: ctx.tenantId, threadId: thread._id, numberId: number._id, direction: 'out', status: 'sending', sentBy: ctx.userId || undefined, sentByName: ctx.userName, auto: true,
      type: 'template', body: render(tpl, params), template: { name: tpl.name, language: tpl.language, category: tpl.category, params },
    });
    await dispatch(ctx, { cfg, number, thread, message: m, payload: templatePayload(tpl, params, []) });
    changed(ctx);
    if (m.status === 'failed') return { status: 'failed', error: `WhatsApp did not accept it: ${m.error.message}`, ref: String(thread._id), messageId: String(m._id), body: m.body };
    return { status: 'sent', ref: String(thread._id), messageId: String(m._id), body: m.body };
  } catch (e) {
    return { status: 'failed', error: String(e?.message || 'Sending failed').slice(0, 500) };
  }
}

/** Send the message once to one number (a real send through the provider): a template, or free text inside the 24-hour window. */
export async function testSend(ctx, { numberId, templateId, text, phone, params = [], headerFileId }) {
  let photo = null;
  const settings = await loadSettings(ctx);
  const number = (await visibleNumbers(ctx)).find((n) => String(n._id) === String(numberId));
  assertSendable(number);
  const cfg = await requireReady(ctx);
  let tpl = null;
  if (templateId) {
    tpl = await WaTemplate.findOne({ tenantId: ctx.tenantId, _id: assertId(templateId), wabaId: number.wabaId || '__none__', status: 'APPROVED' });
    const hp = tpl?.headerParamCount || 0;
    checkTemplateParams(tpl, params.slice(hp), params.slice(0, hp));
    if (tpl.header?.format === 'IMAGE') photo = await templatePhoto(ctx, tpl, headerFileId);
  } else if (!String(text || '').trim()) throw ApiError.badRequest('Write the message');
  const e164 = normalizePhone(phone, settings.defaultCountryCode);
  if (!e164) throw ApiError.badRequest('Enter a valid mobile number');
  const { thread } = await findOrCreateThread(ctx, number, e164, {});
  const base = { tenantId: ctx.tenantId, threadId: thread._id, numberId: number._id, direction: 'out', status: 'sending', sentBy: ctx.userId, sentByName: `${ctx.userName} (test)` };
  let m;
  let payload;
  let upload;
  if (tpl) {
    await assertTemplateAllowance(ctx, 1);
    const hp = tpl.headerParamCount;
    m = new WaMessage({ ...base, type: 'template', body: render(tpl, params), template: { name: tpl.name, language: tpl.language, category: tpl.category, params }, ...(photo ? { fileId: photo._id } : {}) });
    payload = templatePayload(tpl, params.slice(hp), params.slice(0, hp));
    if (photo) {
      const { file, buffer } = await readFileBuffer(ctx, photo._id);
      upload = { buffer, mime: file.mime, name: file.name, build: (id) => templatePayload(tpl, params.slice(hp), params.slice(0, hp), id) };
    }
  } else {
    if (!windowOpen(thread)) {
      throw new ApiError(409, 'TEMPLATE_REQUIRED', 'Free text only reaches a number that wrote to this WhatsApp number in the last 24 hours. Send any message from your phone to the business number first, then try again.');
    }
    const body = withName(String(text).trim(), thread.name);
    m = new WaMessage({ ...base, type: 'text', body });
    payload = { type: 'text', text: { body, preview_url: /https?:\/\//.test(body) } };
  }
  await dispatch(ctx, { cfg, number, thread, message: m, payload, upload });
  changed(ctx);
  if (m.status === 'failed') throw new ApiError(502, 'PROVIDER_REJECTED', `WhatsApp did not accept the test message: ${m.error.message}`);
  return { status: m.status, waMessageId: m.waMessageId, threadId: String(thread._id) };
}

/** What is kept of the audience on the campaign (pasted text lives on in the recipients). */
function storedAudience(a = {}) {
  const { pasted, ...rest } = a;
  return { ...rest, ...(a.source === 'paste' ? { pastedLines: String(pasted || '').split(/\r?\n/).filter((l) => l.trim()).length } : {}) };
}

const istTime = (d) => new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });

/**
 * Create a campaign and queue it, now or at a scheduled time. Needs a connected, real number, an
 * approved template (or free text) and enough of this month's bulk/template allowance.
 */
export async function create(ctx, input) {
  const { number, tpl, kind, text, recipients, stats } = await build(ctx, input);
  assertSendable(number);
  await requireReady(ctx);
  const photo = tpl?.header?.format === 'IMAGE' ? await templatePhoto(ctx, tpl, input.headerFileId) : null;
  if (!stats.count) {
    throw ApiError.badRequest(kind === 'text'
      ? 'Nobody in this audience has an open 24-hour chat with this number, so free text cannot be sent. Use an approved template instead.'
      : 'Nobody in this audience can get the message');
  }
  const later = input.when === 'later';
  const at = later ? new Date(input.scheduledAt) : null;
  if (later && (!at || Number.isNaN(at.getTime()) || at.getTime() < Date.now() + 60_000)) throw ApiError.badRequest('Pick a time at least one minute from now');
  if (later && at.getTime() > Date.now() + MAX_SCHEDULE_MS) throw ApiError.badRequest('A campaign can be scheduled up to 90 days ahead');
  await assertBulkAllowance(ctx, stats.count, kind);
  const today = new Date().toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' });
  const c = await WaCampaign.create({
    tenantId: ctx.tenantId, name: input.name || `${tpl ? tpl.name : 'Message'} · ${today}`,
    numberId: number._id, kind,
    ...(kind === 'text'
      ? { text }
      : {
        templateId: tpl._id,
        template: { name: tpl.name, language: tpl.language, category: tpl.category, body: tpl.body, header: tpl.header?.text, footer: tpl.footer, paramCount: tpl.paramCount, headerParamCount: tpl.headerParamCount },
        mapping: input.mapping,
        ...(photo ? { headerFileId: photo._id } : {}),
      }),
    audience: storedAudience(input.audience), ratePerMinute: input.ratePerMinute || 20, total: recipients.length,
    status: later ? 'scheduled' : 'sending', scheduledAt: at || undefined, startedAt: later ? undefined : new Date(),
    createdBy: ctx.userId, createdByName: ctx.userName,
  });
  await WaRecipient.insertMany(recipients.map((r) => ({ ...r, tenantId: ctx.tenantId, campaignId: c._id, numberId: number._id })));
  // A picture picked for this campaign goes with it; the one already stored on the template stays the template's.
  if (photo && !photo.ref?.id) await linkFiles(ctx, [photo._id], { kind: 'WaCampaign', id: c._id });
  // The list of people it was built from goes with it too (only its uploader may open it: services/file-guards.js); a file that
  // is on no record counts against what a person may upload without using it (services/files.service.js).
  const list = ['csv', 'paste'].includes(input.audience?.source) ? input.audience.csvFileId : null;
  if (list) await linkFiles(ctx, [list], { kind: 'WaCampaign', id: c._id });
  await audit(ctx, later ? 'whatsapp.campaign_schedule' : 'whatsapp.campaign_create', {
    entity: 'WaCampaign', entityId: c._id,
    summary: later ? `Scheduled bulk WhatsApp "${c.name}" to ${stats.count} people for ${istTime(at)}` : `Started bulk WhatsApp "${c.name}" to ${stats.count} people`,
  });
  changed(ctx);
  if (!later) kick(ctx);
  return c;
}

async function setStatus(ctx, id, to) {
  const c = await findScoped(WaCampaign, ctx, id);
  if (to === 'stopped') {
    if (c.status !== 'sending') throw ApiError.badRequest(c.status === 'scheduled' ? 'This campaign has not started yet. Cancel it instead.' : 'Only a sending campaign can be stopped');
    Object.assign(c, { status: 'stopped', stoppedAt: new Date() });
  } else {
    if (c.status !== 'stopped') throw ApiError.badRequest('Only a stopped campaign can be resumed');
    const number = await WaNumber.findOne({ tenantId: ctx.tenantId, _id: c.numberId });
    assertSendable(number);
    await requireReady(ctx);
    const left = await WaRecipient.countDocuments({ tenantId: ctx.tenantId, campaignId: c._id, status: { $in: ['queued', 'sending'] } });
    if (left) await assertBulkAllowance(ctx, left, c.kind);
    Object.assign(c, left ? { status: 'sending', stoppedAt: null, lastError: null } : { status: 'sent', finishedAt: new Date() });
  }
  await c.save();
  await audit(ctx, `whatsapp.campaign_${to === 'stopped' ? 'stop' : 'resume'}`, { entity: 'WaCampaign', entityId: c._id, summary: `${to === 'stopped' ? 'Stopped' : 'Resumed'} bulk WhatsApp "${c.name}"` });
  changed(ctx);
  if (c.status === 'sending') kick(ctx);
  return c;
}
export const stop = (ctx, id) => setStatus(ctx, id, 'stopped');
export const resume = (ctx, id) => setStatus(ctx, id, 'sending');

/** Cancel a scheduled campaign before it starts; its people are marked skipped. */
export async function cancel(ctx, id) {
  const c = await findScoped(WaCampaign, ctx, id);
  if (c.status !== 'scheduled') throw ApiError.badRequest('Only a scheduled campaign that has not started yet can be cancelled');
  const done = await WaCampaign.findOneAndUpdate({ tenantId: ctx.tenantId, _id: c._id, status: 'scheduled' }, { $set: { status: 'cancelled', cancelledAt: new Date() } }, { returnDocument: 'after' });
  if (!done) throw ApiError.conflict('The campaign has just started. Stop it instead.');
  await WaRecipient.updateMany({ tenantId: ctx.tenantId, campaignId: c._id, status: 'queued' }, { $set: { status: 'skipped', error: 'Campaign cancelled before sending' } });
  await audit(ctx, 'whatsapp.campaign_cancel', { entity: 'WaCampaign', entityId: c._id, summary: `Cancelled the scheduled bulk WhatsApp "${c.name}"` });
  changed(ctx);
  return done;
}

/** Job: start scheduled campaigns whose time has come, then send their first batch. */
export async function startScheduled({ tenantId, now = new Date() }) {
  const due = await WaCampaign.find({ tenantId, status: 'scheduled', scheduledAt: { $lte: now } }).select('_id');
  const ctx = systemCtx(tenantId, 'Bulk WhatsApp');
  let started = 0;
  for (const d of due) {
    const c = await WaCampaign.findOneAndUpdate({ tenantId, _id: d._id, status: 'scheduled' }, { $set: { status: 'sending', startedAt: now } }, { returnDocument: 'after' });
    if (!c) continue; // cancelled meanwhile
    started++;
    await audit(ctx, 'whatsapp.campaign_start', { entity: 'WaCampaign', entityId: c._id, summary: `Scheduled bulk WhatsApp "${c.name}" started` });
    if (c.createdBy) await notify(tenantId, c.createdBy, { type: 'whatsapp.campaign', title: `Bulk WhatsApp "${c.name}" started`, body: 'Its scheduled time has come; messages are going out now.', link: '/whatsapp/bulk' });
  }
  if (!started) return { started, sent: 0 };
  emitToTenant(tenantId, 'changed', { entity: 'whatsapp' });
  const { sent } = await runBulk({ tenantId, now });
  return { started, sent };
}

const cond = (expr) => ({ $sum: { $cond: [expr, 1, 0] } });
/** Campaign results computed from recipient rows (statuses come from Meta's webhooks). */
async function results(ctx, ids) {
  const rows = await WaRecipient.aggregate([
    { $match: { tenantId: ctx.tenantId, campaignId: { $in: ids } } },
    {
      $group: {
        _id: '$campaignId',
        total: { $sum: 1 },
        queued: cond({ $in: ['$status', ['queued', 'sending']] }),
        sent: cond({ $eq: ['$status', 'sent'] }),
        delivered: cond({ $in: ['$msgStatus', ['delivered', 'read']] }),
        read: cond({ $eq: ['$msgStatus', 'read'] }),
        replied: cond({ $ne: [{ $ifNull: ['$repliedAt', null] }, null] }),
        noReply: cond({ $and: [{ $eq: ['$status', 'sent'] }, { $eq: [{ $ifNull: ['$repliedAt', null] }, null] }] }),
        readNoReply: cond({ $and: [{ $eq: ['$msgStatus', 'read'] }, { $eq: [{ $ifNull: ['$repliedAt', null] }, null] }] }),
        // With replied and readNoReply these split the sent messages without overlap (the results chart).
        deliveredNoRead: cond({ $and: [{ $eq: ['$status', 'sent'] }, { $eq: ['$msgStatus', 'delivered'] }, { $eq: [{ $ifNull: ['$repliedAt', null] }, null] }] }),
        sentNoReceipt: cond({ $and: [{ $eq: ['$status', 'sent'] }, { $not: [{ $in: ['$msgStatus', ['delivered', 'read']] }] }, { $eq: [{ $ifNull: ['$repliedAt', null] }, null] }] }),
        failed: cond({ $eq: ['$status', 'failed'] }),
        skipped: cond({ $eq: ['$status', 'skipped'] }),
        addedToLeads: cond({ $ne: [{ $ifNull: ['$addedLeadId', null] }, null] }),
        alreadyLeads: cond({ $eq: ['$wasLead', true] }),
      },
    },
  ]);
  return new Map(rows.map((r) => [String(r._id), r]));
}
const EMPTY = { total: 0, queued: 0, sent: 0, delivered: 0, read: 0, replied: 0, noReply: 0, readNoReply: 0, deliveredNoRead: 0, sentNoReceipt: 0, failed: 0, skipped: 0, addedToLeads: 0, alreadyLeads: 0 };

/** Campaign list. The "stopped" filter also shows cancelled campaigns. */
export async function list(ctx, { status } = {}) {
  const f = { tenantId: ctx.tenantId };
  if (status === 'stopped') f.status = { $in: ['stopped', 'cancelled'] };
  else if (['scheduled', 'sending', 'sent', 'cancelled'].includes(status)) f.status = status;
  const items = await WaCampaign.find(f).sort({ createdAt: -1 }).limit(200).populate({ path: 'numberId', select: 'label displayNumber' });
  const res = await results(ctx, items.map((c) => c._id));
  const all = await WaCampaign.find({ tenantId: ctx.tenantId }).select('_id status createdAt');
  const totalsMap = await results(ctx, all.map((c) => c._id));
  const totals = { ...EMPTY };
  for (const r of totalsMap.values()) for (const k of Object.keys(EMPTY)) totals[k] += r[k] || 0;
  const month = resolveRange({ range: 'month' });
  const n = (s) => all.filter((c) => s.includes(c.status)).length;
  return {
    items: items.map((c) => ({ ...c.toJSON(), number: c.numberId ? { id: String(c.numberId._id), label: c.numberId.label, displayNumber: c.numberId.displayNumber } : null, numberId: c.numberId ? String(c.numberId._id) : null, stats: { ...EMPTY, ...(res.get(String(c._id)) || {}), _id: undefined } })),
    counts: { all: all.length, scheduled: n(['scheduled']), sending: n(['sending']), sent: n(['sent']), stopped: n(['stopped', 'cancelled']), month: all.filter((c) => c.createdAt >= month.from).length },
    totals,
    optOuts: await WaOptOut.countDocuments({ tenantId: ctx.tenantId }),
  };
}

const RESULT_FILTER = {
  replied: { repliedAt: { $ne: null } },
  read: { msgStatus: 'read' },
  delivered: { msgStatus: { $in: ['delivered', 'read'] } },
  noreply: { status: 'sent', repliedAt: null },
  readnoreply: { msgStatus: 'read', repliedAt: null },
  failed: { status: 'failed' },
  skipped: { status: 'skipped' },
  failedskipped: { status: { $in: ['failed', 'skipped'] } },
  queued: { status: { $in: ['queued', 'sending'] } },
  added: { addedLeadId: { $ne: null } },
};

export async function get(ctx, id, q = {}) {
  const c = await findScoped(WaCampaign, ctx, id);
  await c.populate({ path: 'numberId', select: 'label displayNumber' });
  const stats = { ...EMPTY, ...((await results(ctx, [c._id])).get(String(c._id)) || {}) };
  delete stats._id;
  const f = { tenantId: ctx.tenantId, campaignId: c._id, ...(RESULT_FILTER[q.result] || {}) };
  if (q.q) {
    const rx = new RegExp(escapeRegex(q.q), 'i');
    f.$or = [{ name: rx }, { phone: rx }];
  }
  const paging = parsePaging(q, { defaultLimit: 50, maxLimit: 200 });
  const [rows, total] = await Promise.all([WaRecipient.find(f).sort({ _id: 1 }).skip(paging.skip).limit(paging.limit), WaRecipient.countDocuments(f)]);
  // Each person's chat on the campaign's number, when this user may open it (the "Chat" button).
  const settings = await loadSettings(ctx);
  const numbers = await visibleNumbers(ctx);
  const chats = c.numberId && rows.length
    ? await WaThread.find({ ...threadScope(ctx, numbers, settings.chatVisibility), numberId: c.numberId._id, phone: { $in: rows.map((r) => r.phone) } }).select('_id phone')
    : [];
  const chatOf = new Map(chats.map((t) => [t.phone, String(t._id)]));
  return {
    campaign: {
      ...c.toJSON(), number: c.numberId ? { id: String(c.numberId._id), label: c.numberId.label } : null, numberId: c.numberId ? String(c.numberId._id) : null,
      headerFile: c.headerFileId ? (await loadFiles(ctx, [c.headerFileId]))[0] || null : null,
    },
    stats,
    recipients: { data: rows.map((r) => ({ ...r.toJSON(), threadId: chatOf.get(r.phone) || null })), meta: pageMeta(total, paging) },
  };
}

export async function exportCsv(ctx, id) {
  const c = await findScoped(WaCampaign, ctx, id);
  const rows = await WaRecipient.find({ tenantId: ctx.tenantId, campaignId: c._id }).sort({ _id: 1 });
  const t = (d) => (d ? new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : '');
  await audit(ctx, 'whatsapp.campaign_export', { entity: 'WaCampaign', entityId: c._id, summary: `Exported results of "${c.name}"` });
  return toCsv(rows, [
    { label: 'Name', get: (r) => r.name }, { label: 'Phone', get: (r) => `+${r.phone}` },
    { label: 'Status', get: (r) => r.status }, { label: 'Delivery', get: (r) => r.msgStatus || '' },
    { label: 'Sent at', get: (r) => t(r.sentAt) }, { label: 'Delivered at', get: (r) => t(r.deliveredAt) }, { label: 'Read at', get: (r) => t(r.readAt) }, { label: 'Replied at', get: (r) => t(r.repliedAt) },
    { label: 'Already a lead', get: (r) => (r.wasLead ? 'Yes' : 'No') }, { label: 'Added to leads', get: (r) => (r.addedLeadId ? 'Yes' : 'No') },
    { label: 'Error', get: (r) => r.error },
  ]);
}

/**
 * Bulk job (also kicked right after create/resume): for each sending campaign, claims and sends up
 * to ratePerMinute × interval queued recipients. Claims are atomic, so overlapping runs never send
 * the same recipient twice. A campaign that reaches this month's bulk or template limit stops with
 * the reason; it can be resumed when the limit allows.
 */
export async function runBulk({ tenantId, now = new Date(), everyMs = JOB_EVERY_MS }) {
  const ctx = systemCtx(tenantId, 'Bulk WhatsApp');
  // Recipients claimed more than 10 minutes ago by a run that died: the outcome is unknown.
  await WaRecipient.updateMany({ tenantId, status: 'sending', claimedAt: { $lt: new Date(now.getTime() - 10 * 60_000) } }, { $set: { status: 'failed', error: 'Sending was interrupted; the result is unknown' } });
  const camps = await WaCampaign.find({ tenantId, status: 'sending' });
  if (!camps.length) return { sent: 0 };
  const cfg = await loadConfig(ctx);
  const usage = await monthlyUsage(ctx, cfg.settings);
  let bulkUsed = usage.bulk.sent;
  let tplUsed = usage.template.sent;
  let sent = 0;
  for (const c of camps) {
    const text = c.kind === 'text';
    const number = await WaNumber.findOne({ tenantId, _id: c.numberId });
    const tpl = text ? null : await WaTemplate.findOne({ tenantId, _id: c.templateId, status: 'APPROVED' });
    let stopReason = null;
    if (!cfg.ready) stopReason = 'WhatsApp is not connected any more';
    else if (!number || number.sample || !number.enabled || !number.phoneNumberId) stopReason = 'The WhatsApp number is switched off or removed';
    else if (!text && !tpl) stopReason = `The template ${c.template?.name} is no longer approved`;
    else if (text && !c.text) stopReason = 'The campaign has no message text';
    let photoId = null;
    if (!stopReason && tpl?.header?.format === 'IMAGE') {
      try {
        photoId = await campaignPhoto(ctx, cfg, c, number);
      } catch (e) {
        stopReason = `The template photo could not be uploaded to WhatsApp: ${e.message}`;
      }
    }
    if (!stopReason) {
      const batch = Math.max(1, Math.ceil((c.ratePerMinute * everyMs) / 60_000));
      for (let i = 0; i < batch; i++) {
        if (i && i % 5 === 0 && (await WaCampaign.findOne({ tenantId, _id: c._id }).select('status'))?.status !== 'sending') break;
        const rec = await WaRecipient.findOneAndUpdate({ tenantId, campaignId: c._id, status: 'queued' }, { $set: { status: 'sending', claimedAt: new Date() } }, { sort: { _id: 1 }, returnDocument: 'after' });
        if (!rec) break;
        if (bulkUsed >= usage.bulk.limit) stopReason = `This month’s limit of ${usage.bulk.limit} bulk messages is reached`;
        else if (!text && tplUsed >= usage.template.limit) stopReason = `This month’s limit of ${usage.template.limit} template messages is reached`;
        if (stopReason) {
          await WaRecipient.updateOne({ tenantId, _id: rec._id }, { $set: { status: 'queued', claimedAt: null } }); // stays waiting
          break;
        }
        const accepted = await sendRecipient(ctx, cfg, c, number, tpl, rec, photoId);
        sent++;
        if (accepted) {
          bulkUsed++;
          if (!text) tplUsed++;
        }
      }
    }
    if (stopReason) {
      const r = await WaCampaign.findOneAndUpdate({ tenantId, _id: c._id, status: 'sending' }, { $set: { status: 'stopped', stoppedAt: now, lastError: stopReason } });
      if (r?.createdBy) await notify(tenantId, c.createdBy, { type: 'whatsapp.campaign', title: `Bulk WhatsApp "${c.name}" stopped`, body: stopReason, link: '/whatsapp/bulk' });
      continue;
    }
    const left = await WaRecipient.countDocuments({ tenantId, campaignId: c._id, status: { $in: ['queued', 'sending'] } });
    if (!left) {
      const done = await WaCampaign.findOneAndUpdate({ tenantId, _id: c._id, status: 'sending' }, { $set: { status: 'sent', finishedAt: new Date() } });
      if (done?.createdBy) await notify(tenantId, done.createdBy, { type: 'whatsapp.campaign', title: `Bulk WhatsApp "${c.name}" finished`, link: '/whatsapp/bulk' });
    }
  }
  if (sent) emitToTenant(tenantId, 'changed', { entity: 'whatsapp' });
  return { sent };
}

const MEDIA_REUSE_MS = 20 * 24 * 60 * 60 * 1000; // Meta keeps uploaded media for 30 days

/** The header photo's media id on the campaign's number: uploaded once and reused while it is fresh. */
async function campaignPhoto(ctx, cfg, c, number) {
  if (!c.headerFileId) throw new Error('the campaign has no photo');
  const m = c.headerMedia;
  if (m?.id && m.phoneNumberId === number.phoneNumberId && Date.now() - new Date(m.at).getTime() < MEDIA_REUSE_MS) return m.id;
  const { file, buffer } = await readFileBuffer(ctx, c.headerFileId);
  const { id } = await graph.uploadMedia(cfg, number.phoneNumberId, { buffer, mime: file.mime, name: file.name });
  await WaCampaign.updateOne({ tenantId: ctx.tenantId, _id: c._id }, { $set: { headerMedia: { id, phoneNumberId: number.phoneNumberId, at: new Date() } } });
  return id;
}

/** Send one recipient; returns true when Meta accepted the message. */
async function sendRecipient(ctx, cfg, c, number, tpl, rec, photoId = null) {
  const set = {};
  let accepted = false;
  if (await WaOptOut.exists({ tenantId: ctx.tenantId, phone: rec.phone })) {
    Object.assign(set, { status: 'skipped', error: 'Opted out (replied STOP)' });
  } else {
    try {
      const { thread } = await findOrCreateThread(ctx, number, rec.phone, { name: rec.name });
      const base = { tenantId: ctx.tenantId, threadId: thread._id, numberId: number._id, direction: 'out', status: 'sending', campaignId: c._id, sentBy: c.createdBy, sentByName: `Bulk: ${c.name}` };
      let m = null;
      let payload;
      if (c.kind === 'text') {
        // Free text is allowed only inside the customer's 24-hour window, checked again at send time.
        if (!windowOpen(thread)) Object.assign(set, { status: 'skipped', error: 'The 24-hour chat window closed before sending' });
        else {
          const body = withName(c.text, rec.name || thread.name);
          m = new WaMessage({ ...base, type: 'text', body });
          payload = { type: 'text', text: { body, preview_url: /https?:\/\//.test(body) } };
        }
      } else {
        const hp = tpl.headerParamCount;
        m = new WaMessage({ ...base, type: 'template', body: render(tpl, rec.vars), template: { name: tpl.name, language: tpl.language, category: tpl.category, params: rec.vars }, ...(photoId ? { fileId: c.headerFileId } : {}) });
        payload = templatePayload(tpl, rec.vars.slice(hp), rec.vars.slice(0, hp), photoId);
      }
      if (m) {
        await dispatch(ctx, { cfg, number, thread, message: m, payload });
        accepted = m.status === 'sent';
        Object.assign(set, accepted
          ? { status: 'sent', msgStatus: 'sent', sentAt: m.sentAt, messageId: m._id, waMessageId: m.waMessageId }
          : { status: 'failed', msgStatus: 'failed', error: m.error?.message, messageId: m._id });
      }
    } catch (e) {
      Object.assign(set, { status: 'failed', error: String(e.message || 'Failed').slice(0, 300) });
    }
  }
  await WaRecipient.updateOne({ tenantId: ctx.tenantId, _id: rec._id }, { $set: set });
  return accepted;
}

/** A lead created anywhere whose phone was in a campaign → counts as "added to leads"; also links open chats. */
export async function onLeadCreated(evt) {
  const tenantId = evt.tenantId;
  await runWithTenant(tenantId, async () => {
    const lead = await Lead.findOne({ tenantId, _id: evt.leadId }).select('phone whatsapp createdAt');
    if (!lead) return;
    const settings = await loadSettings(systemCtx(tenantId));
    const phones = [...new Set([normalizePhone(lead.phone, settings.defaultCountryCode), normalizePhone(lead.whatsapp, settings.defaultCountryCode)].filter(Boolean))];
    if (!phones.length) return;
    await WaRecipient.updateMany({ tenantId, phone: { $in: phones }, wasLead: false, addedLeadId: null, status: 'sent', sentAt: { $lte: lead.createdAt } }, { $set: { addedLeadId: lead._id } });
    await WaThread.updateMany({ tenantId, phone: { $in: phones }, leadId: null }, { $set: { leadId: lead._id } });
  });
}

// ---------- Opt-outs ----------
export async function listOptOuts(ctx, q = {}) {
  const f = { tenantId: ctx.tenantId };
  if (q.q) f.phone = new RegExp(escapeRegex(String(q.q).replace(/\D/g, '')));
  const paging = parsePaging(q, { defaultLimit: 50 });
  const [data, total] = await Promise.all([WaOptOut.find(f).sort({ createdAt: -1 }).skip(paging.skip).limit(paging.limit), WaOptOut.countDocuments(f)]);
  return { data, meta: pageMeta(total, paging) };
}

export async function addOptOut(ctx, { phone, note }) {
  const settings = await loadSettings(ctx);
  const e164 = normalizePhone(phone, settings.defaultCountryCode);
  if (!e164) throw ApiError.badRequest('Enter a valid mobile number');
  if (await WaOptOut.exists({ tenantId: ctx.tenantId, phone: e164 })) throw ApiError.conflict('This number is already on the do-not-message list');
  const o = await WaOptOut.create({ tenantId: ctx.tenantId, phone: e164, source: 'manual', note, by: ctx.userId });
  await audit(ctx, 'whatsapp.optout_add', { entity: 'WaOptOut', entityId: o._id, summary: `Added +${e164} to the do-not-message list` });
  changed(ctx);
  return o;
}

export async function removeOptOut(ctx, id) {
  const o = await findScoped(WaOptOut, ctx, id);
  o.deletedAt = new Date();
  o.deletedBy = ctx.userId;
  await o.save();
  await audit(ctx, 'whatsapp.optout_remove', { entity: 'WaOptOut', entityId: o._id, summary: `Removed +${o.phone} from the do-not-message list` });
  changed(ctx);
}
