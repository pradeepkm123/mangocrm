/**
 * Product barcodes and specifications (brief §6).
 *
 * A barcode that is all digits and 8, 12 or 13 long (or 14 starting with 0) is read as an EAN-8 (or a
 * UPC-E), UPC-A, EAN-13 (or GTIN-14) and its last digit must be the check digit of the others; anything
 * else is Code 128 text, 4 to 48 printable characters. A barcode is kept, compared and looked up in one form (normalBarcode), so the
 * code typed from the box and the code a scanner sends are the same; in capitals (barcodeKey) it is also what makes two
 * products' barcodes one, and a code that is right as an EAN-8 and as a UPC-E is found as either (barcodeKeys). Specifications are { name, value }
 * pairs, written in one CSV column as "Resolution: 4 MP; Lens: 2.8 mm" and read back the same way.
 */
import { escapeRegex } from './query.js';

export const GTIN = { 8: 'EAN-8', 12: 'UPC-A', 13: 'EAN-13' };

/** The check digit the digits before it call for: weights 3 and 1 from the right, up to the next ten. */
export function checkDigit(body) {
  let sum = 0;
  for (let i = 0; i < body.length; i += 1) sum += Number(body[body.length - 1 - i]) * (i % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10;
}

/**
 * A barcode in the one form it is kept and looked up in. A number that is a GTIN with a right check
 * digit is kept as its shortest form: typed as printed under the bars ("8 901234 567890",
 * "890-1234-56789-0") it loses its spaces and hyphens; a GTIN-14 or an EAN-13 that starts with 0 is the
 * EAN-13 or UPC-A after it, and a UPC-E the UPC-A it stands for (the same GTIN: a scanner may send
 * either). Anything else, a numbered label such as "2024-0001" too, is only trimmed (Code 128 text).
 */
export function normalBarcode(code) {
  const s = String(code ?? '').trim();
  const digits = s.replace(/[\s-]/g, '');
  if (!/^\d+$/.test(digits)) return s;
  return gtinForm(digits) || s;
}

/** Digits that are a GTIN with a right check digit, in the form normalBarcode keeps; '' when they are not one. */
function gtinForm(digits) {
  let d = digits;
  if (d.length === 14 && d[0] === '0') d = d.slice(1);
  if (d.length === 13 && d[0] === '0') d = d.slice(1);
  if (!GTIN[d.length]) return '';
  const last = Number(d.at(-1));
  if (checkDigit(d.slice(0, -1)) === last) return d;
  // A UPC-E (eight digits, number system 0 or 1) that is no EAN-8: the UPC-A it stands for.
  if (d.length === 8 && (d[0] === '0' || d[0] === '1') && checkDigit(upcABody(d)) === last) return `${upcABody(d)}${last}`;
  return '';
}

/** The 11 digits before the check digit of the UPC-A a UPC-E (8 digits, number system 0 or 1) stands for. */
function upcABody(e) {
  const [ns, a, b, c, d, f, g] = e;
  if (g <= '2') return `${ns}${a}${b}${g}0000${c}${d}${f}`;
  if (g === '3') return `${ns}${a}${b}${c}00000${d}${f}`;
  if (g === '4') return `${ns}${a}${b}${c}${d}00000${f}`;
  return `${ns}${a}${b}${c}${d}${f}0000${g}`;
}

/**
 * The UPC-E forms (8 digits) a UPC-A can be written as, the inverse of upcABody: its zeros are
 * suppressed in one of four ways (the manufacturer ends 000/100/200 and the item is 00xxx; it ends 00 and
 * the item is 000xx; it ends 0 and the item is 0000x; the item is 0000x with x from 5 to 9). A UPC-A can
 * fit more than one way.
 */
function upcEForms(a) {
  const ns = a[0];
  const m = a.slice(1, 6);
  const p = a.slice(6, 11);
  const check = a[11];
  const out = [];
  if ('012'.includes(m[2]) && m.slice(3) === '00' && p.slice(0, 2) === '00') out.push(`${ns}${m[0]}${m[1]}${p.slice(2)}${m[2]}${check}`);
  if (m.slice(3) === '00' && p.slice(0, 3) === '000') out.push(`${ns}${m.slice(0, 3)}${p.slice(3)}3${check}`);
  if (m[4] === '0' && p.slice(0, 4) === '0000') out.push(`${ns}${m.slice(0, 4)}${p[4]}4${check}`);
  if (p.slice(0, 4) === '0000' && p[4] >= '5') out.push(`${ns}${m}${p[4]}${check}`);
  return out;
}

/** Why a barcode (in its kept form, normalBarcode) is refused, or '' when it is fine. */
export function barcodeProblem(code) {
  const s = String(code ?? '');
  // Excel shows a long number as 8.90123E+12 and saves that text: the barcode itself is lost.
  if (/^\d+(\.\d+)?E\+\d+$/i.test(s)) return `A spreadsheet turned this barcode into a number (${s}): format the column as Text and type the barcode again`;
  if (/^\d+$/.test(s) && GTIN[s.length]) {
    const last = Number(s.at(-1));
    const want = checkDigit(s.slice(0, -1));
    if (last === want) return '';
    // Eight digits starting with 0 or 1 may be a UPC-E, whose check digit is its UPC-A's.
    if (s.length === 8 && (s[0] === '0' || s[0] === '1')) {
      const upcE = checkDigit(upcABody(s));
      if (last === upcE) return '';
      return `Not a valid EAN-8 or UPC-E barcode: its last digit (the check digit) should be ${want === upcE ? want : `${want} for an EAN-8 or ${upcE} for a UPC-E`}. Check the number.`;
    }
    return `Not a valid ${GTIN[s.length]} barcode: its last digit (the check digit) should be ${want}. Check the number.`;
  }
  // Fourteen digits starting with 0 are a GTIN-14 (a right one is kept as the EAN-13 or UPC-A after the 0).
  if (/^0\d{13}$/.test(s)) return `Not a valid GTIN-14 barcode: its last digit (the check digit) should be ${checkDigit(s.slice(0, -1))}. Check the number.`;
  if (s.length < 4 || s.length > 48) return 'A barcode has 4 to 48 characters';
  if (!/^[\x20-\x7E]+$/.test(s)) return 'A barcode has only letters, digits, spaces and keyboard symbols';
  return '';
}

/**
 * A number a spreadsheet may have cut the leading zeros off (a UPC-A left with 11 or 10 digits, an EAN-8
 * or UPC-E with 7 or 6): what to say about it, or '' when it is not one.
 */
export function lostZero(code) {
  const s = String(code ?? '');
  const want = { 6: 8, 7: 8, 10: 12, 11: 12 }[s.length];
  if (!want || !/^\d+$/.test(s)) return '';
  const whole = s.padStart(want, '0');
  if (barcodeProblem(whole)) return '';
  return `This looks like the barcode ${whole} with its leading ${want - s.length === 1 ? '0' : 'zeros'} cut off by a spreadsheet: format the column as Text and type the barcode again`;
}

/**
 * A barcode as products are compared and looked up: its kept form (normalBarcode) in capitals, so "abc-1"
 * and "ABC-1" are one barcode (a camera reads letters as capitals). '' when there is none. Products keep
 * it, with its other readings', as `barcodeKeys`, under the company's unique index.
 */
export function barcodeKey(code) {
  const s = normalBarcode(code);
  return s ? s.toUpperCase() : '';
}

/**
 * The other way the same number reads, in its kept form. A code that is right as an EAN-8 and as a UPC-E
 * is kept as the EAN-8, yet a scanner may send the UPC-A the UPC-E stands for; and a UPC-A that can be
 * squeezed into a UPC-E which is also a right EAN-8 may be what is kept. [] when the code reads one way.
 */
export function otherReadings(code) {
  const s = normalBarcode(code);
  if (!/^\d+$/.test(s) || (s[0] !== '0' && s[0] !== '1')) return [];
  if (s.length === 8) {
    const last = Number(s[7]);
    return checkDigit(s.slice(0, 7)) === last && checkDigit(upcABody(s)) === last ? [`${upcABody(s)}${last}`] : [];
  }
  if (s.length === 12 && checkDigit(s.slice(0, 11)) === Number(s[11])) return upcEForms(s).filter((e) => checkDigit(e.slice(0, 7)) === Number(e[7]));
  return [];
}

/**
 * Every key a code can be found under: its own, then its other readings'. [] when there is no code. A
 * product keeps all of them (`barcodeKeys`, under the company's unique index), so two products that share
 * any one reading of a number cannot both exist, however they were saved.
 */
export function barcodeKeys(code) {
  const own = barcodeKey(code);
  return own ? [...new Set([own, ...otherReadings(code).map(barcodeKey)])] : [];
}

/**
 * The conditions (to be OR'ed, on products) under which a product answers a code: kept under one of its
 * keys; or written with no keys at all (by a server older than the keys, or while the pass that keys
 * products had failed: services/barcode-keys.service.js, which keys it later) and carrying the code as
 * its barcode, in any case. [] when there is no code.
 */
export function barcodeBranches(code) {
  const keys = barcodeKeys(code);
  if (!keys.length) return [];
  return [{ barcodeKeys: { $in: keys } }, { barcodeKeys: { $exists: false }, barcode: new RegExp(`^${escapeRegex(normalBarcode(code))}$`, 'i') }];
}

/**
 * Of products that were found by `keys` (barcodeKeys of a code), the one that holds it first (it has its
 * keys: the one a clash left without keys, services/barcode-keys.service.js, comes after), then the one
 * kept under the code's own form. `rows` are read with their `barcodeKeys`.
 */
export function closestReading(rows, keys) {
  const keyed = (r) => (r.barcodeKeys?.length ? 0 : 1);
  const rank = (r) => { const i = keys.indexOf(barcodeKey(r.barcode)); return i < 0 ? keys.length : i; };
  return [...rows].sort((a, b) => keyed(a) - keyed(b) || rank(a) - rank(b))[0] || null;
}

/**
 * What to tell someone whose barcode text had its hyphens or spaces taken out because the digits are a
 * valid barcode number (a numbered label such as "2024-0004" is also a valid EAN-8, 20240004), or ''.
 * `typed` is the text as sent, `kept` what normalBarcode made of it. Worded in the present tense: the same
 * sentence is shown on an import's preview (nothing saved yet), on its result and on the saved product.
 */
export function barcodeNote(typed, kept) {
  const t = String(typed ?? '').trim();
  if (!kept || kept === t || !/[\s-]/.test(t) || !/^\d+$/.test(t.replace(/[\s-]/g, ''))) return '';
  const digits = t.replace(/[\s-]/g, '').length;
  const kind = digits === 8 && kept.length === 12 ? 'UPC-E' : digits === 14 ? 'GTIN-14' : GTIN[digits] || 'barcode';
  const what = /-/.test(t) ? (/\s/.test(t) ? 'hyphens and spaces' : 'hyphens') : 'spaces';
  return `This barcode is kept as ${kept}: the digits of "${t}" are a valid ${kind} number, so the ${what} are taken out. To keep it as typed, add a letter to it (for example "L-${t}").`;
}

/**
 * The specifications column of a product CSV → [{ name, value }]. A part without a colon is a name with
 * no value; one too long for a name (a sentence about the product) is kept under "Details".
 */
export function parseSpecs(text) {
  const out = [];
  const details = [];
  for (const part of String(text ?? '').split(';')) {
    const i = part.indexOf(':');
    const s = i < 0 ? { name: part.trim(), value: '' } : { name: part.slice(0, i).trim(), value: part.slice(i + 1).trim() };
    if (!s.name && !s.value) continue;
    if (i < 0 && s.name.length > 60) details.push(s.name);
    else out.push(s);
  }
  if (details.length) out.push({ name: 'Details', value: details.join(', ') });
  return out;
}

/** [{ name, value }] → "Resolution: 4 MP; Lens: 2.8 mm" (the CSV column, read back by parseSpecs). */
export const specsText = (specs) => (specs || []).map((s) => (s.value ? `${s.name}: ${s.value}` : s.name)).join('; ');
