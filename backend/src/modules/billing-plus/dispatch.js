/**
 * "Dispatch and reference details" of a billing document (BillingDoc.dispatch): the boxes of the tax invoice's details grid that a
 * document has no field of its own for: the delivery note and its date, the terms of payment, the date of the reference, other
 * references, the buyer's order and its date, the dispatch document, transport, destination and the terms of delivery.
 *
 * They belong to invoices, delivery challans and credit notes. A quotation, a pro forma and a purchase bill have no such grid: what
 * is sent for them is ignored (not refused, so one form can serve every type). Every box is optional; a stored document never holds
 * an empty box (nothing typed = no key), and `dispatch` is missing altogether when nothing is typed.
 */
export const DISPATCH_TYPES = ['invoice', 'challan', 'credit_note'];

/** Boxes that hold text, and boxes that hold a plain day (yyyy-mm-dd, as typed: never a moment, so no time zone can move it). */
export const DISPATCH_TEXTS = ['deliveryNote', 'paymentTerms', 'otherReferences', 'buyerOrderNo', 'dispatchDocNo', 'dispatchedThrough', 'destination', 'termsOfDelivery'];
export const DISPATCH_DAYS = ['deliveryNoteDate', 'referenceDate', 'buyerOrderDate'];
export const DISPATCH_KEYS = [...DISPATCH_TEXTS, ...DISPATCH_DAYS];

/** The longest text each box keeps (the terms of delivery are a paragraph, the rest one line). */
export const DISPATCH_MAX = { termsOfDelivery: 500, default: 120 };
export const dispatchMax = (key) => DISPATCH_MAX[key] || DISPATCH_MAX.default;

const text = (v) => (v == null ? '' : String(v).trim());

/** Only the boxes that have something in them, as a plain object; `undefined` when none has. (`typed` may be a saved sub-document.) */
export function pickDispatch(typed) {
  const src = typed?.toObject ? typed.toObject() : typed;
  const out = {};
  for (const k of DISPATCH_KEYS) {
    const v = text(src?.[k]);
    if (v) out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * What a document of this type starts with. A type without the grid keeps nothing. A NEW invoice whose request does not mention the
 * terms of delivery at all starts with the company's own (Billing settings), so the box is never empty by accident; a request that
 * names the box, even empty, is the person's choice and is kept as it is (the editor starts a new invoice with the company's text in
 * the box, and a person who emptied it meant it).
 */
export function newDispatch(type, typed, settings) {
  if (!DISPATCH_TYPES.includes(type)) return undefined;
  const out = pickDispatch(typed) || {};
  const given = typed && typeof typed === 'object' && typed.termsOfDelivery != null;
  const usual = text(settings?.termsOfDelivery);
  if (type === 'invoice' && !given && usual) out.termsOfDelivery = usual;
  return Object.keys(out).length ? out : undefined;
}

/**
 * An edit: a box named in `typed` is set (or emptied when it is empty), a box not named keeps what is saved, and `null` empties
 * them all. Returns what the document now holds (`undefined` when nothing is left).
 */
export function mergeDispatch(current, typed) {
  if (typed === null) return undefined;
  const out = pickDispatch(current) || {};
  for (const k of DISPATCH_KEYS) {
    if (typed?.[k] === undefined) continue;
    const v = text(typed[k]);
    if (v) out[k] = v;
    else delete out[k];
  }
  return Object.keys(out).length ? out : undefined;
}
