/**
 * Transaction references: how two are compared and whether one fits its payment mode. A wrong format
 * is flagged for Finance, never refused: banks print references in more ways than any rule covers.
 *
 * - UPI: the 12-digit UTR / RRN the payer's bank gives (an app's own order id is not the bank's).
 * - Bank transfer: an IMPS RRN (12 digits), or a NEFT / RTGS UTR (16 to 22 letters and digits).
 * - Cheque: the 6-digit cheque number.
 * - Card: the approval code or RRN on the slip (4 to 30 letters and digits).
 * - A Razorpay payment id (`pay_` and 14 letters or digits) whatever the mode: it is looked up.
 */
export const RAZORPAY_ID = /^pay_[A-Za-z0-9]{14}$/;
const LABEL = /^(UTR|RRN|REF|REFNO|REFERENCE|TXN|TXNID|TRANSACTIONID|UPIREF|UPI|IMPS|NEFT|RTGS|CHQ|CHEQUE|CHQNO|NO)+/;

const FORMAT = {
  UPI: { test: (k) => /^\d{12}$/.test(k), hint: 'A UPI reference (UTR or RRN) is 12 digits. An app’s own transaction id is not the bank reference.' },
  'Bank transfer': { test: (k) => /^\d{12}$/.test(k) || (/^[A-Z0-9]{16,22}$/.test(k) && (k.match(/\d/g) || []).length >= 8), hint: 'An IMPS reference is 12 digits; a NEFT or RTGS UTR is 16 to 22 letters and digits.' },
  Cheque: { test: (k) => /^\d{6}$/.test(k), hint: 'A cheque number is 6 digits.' },
  Card: { test: (k) => /^[A-Z0-9]{4,30}$/.test(k), hint: 'A card slip’s approval code or RRN is 4 to 30 letters and digits.' },
};

const alnum = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * The reference as compared, its group in the company's register (null: not registered), and whether
 * it fits the mode. "UTR: 4123 5678 9012" and "412356789012" are the same reference.
 */
export function readReference(mode, reference) {
  const raw = String(reference || '').trim();
  if (!raw) return { key: null, group: null, ok: true, hint: null };
  if (RAZORPAY_ID.test(raw)) return { key: raw, group: 'razorpay', ok: true, hint: null };
  let key = alnum(raw);
  const f = FORMAT[mode];
  if (f && !f.test(key)) {
    // A label typed before the number ("UTR 4123…", "Chq no. 004512").
    const bare = key.replace(LABEL, '');
    if (bare && f.test(bare)) key = bare;
  }
  const group = mode === 'UPI' || mode === 'Bank transfer' ? 'bank' : mode === 'Cheque' ? 'cheque' : mode === 'Card' ? 'card' : null;
  const ok = f ? f.test(key) : true;
  return { key: key || null, group, ok, hint: ok ? null : f.hint };
}

/** The register's key: a cheque number belongs to the party that wrote it. */
export const registerKey = (r, partyId) => (r.group === 'cheque' ? `${partyId || '-'}:${r.key}` : r.key);
/** Card references are only compared within a payment: not registered (approval codes repeat). */
export const registered = (r) => Boolean(r.key) && ['bank', 'cheque', 'razorpay'].includes(r.group);

/** How a mode needs proof under the company's rule. */
export const needsProof = (proofFor, mode) => proofFor === 'all' || (proofFor === 'non_cash' && mode !== 'Cash');
/** A mode that should carry a reference. */
export const needsReference = (mode) => ['UPI', 'Bank transfer', 'Cheque', 'Card'].includes(mode);
