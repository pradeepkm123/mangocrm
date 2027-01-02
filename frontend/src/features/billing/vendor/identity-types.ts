/**
 * The identity a tax invoice and a ledger print about a vendor, and the vendor's own "invoice details" in its portal
 * (backend: modules/billing-plus/identity-fields.js, modules/vendor-identity). A separate file beside ./types.ts so the screens that edit
 * these details do not depend on the vendor page's own types.
 */

/** What the vendor record keeps for its paper besides its name, address, city, phone, e-mail and contact person. Every one is optional text. */
export type VendorIdentity = {
  pincode?: string
  /** A second phone, printed after the first. */
  phone2?: string
  cin?: string
  /** The Udyam registration number. */
  udyam?: string
  /** The terms and conditions printed on the vendor's invoices (may start with "E.& O.E."). */
  invoiceTerms?: string
  /** The city or state in "Subject to ... jurisdiction only". */
  jurisdiction?: string
  /** The bank line typed for the paper (bank name, account number, IFSC as the vendor wants them printed). Free text: never read from the saved bank account. */
  invoiceBankLine?: string
}

/** The details a vendor's business administrator may change itself (PATCH /portal/vendor/invoice-details): nothing else, a key outside this list is refused. */
export const VENDOR_SELF_FIELDS = ['company', 'address', 'city', 'contactPerson', 'phone', 'email', 'pincode', 'phone2', 'cin', 'udyam', 'invoiceTerms', 'jurisdiction', 'invoiceBankLine'] as const
export type VendorSelfField = (typeof VENDOR_SELF_FIELDS)[number]

/**
 * GET /portal/vendor/invoice-details. `canEdit`: this login may change the details (the business administrator). Every detail is text ('' when
 * empty). `gstin`, `pan` and `state` are shown but changed only by the company's staff; `pan` is read from the GSTIN when none is saved.
 */
export type VendorInvoiceDetails = Record<VendorSelfField, string> & { canEdit: boolean; name: string; gstin: string; pan: string; state: string }
/** The body of the PATCH: only the details to change; '' clears one. */
export type VendorInvoiceDetailsPatch = Partial<Record<VendorSelfField, string>>

/** The words a screen uses for each detail. */
export const VENDOR_DETAIL_LABEL: Record<VendorSelfField, string> = {
  company: 'Company name (printed on invoices)', address: 'Address', city: 'City', contactPerson: 'Contact person', phone: 'Phone', email: 'E-mail',
  pincode: 'PIN code', phone2: 'Second phone', cin: 'CIN', udyam: 'Udyam number', invoiceTerms: 'Terms printed on your invoices',
  jurisdiction: 'Jurisdiction (city or state)', invoiceBankLine: 'Bank line printed on your invoices',
}

// ---- the shapes, as the server checks them (backend utils/identity-patterns.js); the server checks again, so these only save a round trip ----
export const IDENTITY_SHAPE = {
  pincode: { re: /^[1-9][0-9]{5}$/, message: 'Enter a 6-digit PIN code that does not start with 0, like 600001' },
  altPhone: { re: /^\+?[0-9\s-]{6,20}$/, message: 'Enter a valid phone number' },
  pan: { re: /^[A-Z]{5}[0-9]{4}[A-Z]$/, message: 'Enter a valid PAN: 5 letters, 4 digits and 1 letter, like ABCDE1234F' },
  cin: { re: /^[LU][0-9]{5}[A-Z]{2}[0-9]{4}[A-Z]{3}[0-9]{6}$/, message: 'Enter the 21-character CIN, like U12345TN2010PTC123456' },
  udyam: { re: /^UDYAM-[A-Z]{2}-[0-9]{2}-[0-9]{7}$/, message: 'Enter the Udyam number like UDYAM-TN-00-0000000' },
} as const
export type IdentityShape = keyof typeof IDENTITY_SHAPE

/** null when the text is empty (nothing is printed for it) or has the right shape, else what to say. PAN, CIN and Udyam are read in capitals. */
export function identityProblem(kind: IdentityShape, raw: string | undefined): string | null {
  const t = (raw || '').trim()
  if (!t) return null
  const text = kind === 'pincode' || kind === 'altPhone' ? t : t.toUpperCase()
  return IDENTITY_SHAPE[kind].re.test(text) ? null : IDENTITY_SHAPE[kind].message
}

/** The PAN inside a GSTIN (its characters 3 to 12); '' for anything that is not 15 characters. */
export function panOfGstin(gstin: string | undefined): string {
  const g = (gstin || '').trim().toUpperCase()
  return g.length === 15 ? g.slice(2, 12) : ''
}

/** null when the PAN is empty or fine; the wrong shape, or a PAN that is not the one inside the GSTIN, gets its words. */
export function panProblem(pan: string | undefined, gstin: string | undefined): string | null {
  const shape = identityProblem('pan', pan)
  if (shape) return shape
  const p = (pan || '').trim().toUpperCase()
  const part = panOfGstin(gstin)
  return p && part && p !== part ? `Does not match the GSTIN (its PAN part is ${part})` : null
}
