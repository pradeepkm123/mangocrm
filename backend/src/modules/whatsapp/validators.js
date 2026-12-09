import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { LEAD_STAGES, LEAD_PRIORITIES } from '../../config/permissions.js';
import { VISIBILITY } from './config.js';

const { id, optId, str, optStr, ymd } = fields;
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM');
const metaId = z.string().trim().regex(/^\d{5,25}$/, 'Meta IDs are numbers (copy them from the Meta app dashboard)');
const optMetaId = metaId.optional().or(z.literal('').transform(() => undefined));

export const settings = z.object({
  accessToken: z.string().trim().max(1000).optional().or(z.literal('').transform(() => undefined)),
  appSecret: z.string().trim().max(200).optional().or(z.literal('').transform(() => undefined)),
  graphVersion: z.string().trim().regex(/^v\d{1,2}\.\d$/, 'Use a version like v21.0').optional(),
  defaultCountryCode: z.string().trim().regex(/^[1-9]\d{0,3}$/, 'Country code digits, e.g. 91').optional(),
  chatVisibility: z.enum(VISIBILITY).optional(),
  bulkMonthlyLimit: z.coerce.number().int().min(0, 'Use 0 or more').max(1_000_000).optional(),
  templateMonthlyLimit: z.coerce.number().int().min(0, 'Use 0 or more').max(1_000_000).optional(),
  // Main WhatsApp Business Account: numbers use it unless they have their own. '' clears it.
  wabaId: metaId.or(z.literal('')).optional(),
});

const auto = z.object({
  welcome: z.object({ enabled: z.boolean(), text: optStr(1000) }).optional(),
  away: z.object({ enabled: z.boolean(), text: optStr(1000), days: z.array(z.number().int().min(0).max(6)).max(7), from: hhmm, to: hhmm }).optional(),
  keywords: z.array(z.object({ keyword: str(40).min(1), reply: str(1000).min(1) })).max(30).optional(),
});

const numberBase = {
  label: str(60).min(1, 'Give the number a name, e.g. Sales'),
  phoneNumberId: optMetaId,
  wabaId: optMetaId,
  displayNumber: optStr(30),
  enabled: z.boolean().optional(),
  access: z.enum(['everyone', 'selected']).optional(),
  memberIds: z.array(id).max(500).optional(),
  autoLead: z.boolean().optional(),
  defaultAssigneeId: optId,
  branchIds: z.array(id).max(50).optional(), // branches it serves; empty = all
  auto: auto.optional(),
};
export const number = { create: z.object(numberBase), update: z.object(numberBase).partial() };

export const threadList = z.object({
  numberId: id.optional(), tab: z.enum(['new', 'open', 'mine', 'unassigned', 'closed', 'all']).optional(), q: optStr(80),
  labelId: id.optional(), assigneeId: z.union([id, z.literal('none')]).optional(), unread: z.enum(['1', 'true']).optional(),
  // A lead's chats: linked to the lead, or with this phone number (either matches when both are given).
  leadId: id.optional(), phone: optStr(24),
  page: z.coerce.number().optional(), limit: z.coerce.number().optional(),
});
export const threadGet = z.object({ before: id.optional(), after: id.optional(), limit: z.coerce.number().optional() });
export const threadStart = z.object({ numberId: id, phone: z.string().trim().min(6).max(24), name: optStr(120), leadId: optId });
export const threadUpdate = z.object({
  status: z.enum(['open', 'closed']).optional(),
  labelIds: z.array(id).max(20).optional(),
  assigneeId: optId,
  // Everyone handling the chat, main person first ([] = nobody).
  handlerIds: z.array(id).max(10).refine((a) => new Set(a).size === a.length, 'Each person once').optional(),
  leadId: optId,
}).refine((v) => Object.keys(v).length > 0, 'Nothing to update');

export const send = z.object({
  text: z.string().trim().max(4096).optional(),
  fileId: id.optional(),
  replyToId: id.optional(),
  // headerFileId: the photo for a template with a photo header (default: the template's own photo).
  template: z.object({ templateId: id, params: z.array(str(1000)).max(20).default([]), headerParams: z.array(str(60)).max(1).default([]), headerFileId: optId }).optional(),
}).refine((v) => v.text || v.fileId || v.template, 'Write a message, attach a file or pick a template');

export const note = z.object({ text: str(4000).min(1, 'Write the note') });

export const lead = z.object({
  title: z.enum(['', 'Mr.', 'Ms.', 'Mrs.', 'Miss', 'Dr.', 'M/s.']).optional(),
  firstName: str(80).min(1, 'First name is required'),
  lastName: optStr(80),
  company: optStr(140),
  email: fields.optEmail,
  location: optStr(200),
  source: optStr(60),
  interest: optStr(140),
  value: fields.rupees.optional(),
  priority: z.enum(LEAD_PRIORITIES).optional(),
  stage: z.enum(LEAD_STAGES).optional(),
  followUp: ymd.optional().or(z.literal('').transform(() => undefined)),
  assigneeId: optId,
  note: optStr(5000),
  allowDuplicate: z.boolean().optional(),
});

export const label = { create: z.object({ name: str(40).min(1), color: z.string().regex(/^#[0-9a-f]{6}$/i).optional() }) };
label.update = label.create.partial();
export const quick = { create: z.object({ title: str(40).min(1, 'Give it a short name'), body: str(2000).min(1, 'Write the reply') }) };
quick.update = quick.create.partial();

const tplName = z.string().trim().regex(/^[a-z0-9_]{1,512}$/, 'Lower-case letters, numbers and _ only, e.g. order_update');
const button = z.discriminatedUnion('type', [
  z.object({ type: z.literal('QUICK_REPLY'), text: str(25).min(1) }),
  z.object({ type: z.literal('URL'), text: str(25).min(1), url: z.string().trim().url().max(2000).refine((u) => u.startsWith('https://'), 'Use an https:// link') }),
  z.object({ type: z.literal('PHONE_NUMBER'), text: str(25).min(1), phone: z.string().trim().regex(/^\+[1-9]\d{6,14}$/, 'Phone with + and country code') }),
]);
const templateBase = {
  name: tplName,
  language: z.string().trim().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/, 'Language code like en, en_US, hi, ta'),
  category: z.enum(['MARKETING', 'UTILITY', 'AUTHENTICATION']),
  // Top of the message: nothing, a heading (text, one blank allowed) or a photo (JPG/PNG, up to 5 MB).
  headerFormat: z.enum(['NONE', 'TEXT', 'IMAGE']).optional(),
  headerText: optStr(60),
  headerExample: optStr(60),
  headerFileId: optId,
  body: str(1024).min(1, 'Write the message'),
  examples: z.array(str(200)).max(20).default([]),
  footer: optStr(60),
  buttons: z.array(button).max(3).default([]),
};
export const template = {
  create: z.object({ ...templateBase, numberId: optId, submit: z.boolean().default(true) }).refine((v) => !v.submit || v.numberId, { message: 'Choose the number (its WhatsApp account) to submit to', path: ['numberId'] }),
  update: z.object(templateBase),
  submit: z.object({ numberId: id }),
  list: z.object({ numberId: id.optional(), status: z.enum(['approved', 'pending', 'rejected', 'draft', 'all']).optional(), fresh: z.enum(['1', 'true']).optional(), library: z.enum(['1', 'true']).optional() }),
  sync: z.object({ wabaId: optMetaId }),
};

const mapping = z.array(z.object({ kind: z.enum(['field', 'text']), field: optStr(60), text: optStr(1000), fallback: optStr(200) })).max(20);
const audience = z.object({
  source: z.enum(['leads', 'customers', 'csv', 'paste', 'campaign']),
  stages: z.array(z.enum(LEAD_STAGES)).max(10).optional(),
  priorities: z.array(z.enum(LEAD_PRIORITIES)).max(3).optional(),
  sources: z.array(str(60)).max(30).optional(),
  assigneeId: optId,
  tag: optStr(40),
  city: optStr(80),
  pasted: z.string().max(200_000, 'Paste at most 5,000 lines').optional(),
  csvFileId: optId,
  csvName: optStr(200),
  campaignId: optId,
  who: z.enum(['no_reply', 'read_no_reply', 'failed', 'all']).optional(),
});
// kind 'template' (default) sends an approved template; 'text' sends free text, only inside 24-hour windows.
const campaignBase = {
  numberId: id,
  kind: z.enum(['template', 'text']).default('template'),
  templateId: id.optional(),
  text: z.string().trim().max(4096).optional(),
  headerFileId: optId, // photo-header templates: another photo than the template's own
  mapping: mapping.default([]),
  audience,
};
const messageChosen = (v) => (v.kind === 'text' ? Boolean(v.text) : Boolean(v.templateId));
export const campaign = {
  preview: z.object(campaignBase),
  create: z.object({
    ...campaignBase,
    name: optStr(120),
    ratePerMinute: z.coerce.number().int().min(1).max(120).optional(),
    when: z.enum(['now', 'later']).default('now'),
    scheduledAt: z.coerce.date().optional(),
  })
    .refine(messageChosen, { message: 'Choose an approved template or write the message', path: ['templateId'] })
    .refine((v) => v.when !== 'later' || v.scheduledAt, { message: 'Pick the date and time to send', path: ['scheduledAt'] }),
  test: z.object({ numberId: id, templateId: id.optional(), text: z.string().trim().max(4096).optional(), phone: z.string().trim().min(6).max(24), params: z.array(str(1000).min(1)).max(20).default([]), headerFileId: optId })
    .refine((v) => v.templateId || v.text, { message: 'Choose a template or write the message', path: ['templateId'] }),
  list: z.object({ status: z.enum(['scheduled', 'sending', 'sent', 'stopped', 'cancelled']).optional() }),
  get: z.object({ result: z.enum(['all', 'replied', 'read', 'delivered', 'noreply', 'readnoreply', 'failed', 'skipped', 'failedskipped', 'queued', 'added']).optional(), q: optStr(60), page: z.coerce.number().optional(), limit: z.coerce.number().optional() }),
};

export const optOut = { create: z.object({ phone: z.string().trim().min(6).max(24), note: optStr(200) }), list: z.object({ q: optStr(30), page: z.coerce.number().optional() }) };
export const usage = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/).optional() });
export const people = z.object({ numberId: id });

