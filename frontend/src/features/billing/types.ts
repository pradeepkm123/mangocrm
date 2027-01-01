import type { BillingDoc, FileRef, Id, LineItem, Payment, Product, Totals } from '@/lib/types'

/** Billing & inventory API shapes (amounts are integer paise). */

export type StockState = 'in' | 'low' | 'out'
export type BProduct = Product & {
  brand?: string
  description?: string
  purchasePrice?: number
  trackStock?: boolean
  stock: number
  lowStockAt?: number
  /** How much to ask for when it runs low (0 = enough to reach twice the low-stock level). */
  reorderQty?: number
  /** The vendor it is usually bought from. */
  vendorId?: Id | null
  photoId?: Id | null
  photo?: { id: Id; url: string } | null
  stockState?: StockState | null
  value?: number
}

export type StockMove = {
  id: Id
  qty: number
  balance: number
  kind: string
  unitCost?: number
  note?: string
  ref?: { kind: string; id: Id; label?: string }
  by?: { id: Id; name: string } | null
  at: string
}

export type Delivery = {
  vehicle?: string
  driver?: string
  driverPhone?: string
  deliveredTo?: string
  deliveredAt?: string
  note?: string
  photoIds?: Id[]
  signatureId?: Id | null
  photos?: FileRef[]
  signature?: FileRef | null
}

type AccountRef = { id: Id; name: string; kind: 'cash' | 'bank' } | null
export type BPayment = Payment & { accountId?: AccountRef | Id }

export type TaxMode = 'gst' | 'bos'
export type OtherCharges = { label: string; amount: number; gstRate: number; cgst: number; sgst: number; igst: number; total: number }
export type BDoc = Omit<BillingDoc, 'payments'> & {
  /** 'bos' = bill of supply (no GST); older documents may not have it (= 'gst'). */
  taxMode?: TaxMode
  reference?: string
  otherCharges?: OtherCharges | null
  /** Round the total to the rupee; missing on older documents = rounded. */
  roundOff?: boolean
  /** Bank account printed: missing = billing settings' first bank (older documents), null = none. */
  bankAccountId?: Id | null
  /** Print the round seal and signature; missing = shown. */
  showSeal?: boolean
  leadId?: Id | null
  amountCredited?: number
  againstDocId?: Id | null
  stockMode?: 'auto' | 'none'
  delivery?: Delivery | null
  creditApprovalId?: Id | null
  serviceId?: Id | null
  payments?: BPayment[]
  creditNotes?: { id: Id; number: string; date: string; status: string; totals: { grandTotal: number } }[]
  againstDoc?: { id: Id; number: string; type: string; date?: string } | null
  sourceDoc?: { id: Id; number: string; type: string; date?: string } | null
}

export type Vendor = {
  id: Id
  name: string
  company?: string
  contactPerson?: string
  phone?: string
  email?: string
  gstin?: string
  address?: string
  city?: string
  state?: string
  openingBalance?: number
  /** The credit this vendor gives us: days to pay (sets a bill's due date) and the limit (paise). */
  creditDays?: number
  creditLimit?: number
  /** The vendor's warranty to us on what it supplies, in months from the goods receipt (null = none set). */
  warrantyMonths?: number | null
  notes?: string
  active: boolean
  purchased?: number
  paid?: number
  balance?: number
  bills?: number
}

export type Purchase = {
  id: Id
  number: string
  billNo?: string
  date: string
  dueDate?: string | null
  vendorId: Id
  vendorSnapshot: { name: string; company?: string; gstin?: string; address?: string; state?: string; phone?: string }
  interState: boolean
  items: (LineItem & { productId?: Id | null })[]
  extraDiscount: number
  totals: Totals
  amountPaid: number
  balance: number
  status: 'Unpaid' | 'Partially Paid' | 'Paid' | 'Cancelled'
  notes?: string
  attachmentIds?: Id[]
  attachments?: FileRef[]
  payments?: VendorPayment[]
}

export type VendorPayment = {
  id: Id
  vendorId: Id | { id: Id; name: string }
  purchaseId?: Id | { id: Id; number: string; billNo?: string } | null
  amount: number
  mode: string
  reference?: string
  paidAt: string
  accountId?: AccountRef | Id
  note?: string
  /** 'note': an approved debit or credit note settling the bill (never money; cancelled through the note). */
  kind?: 'payment' | 'note'
}

export type Expense = {
  id: Id
  date: string
  category: string
  payee?: string
  description?: string
  amount: number
  gstRate: number
  interState: boolean
  cgst: number
  sgst: number
  igst: number
  total: number
  /** entered as the bill total, GST included (amount is the part before GST) */
  gstIncluded?: boolean
  /** the staff member who paid */
  paidById?: { id: Id; name: string } | Id | null
  supplierGstin?: string
  vendorId?: { id: Id; name: string } | Id | null
  mode: string
  accountId?: AccountRef | Id
  reference?: string
  receiptIds?: Id[]
  receipts?: FileRef[]
}

export type Account = {
  id: Id
  name: string
  kind: 'cash' | 'bank'
  bankName?: string
  accountNo?: string
  ifsc?: string
  openingBalance: number
  isDefault: boolean
  active: boolean
  in?: number
  out?: number
  balance?: number
}
export type AccountsList = { accounts: Account[]; total: number; cash: number; bank: number; unassigned: { amount: number; n: number; out?: number; nOut?: number } }
export type StatementRow = { id: Id; source: string; date: string; kind: string; party?: string; ref: string; refId: Id | null; note: string; in: number; out: number; balance: number }
export type Statement = { account: Account; from: string; to: string; opening: number; rows: StatementRow[]; closing: number; totals: { in: number; out: number } }

export type LedgerRow = { date: string; kind: string; ref: string; refId: Id | null; note: string; debit: number; credit: number; balance: number }
export type Ledger = {
  party: { id: Id; name: string; company?: string; phone?: string; gstin?: string; address?: string; state?: string; kind: 'customer' | 'vendor' }
  from: string | null
  to: string
  opening: number
  rows: LedgerRow[]
  closing: number
  totals: { debit: number; credit: number }
}

export type BillingCustomer = {
  id: Id
  name: string
  company?: string
  phone?: string
  email?: string
  gstin?: string
  city?: string
  state?: string
  opening: number
  billed: number
  invoices: number
  credited: number
  received: number
  balance: number
  creditLimit: number
  creditDays: number
}
/** blockOverdue: null = as in billing settings; true/false = this customer's own rule. */
export type CreditProfile = { customerId: Id; openingBalance: number; creditLimit: number; creditDays: number; blockOverdue?: boolean | null; /** What the limit counts: the most owed at once ('total'), or the most bought on credit in a calendar month. */ creditPeriod?: 'total' | 'monthly' }

export type CreditCheck = {
  customerId: Id
  customerName: string
  amount: number
  outstanding: number
  creditLimit: number
  creditDays: number
  available: number | null
  overdue: { n: number; amount: number; bills: { id: Id; number: string; dueDate: string; balance: number }[] }
  overLimit: boolean
  overdueBlock: boolean
  blocked: boolean
  pending: { id: Id; requestedByName?: string; createdAt: string } | null
  approved: { id: Id; decidedByName?: string; expiresAt: string } | null
}
export type CreditApproval = {
  id: Id
  customerId: Id
  customerName: string
  amount: number
  outstanding: number
  creditLimit: number
  overdue: number
  note?: string
  status: 'pending' | 'approved' | 'rejected' | 'used'
  requestedByName?: string
  decidedByName?: string
  decidedAt?: string
  decideNote?: string
  expiresAt?: string
  createdAt: string
}

export type BankDetails = { label?: string; holder?: string; bankName?: string; accountNo?: string; ifsc?: string; branch?: string }
/** gst: boxed GST layout (tax invoice with HSN summary; quotations and proformas as a price sheet). */
export type Template = 'classic' | 'modern' | 'thermal' | 'gst'
export type BillingSettings = {
  banks: BankDetails[]
  upiId: string
  upiName: string
  terms: Partial<Record<'invoice' | 'quotation' | 'proforma' | 'challan' | 'credit_note' | 'purchase', string>>
  logoId: Id | null
  signatureId: Id | null
  sealId: Id | null
  signName: string
  template: Template
  color: string
  /** City for "Subject to <city> jurisdiction" at the foot of documents ('' = not printed). */
  jurisdiction?: string
  allowNegativeStock: boolean
  credit: { enforceLimit: boolean; blockOverdue: boolean; defaultDays: number; graceDays: number }
  expenseCategories: string[]
  logo: FileRef | null
  signature: FileRef | null
  seal: FileRef | null
}

export type PrintData = {
  template: Template
  color: string
  banks: BankDetails[]
  /** The bank printed on this document (its chosen account, or the settings bank for older ones). */
  bank?: BankDetails | null
  upiId: string
  signName: string
  jurisdiction?: string
  logo: FileRef | null
  signature: FileRef | null
  seal?: FileRef | null
  showSeal?: boolean
  upi: { link: string; qr: string; amount: number } | null
}

/** A bank account a document can print (GET /billing/doc-banks). */
export type DocBank = { id: Id; name: string; bankName: string; last4: string; isDefault: boolean }

export type ReportColumn = { key: string; label: string; type: 'text' | 'money' | 'num' | 'pct' | 'date' }
export type ReportRow = Record<string, unknown> & { id?: string; link?: string; bold?: boolean; indent?: boolean; muted?: boolean }
export type Report = { key: string; title: string; from: string; to: string; columns: ReportColumn[]; rows: ReportRow[]; totals: Record<string, unknown> | null; notes?: string; summary?: Record<string, number> }

export type Overview = {
  today: string
  sales?: {
    month: number
    invoices: number
    received: number
    modes: { mode: string; amount: number; n: number }[]
    receivable: number
    overdue: number
    aging: { bucket: string; amount: number; n: number }[]
    topDues: { id: Id; name: string; phone?: string; balance: number }[]
  }
  trend?: { month: string; sales?: number; received?: number; purchases?: number; expenses?: number }[]
  payables?: { total: number; overdue: number; overdueBills: number; purchasedThisMonth: number; bills: number }
  expenses?: { month: number; n: number }
  accounts?: { total: number; cash: number; bank: number; list: { id: Id; name: string; kind: string; balance: number }[] }
  stock?: { out: number; low: number; items: { id: Id; name: string; stock: number; unit?: string; lowStockAt?: number }[] }
  /** quotations dated this month: won = approved or converted to an invoice */
  quotes?: { n: number; quoted: number; won: number; wonAmount: number; lost: number; open: number }
  pendingApprovals?: number
}

export type CsvKind = 'products' | 'customers' | 'vendors'
export type CsvAction = 'create' | 'update' | 'skip' | 'repeat' | 'error'
export type CsvPreview = {
  kind: CsvKind
  total: number
  /** rows that will be saved: creates + updates */
  valid: number
  creates: number
  updates: number
  invalid: number
  duplicates: number
  columns: string[]
  /** the file's headings: key = how the server matches it, label = as written */
  headers: { key: string; label: string }[]
  /** field → heading key it is read from (null = not in the file) */
  matched: Record<string, string | null>
  fields: { key: string; label: string; required: boolean }[]
  matchedBy: string
  /** headings of the file that no field reads */
  unmatched: string[]
  /** notes: what saving the row will change that the person should know (a barcode kept without its hyphens); the row is still saved */
  rows: { row: number; data: Record<string, unknown>; errors: string[]; notes?: string[]; duplicate: boolean; action: CsvAction }[]
}
export type CsvCommit = { created: number; updated: number; skipped: number; invalid: number; errors: { row: number; message: string }[]; notes?: { row: number; message: string }[] }
