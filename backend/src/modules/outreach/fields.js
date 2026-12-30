import { Tenant } from '../../models/index.js';
import env from '../../config/env.js';
import { sign } from '../../utils/crypto.js';

/** The fields a template can use, with what each is filled with. */
export const FIELDS = {
  name: 'Customer name',
  first_name: 'First name',
  product: 'Product (the latest bought, or the follow-up’s)',
  serial: 'Serial number',
  warranty_end: 'Warranty end date',
  service_date: 'Last service date',
  company: 'Your company name',
  contact: 'Your contact number',
  event_date: 'Event date (invitations)',
  event_place: 'Event place (invitations)',
  link: 'The person’s own page: reply, enquire or stop messages',
};
export const FIELD_KEYS = Object.keys(FIELDS);

const day = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' }) : '');
const when = (d) => (d ? new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }) : '');
export const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || '';

/** The company's name and phone, for {company} and {contact}. */
export async function companyInfo(ctx, settings = {}) {
  const t = await Tenant.findById(ctx.tenantId).select('name settings.phone').lean();
  return { name: t?.name || 'us', phone: String(settings.contactPhone || t?.settings?.phone || '').trim() };
}

/** The signed link of one message: /c/<message id>.<signature> (short enough for an SMS). */
export const tokenFor = (tenantId, messageId) => `${messageId}.${sign(`outreach:${tenantId}:${messageId}`).slice(0, 22)}`;
export const pageUrl = (tenantId, messageId) => `${env.APP_URL}/c/${tokenFor(tenantId, messageId)}`;

/**
 * A person's values for the fields. `about` (a follow-up's product or serial) wins over their latest
 * product; an empty value stays empty, so the caller can refuse a message that needs it.
 */
export function valuesFor(contact, { company, event, about, link }) {
  const p = about?.serial ? (contact.products || []).find((x) => x.serial === about.serial) || about : contact.products?.[0] || {};
  return {
    name: contact.name || '',
    first_name: firstName(contact.name),
    product: about?.product || p.name || '',
    serial: about?.serial || p.serial || '',
    warranty_end: day(about?.warrantyEndsAt || p.warrantyEndsAt),
    service_date: day(contact.lastServiceAt),
    company: company.name,
    contact: company.phone,
    event_date: when(event?.date),
    event_place: event?.place || '',
    link: link || '',
  };
}

/** The fields a text uses ({name} …), in order, without repeats. */
export const usedFields = (text) => [...new Set([...String(text || '').matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1]).filter((k) => FIELD_KEYS.includes(k)))];

/** Fill a text; { text } or { missing: field } when a field it uses has no value for this person. */
export function render(text, values) {
  for (const k of usedFields(text)) if (!String(values[k] ?? '').trim()) return { missing: k };
  return { text: String(text || '').replace(/\{([a-z_]+)\}/g, (m, k) => (FIELD_KEYS.includes(k) ? String(values[k]) : m)) };
}
