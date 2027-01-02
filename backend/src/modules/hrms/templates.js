import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { audit, diff } from '../../services/audit.service.js';
import { refreshHr, sid, peopleNamed } from './common.js';
import { typeLabel, TEMPLATE_TYPES, PLACEHOLDERS, SALARY_TYPES, DOC_TYPES } from './documents-catalog.js';
import { DocumentTemplate } from './documents-models.js';
import { assertTemplateText, extrasOf, DEFAULT_TEMPLATES } from './documents-templates.js';

/**
 * Letter templates (docs/HRMS_PLAN.md H3): HR writes them, edits them (each edit is a new version that needs
 * approving again) and approves them; only an approved template makes a letter. The text may use only the
 * whitelisted {{placeholders}} (documents-templates.js).
 */

const KIND = 'DocumentTemplate';

async function find(ctx, id) {
  const t = await DocumentTemplate.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!t) throw ApiError.notFound('Template not found');
  return t;
}

async function shape(ctx, templates, { full = false } = {}) {
  const people = await peopleNamed(ctx.tenantId, templates.flatMap((t) => [t.createdBy, t.updatedBy, t.approvedBy]));
  const who = (id) => (id ? people.get(String(id)) || null : null);
  return templates.map((t) => ({
    id: sid(t), type: t.type, typeLabel: typeLabel(t.type), name: t.name, subject: t.subject || '', status: t.status, version: t.version,
    isDefault: t.isDefault, notice: t.notice || null,
    // What HR must type each time a letter is made from it.
    extras: extrasOf(t.subject, t.body),
    approvedAt: t.approvedAt, approvedBy: who(t.approvedBy), approvedVersion: t.approvedVersion ?? null,
    // An approved template that was edited since is back to draft, so `status` alone says whether it makes letters.
    createdBy: who(t.createdBy), updatedBy: who(t.updatedBy), createdAt: t.createdAt, updatedAt: t.updatedAt,
    ...(full ? { body: t.body, revisions: (t.revisions || []).map((r) => ({ version: r.version, name: r.name, subject: r.subject || '', body: r.body, savedAt: r.savedAt })) } : {}),
  }));
}

/** What the template editor offers: the types, the placeholders, and which types may print a salary. */
const editorHelp = () => ({
  types: DOC_TYPES.filter((t) => TEMPLATE_TYPES.includes(t.key)).map((t) => ({ key: t.key, label: t.label, salary: SALARY_TYPES.includes(t.key) })),
  placeholders: PLACEHOLDERS.map((p) => ({ key: p.key, label: p.label, salary: Boolean(p.salary), token: `{{${p.key}}}` })),
  extraSyntax: '{{extra.name}}',
});

export async function list(ctx, { type, status }) {
  const filter = { tenantId: ctx.tenantId, ...(type ? { type } : {}), ...(status ? { status } : {}) };
  const items = await DocumentTemplate.find(filter).sort({ type: 1, name: 1 });
  const all = await DocumentTemplate.aggregate([{ $match: { tenantId: ctx.tenantId } }, { $group: { _id: { t: '$type', s: '$status' }, n: { $sum: 1 } } }]);
  const approved = Object.fromEntries(TEMPLATE_TYPES.map((t) => [t, all.find((r) => r._id.t === t && r._id.s === 'approved')?.n || 0]));
  return { items: await shape(ctx, items), approved, ...editorHelp() };
}

export async function get(ctx, id) {
  return (await shape(ctx, [await find(ctx, id)], { full: true }))[0];
}

export async function create(ctx, { type, name, subject, body, notice }) {
  assertTemplateText(type, { subject, body });
  const t = await DocumentTemplate.create({ tenantId: ctx.tenantId, type, name, subject: subject || undefined, body, notice: notice || undefined, status: 'draft', version: 1, createdBy: ctx.userId, updatedBy: ctx.userId });
  await audit(ctx, 'hrms.template.create', { entity: KIND, entityId: t._id, summary: `Created the template "${name}" for the ${typeLabel(type).toLowerCase()}` });
  await refreshHr(ctx);
  return (await shape(ctx, [t], { full: true }))[0];
}

/**
 * Edits a template. A change makes version n+1, keeps the old text in the template's revisions and takes the
 * approval away: it makes no letters until HR approves it again.
 */
export async function update(ctx, id, input) {
  const t = await find(ctx, id);
  const next = { name: input.name ?? t.name, subject: input.subject === undefined ? t.subject || '' : input.subject, body: input.body ?? t.body, notice: input.notice === undefined ? t.notice || '' : input.notice };
  const changes = diff({ name: t.name, subject: t.subject || '', body: t.body, notice: t.notice || '' }, next, ['name', 'subject', 'body', 'notice']);
  if (!changes) throw ApiError.badRequest('Nothing to change');
  assertTemplateText(t.type, next);
  const res = await DocumentTemplate.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: t._id, version: t.version },
    {
      $set: { name: next.name, subject: next.subject || undefined, body: next.body, notice: next.notice || undefined, status: 'draft', version: t.version + 1, approvedAt: null, approvedBy: null, approvedVersion: null, updatedBy: ctx.userId },
      $push: { revisions: { version: t.version, name: t.name, subject: t.subject || '', body: t.body, savedAt: new Date(), savedBy: ctx.userId } },
    },
    { returnDocument: 'after' },
  );
  if (!res) throw ApiError.conflict('This template was changed by someone else a moment ago. Open it again and retry.');
  // The body can be long: the audit entry says which parts changed, not the text.
  await audit(ctx, 'hrms.template.update', { entity: KIND, entityId: t._id, summary: `Edited the template "${res.name}" (now version ${res.version}, back to draft)`, changes: Object.fromEntries(Object.keys(changes).map((k) => [k, k === 'body' ? 'changed' : changes[k]])) });
  await refreshHr(ctx);
  return (await shape(ctx, [res], { full: true }))[0];
}

/** Approves a draft template: from now on it makes letters. The text is checked again. */
export async function approve(ctx, id) {
  const t = await find(ctx, id);
  if (t.status === 'approved') throw ApiError.conflict('This template is already approved.');
  assertTemplateText(t.type, t);
  const res = await DocumentTemplate.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: t._id, status: 'draft', version: t.version },
    { $set: { status: 'approved', approvedAt: new Date(), approvedBy: ctx.userId, approvedVersion: t.version, updatedBy: ctx.userId } },
    { returnDocument: 'after' },
  );
  if (!res) throw ApiError.conflict('This template was changed by someone else a moment ago. Open it again and retry.');
  await audit(ctx, 'hrms.template.approve', { entity: KIND, entityId: t._id, summary: `Approved the template "${t.name}" version ${t.version}` });
  await refreshHr(ctx);
  return (await shape(ctx, [res], { full: true }))[0];
}

/**
 * Adds the standard set (one draft per letter type, plain general wording). A type that already has the
 * standard template is left alone, so pressing it twice adds nothing. They make no letter until HR approves them.
 */
export async function installDefaults(ctx) {
  const have = new Set((await DocumentTemplate.find({ tenantId: ctx.tenantId, isDefault: true }).select('type').lean()).map((t) => t.type));
  const created = [];
  const skipped = [];
  for (const d of DEFAULT_TEMPLATES) {
    if (have.has(d.type)) { skipped.push({ type: d.type, typeLabel: typeLabel(d.type) }); continue; }
    assertTemplateText(d.type, d);
    try {
      created.push(await DocumentTemplate.create({ tenantId: ctx.tenantId, ...d, isDefault: true, status: 'draft', version: 1, createdBy: ctx.userId, updatedBy: ctx.userId }));
    } catch (err) {
      // Someone pressed it at the same moment and this type's standard template is already there (one per type, by index).
      if (err?.code !== 11000) throw err;
      skipped.push({ type: d.type, typeLabel: typeLabel(d.type) });
    }
  }
  if (created.length) await audit(ctx, 'hrms.template.defaults', { entity: KIND, summary: `Added ${created.length} standard templates as drafts (${created.map((t) => typeLabel(t.type)).join(', ')})` });
  await refreshHr(ctx);
  return { created: await shape(ctx, created), skipped, notice: 'These are standard wording in plain general terms. They are drafts: have your own adviser review them, then approve each one before it makes a letter.' };
}

