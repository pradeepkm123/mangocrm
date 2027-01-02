import { ApiError } from '../../utils/errors.js';
import { assertId, can } from '../../middleware/auth.js';
import { findScoped } from '../../services/helpers.js';
import { assertFiles, linkFiles, loadFiles, readFileBuffer } from '../../services/files.service.js';
import { audit } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import { setSetting } from '../../services/settings.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { logger } from '../../utils/logger.js';
import { WaNumber, WaTemplate, WaMessage } from './model.js';
import { KEY, loadConfig, loadSettings, requireReady, paramCount } from './config.js';
import { visibleNumbers } from './common.js';
import { LIBRARY } from './library.js';
import * as graph from './graph.js';

const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'whatsapp' });
const providerError = (e) => (e instanceof graph.GraphError ? new ApiError(502, 'PROVIDER_ERROR', `Meta: ${e.message}`) : e);

/** Parse a Meta message_templates row into our shape. */
export function fromMeta(t) {
  const comp = (type) => (t.components || []).find((c) => String(c.type).toUpperCase() === type);
  const header = comp('HEADER'), body = comp('BODY'), footer = comp('FOOTER'), buttons = comp('BUTTONS');
  const bodyText = body?.text || '';
  return {
    metaId: String(t.id || ''),
    name: t.name,
    language: t.language,
    category: ['MARKETING', 'UTILITY', 'AUTHENTICATION'].includes(t.category) ? t.category : 'UTILITY',
    status: String(t.status || 'PENDING').toUpperCase(),
    reason: t.rejected_reason && t.rejected_reason !== 'NONE' ? t.rejected_reason : undefined,
    header: header ? { format: header.format, text: header.text, example: header.example?.header_text?.[0] } : undefined,
    body: bodyText.slice(0, 1024),
    footer: footer?.text,
    buttons: (buttons?.buttons || []).map((b) => ({ type: b.type, text: b.text, url: b.url, phone: b.phone_number })),
    examples: body?.example?.body_text?.[0] || [],
    paramCount: paramCount(bodyText),
    headerParamCount: header?.format === 'TEXT' ? paramCount(header.text) : 0,
    components: t.components,
  };
}

export const PHOTO_MAX = 5 * 1024 * 1024;
const isPhoto = (d) => d.headerFormat === 'IMAGE';
/** Heading text unless the top of the message is a photo or nothing. */
const headingOf = (d) => (d.headerFormat === 'IMAGE' || d.headerFormat === 'NONE' ? '' : d.headerText || '');

/** A template photo must be a JPG or PNG of up to 5 MB uploaded for WhatsApp. */
export async function assertTemplatePhoto(ctx, fileId, { ownOnly = true } = {}) {
  if (!fileId) throw ApiError.badRequest('Add the photo for the top of the message (JPG or PNG, up to 5 MB)');
  const [f] = await assertFiles(ctx, [fileId], { purpose: 'whatsapp.', ownOnly });
  if (!/^image\/(jpeg|png)$/.test(f.mime)) throw ApiError.badRequest('The photo must be a JPG or PNG');
  if (f.size > PHOTO_MAX) throw ApiError.badRequest('The photo must be 5 MB or smaller');
  return f;
}

/** Validate a template draft and build Meta's components array. */
export function buildComponents(d) {
  d = { ...d, headerText: headingOf(d) };
  const n = paramCount(d.body);
  const used = new Set([...d.body.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => Number(m[1])));
  for (let i = 1; i <= n; i++) if (!used.has(i)) throw ApiError.badRequest(`Blanks must be numbered in order: {{${i}}} is missing`);
  if (/^\s*\{\{\s*\d+\s*\}\}/.test(d.body) || /\{\{\s*\d+\s*\}\}[\s.!?]*$/.test(d.body)) throw ApiError.badRequest('Meta does not allow a blank at the very start or end of the message. Add some words around it.');
  const examples = (d.examples || []).map((x) => String(x || '').trim());
  if (examples.length < n || examples.slice(0, n).some((x) => !x)) throw ApiError.badRequest(`Give an example for each of the ${n} blank(s) — Meta needs them to review the template`);
  const comps = [];
  if (d.headerText) {
    const hn = paramCount(d.headerText);
    if (hn > 1) throw ApiError.badRequest('The header can have only one blank, {{1}}');
    if (hn && !d.headerExample) throw ApiError.badRequest('Give an example for the header blank');
    comps.push({ type: 'HEADER', format: 'TEXT', text: d.headerText, ...(hn ? { example: { header_text: [d.headerExample] } } : {}) });
  } else if (isPhoto(d)) {
    if (!d.headerFileId) throw ApiError.badRequest('Add the photo for the top of the message (JPG or PNG, up to 5 MB)');
    comps.push({ type: 'HEADER', format: 'IMAGE' }); // the sample photo's handle is added when it is sent to Meta
  }
  comps.push({ type: 'BODY', text: d.body, ...(n ? { example: { body_text: [examples.slice(0, n)] } } : {}) });
  if (d.footer) {
    if (paramCount(d.footer)) throw ApiError.badRequest('The footer cannot have blanks');
    comps.push({ type: 'FOOTER', text: d.footer });
  }
  if (d.buttons?.length) {
    comps.push({
      type: 'BUTTONS',
      buttons: d.buttons.map((b) => (b.type === 'URL' ? { type: 'URL', text: b.text, url: b.url } : b.type === 'PHONE_NUMBER' ? { type: 'PHONE_NUMBER', text: b.text, phone_number: b.phone } : { type: 'QUICK_REPLY', text: b.text })),
    });
  }
  return { components: comps, paramCount: n, headerParamCount: d.headerText ? paramCount(d.headerText) : 0, examples: examples.slice(0, n) };
}

const localFields = (d, built) => ({
  name: d.name, language: d.language, category: d.category,
  header: isPhoto(d) ? { format: 'IMAGE', fileId: d.headerFileId } : headingOf(d) ? { format: 'TEXT', text: headingOf(d), example: d.headerExample } : undefined,
  body: d.body, footer: d.footer || undefined, buttons: d.buttons || [], examples: built.examples,
  paramCount: built.paramCount, headerParamCount: built.headerParamCount, components: built.components,
});

async function wabaFor(ctx, numberId) {
  const numbers = await visibleNumbers(ctx);
  const n = numbers.find((x) => String(x._id) === String(numberId));
  if (!n) throw ApiError.notFound('WhatsApp number not found');
  if (n.sample) throw new ApiError(409, 'SAMPLE_NUMBER', 'This is a sample number. Connect a real WhatsApp number to submit templates.');
  if (!n.wabaId) throw ApiError.badRequest(`Add the WhatsApp Business Account ID of the ${n.label} number first`);
  return n.wabaId;
}

/** Pull every template of one or all connected WhatsApp Business Accounts from Meta. */
export async function sync(ctx, { wabaId } = {}, cfg) {
  cfg ||= await requireReady(ctx);
  const wabas = wabaId ? [wabaId] : await WaNumber.distinct('wabaId', { tenantId: ctx.tenantId, deletedAt: null, sample: { $ne: true }, wabaId: { $nin: [null, ''] } });
  const result = { synced: 0, errors: [], changed: [] };
  for (const waba of wabas) {
    let remote;
    try {
      remote = await graph.listTemplates(cfg, waba);
    } catch (e) {
      result.errors.push({ wabaId: waba, error: e.message });
      continue;
    }
    const seen = [];
    for (const t of remote) {
      const f = fromMeta(t);
      const prev = await WaTemplate.findOne({ tenantId: ctx.tenantId, wabaId: waba, name: f.name, language: f.language });
      if (prev && prev.status !== f.status) result.changed.push({ template: prev, from: prev.status, to: f.status });
      // Keep the photo stored with a template made here; Meta's copy cannot be used to send.
      if (f.header?.format === 'IMAGE' && prev?.header?.fileId) f.header.fileId = prev.header.fileId;
      const doc = await WaTemplate.findOneAndUpdate(
        { tenantId: ctx.tenantId, wabaId: waba, name: f.name, language: f.language },
        { $set: { ...f, syncedAt: new Date() } },
        { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
      );
      seen.push(doc._id);
      result.synced++;
    }
    // Removed in Meta (e.g. deleted in WhatsApp Manager): hide locally too.
    await WaTemplate.updateMany({ tenantId: ctx.tenantId, wabaId: waba, metaId: { $exists: true }, _id: { $nin: seen } }, { $set: { deletedAt: new Date() } });
  }
  for (const c of result.changed) {
    if (c.template.submittedBy) await notify(ctx.tenantId, c.template.submittedBy, { type: 'whatsapp.template', title: `Template ${c.template.name}: ${c.to.toLowerCase()}`, link: '/whatsapp/templates' });
  }
  if (result.synced) changed(ctx);
  return { synced: result.synced, errors: result.errors };
}

/**
 * Ready-made drafts (library.js) for a number's WhatsApp account, created once per account: the
 * first time the templates page opens for one of its numbers. Numbers without an account ID yet
 * share one set (wabaId ''). Deleted or submitted ready-made drafts are not created again.
 */
export async function ensureLibrary(ctx, number) {
  const wabaId = number?.wabaId || '';
  const marker = wabaId || 'none';
  const settings = await loadSettings(ctx);
  const done = Array.isArray(settings.libraryAccounts) ? settings.libraryAccounts : [];
  if (done.includes(marker)) return 0;
  let added = 0;
  for (const d of LIBRARY) {
    const built = buildComponents(d);
    try {
      await WaTemplate.create({ tenantId: ctx.tenantId, wabaId, status: 'DRAFT', ...localFields(d, built), readyMade: true, libraryKey: d.key });
      added++;
    } catch (e) {
      if (e?.code !== 11000) throw e; // the account already has a template with this name
    }
  }
  await setSetting(ctx, KEY, { libraryAccounts: [...new Set([...done, marker])] });
  return added;
}

/** Messages Meta accepted per template (name + language + account), counted from stored messages. */
async function sentCounts(ctx) {
  const [rows, numbers] = await Promise.all([
    WaMessage.aggregate([
      { $match: { tenantId: ctx.tenantId, direction: 'out', type: 'template', status: { $in: ['sent', 'delivered', 'read'] } } },
      { $group: { _id: { n: '$numberId', name: '$template.name', language: '$template.language' }, count: { $sum: 1 } } },
    ]),
    WaNumber.find({ tenantId: ctx.tenantId }).setOptions({ withDeleted: true }).select('wabaId'),
  ]);
  const waba = new Map(numbers.map((n) => [String(n._id), n.wabaId || '']));
  const out = new Map();
  for (const r of rows) {
    const k = `${waba.get(String(r._id.n)) ?? ''}|${r._id.name}|${r._id.language}`;
    out.set(k, (out.get(k) || 0) + r.count);
  }
  return out;
}

/**
 * Templates for a number's account (plus local drafts). `fresh` syncs from Meta first; `library`
 * (sent by the templates page) adds the ready-made drafts for that number's account once.
 */
export async function list(ctx, { numberId, status, fresh, library } = {}) {
  let syncErrors = [];
  let scope = {};
  if (numberId) {
    const numbers = await visibleNumbers(ctx);
    const n = numbers.find((x) => String(x._id) === numberId);
    if (!n) throw ApiError.notFound('WhatsApp number not found');
    if (library && !n.sample && can(ctx, 'whatsapp.templates')) await ensureLibrary(ctx, n);
    // The account's templates and drafts, plus drafts not tied to an account — except the shared
    // ready-made set when the account has its own.
    scope = n.wabaId ? { $or: [{ wabaId: n.wabaId }, { wabaId: '', readyMade: { $ne: true } }] } : { wabaId: '' };
  } else if (library && can(ctx, 'whatsapp.templates') && !(await WaNumber.exists({ tenantId: ctx.tenantId, sample: { $ne: true } }))) {
    await ensureLibrary(ctx, null); // no real number yet: one shared ready-made set
  }
  if (fresh) {
    const cfg = await loadConfig(ctx);
    if (cfg.ready) syncErrors = (await sync(ctx, {}, cfg)).errors;
    else syncErrors = [{ error: 'WhatsApp is not connected, so templates cannot be refreshed from Meta.' }];
  }
  const f = { tenantId: ctx.tenantId, ...scope };
  if (status === 'approved') f.status = 'APPROVED';
  else if (status === 'pending') f.status = { $in: ['PENDING', 'IN_APPEAL'] };
  else if (status === 'rejected') f.status = { $in: ['REJECTED', 'PAUSED', 'DISABLED'] };
  else if (status === 'draft') f.status = 'DRAFT';
  const [items, counts, sent] = await Promise.all([
    WaTemplate.find(f).sort({ status: 1, name: 1 }).select('-components'),
    WaTemplate.aggregate([{ $match: { tenantId: ctx.tenantId, deletedAt: null, ...scope } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    sentCounts(ctx),
  ]);
  const photos = new Map((await loadFiles(ctx, items.map((t) => t.header?.fileId).filter(Boolean))).map((f) => [String(f.id), f]));
  return {
    items: items.map((t) => ({
      ...t.toJSON(),
      headerFile: t.header?.fileId ? photos.get(String(t.header.fileId)) || null : null,
      sent: t.status === 'DRAFT' ? 0 : sent.get(`${t.wabaId}|${t.name}|${t.language}`) || 0,
    })),
    counts: Object.fromEntries(counts.map((c) => [c._id, c.n])),
    syncErrors,
  };
}

async function submitToMeta(ctx, wabaId, d, built) {
  const cfg = await requireReady(ctx);
  try {
    let components = built.components;
    if (isPhoto(d)) {
      // Meta reviews the photo too: upload it to the token's app and pass the handle as the example.
      const { file, buffer } = await readFileBuffer(ctx, d.headerFileId);
      const app = await graph.getApp(cfg);
      const h = await graph.uploadTemplateSample(cfg, app.id, { buffer, mime: file.mime, name: file.name });
      components = components.map((c) => (c.type === 'HEADER' ? { ...c, example: { header_handle: [h] } } : c));
    }
    return await graph.createTemplate(cfg, wabaId, { name: d.name, language: d.language, category: d.category, components });
  } catch (e) {
    throw providerError(e);
  }
}

/** New template: submit to Meta for review (status from Meta's answer) or save as a local draft. */
export async function create(ctx, input) {
  const built = buildComponents(input);
  if (isPhoto(input)) await assertTemplatePhoto(ctx, input.headerFileId);
  if (!input.submit) {
    const t = await WaTemplate.create({ tenantId: ctx.tenantId, wabaId: '', status: 'DRAFT', ...localFields(input, built), submittedBy: ctx.userId });
    if (isPhoto(input)) await linkFiles(ctx, [input.headerFileId], { kind: 'WaTemplate', id: t._id });
    await audit(ctx, 'whatsapp.template_draft', { entity: 'WaTemplate', entityId: t._id, summary: `Saved template draft ${t.name}` });
    changed(ctx);
    return t;
  }
  const wabaId = await wabaFor(ctx, input.numberId);
  if (await WaTemplate.exists({ tenantId: ctx.tenantId, wabaId, name: input.name, language: input.language })) throw ApiError.conflict('A template with this name and language already exists on this account');
  const r = await submitToMeta(ctx, wabaId, input, built);
  const t = await WaTemplate.create({
    tenantId: ctx.tenantId, wabaId, metaId: String(r.id), status: String(r.status || 'PENDING').toUpperCase(),
    ...localFields(input, built), category: r.category || input.category, submittedBy: ctx.userId, submittedAt: new Date(),
  });
  if (isPhoto(input)) await linkFiles(ctx, [input.headerFileId], { kind: 'WaTemplate', id: t._id });
  await audit(ctx, 'whatsapp.template_submit', { entity: 'WaTemplate', entityId: t._id, summary: `Submitted template ${t.name} (${t.language}) to Meta: ${t.status}` });
  changed(ctx);
  return t;
}

export async function updateDraft(ctx, id, input) {
  const t = await findScoped(WaTemplate, ctx, id);
  if (t.status !== 'DRAFT') throw ApiError.badRequest('Only drafts can be edited. Submitted templates are reviewed by Meta.');
  const built = buildComponents(input);
  // A photo already on the draft may have been added by someone else; a new one must be the editor's own upload.
  if (isPhoto(input)) await assertTemplatePhoto(ctx, input.headerFileId, { ownOnly: String(t.header?.fileId || '') !== String(input.headerFileId) });
  Object.assign(t, localFields(input, built));
  await t.save();
  if (isPhoto(input)) await linkFiles(ctx, [input.headerFileId], { kind: 'WaTemplate', id: t._id });
  changed(ctx);
  return t;
}

export async function submitDraft(ctx, id, { numberId }) {
  const t = await findScoped(WaTemplate, ctx, id);
  if (t.status !== 'DRAFT') throw ApiError.badRequest('This template was already submitted');
  const wabaId = await wabaFor(ctx, numberId);
  if (await WaTemplate.exists({ tenantId: ctx.tenantId, _id: { $ne: t._id }, wabaId, name: t.name, language: t.language })) throw ApiError.conflict('A template with this name and language already exists on this account');
  const d = {
    name: t.name, language: t.language, category: t.category, headerFormat: t.header?.format || 'NONE', headerText: t.header?.text, headerExample: t.header?.example,
    headerFileId: t.header?.fileId, body: t.body, examples: t.examples, footer: t.footer, buttons: t.buttons,
  };
  const built = buildComponents(d);
  const r = await submitToMeta(ctx, wabaId, d, built);
  Object.assign(t, { wabaId, metaId: String(r.id), status: String(r.status || 'PENDING').toUpperCase(), category: r.category || t.category, submittedBy: ctx.userId, submittedAt: new Date(), sample: false });
  await t.save();
  await audit(ctx, 'whatsapp.template_submit', { entity: 'WaTemplate', entityId: t._id, summary: `Submitted template ${t.name} (${t.language}) to Meta: ${t.status}` });
  changed(ctx);
  return t;
}

/** Delete from Meta (submitted templates) and hide locally. */
export async function remove(ctx, id) {
  const t = await findScoped(WaTemplate, ctx, id);
  if (t.metaId && t.wabaId) {
    const cfg = await requireReady(ctx);
    try {
      await graph.deleteTemplate(cfg, t.wabaId, { name: t.name, metaId: t.metaId });
    } catch (e) {
      throw providerError(e);
    }
  }
  t.deletedAt = new Date();
  t.deletedBy = ctx.userId;
  await t.save();
  await audit(ctx, 'whatsapp.template_delete', { entity: 'WaTemplate', entityId: t._id, summary: `Deleted template ${t.name} (${t.language})` });
  changed(ctx);
}

export const getOne = (ctx, id) => WaTemplate.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });

/** Job: while templates wait for Meta's review, re-sync their accounts (webhooks also update them). */
export async function watchJob(ctx) {
  const pending = await WaTemplate.distinct('wabaId', { tenantId: ctx.tenantId, deletedAt: null, status: { $in: ['PENDING', 'IN_APPEAL'] }, wabaId: { $ne: '' } });
  if (!pending.length) return;
  const cfg = await loadConfig(ctx);
  if (!cfg.ready) return;
  for (const wabaId of pending) {
    const r = await sync(ctx, { wabaId }, cfg);
    if (r.errors.length) logger.warn({ tenantId: String(ctx.tenantId), errors: r.errors }, 'WhatsApp template watch failed');
  }
}
