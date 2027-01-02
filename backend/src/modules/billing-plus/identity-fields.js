import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { PIN_RE, CIN_RE, UDYAM_RE, IDENTITY_MESSAGES } from '../../utils/identity-patterns.js';

/**
 * The zod pieces of a vendor's printed identity: what its tax invoice and its ledger print about it (PIN code, second phone, CIN, Udyam
 * number, the terms, the jurisdiction and the bank line typed for the paper). One place, used twice:
 *   - the company's staff form (billing-plus/validators.js `vendorBase` spreads `vendorIdentityShape`), and
 *   - the vendor's own "invoice details" (modules/vendor-identity), through `vendorSelfEdit` (a strict allow-list).
 *
 * A piece accepts its text, or '' (spaces only too) to clear it: a cleared detail comes out as '' and the record keeps nothing for it.
 * Every piece is optional (a field that is left out is not touched). A value that fails says why in plain words, not 'Invalid input'.
 * The shapes are in utils/identity-patterns.js; the PAN, GSTIN, state, bank and credit of a vendor are NOT here: only staff change those.
 */
const { phone, email } = fields;

/** The text, or '' to clear it; a union's failure speaks with the words of the first member, not with 'Invalid input'. */
const clearText = (schema) => z.preprocess(
  (v) => (typeof v === 'string' && !v.trim() ? '' : v),
  z.union([schema, z.literal('')], { error: (iss) => (iss.code === 'invalid_union' ? iss.errors?.[0]?.[0]?.message : undefined) }),
).optional();
const upper = (re, message) => z.string().trim().toUpperCase().regex(re, message);
const text = (max, what) => clearText(z.string().trim().max(max, `${what} can be at most ${max} characters`));

/** The identity boxes a vendor's paper needs beyond its name, address, city, phone, e-mail and contact person (which the form already has). */
export const vendorIdentityShape = {
  pincode: clearText(z.string().trim().regex(PIN_RE, IDENTITY_MESSAGES.pincode)),
  phone2: clearText(phone),
  cin: clearText(upper(CIN_RE, IDENTITY_MESSAGES.cin)),
  udyam: clearText(upper(UDYAM_RE, IDENTITY_MESSAGES.udyam)),
  invoiceTerms: text(1000, 'The terms'),
  jurisdiction: text(80, 'The jurisdiction'),
  invoiceBankLine: text(200, 'The bank line'),
};

/**
 * What a vendor's business administrator may change itself, and nothing else (modules/vendor-identity): the details printed on its
 * invoices. GSTIN, PAN, state, bank account, credit, status and the company's notes are the company's; a request that names any of them is
 * refused by the route before this schema runs (a key outside this list is a 400, not quietly ignored).
 */
export const VENDOR_SELF_FIELDS = ['company', 'address', 'city', 'contactPerson', 'phone', 'email', 'pincode', 'phone2', 'cin', 'udyam', 'invoiceTerms', 'jurisdiction', 'invoiceBankLine'];
export const vendorSelfEdit = z.object({
  company: text(140, 'The company name'),
  address: text(500, 'The address'),
  city: text(80, 'The city'),
  contactPerson: text(100, 'The contact person'),
  phone: clearText(phone),
  email: clearText(email),
  ...vendorIdentityShape,
});
