import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { WaNumber, WaTemplate } from '../whatsapp/model.js';
import { fillable } from '../whatsapp/bulk.service.js';
import { OutreachTemplate, PROMO_CATEGORIES } from './model.js';
import { FIELD_KEYS, usedFields } from './fields.js';

const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'outreach' });

/** Which channels a template has a message for. */
export const channelsOf = (t) => [
  ...(t.whatsapp?.templateId ? ['whatsapp'] : []),
  ...(t.sms?.text?.trim() ? ['sms'] : []),
  ...(t.email?.subject?.trim() && t.email?.body?.trim() ? ['email'] : []),
];

export const view = (t) => ({
  id: String(t._id), name: t.name, category: t.category, purpose: t.purpose,
  sms: t.sms?.text ? { text: t.sms.text, dltTemplateId: t.sms.dltTemplateId || '' } : null,
  email: t.email?.subject ? { subject: t.email.subject, body: t.email.body } : null,
  whatsapp: t.whatsapp?.templateId ? { numberId: String(t.whatsapp.numberId), templateId: String(t.whatsapp.templateId), fields: t.whatsapp.fields || [], name: t.whatsapp.name, body: t.whatsapp.body } : null,
  channels: channelsOf(t), fields: [...new Set([...usedFields(t.sms?.text), ...usedFields(t.email?.subject), ...usedFields(t.email?.body), ...(t.whatsapp?.fields || [])])],
  updatedByName: t.updatedByName || null, updatedAt: t.updatedAt,
});

export async function listTemplates(ctx) {
  const ts = await OutreachTemplate.find({ tenantId: ctx.tenantId }).sort({ category: 1, name: 1 }).lean();
  return ts.map(view);
}

/** Check a WhatsApp part: an approved template of the chosen number's account, one field per blank. */
async function whatsappPart(ctx, w) {
  if (!w?.templateId) return { numberId: null, templateId: null, fields: [], name: undefined, body: undefined };
  const number = await WaNumber.findOne({ tenantId: ctx.tenantId, _id: assertId(w.numberId) });
  if (!number) throw ApiError.badRequest('Choose the WhatsApp number');
  const tpl = await WaTemplate.findOne({ tenantId: ctx.tenantId, _id: assertId(w.templateId), wabaId: number.wabaId || '__none__' });
  if (!fillable(tpl)) throw ApiError.badRequest('Choose an approved WhatsApp template of this number, without a photo or blanks in its header');
  const fields = w.fields || [];
  if (fields.length !== tpl.paramCount) throw ApiError.badRequest(`The WhatsApp template has ${tpl.paramCount} blank(s): choose a field for each`);
  if (fields.some((k) => !FIELD_KEYS.includes(k))) throw ApiError.badRequest('Choose a field for each WhatsApp blank');
  return { numberId: number._id, templateId: tpl._id, fields, name: tpl.name, body: tpl.body };
}

export async function saveTemplate(ctx, id, body) {
  const data = {
    name: body.name, category: body.category, purpose: body.purpose || (PROMO_CATEGORIES.includes(body.category) ? 'promo' : 'service'),
    sms: body.sms?.text?.trim() ? { text: body.sms.text.trim(), dltTemplateId: body.sms.dltTemplateId || '' } : { text: '', dltTemplateId: '' },
    email: body.email?.subject?.trim() && body.email?.body?.trim() ? { subject: body.email.subject.trim(), body: body.email.body.trim() } : { subject: '', body: '' },
    whatsapp: await whatsappPart(ctx, body.whatsapp),
    updatedByName: ctx.userName,
  };
  if (!channelsOf(data).length) throw ApiError.badRequest('Write the message for at least one channel: SMS, email or WhatsApp');
  if ((body.email?.subject?.trim() && !body.email?.body?.trim()) || (!body.email?.subject?.trim() && body.email?.body?.trim())) throw ApiError.badRequest('An email needs both its subject and its text');
  let t;
  if (id) {
    t = await OutreachTemplate.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
    if (!t) throw ApiError.notFound('Template not found');
    Object.assign(t, data);
    await t.save();
  } else t = await OutreachTemplate.create({ ...data, tenantId: ctx.tenantId, createdBy: ctx.userId });
  await audit(ctx, id ? 'outreach.template_update' : 'outreach.template_create', { entity: 'OutreachTemplate', entityId: t._id, summary: `${id ? 'Updated' : 'Added'} the customer message template "${t.name}"` });
  changed(ctx);
  return view(t);
}

export async function removeTemplate(ctx, id) {
  const t = await OutreachTemplate.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!t) throw ApiError.notFound('Template not found');
  t.deletedAt = new Date();
  t.deletedBy = ctx.userId;
  await t.save();
  await audit(ctx, 'outreach.template_remove', { entity: 'OutreachTemplate', entityId: t._id, summary: `Removed the customer message template "${t.name}"` });
  changed(ctx);
}

export async function loadTemplate(ctx, id) {
  const t = await OutreachTemplate.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!t) throw ApiError.badRequest('Choose a message template');
  return t;
}
