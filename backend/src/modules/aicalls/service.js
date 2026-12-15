import { User, Lead, Customer } from '../../models/index.js';
import { contextForUser, can, assertId } from '../../middleware/auth.js';
import { ApiError } from '../../utils/errors.js';
import { parseCsvRows, csvKey } from '../../services/helpers.js';
import { notify } from '../../services/notification.service.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { logger } from '../../utils/logger.js';
import { runWithTenant } from '../../utils/tenantContext.js';
import * as leadService from '../../services/lead.service.js';
import * as customerService from '../../services/customer.service.js';
import * as taskService from '../../services/task.service.js';
import { normalizePhone } from '../calls/phone.js';
import { AiCallCampaign, AiCallItem, AiCallOptOut } from './model.js';
import { loadConfig, inCallingHours, inOfficeHours, indiaClock, tenantForHook } from './config.js';
import { startCall, getExecution, FINAL, BolnaError } from './bolna.js';
import { matchPhones, detailsFor, detailsOf, callData, PURPOSE_LABEL } from './brief.js';
import { analyze } from './analyze.js';

/**
 * AI calls: a list of people (Excel or CSV) becomes a campaign; a background job phones them one at a
 * time with the company's Bolna voice agent, only inside calling hours, never anyone on the
 * do-not-call list; Bolna reports each call to a private link; the transcript is read by the server's
 * AI and the results go to the CRM (notes, follow-up dates, call-back to-dos, new leads) under the
 * permissions of the person who set up the campaign.
 */

export const MAX_ROWS = 1000;
const FIELDS = ['name', 'phone', 'company', 'email', 'language', 'note', 'amount'];
// Headings we recognise for each field (as csvKey writes them: lower case, letters and digits only).
const GUESS = {
  name: ['name', 'customername', 'fullname', 'contactname', 'contactperson', 'customer', 'leadname', 'clientname', 'person', 'firstname'],
  phone: ['phone', 'mobile', 'mobileno', 'mobilenumber', 'phoneno', 'phonenumber', 'contactno', 'contactnumber', 'number', 'cell', 'cellno', 'whatsapp', 'whatsappno', 'whatsappnumber', 'telephone'],
  company: ['company', 'companyname', 'business', 'businessname', 'firm', 'organisation', 'organization', 'shop'],
  email: ['email', 'emailid', 'emailaddress', 'mail', 'mailid'],
  language: ['language', 'lang', 'preferredlanguage', 'languagepreference'],
  note: ['note', 'notes', 'remarks', 'remark', 'comment', 'comments', 'details', 'requirement', 'enquiry'],
  amount: ['amount', 'due', 'dueamount', 'amountdue', 'balance', 'outstanding', 'pending', 'pendingamount', 'balanceamount'],
};
const LOOSE = { phone: ['phone', 'mobile', 'contactno'], name: ['name'], email: ['email'], amount: ['amount', 'due', 'outstanding'] };

/** Which heading holds each field, guessed from the headings. */
export function guessMapping(headings) {
  const keys = headings.map(csvKey);
  const used = new Set();
  const out = {};
  for (const f of FIELDS) {
    let i = keys.findIndex((k, j) => !used.has(j) && GUESS[f].includes(k));
    if (i < 0 && LOOSE[f]) i = keys.findIndex((k, j) => !used.has(j) && LOOSE[f].some((w) => k.includes(w)));
    out[f] = i >= 0 ? headings[i] : '';
    if (i >= 0) used.add(i);
  }
  return out;
}

/**
 * A number the calling service can dial: a 10-digit Indian number (with or without +91 or 0), or a
 * foreign number written with +. key = national digits (as the CRM compares phones), e164 = +…
 */
export function parsePhone(raw) {
  const first = String(raw ?? '').split(/[/,;]|\bor\b/i)[0].trim();
  if (!first || /\d\.?\d*e\+?\d+/i.test(first)) return null; // Excel turned it into 9.84E+09: digits lost
  const digits = first.replace(/\D/g, '');
  if (first.startsWith('+') && !digits.startsWith('91')) {
    return digits.length >= 8 && digits.length <= 15 ? { key: digits, e164: `+${digits}` } : null;
  }
  const n = normalizePhone(first);
  return n.length === 10 && /^[2-9]/.test(n) ? { key: n, e164: `+91${n}` } : null;
}

export function parseLanguage(v) {
  const s = String(v ?? '').trim().toLowerCase();
  if (!s) return null;
  if (/^(ta|tam|tamil)\b|தமிழ்/.test(s)) return 'ta';
  if (/^(hi|hin|hindi)\b|हिन्दी|हिंदी/.test(s)) return 'hi';
  if (/^(en|eng|english)\b/.test(s)) return 'en';
  return null;
}

/** Rupees from "₹ 12,500.00", "12500", "Rs.12500/-". */
export function parseAmount(v) {
  const s = String(v ?? '').replace(/,/g, '').match(/\d+(\.\d+)?/);
  if (!s) return null;
  const n = Math.round(Number(s[0]) * 100) / 100;
  return Number.isFinite(n) && n < 1e10 ? n : null;
}

/** The uploaded sheet (CSV text; the page turns .xlsx into CSV) → headings, the mapping used and rows. */
export function readSheet(csv, mapping = {}) {
  const rows = parseCsvRows(csv || '');
  if (!rows.length) throw ApiError.badRequest('The file is empty');
  const headings = rows[0].map((h) => String(h ?? '').trim());
  const keys = headings.map(csvKey);
  const map = { ...guessMapping(headings), ...mapping };
  const col = Object.fromEntries(FIELDS.map((f) => [f, map[f] ? keys.indexOf(csvKey(map[f])) : -1]));
  const body = rows.slice(1);
  if (!body.length) throw ApiError.badRequest('The file has headings but no rows');
  if (body.length > MAX_ROWS) throw ApiError.badRequest(`Up to ${MAX_ROWS} people per campaign; this file has ${body.length} rows. Split it into smaller files.`);
  const seen = new Set();
  const out = body.map((r, i) => {
    const cell = (f, n) => (col[f] >= 0 ? String(r[col[f]] ?? '').trim().slice(0, n) : '');
    const raw = cell('phone', 40);
    const p = parsePhone(raw);
    const email = cell('email', 160);
    const row = {
      line: i + 2,
      name: cell('name', 140),
      phone: p ? p.e164 : raw.slice(0, 20),
      company: cell('company', 140),
      email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '',
      language: parseLanguage(cell('language', 40)),
      note: cell('note', 500),
      amount: parseAmount(cell('amount', 40)),
      phoneKey: p?.key || null,
      problem: null,
    };
    if (col.phone < 0) row.problem = 'No phone column';
    else if (!raw) row.problem = 'No phone number';
    else if (!p) row.problem = /e\+?\d/i.test(raw) ? 'Excel shortened the number (format the column as text)' : 'Not a phone number';
    else if (seen.has(p.key)) row.problem = 'Same number as an earlier row';
    if (!row.problem) seen.add(p.key);
    return row;
  });
  return { headings, mapping: Object.fromEntries(FIELDS.map((f) => [f, col[f] >= 0 ? headings[col[f]] : ''])), rows: out };
}

/** Each row with the CRM record behind its number, what the CRM knows, and the do-not-call list. */
async function annotate(ctx, rows, purpose) {
  const keys = [...new Set(rows.filter((r) => r.phoneKey && !r.problem).map((r) => r.phoneKey))];
  const [matches, blocked] = await Promise.all([
    matchPhones(ctx, keys, purpose),
    keys.length ? AiCallOptOut.find({ tenantId: ctx.tenantId, phoneKey: { $in: keys } }).select('phoneKey').lean() : [],
  ]);
  const optedOut = new Set(blocked.map((o) => o.phoneKey));
  const details = await detailsFor(ctx, [...matches.values()]);
  return rows.map((r) => {
    const m = !r.problem && r.phoneKey ? matches.get(r.phoneKey) || null : null;
    return { ...r, match: m, details: m ? details.get(`${m.kind}:${m.id}`) || null : null, optedOut: !r.problem && optedOut.has(r.phoneKey) };
  });
}

function sheetCounts(rows) {
  const ok = rows.filter((r) => !r.problem);
  return {
    rows: rows.length,
    ready: ok.filter((r) => !r.optedOut).length,
    problems: rows.length - ok.length,
    optedOut: ok.filter((r) => r.optedOut).length,
    leads: ok.filter((r) => r.match?.kind === 'lead').length,
    customers: ok.filter((r) => r.match?.kind === 'customer').length,
    notInCrm: ok.filter((r) => !r.match).length,
  };
}

export async function preview(ctx, { csv, mapping, purpose }) {
  const sheet = readSheet(csv, mapping);
  const rows = await annotate(ctx, sheet.rows, purpose);
  return { headings: sheet.headings, mapping: sheet.mapping, counts: sheetCounts(rows), rows };
}

// ---------- Campaigns ----------

async function findCampaign(ctx, id) {
  const c = await AiCallCampaign.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!c) throw ApiError.notFound('Campaign not found');
  return c;
}

const changed = (tenantId) => emitToTenant(tenantId, 'changed', { entity: 'aicalls' });
/** Plain records as the rest of the API sends them: `id`, never `_id`. */
const withId = ({ _id, ...r }) => ({ id: String(_id), ...r });
const person = (u) => (u?._id ? { id: String(u._id), name: u.name } : u ? { id: String(u) } : null);

export async function createCampaign(ctx, input) {
  if (!input.consent) throw ApiError.badRequest('Confirm that the people in this list agreed to be called by your company');
  const sheet = readSheet(input.csv, input.mapping);
  const rows = await annotate(ctx, sheet.rows, input.purpose);
  const usable = rows.filter((r) => !r.problem);
  if (!usable.length) throw ApiError.badRequest('No row has a phone number that can be called');
  const c = await AiCallCampaign.create({
    tenantId: ctx.tenantId,
    name: input.name,
    purpose: input.purpose,
    language: input.language || 'auto',
    instructions: input.instructions || undefined,
    createLeads: input.purpose === 'qualify' && Boolean(input.createLeads),
    fileName: input.fileName || undefined,
    ignoredRows: rows.length - usable.length,
    consent: { by: ctx.userId, at: new Date() },
    createdBy: ctx.userId,
  });
  await AiCallItem.insertMany(usable.map((r) => ({
    tenantId: ctx.tenantId,
    campaignId: c._id,
    line: r.line,
    name: r.name || undefined,
    phone: r.phone,
    phoneKey: r.phoneKey,
    company: r.company || undefined,
    email: r.email || undefined,
    language: r.language || undefined,
    note: r.note || undefined,
    amount: r.amount ?? undefined,
    match: r.match || undefined,
    status: r.optedOut ? 'skipped' : 'pending',
    error: r.optedOut ? 'On the do-not-call list' : undefined,
  })));
  await audit(ctx, 'aicalls.create', { entity: 'AiCallCampaign', entityId: c._id, summary: `AI calls "${c.name}": ${usable.length} people (${PURPOSE_LABEL[c.purpose]})` });
  if (input.start) await start(ctx, c._id);
  changed(ctx.tenantId);
  return getCampaign(ctx, c._id);
}

const COUNTED = ['pending', 'calling', 'finishing', 'done', 'no_answer', 'busy', 'failed', 'skipped', 'cancelled'];

async function countsFor(ctx, ids) {
  const rows = ids.length ? await AiCallItem.aggregate([
    { $match: { tenantId: ctx.tenantId, campaignId: { $in: ids } } },
    { $group: { _id: { c: '$campaignId', s: '$status' }, n: { $sum: 1 } } },
  ]) : [];
  const out = new Map(ids.map((id) => [String(id), Object.fromEntries([['total', 0], ...COUNTED.map((s) => [s, 0])])]));
  for (const r of rows) {
    const o = out.get(String(r._id.c));
    if (!o) continue;
    o[r._id.s] = r.n;
    o.total += r.n;
  }
  return out;
}

const campaignOut = (c, counts) => {
  const { tenantId: _t, ...o } = c.toJSON();
  return { ...o, createdBy: person(c.createdBy), counts };
};

export async function listCampaigns(ctx, { status } = {}) {
  const camps = await AiCallCampaign.find({ tenantId: ctx.tenantId, ...(status ? { status } : {}) }).sort({ createdAt: -1 }).limit(200).populate({ path: 'createdBy', select: 'name' });
  const counts = await countsFor(ctx, camps.map((c) => c._id));
  return camps.map((c) => campaignOut(c, counts.get(String(c._id))));
}

export async function getCampaign(ctx, id) {
  const c = await AiCallCampaign.findOne({ tenantId: ctx.tenantId, _id: assertId(id) }).populate({ path: 'createdBy', select: 'name' });
  if (!c) throw ApiError.notFound('Campaign not found');
  const [counts, outcomes] = await Promise.all([
    countsFor(ctx, [c._id]),
    AiCallItem.aggregate([
      { $match: { tenantId: ctx.tenantId, campaignId: c._id, 'result.outcome': { $ne: null } } },
      { $group: { _id: '$result.outcome', n: { $sum: 1 } } },
    ]),
  ]);
  return { ...campaignOut(c, counts.get(String(c._id))), outcomes: Object.fromEntries(outcomes.map((o) => [o._id, o.n])) };
}

const ITEM_LIST_FIELDS = '-transcript -tenantId';

export async function listItems(ctx, id, { status, q, page = 1, limit = 50 } = {}) {
  const c = await findCampaign(ctx, id);
  const filter = { tenantId: ctx.tenantId, campaignId: c._id };
  if (status === 'open') filter.status = { $in: ['pending', 'calling', 'finishing'] };
  else if (status === 'unreached') filter.status = { $in: ['no_answer', 'busy', 'failed'] };
  else if (status) filter.status = status;
  if (q) {
    const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const digits = q.replace(/\D/g, '');
    filter.$or = [{ name: rx }, { company: rx }, ...(digits.length >= 3 ? [{ phoneKey: { $regex: digits } }] : [])];
  }
  const [items, total] = await Promise.all([
    AiCallItem.find(filter).select(ITEM_LIST_FIELDS).sort({ line: 1 }).skip((page - 1) * limit).limit(limit).lean(),
    AiCallItem.countDocuments(filter),
  ]);
  return { items: items.map(({ tenantId: _t, ...i }) => withId(i)), total, page, limit };
}

async function findItem(ctx, id) {
  const it = await AiCallItem.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!it) throw ApiError.notFound('Call not found');
  return it;
}

/** One call with its transcript, and what the CRM knows about the person now (as the viewer may see it). */
export async function getItem(ctx, id) {
  const it = await findItem(ctx, id);
  const c = await AiCallCampaign.findOne({ tenantId: ctx.tenantId, _id: it.campaignId }).select('name purpose status sample');
  const details = await detailsOf(ctx, it.match);
  const { tenantId: _t, ...item } = it.toJSON();
  return { ...item, campaign: c ? { id: String(c._id), name: c.name, purpose: c.purpose, status: c.status, sample: c.sample } : null, details };
}

async function moveCampaign(ctx, id, from, to, set = {}) {
  const c = await AiCallCampaign.findOneAndUpdate({ tenantId: ctx.tenantId, _id: assertId(id), status: { $in: from } }, { $set: { status: to, ...set } }, { returnDocument: 'after' });
  if (!c) {
    const cur = await findCampaign(ctx, id);
    throw ApiError.conflict(`This campaign is ${cur.status}`);
  }
  changed(ctx.tenantId);
  return c;
}

/** Start (or resume): the background job takes it from here, inside calling hours. */
export async function start(ctx, id) {
  const c = await findCampaign(ctx, id);
  if (c.sample) throw ApiError.badRequest('This is a demo campaign. Upload your own list to make real calls.');
  const cfg = await loadConfig(ctx);
  if (!cfg.configured) throw ApiError.badRequest(`Connect Bolna in AI call settings first (missing: ${cfg.missing.join(', ')})`, { missing: cfg.missing });
  await moveCampaign(ctx, id, ['draft', 'paused'], 'running', { startedAt: c.startedAt || new Date(), blockedReason: null });
  await audit(ctx, 'aicalls.start', { entity: 'AiCallCampaign', entityId: c._id, summary: `AI calls "${c.name}" ${c.status === 'paused' ? 'resumed' : 'started'}` });
  return getCampaign(ctx, id);
}

/** Pause: no new calls; a call already in progress finishes and its results are still saved. */
export async function pause(ctx, id) {
  const c = await moveCampaign(ctx, id, ['running'], 'paused', { blockedReason: null });
  await audit(ctx, 'aicalls.pause', { entity: 'AiCallCampaign', entityId: c._id, summary: `AI calls "${c.name}" paused` });
  return getCampaign(ctx, id);
}

export async function cancel(ctx, id) {
  const c = await moveCampaign(ctx, id, ['draft', 'running', 'paused'], 'cancelled', { finishedAt: new Date(), blockedReason: null });
  await AiCallItem.updateMany({ tenantId: ctx.tenantId, campaignId: c._id, status: 'pending' }, { $set: { status: 'cancelled' } });
  await audit(ctx, 'aicalls.cancel', { entity: 'AiCallCampaign', entityId: c._id, summary: `AI calls "${c.name}" cancelled` });
  return getCampaign(ctx, id);
}

/** Delete a campaign that is not calling (draft, finished or cancelled) with its calls. The do-not-call list stays. */
export async function remove(ctx, id) {
  const c = await findCampaign(ctx, id);
  if (!['draft', 'done', 'cancelled'].includes(c.status)) throw ApiError.conflict('Pause and cancel the campaign before deleting it');
  if (await AiCallItem.exists({ tenantId: ctx.tenantId, campaignId: c._id, status: { $in: ['calling', 'finishing'] } })) throw ApiError.conflict('A call of this campaign is still in progress');
  await AiCallItem.deleteMany({ tenantId: ctx.tenantId, campaignId: c._id });
  await AiCallCampaign.deleteOne({ tenantId: ctx.tenantId, _id: c._id });
  await audit(ctx, 'aicalls.delete', { entity: 'AiCallCampaign', entityId: c._id, summary: `AI calls "${c.name}" deleted` });
  changed(ctx.tenantId);
}

/** Call this person again (after no answer, busy, a failure, or a skip). */
export async function retryItem(ctx, id) {
  const it = await findItem(ctx, id);
  const c = await findCampaign(ctx, it.campaignId);
  if (c.sample) throw ApiError.badRequest('This is a demo campaign; it does not make calls');
  if (c.status === 'cancelled') throw ApiError.conflict('The campaign is cancelled');
  if (!['no_answer', 'busy', 'failed', 'skipped', 'cancelled'].includes(it.status)) throw ApiError.conflict('Only calls that did not reach the person can be tried again');
  if (await AiCallOptOut.exists({ tenantId: ctx.tenantId, phoneKey: it.phoneKey })) throw ApiError.conflict('This number is on the do-not-call list');
  await AiCallItem.updateOne({ tenantId: ctx.tenantId, _id: it._id }, { $set: { status: 'pending', attempts: 0, nextAttemptAt: null, error: null } });
  if (c.status === 'done') await AiCallCampaign.updateOne({ tenantId: ctx.tenantId, _id: c._id }, { $set: { status: 'running', finishedAt: null } });
  changed(ctx.tenantId);
  return getItem(ctx, id);
}

export async function skipItem(ctx, id) {
  const r = await AiCallItem.findOneAndUpdate({ tenantId: ctx.tenantId, _id: assertId(id), status: 'pending' }, { $set: { status: 'skipped', error: `Skipped by ${ctx.userName}` } }, { returnDocument: 'after' });
  if (!r) throw ApiError.conflict('Only calls still waiting can be skipped');
  changed(ctx.tenantId);
  return getItem(ctx, id);
}

// ---------- Do-not-call list ----------

export async function listOptOuts(ctx, { q } = {}) {
  const filter = { tenantId: ctx.tenantId };
  if (q) {
    const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const digits = q.replace(/\D/g, '');
    filter.$or = [{ name: rx }, ...(digits.length >= 3 ? [{ phoneKey: { $regex: digits } }] : [])];
  }
  const rows = await AiCallOptOut.find(filter).sort({ createdAt: -1 }).limit(500).populate({ path: 'by', select: 'name' }).lean();
  return rows.map(({ tenantId: _t, ...o }) => ({ ...withId(o), by: person(o.by) }));
}

export async function addOptOut(ctx, { phone, name, reason }) {
  const p = parsePhone(phone);
  if (!p) throw ApiError.badRequest('Enter a valid phone number');
  await AiCallOptOut.updateOne(
    { tenantId: ctx.tenantId, phoneKey: p.key },
    { $set: { phone: p.e164, ...(name ? { name } : {}), reason: reason || 'Added by hand', source: 'manual', by: ctx.userId } },
    { upsert: true },
  );
  await audit(ctx, 'aicalls.optout', { entity: 'AiCallOptOut', summary: `Do-not-call: ${p.e164} added` });
  changed(ctx.tenantId);
  const { tenantId: _t, ...o } = await AiCallOptOut.findOne({ tenantId: ctx.tenantId, phoneKey: p.key }).lean();
  return { ...withId(o), by: person(o.by) };
}

export async function removeOptOut(ctx, id) {
  const o = await AiCallOptOut.findOneAndDelete({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!o) throw ApiError.notFound('Not on the list');
  await audit(ctx, 'aicalls.optout_remove', { entity: 'AiCallOptOut', summary: `Do-not-call: ${o.phone} removed` });
  changed(ctx.tenantId);
}

// ---------- Test call ----------

/** One call to the administrator's own phone with a sample brief, to hear the agent before a campaign. */
export async function testCall(ctx, { phone, purpose = 'qualify', language = 'en' }) {
  const p = parsePhone(phone);
  if (!p) throw ApiError.badRequest('Enter a valid phone number');
  const cfg = await loadConfig(ctx);
  if (!cfg.configured) throw ApiError.badRequest(`Connect Bolna first (missing: ${cfg.missing.join(', ')})`, { missing: cfg.missing });
  if (await AiCallOptOut.exists({ tenantId: ctx.tenantId, phoneKey: p.key })) throw ApiError.conflict('This number is on the do-not-call list');
  const now = new Date();
  const userData = callData({
    campaign: { purpose, instructions: 'This is a test call to a member of our own team, to hear how the assistant sounds.' },
    item: { name: ctx.userName },
    details: null,
    settings: cfg.settings,
    companyName: ctx.tenantName || '',
    language,
    transferAllowed: inOfficeHours(cfg.settings, now),
    today: indiaClock(now).date,
  });
  try {
    const r = await startCall({ apiKey: cfg.apiKey, agentId: cfg.settings.agentId, to: p.e164, from: cfg.settings.fromNumber || undefined, userData, language });
    await audit(ctx, 'aicalls.test', { entity: 'AiCallCampaign', summary: `AI test call to ${p.e164}` });
    return { executionId: r.executionId || null, status: r.status || 'queued', languageIgnored: Boolean(r.languageIgnored) };
  } catch (e) {
    if (e instanceof BolnaError) throw new ApiError(502, 'BOLNA_FAILED', e.message);
    throw e;
  }
}

// ---------- The calling job ----------

const MIN = 60_000;
const ACTIVE = ['calling', 'finishing'];
// After Bolna said "busy" or could not be reached, the company's calls wait a little (this server only).
const coolDown = new Map();
const cool = (tenantId, until) => coolDown.set(String(tenantId), until);

/** The campaign owner's permissions now; null if they left, were switched off or lost AI calls. */
async function ownerCtx(c) {
  const u = await User.findOne({ tenantId: c.tenantId, _id: c.createdBy });
  if (!u) return null;
  try {
    const ctx = await contextForUser(u);
    return can(ctx, 'ai_calls.manage') && ctx.features?.has('leads') ? ctx : null;
  } catch {
    return null;
  }
}

async function stopCampaign(c, reason) {
  const r = await AiCallCampaign.findOneAndUpdate({ tenantId: c.tenantId, _id: c._id, status: 'running' }, { $set: { status: 'paused', blockedReason: reason } });
  if (r) await notify(c.tenantId, c.createdBy, { type: 'aicalls.paused', title: `AI calls "${c.name}" paused`, body: reason, link: '/ai-calls' });
}

async function finishIfDone(c) {
  if (await AiCallItem.exists({ tenantId: c.tenantId, campaignId: c._id, status: { $in: ['pending', ...ACTIVE] } })) return;
  const r = await AiCallCampaign.findOneAndUpdate({ tenantId: c.tenantId, _id: c._id, status: 'running' }, { $set: { status: 'done', finishedAt: new Date(), blockedReason: null } });
  if (!r) return;
  const counts = (await countsFor({ tenantId: c.tenantId }, [c._id])).get(String(c._id));
  const unreached = counts.no_answer + counts.busy + counts.failed;
  await notify(c.tenantId, c.createdBy, { type: 'aicalls.done', title: `AI calls "${c.name}" finished`, body: `${counts.done} reached · ${unreached} not reached`, link: '/ai-calls' });
}

const release = (tenantId, item, set = {}) => AiCallItem.updateOne({ tenantId, _id: item._id }, { $set: { status: 'pending', providerStatus: null, ...set }, $inc: { attempts: -1 } });

/** What happens when Bolna will not take the call. Returns 'next' (try the next person) or 'wait'. */
async function placeFailed(c, item, e, now) {
  const tenantId = c.tenantId;
  const msg = (e?.message || 'The call could not be placed').slice(0, 300);
  if (!(e instanceof BolnaError)) {
    await AiCallItem.updateOne({ tenantId, _id: item._id }, { $set: { status: 'failed', error: msg } });
    logger.warn({ err: e, campaign: String(c._id) }, 'aicalls: placing a call failed');
    return 'next';
  }
  if (e.status === 401 || e.status === 403) {
    await release(tenantId, item);
    await stopCampaign(c, 'Bolna refused the API key. Check it in AI call settings, then resume.');
  } else if (e.status === 402 || /balance|credit|insufficient|recharge/i.test(msg)) {
    await release(tenantId, item);
    await stopCampaign(c, 'Bolna says the account credit is too low. Add credit in Bolna, then resume.');
  } else if (e.status === 404 && /agent/i.test(msg)) {
    await release(tenantId, item);
    await stopCampaign(c, 'Bolna cannot find the agent. Check the agent ID in AI call settings, then resume.');
  } else if (e.status === 429) {
    await release(tenantId, item, { nextAttemptAt: new Date(now.getTime() + 2 * MIN) });
    cool(tenantId, now.getTime() + 2 * MIN);
    await AiCallCampaign.updateOne({ tenantId, _id: c._id }, { $set: { blockedReason: 'Bolna is busy (too many calls, or the phone number is still being activated). Trying again shortly.' } });
  } else if (e.timedOut) {
    // Bolna may have taken the call: calling again could ring the person twice.
    await AiCallItem.updateOne({ tenantId, _id: item._id }, { $set: { status: 'failed', error: 'Bolna did not answer in time, so it is not known whether the call went out. Check the call history in Bolna before trying again.' } });
    cool(tenantId, now.getTime() + 5 * MIN);
  } else if (e.status === 0 || e.status >= 500) {
    await release(tenantId, item, { nextAttemptAt: new Date(now.getTime() + 5 * MIN) });
    cool(tenantId, now.getTime() + 5 * MIN);
    await AiCallCampaign.updateOne({ tenantId, _id: c._id }, { $set: { blockedReason: `${msg}. Trying again in a few minutes.` } });
  } else {
    await AiCallItem.updateOne({ tenantId, _id: item._id }, { $set: { status: 'failed', error: msg } });
    return 'next';
  }
  return 'wait';
}

async function placeCall(c, item, octx, cfg, now) {
  const details = await detailsOf(octx, item.match);
  const language = c.language !== 'auto' ? c.language : item.language || 'en';
  const userData = callData({
    campaign: c, item, details, settings: cfg.settings, companyName: octx.tenantName || '', language,
    transferAllowed: inOfficeHours(cfg.settings, now), today: indiaClock(now).date,
  });
  try {
    const r = await startCall({ apiKey: cfg.apiKey, agentId: cfg.settings.agentId, to: item.phone, from: cfg.settings.fromNumber || undefined, userData, language });
    if (!r.executionId) throw new BolnaError('Bolna did not return an id for the call', 502);
    await AiCallItem.updateOne({ tenantId: c.tenantId, _id: item._id }, { $set: { executionId: String(r.executionId).slice(0, 80), providerStatus: String(r.status || 'queued').slice(0, 40), calledAt: now } });
    if (c.blockedReason) await AiCallCampaign.updateOne({ tenantId: c.tenantId, _id: c._id }, { $set: { blockedReason: null } });
    return 'placed';
  } catch (e) {
    return placeFailed(c, item, e, now);
  }
}

async function setBlocked(camps, reason) {
  const stale = camps.filter((c) => (c.blockedReason || null) !== reason);
  if (stale.length) await AiCallCampaign.updateMany({ tenantId: stale[0].tenantId, _id: { $in: stale.map((c) => c._id) } }, { $set: { blockedReason: reason } });
}

const hoursText = (s) => `${s.callStart}–${s.callEnd}`;

/**
 * Every 30 seconds per company: check on calls that went quiet, then place the next call — one call at
 * a time for the whole company, the oldest running campaign first, lowest row first.
 */
export async function tick({ tenantId, now = new Date() }) {
  const sys = { tenantId };
  const cfg = await loadConfig(sys);
  await watchdog(tenantId, cfg, now);
  const running = await AiCallCampaign.find({ tenantId, status: 'running', sample: { $ne: true } }).sort({ startedAt: 1, _id: 1 });
  if (!running.length) return { placed: 0 };
  if ((coolDown.get(String(tenantId)) || 0) > now.getTime()) return { placed: 0 };
  if (await AiCallItem.exists({ tenantId, status: 'calling' })) return { placed: 0 };
  let block = null;
  if (!cfg.configured) block = `Bolna is not connected (missing: ${cfg.missing.join(', ')})`;
  else if (!inCallingHours(cfg.settings, now)) block = `Outside calling hours (${hoursText(cfg.settings)}). Calls go out again in calling hours.`;
  if (block) {
    await setBlocked(running, block);
    return { placed: 0 };
  }
  // Calling hours began / Bolna got connected: those notices are over.
  await AiCallCampaign.updateMany({ tenantId, status: 'running', blockedReason: { $regex: /^(Outside calling hours|Bolna is not connected)/ } }, { $set: { blockedReason: null } });
  for (const c of running) {
    const octx = await ownerCtx(c);
    if (!octx) {
      await stopCampaign(c, 'The person who set up this campaign can no longer run AI calls. Someone with AI calls permission can resume it.');
      continue;
    }
    for (let guard = 0; guard < 50; guard++) {
      const item = await AiCallItem.findOneAndUpdate(
        { tenantId, campaignId: c._id, status: 'pending', $or: [{ nextAttemptAt: null }, { nextAttemptAt: { $lte: now } }] },
        { $set: { status: 'calling', lastAttemptAt: now, providerStatus: 'placing', executionId: null, error: null }, $inc: { attempts: 1 } },
        { sort: { line: 1 }, returnDocument: 'after' },
      );
      if (!item) break;
      if (await AiCallOptOut.exists({ tenantId, phoneKey: item.phoneKey })) {
        await AiCallItem.updateOne({ tenantId, _id: item._id }, { $set: { status: 'skipped', providerStatus: null, error: 'On the do-not-call list' }, $inc: { attempts: -1 } });
        continue;
      }
      const r = await placeCall(c, item, octx, cfg, now);
      changed(tenantId);
      if (r === 'placed') return { placed: 1 };
      if (r === 'wait') return { placed: 0 }; // campaign paused, or Bolna busy
      // A row Bolna refused (a bad number…): move on to the next person.
    }
    await finishIfDone(c);
  }
  return { placed: 0 };
}

/** Calls with no final report: ask Bolna after 10 minutes, give up after 90; redo results that stopped halfway. */
async function watchdog(tenantId, cfg, now) {
  await AiCallItem.updateMany({ tenantId, status: 'finishing', updatedAt: { $lt: new Date(now.getTime() - 15 * MIN) } }, { $set: { status: 'calling' } });
  const quiet = await AiCallItem.find({ tenantId, status: 'calling', lastAttemptAt: { $lt: new Date(now.getTime() - 10 * MIN) } }).limit(5);
  for (const it of quiet) {
    const old = it.lastAttemptAt < new Date(now.getTime() - 90 * MIN);
    if (!it.executionId) {
      // The server stopped between taking the row and hearing back from Bolna.
      await AiCallItem.updateOne({ tenantId, _id: it._id, status: 'calling' }, { $set: { status: 'failed', error: 'It is not known whether this call went out (the server restarted). Check the call history in Bolna before trying again.' } });
      continue;
    }
    try {
      if (!cfg.apiKey) throw new Error('no key');
      await processExecution(tenantId, it, await getExecution(cfg.apiKey, it.executionId), cfg, now);
    } catch {
      if (old) await AiCallItem.updateOne({ tenantId, _id: it._id, status: 'calling' }, { $set: { status: 'failed', error: 'No report came from Bolna for this call' } });
    }
  }
}

// ---------- Call reports ----------

const pending = new Set();
/** Waits for reports still being processed (tests). */
export const settle = () => Promise.allSettled([...pending]);

/**
 * Bolna's post to the private report link. The post is unsigned, so it is only a nudge: the call is
 * looked up by its id and its record read back from Bolna's API with the company's key.
 */
export async function hook(token, body) {
  const tenantId = await tenantForHook(token);
  if (!tenantId) return { status: 404 };
  const id = [body?.id, body?.execution_id].find((v) => typeof v === 'string' && v.length > 0 && v.length <= 80);
  if (!id) return { status: 200 };
  const p = runWithTenant(tenantId, () => onReport(tenantId, id))
    .catch((e) => logger.warn({ err: e }, 'aicalls: call report failed'))
    .finally(() => pending.delete(p));
  pending.add(p);
  return { status: 200 };
}

async function onReport(tenantId, executionId) {
  const item = await AiCallItem.findOne({ tenantId, executionId, status: 'calling' });
  if (!item) return;
  const cfg = await loadConfig({ tenantId });
  if (!cfg.apiKey) return;
  await processExecution(tenantId, item, await getExecution(cfg.apiKey, executionId), cfg, new Date());
}

const safeUrl = (u) => (typeof u === 'string' && /^https:\/\/[^\s]+$/i.test(u) && u.length <= 1000 ? u : undefined);
const num = (v) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined);

/** The parts of Bolna's execution record MangoFlo keeps. */
export function readExecution(ex) {
  const t = ex?.telephony_data || {};
  const tr = ex?.transfer_call_data;
  return {
    durationSec: Math.round(num(ex?.conversation_duration) ?? num(t.duration) ?? 0),
    voicemail: Boolean(ex?.answered_by_voice_mail),
    transcript: typeof ex?.transcript === 'string' ? ex.transcript.slice(0, 60000) : '',
    providerSummary: typeof ex?.summary === 'string' ? ex.summary.slice(0, 2000) : undefined,
    recordingUrl: safeUrl(t.recording_url),
    cost: num(ex?.total_cost),
    endedReason: String(t.hangup_reason || ex?.termination_reason || '').slice(0, 80) || undefined,
    transferred: Boolean(tr && (typeof tr !== 'object' || Object.keys(tr).length)),
  };
}

const spoke = (transcript) => /(^|\n)\s*user\s*:\s*\S/i.test(transcript || '');

async function processExecution(tenantId, item, ex, cfg, now) {
  const status = String(ex?.status || '').toLowerCase();
  if (!FINAL.has(status)) {
    if (status && status !== item.providerStatus) {
      await AiCallItem.updateOne({ tenantId, _id: item._id, status: 'calling' }, { $set: { providerStatus: status.slice(0, 40) } });
      changed(tenantId);
    }
    return;
  }
  const claimed = await AiCallItem.findOneAndUpdate({ tenantId, _id: item._id, status: 'calling' }, { $set: { status: 'finishing', providerStatus: status } }, { returnDocument: 'after' });
  if (!claimed) return; // another report got here first
  const facts = readExecution(ex);
  const c = await AiCallCampaign.findOne({ tenantId, _id: claimed.campaignId });
  const reached = status === 'completed' && !facts.voicemail && spoke(facts.transcript);
  if (reached) await finishReached(c, claimed, facts, now);
  else await finishUnreached(c, claimed, status, facts, cfg, now);
  changed(tenantId);
  if (c?.status === 'running') await finishIfDone(c);
}

async function finishUnreached(c, item, status, facts, cfg, now) {
  const tenantId = item.tenantId;
  const base = { ...facts, transcript: facts.transcript || undefined };
  if (status === 'balance-low') {
    await AiCallItem.updateOne({ tenantId, _id: item._id }, { $set: { ...base, status: 'pending', providerStatus: null }, $inc: { attempts: -1 } });
    if (c) await stopCampaign(c, 'Bolna says the account credit is too low. Add credit in Bolna, then resume.');
    return;
  }
  if (status === 'canceled' || status === 'stopped') {
    await AiCallItem.updateOne({ tenantId, _id: item._id }, { $set: { ...base, status: 'failed', error: 'The call was stopped in Bolna' } });
    return;
  }
  const kind = status === 'busy' ? 'busy' : status === 'failed' || status === 'error' ? 'failed' : 'no_answer';
  const why = facts.voicemail ? 'Voicemail answered' : status === 'completed' ? 'Answered, but nobody spoke' : facts.endedReason || status;
  const max = cfg.settings.maxAttempts || 3;
  // A paused campaign keeps the person for later; a cancelled one does not.
  const again = item.attempts < max && ['running', 'paused'].includes(c?.status);
  await AiCallItem.updateOne({ tenantId, _id: item._id }, {
    $set: {
      ...base,
      endedReason: String(why).slice(0, 80),
      status: again ? 'pending' : kind,
      // The gap counts from the last try, so a late report does not push the next try further out.
      nextAttemptAt: again ? new Date((item.lastAttemptAt || now).getTime() + (cfg.settings.retryGapMin || 120) * MIN) : null,
      error: again ? null : `Not reached after ${item.attempts} ${item.attempts === 1 ? 'try' : 'tries'}`,
    },
  });
}

async function finishReached(c, item, facts, now) {
  const tenantId = item.tenantId;
  await AiCallItem.updateOne({ tenantId, _id: item._id }, { $set: { ...facts } });
  const octx = c ? await ownerCtx(c) : null;
  // "Today" is the day of the call: dates said on it ("tomorrow") are read against that day.
  const today = indiaClock(item.lastAttemptAt || now).date;
  const a = await analyze({ purpose: c?.purpose || 'qualify', companyName: octx?.tenantName || '', today, transcript: facts.transcript, name: item.name });
  let saved = [];
  try {
    saved = await applyResult(octx, c, item, a.status === 'done' ? a.result : null, facts, today);
  } catch (e) {
    logger.warn({ err: e, item: String(item._id) }, 'aicalls: saving call results failed');
    saved.push({ text: `Some results could not be saved: ${String(e.message || e).slice(0, 200)}` });
  }
  if (!octx) saved.push({ text: 'Nothing was written to the CRM: the person who set up the campaign can no longer run AI calls' });
  await AiCallItem.updateOne({ tenantId, _id: item._id }, {
    $set: {
      status: 'done',
      result: a.status === 'done' ? a.result : undefined,
      analysis: { status: a.status, reason: a.reason, model: a.model },
      saved,
      error: null,
    },
  });
}

const OUTCOME_TEXT = {
  interested: 'Interested', not_interested: 'Not interested', callback: 'Asked for a call-back', promised_payment: 'Promised to pay',
  paid_already: 'Says already paid', feedback_given: 'Gave feedback', complaint: 'Complaint', wrong_number: 'Wrong number',
  opted_out: 'Asked not to be called', no_conversation: 'No real conversation', other: 'Other',
};

function noteText(c, r, facts) {
  const head = `AI call · ${PURPOSE_LABEL[c.purpose]}${r ? ` · ${OUTCOME_TEXT[r.outcome] || r.outcome}` : ''}${facts.durationSec ? ` · ${Math.max(1, Math.round(facts.durationSec / 60))} min` : ''}`;
  const lines = [head];
  if (r?.summary) lines.push(r.summary);
  else if (facts.providerSummary) lines.push(facts.providerSummary);
  if (r) {
    const bits = [];
    if (r.interest) bits.push(`Interest: ${r.interest}`);
    if (r.requirement) bits.push(`Needs: ${r.requirement}`);
    if (r.budget) bits.push(`Budget: ${r.budget}`);
    if (r.timeline) bits.push(`When: ${r.timeline}`);
    if (bits.length) lines.push(bits.join(' · '));
    if (r.paymentPromiseDate || r.paymentPromiseAmount) lines.push(`Promised payment: ${r.paymentPromiseAmount ? `₹${r.paymentPromiseAmount}` : ''}${r.paymentPromiseDate ? ` on ${r.paymentPromiseDate}` : ''}`.trim());
    if (r.rating) lines.push(`Rating: ${r.rating}/5`);
    if (r.complaint) lines.push(`Complaint: ${r.complaint}`);
    if (r.callbackDate) lines.push(`Call back: ${r.callbackDate}${r.callbackTime ? ` ${r.callbackTime}` : ''}`);
    if (r.optOut) lines.push('Asked not to get AI calls again.');
  }
  if (facts.transferred) lines.push('The call was put through to the team.');
  return lines.join('\n').slice(0, 4000);
}

const nextDay = (ymd) => {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

/** Who follows up: the lead's assignee, else the customer's owner, else the campaign owner. */
async function followerFor(c, match) {
  if (match?.kind === 'lead') return (await Lead.findOne({ tenantId: c.tenantId, _id: match.id }).select('assigneeId'))?.assigneeId || c.createdBy;
  if (match?.kind === 'customer') return (await Customer.findOne({ tenantId: c.tenantId, _id: match.id }).select('ownerId').setOptions({ allBranches: true }))?.ownerId || c.createdBy;
  return c.createdBy;
}

/**
 * Writes one call's results to the CRM as the campaign owner: only what their own role allows (lead or
 * customer edit, lead create, to-dos). The do-not-call list is always kept, whatever the role.
 */
async function applyResult(octx, c, item, r, facts, today) {
  const saved = [];
  const tenantId = item.tenantId;
  if (r && (r.optOut || r.outcome === 'opted_out')) {
    await AiCallOptOut.updateOne(
      { tenantId, phoneKey: item.phoneKey },
      { $setOnInsert: { phone: item.phone, name: item.name, reason: 'Asked on an AI call not to be called again', source: 'call', campaignId: c._id } },
      { upsert: true },
    );
    saved.push({ text: 'Added to the do-not-call list' });
  }
  if (!octx || !c) return saved;
  let match = item.match?.id ? { kind: item.match.kind, id: item.match.id, label: item.match.label } : null;
  const wrong = r?.wrongNumber || r?.outcome === 'wrong_number';

  // A new lead for an interested person the CRM does not know yet (qualifying campaigns that ask for it).
  if (!match && r && c.purpose === 'qualify' && c.createLeads && ['high', 'medium'].includes(r.interest) && !wrong && can(octx, 'leads.create')) {
    const [first, ...rest] = (item.name || item.company || 'AI call contact').split(/\s+/);
    try {
      const lead = await leadService.create(octx, {
        firstName: first.slice(0, 80), lastName: rest.join(' ').slice(0, 80) || undefined, company: item.company, email: item.email, phone: item.phone.startsWith('+91') ? item.phone.slice(3) : item.phone,
        source: 'AI call', interest: r.requirement || undefined, priority: r.interest === 'high' ? 'Hot' : 'Warm', stage: 'Contacted',
        followUp: r.followUpDate || r.callbackDate || undefined,
      });
      match = { kind: 'lead', id: lead._id, label: `#${lead.leadNo} ${[lead.firstName, lead.lastName].filter(Boolean).join(' ')}` };
      await AiCallItem.updateOne({ tenantId, _id: item._id }, { $set: { match } });
      saved.push({ text: `New lead ${match.label} added`, link: `/leads/${lead._id}` });
    } catch (e) {
      saved.push({ text: e.status === 409 ? 'No new lead: a lead with this number already exists' : `No new lead: ${e.message}` });
    }
  }

  if (match) {
    const link = match.kind === 'lead' ? `/leads/${match.id}` : `/customers/${match.id}`;
    if (can(octx, match.kind === 'lead' ? 'leads.edit' : 'customers.edit')) {
      try {
        const text = noteText(c, r, facts);
        if (match.kind === 'lead') await leadService.addNote(octx, match.id, text);
        else await customerService.addNote(octx, match.id, text);
        saved.push({ text: `Call summary added to the notes of ${match.label}`, link });
      } catch (e) {
        saved.push({ text: `Note not saved on ${match.label}: ${e.message}` });
      }
    }
    if (match.kind === 'lead' && r && !wrong && ['qualify', 'followup'].includes(c.purpose) && can(octx, 'leads.edit')) {
      try {
        const lead = await Lead.findOne({ tenantId, _id: match.id }).select('stage followUp priority');
        const data = {};
        const fu = r.followUpDate || r.callbackDate;
        if (fu && fu !== lead.followUp) data.followUp = fu;
        const pr = { high: 'Hot', medium: 'Warm', low: 'Cold', none: 'Cold' }[r.interest];
        if (pr && pr !== lead.priority) data.priority = pr;
        if (Object.keys(data).length) {
          await leadService.update(octx, match.id, data);
          saved.push({ text: [data.followUp && `Follow-up set to ${data.followUp}`, data.priority && `priority ${data.priority}`].filter(Boolean).join(', '), link });
        }
        if (lead.stage === 'New Enquiry') {
          await leadService.changeStage(octx, match.id, { stage: 'Contacted', note: 'Reached on an AI call' });
          saved.push({ text: 'Stage moved to Contacted', link });
        }
      } catch (e) {
        saved.push({ text: `Lead not updated: ${e.message}` });
      }
    }
  }

  // To-dos for the team.
  if (r && !wrong && can(octx, 'tasks.create')) {
    let assigneeId = await followerFor(c, match);
    if (String(assigneeId) !== String(octx.userId) && !can(octx, 'tasks.assign')) assigneeId = octx.userId;
    const who = item.name || item.company || item.phone;
    const related = match ? { kind: match.kind, id: match.id } : undefined;
    const base = `${item.phone}${r.summary ? `\n${r.summary}` : ''}`.slice(0, 4000);
    const todos = [];
    if (r.outcome === 'callback' || r.callbackDate || (r.humanRequested && !facts.transferred)) {
      todos.push({ title: `Call back ${who} (asked on an AI call)`, type: 'Call', priority: 'High', date: r.callbackDate || nextDay(today), time: r.callbackDate ? r.callbackTime || undefined : undefined });
    }
    if (r.paymentPromiseDate) {
      todos.push({ title: `Check payment from ${who}${r.paymentPromiseAmount ? ` (₹${r.paymentPromiseAmount} promised)` : ''}`, type: 'Follow-up', priority: 'Normal', date: r.paymentPromiseDate });
    }
    if (r.complaint || r.outcome === 'complaint') {
      todos.push({ title: `Complaint from ${who} (AI call)`, type: 'Call', priority: 'High', date: today, description: `${r.complaint || ''}\n${base}`.trim().slice(0, 4000) });
    }
    for (const t of todos) {
      try {
        await taskService.create(octx, { description: base, ...t, title: t.title.slice(0, 300), assigneeId, related });
        saved.push({ text: `To-do: ${t.title} (${t.date})`, link: `/todo?date=${t.date}` });
      } catch (e) {
        saved.push({ text: `To-do not added (${t.title}): ${e.message}` });
      }
    }
  }
  return saved;
}
