import { ApiError } from '../../utils/errors.js';
import { asCompany } from '../../utils/tenantContext.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { panPartOfGstin } from '../../utils/identity-patterns.js';
import { stateOfGstin } from '../serviceops/gstin.js';
import { Vendor } from '../billing-plus/model.js';
import { VENDOR_SELF_FIELDS } from '../billing-plus/identity-fields.js';
import { me, tellStaff } from '../partners/common.js';
import { partnerCan } from '../partners/staff.js';

/**
 * A vendor's own "invoice details": the details its tax invoice and its ledger print about it (company name, address, city, PIN code,
 * phones, e-mail, contact person, CIN, Udyam number, the terms, the jurisdiction and the bank line typed for the paper).
 *
 *   GET   /portal/vendor/invoice-details    every vendor login that may see Orders or Money: the details, and whether this login may change them
 *   PATCH /portal/vendor/invoice-details    the vendor's business administrator ("Team: change", users.manage; the rule is in partners/staff.js)
 *
 * What the vendor may change is the fixed list VENDOR_SELF_FIELDS and nothing else. Its GSTIN, PAN and state (the company's input tax
 * credit depends on them), its bank account and credit (they move money), its status, the company's notes and its opening balance stay
 * with the company's staff, who change them in the vendor's form. A request that names any other key is refused, not quietly ignored
 * (`onlyTheseDetails`, before the schema strips it). The vendor record is found from the login, never from the request; it is written as
 * the company (asCompany) because the partner guard lets a vendor read its own record and write none (partners/scopes.js).
 *
 * Every change is audited as `portal.profile.update` with the NAMES of what changed, never their text (the bank line is free text somebody
 * may paste an account number into), and the company's staff who edit vendors are told; a changed bank line says so plainly, because a
 * changed bank line is how a payment goes to the wrong account. The company never pays to a typed bank line: it pays to the bank
 * account saved on the vendor record by staff. Invoices already made keep the details they printed (their own snapshot).
 */

const LABEL = {
  company: 'company name', address: 'address', city: 'city', contactPerson: 'contact person', phone: 'phone', email: 'e-mail', pincode: 'PIN code',
  phone2: 'second phone', cin: 'CIN', udyam: 'Udyam number', invoiceTerms: 'terms on invoices', jurisdiction: 'jurisdiction', invoiceBankLine: 'bank line on invoices',
};
const SELECT = ['name', 'gstin', 'pan', 'state', ...VENDOR_SELF_FIELDS].join(' ');
const text = (x) => (x == null ? '' : String(x));

/** The request refused when it names a detail that is not this vendor's to change (400: a key outside the list is never silently dropped). */
export function onlyTheseDetails(req, _res, next) {
  const body = req.body;
  if (body == null || typeof body !== 'object' || Array.isArray(body)) return next(ApiError.badRequest('Send the details to change, like { "address": "..." }'));
  const extra = Object.keys(body).filter((k) => !VENDOR_SELF_FIELDS.includes(k));
  if (!extra.length) return next();
  return next(ApiError.badRequest(
    `These cannot be changed here: ${extra.slice(0, 6).join(', ')}. GSTIN, PAN, state, bank account and credit are changed by the company: ask them.`,
    { fieldErrors: Object.fromEntries(extra.slice(0, 6).map((k) => [k, 'Changed by the company, not here'])) },
  ));
}

/** What the screen gets: the details to edit, and the ones that only the company changes, shown. */
function view(ctx, v) {
  const out = { canEdit: partnerCan(ctx.partner, 'users.manage'), name: v.name || '' };
  for (const k of VENDOR_SELF_FIELDS) out[k] = text(v[k]);
  return {
    ...out,
    // Shown, not editable: the company's staff change them. The PAN is read from the GSTIN when none is saved, as the paper prints it.
    gstin: text(v.gstin), pan: text(v.pan) || panPartOfGstin(v.gstin), state: text(v.state) || stateOfGstin(v.gstin) || '',
  };
}

export async function getInvoiceDetails(ctx) {
  const p = me(ctx, 'vendor');
  // Read as the vendor itself: the partner guard narrows the Vendor model to its own row, so another vendor's is not reachable.
  const v = await Vendor.findOne({ tenantId: ctx.tenantId, _id: p.vendorId }).select(SELECT).lean();
  if (!v) throw ApiError.notFound('Your record was not found. Ask the company.');
  return view(ctx, v);
}

/** Changes the details named in `input` (already checked by `vendorSelfEdit`); '' clears one. A detail that says what it already said is not a change. */
export async function updateInvoiceDetails(ctx, input) {
  const p = me(ctx, 'vendor');
  const keys = VENDOR_SELF_FIELDS.filter((k) => input && Object.prototype.hasOwnProperty.call(input, k) && input[k] !== undefined);
  if (!keys.length) throw ApiError.badRequest('Send at least one detail to change');
  const changed = [];
  const v = await asCompany(async () => {
    const doc = await Vendor.findOne({ tenantId: ctx.tenantId, _id: p.vendorId });
    if (!doc) throw ApiError.notFound('Your record was not found. Ask the company.');
    for (const k of keys) {
      const next = text(input[k]);
      if (text(doc[k]) === next) continue;
      doc.set(k, next || undefined);
      changed.push(k);
    }
    if (changed.length) await doc.save();
    return doc;
  });
  if (changed.length) {
    const what = changed.map((k) => LABEL[k]).join(', ');
    const bank = changed.includes('invoiceBankLine');
    await audit(ctx, 'portal.profile.update', {
      entity: 'Vendor', entityId: v._id, summary: `${ctx.userName} changed the details printed on ${v.name}'s invoices (${what})`,
      changes: Object.fromEntries(changed.map((k) => [k, 'changed'])), // the names only: no text, and never the bank line's
    });
    await tellStaff(ctx.tenantId, 'vendors.edit', {
      type: 'vendor.profile',
      title: bank ? `${v.name} changed its bank line on invoices` : `${v.name} changed its invoice details`,
      body: `${ctx.userName} changed: ${what}.${bank ? ` Check the bank line with ${v.name} before paying into any account: payments go to the bank account saved on the vendor, not to this line.` : ''}`,
      link: `/billing?tab=vendors&vendor=${v._id}`,
    });
    emitToTenant(ctx.tenantId, 'changed', { entity: 'vendors' });
  }
  return view(ctx, v.toObject());
}
