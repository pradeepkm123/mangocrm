import { dmy, inr, plain, tallyDate } from '../billing-plus/pdf-kit.js';

/**
 * The LedgerSheet (design B.3 and B.11): one server-made JSON that the screen and the PDF both draw, in two styles:
 *   'tally'   picture 91, "Ledger Account": two-sided (To/By, Debit and Credit columns), closing balance on the smaller side
 *   'account' picture 90, "Account Ledger": Date, Type, Vch/Bill No, Account, Debit, Credit, running Balance with Dr/Cr
 * and three books (whose copy it is):
 *   'seller'  a sale is Dr, a receipt Cr (the company's copy of a customer, distributor or dealer; the partner's copy)
 *   'vendor'  the vendor's own books: its sale to the company is Dr, the company's payment and note Cr
 *   'company' the company's books of a vendor: a purchase is Cr, a payment and note Dr
 *
 * `buildLedgerSheet` is a PURE function: it reads nothing. The reader (service.js, and trade.js of the partner ledger) finds the
 * records and hands over an opening balance and the entries; this file decides side, column, Dr/Cr, labels, running balance, totals,
 * the two-sided closing block and the column widths, and formats every string (the browser and the PDF add nothing).
 * All money is integer paise.
 */

/** The largest ledger a sheet will carry (a longer period is refused: "Choose a shorter period"). */
export const MAX_ENTRIES = 5000;
/** The longest "Account" / particulars text of a row (the PDF shrinks a long one and clips it; the sheet keeps it to this). */
export const PARTICULARS_MAX = 40;
/** Cuts a text to `max` characters, ending in "..." when it was cut. */
export function clipText(value, max = PARTICULARS_MAX) {
  const t = String(value ?? '');
  return t.length <= max ? t : `${t.slice(0, max - 3).trimEnd()}...`;
}

const IST_OFFSET = 330 * 6e4;
/** The India calendar day of a moment, 'YYYY-MM-DD'. */
const istDay = (d) => new Date(new Date(d).getTime() + IST_OFFSET).toISOString().slice(0, 10);

const text = (v) => (v == null ? '' : String(v).trim());
const sideOf = (signed) => (signed > 0 ? 'Dr' : signed < 0 ? 'Cr' : null);

/** Which kinds are on the debit (left) side in each book; every other kind is on the credit side. */
const DEBIT_KINDS = {
  seller: ['sale', 'debit_note'],
  vendor: ['purchase'],
  company: ['payment', 'debit_note', 'credit_note'],
};

/**
 * The three printed labels of an entry: [particulars, voucher type, voucher number].
 * `particulars` is the "Account" column of the account style; `label` is the words for the account the money went into (receiptLabel
 * or the vendor's own bank) and `number` the voucher text the reader chose (a document number, a payment reference...).
 */
function labelsOf(books, style, e) {
  const tally = style === 'tally';
  const no = text(e.number);
  const label = text(e.label);
  const pick = (t, a) => (tally ? t : a);
  switch (e.kind) {
    case 'sale':
    case 'purchase':
      if (books === 'company') return pick(['PURCHASES', 'Purchase', no], ['Purchases', 'Purchase', no]);
      return pick(['SALES', 'Sales', no], ['Sales', 'Sale', no]);
    case 'receipt':
      return pick([label || 'RECEIPT', 'Receipt', no], [label || 'RECEIPT', 'Rcpt', no]);
    case 'payment':
      if (books === 'company') return pick([label || 'PAYMENT', 'Payment', no], [label || 'PAYMENT', 'Payment', no]);
      return pick([label || 'RECEIPT', 'Receipt', no], [label || 'RECEIPT', 'Rcpt', no]);
    case 'credit_note':
      if (books === 'seller') return pick(['CREDIT NOTE', 'Credit Note', no], ['Credit Note', 'CrNt', no]);
      return pick(['CREDIT NOTE', 'Credit Note', no], ['Credit Note', 'Cr Nt', no]);
    case 'return':
      return pick(['SALES RETURN', 'Credit Note', no], ['Sales Return', 'CrNt', no]);
    case 'shortage':
      return pick(['SHORTAGE', 'Credit Note', no], ['Shortage', 'CrNt', no]);
    case 'debit_note':
      return pick(['DEBIT NOTE', 'Debit Note', no], ['Debit Note', 'Dr Nt', no]);
    default:
      return pick([(label || 'ADJUSTMENT').toUpperCase(), 'Journal', no], [label || 'Adjustment', 'Jrnl', no]);
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// the account style's column widths (B.3.3)
// ---------------------------------------------------------------------------------------------------------------------------------

/** Widths of the characters an amount cell can hold, Helvetica, in thousandths of the type size (Helvetica-Bold differs in "r"). */
const GLYPH = { '.': 278, ',': 278, ' ': 278, '-': 333, D: 722, C: 722, r: 333 };
const GLYPH_BOLD_R = 389;
function widthPt(s, bold, size) {
  let w = 0;
  for (const ch of String(s)) w += ch >= '0' && ch <= '9' ? 556 : ch === 'r' && bold ? GLYPH_BOLD_R : (GLYPH[ch] ?? 556);
  return (w * size) / 1000;
}
const MM = 25.4 / 72;
/** The fixed columns of picture 90, in mm: Date, Type, Vch/Bill No, Account, Debit, Credit, Balance (188 mm in all). */
const BASE_MM = [20, 17, 29, 59, 21, 21, 21];
const TABLE_MM = 188;
const ACCOUNT_MIN_MM = 40;
/** The widest an amount column may grow: the Account column keeps at least 40 mm. */
const AMOUNT_MAX_MM = Math.min(30, Math.floor(((TABLE_MM - 66 - ACCOUNT_MIN_MM) / 3) * 2) / 2);

/**
 * Column widths for the account style. When the widest amount string (plus 2.4 mm of room) needs more than 21 mm, the three amount
 * columns widen (in half millimetres, at most AMOUNT_MAX_MM) and the Account column narrows by the same total; the server decides
 * once so the PDF and the screen cannot disagree.
 * @param {Array<{ s: string, bold?: boolean }>} cells the strings of the three amount columns (8 pt)
 */
export function accountColumns(cells) {
  const widest = Math.max(0, ...cells.map((c) => widthPt(c.s, Boolean(c.bold), 8)));
  const need = widest * MM + 2.4;
  const amount = need > BASE_MM[4] ? Math.min(AMOUNT_MAX_MM, Math.ceil(need * 2) / 2) : BASE_MM[4];
  return [BASE_MM[0], BASE_MM[1], BASE_MM[2], TABLE_MM - 66 - 3 * amount, amount, amount, amount];
}

// ---------------------------------------------------------------------------------------------------------------------------------
// the builder
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * @typedef {object} RawEntry what the reader hands over for each line of the account (one receipt = one entry)
 * @property {string} id the record's id (staff sheets); a portal sheet prints 'r1', 'r2'... instead
 * @property {Date|string|number} at the moment the entry is dated (its India day is the printed date)
 * @property {Date|string|number} [createdAt] when it was saved (ties on one day keep this order)
 * @property {'sale'|'receipt'|'credit_note'|'return'|'shortage'|'debit_note'|'purchase'|'payment'|'adjustment'} kind
 * @property {number} amount positive integer paise; the side comes from the kind and the books
 * @property {string} [number] the voucher text: a document number, a bill number, a payment reference ('' = none)
 * @property {string} [label] for a receipt or payment: the words for the account the money went into
 * @property {{ kind: 'invoice'|'purchase'|'payment', id: string }|null} [link] staff sheets only
 *
 * @param {object} input
 * @param {'tally'|'account'} input.style
 * @param {'seller'|'vendor'|'company'} input.books
 * @param {object} input.owner LedgerIdentity of whose books these are (printed on top)
 * @param {object} input.party LedgerIdentity of the account holder
 * @param {{ from: string|null, to: string }} input.period plain 'YYYY-MM-DD' days; `from` null = from the beginning
 * @param {number} input.opening the balance at the start in THIS book's direction: positive = Dr, negative = Cr
 * @param {RawEntry[]} input.entries
 * @param {boolean} [input.portal] a partner's or a vendor's sheet: ids are 'r1'... and no entry carries a link
 * @returns the LedgerSheet of design B.3
 */
export function buildLedgerSheet({ style, books, owner, party, period, opening = 0, entries = [], portal = false }) {
  if (style !== 'tally' && style !== 'account') throw new TypeError(`Unknown ledger style: ${style}`);
  if (!DEBIT_KINDS[books]) throw new TypeError(`Unknown ledger books: ${books}`);
  const tally = style === 'tally';
  const money = (paise) => ({ paise, text: tally ? inr(paise) : plain(paise) });
  const dr = DEBIT_KINDS[books];

  const rows = entries
    .map((e, i) => ({ e, i, day: istDay(e.at), made: +new Date(e.createdAt || e.at) }))
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0) || a.made - b.made || a.i - b.i);

  let signed = opening;
  let debitSum = 0;
  let creditSum = 0;
  let previousDay = null;
  const out = rows.map(({ e, day }, n) => {
    const side = dr.includes(e.kind) ? 'Dr' : 'Cr';
    const amount = Math.max(0, Math.round(e.amount || 0));
    if (side === 'Dr') { signed += amount; debitSum += amount; } else { signed -= amount; creditSum += amount; }
    const [words, voucherType, voucherNo] = labelsOf(books, style, e);
    const particulars = clipText(words);
    const bal = sideOf(signed);
    const entry = {
      id: portal ? `r${n + 1}` : String(e.id),
      date: day,
      dateText: tally ? tallyDate(day) : dmy(day),
      showDate: tally ? day !== previousDay : true,
      side,
      kind: e.kind,
      particulars,
      voucherType,
      voucherNo,
      debit: side === 'Dr' ? money(amount) : null,
      credit: side === 'Cr' ? money(amount) : null,
      balance: money(Math.abs(signed)),
      balanceSide: bal,
      balanceText: tally ? '' : `${plain(Math.abs(signed))}${bal ? ` ${bal}` : ''}`,
      link: portal ? null : e.link || null,
    };
    previousDay = day;
    return entry;
  });

  const openSide = sideOf(opening);
  const closeSide = sideOf(signed);
  const totals = { debit: money(debitSum), credit: money(creditSum) };
  const from = period.from || null;
  const to = period.to;
  const label = tally
    ? (from ? `${tallyDate(from)} to ${tallyDate(to)}` : `Up to ${tallyDate(to)}`)
    : (from ? `From  ${dmy(from)} To ${dmy(to)}` : `Up to ${dmy(to)}`);

  let twoSided = null;
  if (tally) {
    const debitTotal = Math.max(opening, 0) + debitSum;
    const creditTotal = Math.max(-opening, 0) + creditSum;
    twoSided = {
      opening: opening === 0 ? null : { side: openSide, amount: money(Math.abs(opening)) },
      debitTotal: money(debitTotal),
      creditTotal: money(creditTotal),
      // Debits over credits: the balance is "By Closing Balance" in the Credit column; credits over debits: "To Closing Balance" in Debit.
      closingRow: debitTotal === creditTotal ? null : { word: debitTotal > creditTotal ? 'By' : 'To', amount: money(Math.abs(debitTotal - creditTotal)) },
      grand: money(Math.max(debitTotal, creditTotal)),
    };
  }

  const result = {
    version: 1,
    style,
    books,
    title: tally ? 'Ledger Account' : 'Account Ledger',
    owner,
    party,
    period: { from, to, label },
    opening: {
      amount: money(Math.abs(opening)),
      side: openSide,
      dateText: from ? (tally ? tallyDate(from) : dmy(from)) : '',
      text: tally ? '' : `Opening Balance : ${plain(Math.abs(opening))}${openSide ? ` ${openSide}` : ''}`,
    },
    entries: out,
    totals,
    closing: {
      amount: money(Math.abs(signed)),
      side: closeSide,
      text: tally ? '' : `Closing Balance : ${plain(Math.abs(signed))}${closeSide ? ` ${closeSide}` : ''}`,
    },
    twoSided,
    empty: opening === 0 && out.length === 0,
  };
  if (!tally) {
    const cells = [
      ...out.flatMap((e) => [e.debit, e.credit].filter(Boolean).map((m) => ({ s: m.text }))),
      ...out.map((e) => ({ s: e.balanceText })),
      { s: totals.debit.text, bold: true },
      { s: totals.credit.text, bold: true },
    ];
    result.columns = { mm: accountColumns(cells) };
  }
  return result;
}

/** The balance the sheet ends on, signed in the book's direction (positive = Dr): what a test or a cross-check compares. */
export function signedClosing(sheet) {
  const c = sheet.closing;
  return c.side === 'Cr' ? -c.amount.paise : c.amount.paise;
}

/** The balance the sheet starts from, signed in the book's direction (positive = Dr). */
export function signedOpening(sheet) {
  const o = sheet.opening;
  return o.side === 'Cr' ? -o.amount.paise : o.amount.paise;
}
