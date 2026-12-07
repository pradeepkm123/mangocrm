import { Lead, Customer, User } from '../../models/index.js';

/**
 * Phone numbers arrive in many shapes (+91 98400 12345, 098400-12345, 9840012345). We store and
 * compare on the national number: digits only, Indian country code / trunk zero removed.
 */
export function normalizePhone(raw) {
  let d = String(raw || '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return d;
}

/** Display form for numbers we store on new records (keeps a leading + for foreign numbers). */
export function displayPhone(raw) {
  const n = normalizePhone(raw);
  if (n.length === 10) return n;
  return String(raw || '').trim().startsWith('+') ? `+${n}` : n;
}

/**
 * Regex that matches a stored phone whose digits end with the national number, whatever spaces,
 * dashes or prefixes were typed. Built from digits only, so it is safe to pass to MongoDB.
 */
export function phoneRegex(raw) {
  const n = normalizePhone(raw);
  if (n.length < 6) return null;
  return new RegExp(`${n.split('').join('[\\s-]*')}$`);
}

/**
 * Leads, customers (and optionally staff) whose phone or WhatsApp number matches. Tenant-wide on
 * purpose: duplicate detection must see records outside the caller's own scope.
 */
export async function findByPhone(ctx, raw, { leads = true, customers = true, staff = false, limit = 5 } = {}) {
  const rx = phoneRegex(raw);
  if (!rx) return [];
  const [ls, cs, us] = await Promise.all([
    leads ? Lead.find({ tenantId: ctx.tenantId, $or: [{ phone: rx }, { whatsapp: rx }] }).sort({ createdAt: -1 }).limit(limit).select('leadNo firstName lastName company phone stage assigneeId ownerId') : [],
    customers ? Customer.find({ tenantId: ctx.tenantId, $or: [{ phone: rx }, { whatsapp: rx }] }).sort({ createdAt: -1 }).limit(limit).select('name company phone address city') : [],
    staff ? User.find({ tenantId: ctx.tenantId, phone: rx }).limit(1).select('name phone') : [],
  ]);
  return [
    ...ls.map((l) => ({ kind: 'lead', id: String(l._id), label: `#${l.leadNo} ${[l.firstName, l.lastName].filter(Boolean).join(' ')}`, company: l.company, phone: l.phone, stage: l.stage, doc: l })),
    ...cs.map((c) => ({ kind: 'customer', id: String(c._id), label: c.name, company: c.company, phone: c.phone, address: [c.address, c.city].filter(Boolean).join(', '), doc: c })),
    ...us.map((u) => ({ kind: 'staff', id: String(u._id), label: u.name, phone: u.phone, doc: u })),
  ];
}

/** Strip the Mongoose document before sending matches to a client. */
export const publicMatch = ({ doc: _doc, ...m }) => m;
