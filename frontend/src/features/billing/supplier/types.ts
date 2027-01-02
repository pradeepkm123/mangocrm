/**
 * The supplier-format tax invoice as the server sends it (backend billing-plus/invoice-sheet.js `assembleSheet`).
 *
 * One JSON, made on the server. The PDF (pdf-supplier.js) and the paper in the browser (SupplierInvoice.tsx) only DRAW it: they
 * calculate nothing. Every amount is an integer in paise; every string is exactly what is printed (dates dd-mm-yyyy in India time,
 * 'Tamil Nadu (33)', the words). The paper turns paise into text with the Indian grouping and lays the text out; that is all.
 *
 * Keys are chosen so that a vendor's confidential-JSON walk never fires: `seller`, `billedTo`, `shippedTo`, never `buyer`.
 */

/** A picture on the paper. In the staff browser `url` or `dataUrl`; in a partner's or a vendor's browser `dataUrl` only. The paper uses `dataUrl` first, then `url`. */
export interface SheetImage {
  fileId?: string
  url?: string
  dataUrl?: string
}

export interface SheetParty {
  name: string
  /** Already split: one printed line each. The paper wraps a line that is too long and never cuts it. */
  addressLines: string[]
  /** As the GST state list names it ('' when unknown). */
  stateName: string
  /** '33' = the first two digits of the GSTIN, else the code of the state name; '' when unknown; never guessed. */
  stateCode: string
  /** '' for an unregistered party: the label prints with nothing after it. */
  gstin: string
  pan?: string
  phones?: string[]
  email?: string
}

export interface SheetSeller extends SheetParty {
  /** "CIN : ..." and "Udyam No.:..." print only when they exist. */
  cin?: string
  udyam?: string
  /** Optional; at most 46 pt tall, left of the name. */
  logo?: SheetImage
}

export interface SheetLine {
  sn: number
  name: string
  /** Printed under the name, in italics, one printed line for each line of the text. */
  description?: string
  /** '' prints nothing. */
  hsn: string
  box?: string
  /** Printed with 2 decimals. */
  qty: number
  /** 'Pcs.' */
  unit: string
  /** Per unit, before the discount (paise). */
  price: number
  discountPct?: number
  /** The taxable value of the line (paise): after the line's discount, before the charges, the discount after tax and GST. */
  amount: number
  /** Not printed in the table. */
  gstRate: number
}

/**
 * kind: 'charge' = an "other charge", 'tax' = a GST row, 'discount' = the extra discount (taken off after tax), 'roundoff'.
 * `label` is the WHOLE printed text with its prefix: "Add : IGST @ 18.00 %", "Add : CGST @ 9.00 %", "Add : Freight", "Less : Discount",
 * "Add : Rounded Off (+)", "Less : Rounded Off (-)". The paper prints it as it is (it only places the pieces in the columns of the reference)
 * and adds nothing of its own. `rate` (a GST row) is the printed percentage (9 for the CGST row of an 18 % line); `op` is for arithmetic and
 * tests. `amount` is never negative.
 */
export interface SheetTaxRow {
  kind: 'charge' | 'tax' | 'discount' | 'roundoff'
  op: 'add' | 'less'
  label: string
  rate?: number
  amount: number
}

export interface SheetHsnRow {
  hsn: string
  rate: number
  taxable: number
  igst: number
  cgst: number
  sgst: number
  totalTax: number
}

export interface InvoiceSheet {
  version: 1
  layout: 'supplier'
  title: 'TAX INVOICE' | 'BILL OF SUPPLY' | 'CREDIT NOTE' | 'DELIVERY CHALLAN'
  copyLabel: 'Original Copy'
  /** '( Input Tax Credit is available to a taxable person against this copy )' only for a taxed invoice when the seller AND the billed-to both have a GSTIN; else null. */
  itcNote: string | null
  seller: SheetSeller
  billedTo: SheetParty
  /** The same content as `billedTo` when there is no other address. */
  shippedTo: SheetParty
  meta: {
    numberLabel: 'Invoice No.' | 'Credit Note No.' | 'Challan No.'
    number: string
    /** '15-11-2026' */
    date: string
    /** '04:49 PM' or '': printed "( 04:49 PM )" after the date. */
    time: string
    /** 'Tamil Nadu (33)' */
    placeOfSupply: string
    reverseCharge: 'Y' | 'N' | ''
    /** The date prints as "/15-11-2026" after the number, only when there is one. */
    grRrNo: string
    grRrDate: string
    transport: string
    vehicleNo: string
    station: string
    eWayBillNo: string
    paymentTerms: string
    orderNo: string
    orderDate: string
    /** A credit note: 'Against INV/... dt. ...', printed in the order row. */
    againstNote?: string
  }
  /** null = no IRN row and no QR box. */
  einvoice: { irn: string; ackNo: string; ackDate: string; qr?: SheetImage } | null
  /** Decided by the server: BOX only when a line has one, Disc. only when a line has a discount. */
  columns: { box: boolean; discount: boolean }
  lines: SheetLine[]
  /** The bold amount above the tax rows = the sum of the lines' `amount` (charges are not in it). */
  subtotal: number
  /** In print order: 'Add : <charge>' rows, the GST rows per rate, 'Less : Discount', then the round-off. */
  taxRows: SheetTaxRow[]
  /** `qtyUnit` is '' when the units differ. */
  totals: { grand: number; qtyTotal: number; qtyUnit: string; words: string }
  /** null for a bill of supply. */
  hsn: null | { mode: 'igst' | 'cgst_sgst'; rows: SheetHsnRow[]; total: Omit<SheetHsnRow, 'hsn' | 'rate'> }
  /** '' = no bank row. */
  bankLine: string
  /** Typed paragraphs ("E.& O.E." is data typed into them). A line break in a paragraph is kept. */
  terms: string[]
  /** '' or e.g. 'Coimbatore': printed as the last line of the terms, "Subject to 'Coimbatore' Jurisdiction only." */
  jurisdiction: string
  signatory: { forName: string; label: 'Authorised Signatory'; sign?: SheetImage; seal?: SheetImage }
}
