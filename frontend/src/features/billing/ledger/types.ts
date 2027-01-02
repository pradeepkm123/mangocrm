/**
 * The LedgerSheet: one server-made JSON for both ledger styles (design B.3).
 *
 * The server formats every string (dates, Indian or plain amounts, Dr/Cr words, period labels); the paper in the browser and the PDF add
 * nothing and re-format nothing. Switching the style is one new GET with `?style=`.
 */

/** Dr = the books' owner is owed, Cr = it owes. */
export type Side = 'Dr' | 'Cr'
/** tally = the two-sided "Ledger Account" (distributor, dealer); account = the boxed "Account Ledger" (vendor). */
export type LedgerStyle = 'tally' | 'account'
/**
 * seller: a sale is Dr, a receipt Cr (the company's copy of a distributor, dealer or customer; the partner's copy).
 * vendor: the vendor's own books (its sale to the company is Dr, the company's payment Cr).
 * company: the company's books of a vendor (a purchase is Cr, a payment Dr): the opposite of 'vendor'.
 */
export type LedgerBooks = 'seller' | 'vendor' | 'company'

/** Never negative; tally text '1,23,456.00', account text '123456.00'. */
export interface Money {
  paise: number
  text: string
}

/** `gstin` is printed only by the account style's small line; the tally letterhead prints name, address, e-mail and "MOB : a / b" for the party. */
export interface LedgerIdentity {
  name: string
  addressLines: string[]
  email: string
  phones: string[]
  gstin: string
}

export type EntryKind = 'sale' | 'receipt' | 'credit_note' | 'return' | 'shortage' | 'debit_note' | 'purchase' | 'payment' | 'adjustment'

export interface LedgerEntry {
  /** Staff sheets: the record's id; portal sheets: 'r1', 'r2'... (never an id of a company record). */
  id: string
  /** 'YYYY-MM-DD', the India day. */
  date: string
  /** Tally '20-Apr-26' (no zero padding); account '21-10-2026'. */
  dateText: string
  /** Tally: false when the row above is the same day; account: always true. */
  showDate: boolean
  /** Dr => 'To' and the Debit column; Cr => 'By' and the Credit column. */
  side: Side
  kind: EntryKind
  /** Tally 'SALES' | bank name or mode in capitals | 'CREDIT NOTE' | 'SALES RETURN' | 'SHORTAGE'; account 'Sales' | ... */
  particulars: string
  /** Tally 'Sales' | 'Receipt' | 'Credit Note'; account 'Sale' | 'Rcpt' | ... */
  voucherType: string
  /** '' when the record has none (a receipt prints its payment reference). */
  voucherNo: string
  debit: Money | null
  credit: Money | null
  balance: Money
  /** null when exactly 0. */
  balanceSide: Side | null
  /** Account style: '1200.00 Cr'; tally: ''. */
  balanceText: string
  /** Staff sheets only; null in every portal sheet; never printed. */
  link: { kind: 'invoice' | 'purchase' | 'payment'; id: string } | null
}

export interface LedgerSheet {
  version: 1
  style: LedgerStyle
  books: LedgerBooks
  title: 'Ledger Account' | 'Account Ledger'
  /** Tally: always the SELLER (the company; a distributor for its dealers). Account: the books' owner (the vendor for 'vendor', the company for 'company'). */
  owner: LedgerIdentity
  /** The account holder. */
  party: LedgerIdentity
  /** Label tally '1-Apr-26 to 31-Mar-27', account 'From  01-04-2026 To 31-03-2027'; 'to' may be a future day (a whole financial year). */
  period: { from: string | null; to: string; label: string }
  /** Account style: column widths in mm decided by the server (B.3.3): Date, Type, Vch/Bill No, Account, Debit, Credit, Balance. */
  columns?: { mm: number[] }
  /** Account text 'Opening Balance : 7.00 Dr' ('Opening Balance : 0.00' when zero, no side); tally ''. */
  opening: { amount: Money; side: Side | null; dateText: string; text: string }
  entries: LedgerEntry[]
  /** Entries only, the opening NOT included (picture 90's totals row). */
  totals: { debit: Money; credit: Money }
  /** Account text 'Closing Balance : 1160.00 Dr'. */
  closing: { amount: Money; side: Side | null; text: string }
  /** Tally only. */
  twoSided: null | {
    /** The row 'To|By Opening Balance'; null when 0. */
    opening: { side: Side; amount: Money } | null
    /** Opening (when Dr) + all debits (printed above the closing row). */
    debitTotal: Money
    /** Opening (when Cr) + all credits. */
    creditTotal: Money
    /** 'By' in the Credit column when debits exceed credits; 'To' in the Debit column otherwise; null when equal. */
    closingRow: { word: 'To' | 'By'; amount: Money } | null
    /** The equal final totals = max(debitTotal, creditTotal). */
    grand: Money
  }
  /** No opening and no entry: one line "No entries in this period". */
  empty: boolean
}
