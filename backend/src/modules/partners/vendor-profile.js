import { ApiError } from '../../utils/errors.js';
import { asCompany } from '../../utils/tenantContext.js';
import { Vendor, vendorStatus } from '../billing-plus/model.js';
import { maskedNo } from '../billing-plus/parties.js';
import { defaultVendorLimit } from '../billing-plus/settings.js';
import { portalDocs, settleGuards } from '../billing-plus/vendor-docs.js';
import { partnerCan } from './staff.js';

/**
 * A vendor's own record, read only: what the company keeps of it, as the vendor sees it in the portal
 * (GET /portal/vendor/profile). Nothing here can be changed from the portal, and there is no route that does.
 *
 * Every field is listed below; the record itself is never passed on, so what is not listed does not leave:
 * the company's notes, the opening balance, the reason the company wrote when it held or blocked the vendor
 * (a note for staff: the staff dialog never says the vendor reads it, so the vendor is told the standing only
 * and asked to speak to the company), who changed the status and when, the warranty months, the encrypted
 * account number (never read: it is not selected), a document's file, its note and who added it.
 * The partner guard (scopes.js) holds the read to this vendor's own record, so another vendor's is never
 * reachable, whatever the request says.
 *
 * Who sees what: every vendor login sees its own company's details, standing and documents (the overview
 * and the account page are open to every role too). The credit terms and the bank details belong to the
 * money area, as the overview's credit tile does (staff.js trimVendorSummary): a role without "Money: see"
 * gets them as null.
 */
const FIELDS = [
  'name company contactPerson phone email address city state gstin pan brands creditDays creditLimit active status',
  'bank.holder bank.last4 bank.ifsc bank.bankName bank.branch bank.upiId',
  'documents._id documents.kind documents.number documents.expiresOn documents.guarded documents.addedAt',
].join(' ');

/** The bank account as the vendor sees it: the number masked to its last four digits, never whole. */
const bankOf = (b) => (!b || (!b.holder && !b.last4)
  ? null
  : { holder: b.holder || '', accountMasked: maskedNo(b.last4), ifsc: b.ifsc || '', bankName: b.bankName || '', branch: b.branch || '', upiId: b.upiId || '' });

export async function vendorProfile(ctx, now = new Date()) {
  const v = await Vendor.findOne({ tenantId: ctx.tenantId, _id: ctx.partner.vendorId }).select(FIELDS).lean();
  if (!v) throw ApiError.notFound('Your record was not found. Ask the company.');
  // Papers saved before the cheque mark existed are settled once, as the company (the portal cannot write).
  if ((v.documents || []).some((d) => d.guarded == null)) await asCompany(() => settleGuards(ctx.tenantId, v));
  const status = vendorStatus(v);
  const money = partnerCan(ctx.partner, 'money.view');
  const dflt = money && !(v.creditLimit > 0) ? await defaultVendorLimit(ctx) : 0;
  return {
    id: String(v._id),
    name: v.name, company: v.company || '', contactPerson: v.contactPerson || '', phone: v.phone || '', email: v.email || '',
    address: v.address || '', city: v.city || '', state: v.state || '',
    gstin: v.gstin || '', pan: v.pan || '', brands: v.brands || [],
    status,
    // Its limit is its own, else the company's starting limit for a vendor (procure/credit.js effectiveLimit).
    credit: money ? { days: v.creditDays || 0, limit: v.creditLimit > 0 ? v.creditLimit : dflt, isDefault: dflt > 0 } : null,
    bank: money ? bankOf(v.bank) : null,
    documents: portalDocs(v, now),
  };
}
