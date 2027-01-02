import { Tenant } from '../../models/index.js';
import { asCompany } from '../../utils/tenantContext.js';
import { GST_STATES, GSTIN_FORMAT, gstinProblem, stateOfGstin } from '../serviceops/gstin.js';

/**
 * The one place that turns records (the company, a vendor, a customer or a document's customer snapshot) into the identity
 * that is PRINTED: on the supplier-format invoice (InvoiceSheet `seller`, `billedTo`, `shippedTo`) and in the header of a
 * ledger (LedgerSheet `owner`, `party`). The PDF only draws what this returns; it never decides what an address is.
 *
 * Every builder below returns a pair `{ sheet, ledger }`:
 *   sheet  = SheetParty (SheetSeller for the company and a vendor, which also carry `cin` and `udyam`)
 *            { name, addressLines, stateName, stateCode, gstin, pan?, phones?, email?, cin?, udyam? }
 *   ledger = LedgerIdentity { name, addressLines, email, phones, gstin }
 * The text is kept as typed (upper/lower case, spelling). Nothing is guessed: a state, a PAN or a GSTIN that the record does
 * not carry stays empty.
 */

const text = (v) => (v == null ? '' : String(v).trim());

/** Characters 3 to 12 of a GSTIN (its PAN), or '' when the GSTIN does not have the PAN pattern. */
export function panOf(gstin) {
  const g = text(gstin).toUpperCase();
  return /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]{3}$/.test(g) ? g.slice(2, 12) : '';
}

/**
 * The state as it is printed: { stateName, stateCode }.
 *  1. a GSTIN that has the GSTIN shape and a known state: the code is its first two digits, the name is the GST_STATES name of that code;
 *  2. else the typed state: when it is the name of a GST state (any case), the GST_STATES name and the code of that state (a state
 *     with two codes, Andhra Pradesh 28 and 37 or Dadra and Nagar Haveli and Daman and Diu 25 and 26, gets the later, current one);
 *  3. else the typed text as it is with no code, or nothing at all ('' and '') when nothing was typed.
 */
export function stateInfo(gstin, stateText) {
  const g = text(gstin).toUpperCase();
  if (GSTIN_FORMAT.test(g) && GST_STATES[g.slice(0, 2)]) return { stateName: GST_STATES[g.slice(0, 2)], stateCode: g.slice(0, 2) };
  const typed = text(stateText);
  if (!typed) return { stateName: '', stateCode: '' };
  const key = typed.toLowerCase().replace(/\s+/g, ' ');
  const code = Object.keys(GST_STATES).filter((c) => GST_STATES[c].toLowerCase() === key).sort().pop();
  return code ? { stateName: GST_STATES[code], stateCode: code } : { stateName: typed, stateCode: '' };
}

/**
 * THE one rule for the kind of GST between two parties (design B.7): compare the state NAMES that the two GSTINs' first two digits
 * give (so 28 and 37 are one state), never the free-text states of the records.
 * true = inter-state (IGST), false = the same state (CGST + SGST), null = cannot be told because a GSTIN is missing, malformed or its
 * state is unknown. The caller refuses with its own plain words on null; it never guesses.
 */
export function interStateOf(sellerGstin, buyerGstin) {
  const a = text(sellerGstin).toUpperCase();
  const b = text(buyerGstin).toUpperCase();
  if (gstinProblem(a) || gstinProblem(b)) return null;
  const sa = stateOfGstin(a);
  const sb = stateOfGstin(b);
  if (!sa || !sb) return null;
  return sa !== sb;
}

/** The digits that tell two ways of writing one phone number apart from two numbers: '+91 98765 43210' = '9876543210'. */
const phoneKey = (p) => {
  const d = String(p).replace(/\D+/g, '');
  return d.length > 10 ? d.slice(-10) : d;
};

/** The phone numbers of a record, as typed, without the empty ones and without a number listed twice. */
export function phonesOf(...values) {
  const seen = new Set();
  const out = [];
  for (const v of values) {
    const p = text(v);
    const k = phoneKey(p);
    if (!p || !k || seen.has(k)) continue;
    seen.add(k);
    out.push(p);
  }
  return out;
}

/**
 * The printed address lines of a record { address, city, state, pincode }: the address text split on new lines, trimmed, empty
 * lines dropped; then one line `City - PIN` (the city, else the state) when a PIN exists and is not already in the address text.
 * A record with a city but no PIN gets the city as a line of its own when the address text does not name it.
 */
export function addressLines(rec = {}) {
  const lines = text(rec.address).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const all = lines.join(' ').toLowerCase();
  const pin = text(rec.pincode);
  const city = text(rec.city);
  const place = city || text(rec.state);
  if (pin) {
    if (!all.includes(pin.toLowerCase())) {
      // An address whose last line is just the city ("Sample City") gets that line turned into "Sample City - 600010", not the city twice.
      if (place && lines.length && lines[lines.length - 1].toLowerCase() === place.toLowerCase()) lines.pop();
      lines.push(place ? `${place} - ${pin}` : pin);
    }
  } else if (city && !all.includes(city.toLowerCase())) {
    lines.push(city);
  }
  return lines;
}

/** Keeps a key only when it has a value (the printed line of CIN, PAN, Udyam is made of the parts that exist). */
const only = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== '' && v != null));

function build({ name, address, city, state, pincode, gstin, pan, phones, email, cin, udyam }) {
  const g = text(gstin).toUpperCase();
  const lines = addressLines({ address, city, state, pincode });
  const st = stateInfo(g, state);
  const sheet = { name, addressLines: lines, stateName: st.stateName, stateCode: st.stateCode, gstin: g, ...only({ pan: text(pan).toUpperCase() || panOf(g), email: text(email), cin: text(cin), udyam: text(udyam) }), phones };
  const ledger = { name, addressLines: lines, email: text(email), phones, gstin: g };
  return { sheet, ledger };
}

/**
 * The company's own identity (what the supplier-format invoice and the ledgers print for the company): the legal name (else the
 * short name), the address (+ the State - PIN line), the state and its code, phones (phone, second phone), e-mail, GSTIN, PAN
 * (as saved, else taken from the GSTIN), CIN and Udyam number. Read as the company, so a distributor's or a dealer's own request
 * (a partner's copy of a company sale) reads the same record.
 * @returns {Promise<{ sheet: object, ledger: object }>}
 */
export async function tenantIdentity(ctx) {
  const t = await asCompany(() => Tenant.findById(ctx.tenantId).lean());
  const s = t?.settings || {};
  return build({
    name: text(s.legalName) || text(t?.name), address: s.address, state: s.state, pincode: s.pincode,
    gstin: s.gstin, pan: s.pan, phones: phonesOf(s.phone, s.altPhone), email: s.email, cin: s.cin, udyam: s.udyam,
  });
}

/**
 * A vendor's identity (its own paper, and the header of its ledger): the company name (else the name), the address (+ City - PIN),
 * the state and code, phones (phone, second phone), e-mail, GSTIN, PAN (as saved, else from the GSTIN), CIN and Udyam number.
 * Works on a Vendor document or a plain object.
 */
export function vendorIdentity(vendor) {
  const v = vendor || {};
  return build({
    name: text(v.company) || text(v.name), address: v.address, city: v.city, state: v.state, pincode: v.pincode,
    gstin: v.gstin, pan: v.pan, phones: phonesOf(v.phone, v.phone2), email: v.email, cin: v.cin, udyam: v.udyam,
  });
}

/**
 * A customer's identity, from a Customer or from a document's `customerSnapshot`: the company (else the name), the address (+ City -
 * PIN when the record has them), the state and code, phone and WhatsApp (the "MOB : a / b" line), e-mail, GSTIN. No PAN is printed
 * for a customer. `{ ship: true }` takes the shipping address when there is one (else the billing address).
 */
export function customerIdentity(customer, { ship = false } = {}) {
  const c = customer || {};
  const shipping = ship && text(c.shippingAddress); // the city and PIN of a customer belong to its billing address, not to a shipping address typed as text
  const { sheet, ledger } = build({
    name: text(c.company) || text(c.name), address: shipping ? c.shippingAddress : c.address, city: shipping ? '' : c.city, state: c.state, pincode: shipping ? '' : c.pincode,
    gstin: c.gstin, phones: phonesOf(c.phone, c.whatsapp), email: c.email,
  });
  delete sheet.pan; // a customer's PAN is not on the invoice
  return { sheet, ledger };
}
