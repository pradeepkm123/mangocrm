/**
 * The shapes of the identity numbers printed on a tax invoice and a ledger, and the plain words said when one is wrong. One place,
 * so the company's Settings, the vendor's own "invoice details" (modules/vendor-identity), the staff vendor form and the vendor's
 * invoice (e-way bill, IRN) all check the same thing the same way. Pure: imports nothing.
 *
 * Every check runs on the upper-cased, trimmed text (a PAN, CIN or Udyam number typed in small letters is kept in capitals).
 * The examples in the messages are made up.
 */
export const PIN_RE = /^[1-9][0-9]{5}$/; // 6 digits, the first is not 0
export const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/; // 5 letters, 4 digits, 1 letter
export const CIN_RE = /^[LU][0-9]{5}[A-Z]{2}[0-9]{4}[A-Z]{3}[0-9]{6}$/; // 21 characters
export const UDYAM_RE = /^UDYAM-[A-Z]{2}-[0-9]{2}-[0-9]{7}$/;
export const EWAY_RE = /^[0-9]{12}$/; // the e-way bill number
export const IRN_RE = /^[0-9a-fA-F]{64}$/; // the invoice reference number (IRN) of an e-invoice

export const IDENTITY_MESSAGES = {
  pincode: 'Enter a 6-digit PIN code that does not start with 0, like 600001',
  pan: 'Enter a valid PAN: 5 letters, 4 digits and 1 letter, like ABCDE1234F',
  cin: 'Enter the 21-character CIN, like U12345TN2010PTC123456',
  udyam: 'Enter the Udyam number like UDYAM-TN-00-0000000',
  eway: 'The e-way bill number has 12 digits',
  irn: 'The IRN has 64 letters and digits (0-9, a-f)',
};

/** The PAN inside a GSTIN: its characters 3 to 12 ('' for anything that is not a 15-character GSTIN). */
export const panPartOfGstin = (gstin) => {
  const g = String(gstin || '').trim().toUpperCase();
  return g.length === 15 ? g.slice(2, 12) : '';
};

/**
 * '' when the PAN and the GSTIN agree (or either is empty), else the PAN part of the GSTIN: the PAN of a company is characters 3 to 12
 * of its GSTIN. The same rule as the vendor form's (billing-plus/parties.js panMismatch), here for code that must not import a module.
 */
export const panDisagreement = (pan, gstin) => {
  const p = String(pan || '').trim().toUpperCase();
  const part = panPartOfGstin(gstin);
  return p && part && part !== p ? part : '';
};
export const panDisagreementMessage = (part) => `Does not match the GSTIN (its PAN part is ${part})`;
