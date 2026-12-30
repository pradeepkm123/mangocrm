import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { CATEGORIES, CHANNELS, PURPOSES, FOLLOWUP_KINDS, OUTCOMES } from './model.js';
import { FIELD_KEYS } from './fields.js';

const { id, optId, str, optStr, ymd } = fields;
const channel = z.enum(CHANNELS);
const yesNo = z.enum(['yes', 'no']).nullable();
/** true / false in JSON, or 'true' / 'false' in a query string. */
const flag = z.union([z.boolean(), z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1')]).optional();

/** The customer list's filters (a query string, a saved group, a campaign audience). */
const shape = {
  q: optStr(100),
  dealerId: optId, distributorId: optId,
  city: optStr(80), district: optStr(80), state: optStr(80),
  brand: optStr(80), model: optStr(120),
  boughtFrom: ymd.optional(), boughtTo: ymd.optional(),
  warranty: z.enum(['active', 'ending', 'ended', 'none']).optional(),
  openService: flag,
  inactiveMonths: z.coerce.number().int().min(1).max(120).optional(),
  kind: z.enum(['residential', 'commercial', 'unset']).optional(),
  source: z.enum(['customer', 'retail']).optional(),
  tag: optStr(40),
};
export const filters = z.object({
  ...shape,
  consent: z.object({ channel, purpose: z.enum(PURPOSES), value: z.enum(['yes', 'no', 'unknown']) }).optional(),
  campaign: z.object({ id, who: z.enum(['got', 'replied', 'no_reply']).optional() }).optional(),
}).strict();

const consentQuery = z.string().regex(/^(whatsapp|sms|email)\.(service|promo)\.(yes|no|unknown)$/).optional();
const campaignQuery = z.string().regex(/^[a-f0-9]{24}(\.(got|replied|no_reply))?$/).optional();

/** GET /outreach/contacts: the filters flat in the query string. */
export const listQuery = z.object({
  ...shape,
  groupId: optId,
  consent: consentQuery,
  campaign: campaignQuery,
  sort: z.enum(['name', 'recent', 'purchase']).optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
}).transform(({ consent, campaign, ...q }) => ({
  ...q,
  ...(consent ? { consent: { channel: consent.split('.')[0], purpose: consent.split('.')[1], value: consent.split('.')[2] } } : {}),
  ...(campaign ? { campaign: { id: campaign.split('.')[0], who: campaign.split('.')[1] || 'got' } } : {}),
}));

export const audience = z.object({
  groupId: optId,
  filters: filters.optional(),
  contactIds: z.array(id).max(5000).optional(),
  label: optStr(120),
});

export const contactUpdate = z.object({
  kind: z.enum(['residential', 'commercial']).nullable().optional(),
  district: optStr(80).nullable(),
  notes: optStr(1000).nullable(),
});

const consentBody = {
  channels: z.array(channel).min(1, 'Choose a channel').max(3),
  purposes: z.array(z.enum(PURPOSES)).min(1, 'Choose service or promotional messages').max(2),
  value: yesNo,
  how: optStr(200),
};
export const prefs = z.object(consentBody);
export const bulkConsent = z.object({ ...consentBody, audience, how: str(200).min(3, 'Say how they agreed (at purchase, on a form, by phone…)') }).refine((b) => b.value !== 'yes' || b.how, { message: 'Say how they agreed', path: ['how'] });

export const group = z.object({ name: str(80).min(2, 'Name the group'), filters });

const field = z.enum(FIELD_KEYS);
export const template = z.object({
  name: str(80).min(2, 'Name the template'),
  category: z.enum(CATEGORIES),
  purpose: z.enum(PURPOSES).optional(),
  sms: z.object({ text: optStr(1000), dltTemplateId: optStr(40) }).optional(),
  email: z.object({ subject: optStr(200), body: optStr(5000) }).optional(),
  whatsapp: z.object({ numberId: optId, templateId: optId, fields: z.array(field).max(20).optional() }).nullable().optional(),
});

const campaignBody = z.object({
  name: optStr(120),
  templateId: id,
  channels: z.array(channel).min(1, 'Choose at least one channel').max(3),
  rule: z.enum(['each', 'first']).optional(),
  audience,
  event: z.object({ date: z.string().datetime({ offset: true }).optional().or(z.literal('').transform(() => undefined)), place: optStr(200) }).optional(),
  when: z.enum(['now', 'later']).optional(),
  scheduledAt: z.string().datetime({ offset: true }).optional(),
});
export const campaign = campaignBody;
export const campaignList = z.object({ status: z.enum(['scheduled', 'sending', 'sent', 'stopped']).optional() });
export const campaignGet = z.object({
  result: z.enum(['queued', 'sent', 'failed', 'skipped', 'delivered', 'read', 'replied']).optional(),
  channel: channel.optional(),
  q: optStr(100),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export const analytics = z.object({
  range: z.enum(['today', 'week', 'month', 'quarter', 'year', 'custom']).optional(),
  from: ymd.optional(), to: ymd.optional(),
});

const pair = z.object({ name: str(60).min(1, 'Name the parameter'), value: str(500) });
export const settings = z.object({
  promoDefault: z.enum(['ask', 'send']).optional(),
  smsMonthlyLimit: z.coerce.number().int().min(0).max(1_000_000).optional(),
  emailMonthlyLimit: z.coerce.number().int().min(0).max(1_000_000).optional(),
  ratePerMinute: z.coerce.number().int().min(1).max(300).optional(),
  contactPhone: optStr(30),
  sms: z.object({
    enabled: z.boolean().optional(),
    url: z.string().trim().max(500).optional(),
    method: z.enum(['GET', 'POST']).optional(),
    format: z.enum(['form', 'json']).optional(),
    params: z.array(pair).max(20).optional(),
    headers: z.array(pair).max(10).optional(),
    senderId: optStr(20),
    entityId: optStr(40),
    successText: optStr(60),
    apiKey: z.string().trim().max(500).nullable().optional(), // '' or absent: keep; null: remove
  }).optional(),
});
export const channelTest = z.object({ channel: z.enum(['sms', 'email']), to: str(160).min(3, 'Enter where to send the test') });

const rule = (timing) => z.object({
  enabled: z.boolean(),
  ...timing,
  assigneeId: optId,
  templateId: optId,
  channels: z.array(channel).max(3).optional(),
});
export const automations = z.object({
  installation: rule({ days: z.coerce.number().int().min(0).max(90) }),
  maintenance: rule({ months: z.coerce.number().int().min(1).max(36) }),
  feedback: rule({ days: z.coerce.number().int().min(0).max(60) }),
  warranty_end: rule({ days: z.coerce.number().int().min(1).max(180) }),
});

export const followUpList = z.object({
  tab: z.enum(['due', 'upcoming', 'done', 'all']).optional(),
  mine: flag,
  assigneeId: z.union([id, z.literal('none')]).optional(),
  kind: z.enum(FOLLOWUP_KINDS).optional(),
  q: optStr(100),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});
export const followUp = z.object({ contactId: id, dueOn: ymd, title: str(160).min(2, 'Say what the follow-up is for'), assigneeId: optId, note: optStr(1000) });
export const followUpUpdate = z.object({ dueOn: ymd.optional(), title: optStr(160), assigneeId: optId });
export const followUpDone = z.object({
  outcome: z.enum(OUTCOMES),
  note: optStr(1000),
  next: z.object({ dueOn: ymd, title: optStr(160), assigneeId: optId }).optional(),
});
export const followUpCancel = z.object({ note: optStr(500) });

// Public page
export const rsvp = z.object({ answer: z.enum(['attending', 'not_attending', 'interested']), guests: z.coerce.number().int().min(1).max(50).optional() });
export const enquiry = z.object({ text: str(1000).min(3, 'Write what you would like to know') });
export const stop = z.object({ channel: z.enum(['all', ...CHANNELS]), scope: z.enum(['promo', 'all']) });
