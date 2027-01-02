import type { Level } from './stock-bits'

/**
 * What GET /portal/vendor/dashboard sends (backend modules/partners/vendor-dashboard*.js). Money is integer paise, a day is India time.
 * A block the login's role may not see comes back null, and is not drawn.
 */
export type Bill = { id: string; number: string; billNo: string; date: string; dueDate: string | null; status: string; total: number; paid: number; balance: number; orderId: string | null; overdue?: boolean }
export type Order = {
  id: string; number: string; date: string; expectedAt: string | null; status: string; total: number; lines: number; received: 'all' | 'part' | 'none'
  vendorState: 'sent' | 'accepted' | 'declined' | 'dispatched'; terms: 'credit' | 'advance' | 'on_delivery'; creditDays: number
}

export type AgeKey = 'not_due' | 'late_1_30' | 'late_31_60' | 'late_over_60'
export type Attention = { key: 'orders' | 'credit' | 'quotes' | 'claims' | 'invoices' | 'messages'; count: number; id?: string }

/** What is dated after now: recorded (so it is owed, or paid) but not in "this month" yet. `from` is the first such date. */
export type Ahead = { count: number; amount: number; from: string | null }

export type MoneyBlock = {
  /** purchased: all the bills; paid: the money paid (no notes); credited: the credit and debit notes; outstanding: what is owed (can be below 0: paid ahead). */
  purchased: number; paid: number; credited: number; outstanding: number; bills: number
  /** What is owed is the bills still open (the `age` amounts) + opening (what it brought forward) - paidBefore (money paid before a bill) + other. */
  reconcile: { opening: number; paidBefore: number; other: number }
  overdue: { count: number; amount: number }
  billedThisMonth: { amount: number; count: number }
  paidThisMonth: { amount: number; count: number }
  oldestUnpaid: { id: string; number: string; billNo: string; date: string; balance: number; days: number } | null
  /** Average days from a bill's date to the last payment that settled it, over the bills paid in full in the last 12 months (the latest ones when `capped`). Null: none to count. */
  payPace: { days: number; bills: number; capped: boolean } | null
  months: { month: string; billed: number; paid: number }[]
  age: { key: AgeKey; count: number; amount: number }[]
  /** `dueDate` is the day it falls due: its pay-by date, or (`noDueDate`) the bill's own date. */
  dueSoon: { days: number; count: number; amount: number; items: { id: string; number: string; billNo: string; dueDate: string; noDueDate: boolean; balance: number }[] }
  /** Each is a payment as a person counts it: a transfer paid across several bills is one (`bills` says how many; `bill` is the one, when it is one). */
  payments: { id: string; amount: number; mode: string; reference: string; paidAt: string; bill: { id: string; number: string; billNo: string } | null; bills: number; onAccount: boolean }[]
  paymentsMore: boolean
  ahead: { bills: Ahead; payments: Ahead }
  recentBills: Bill[]
  credit: { days: number; limit: number; isDefault: boolean; available: number | null; used: number; committed: number; after: number; usedPct: number | null; over: boolean; near: boolean; requestWaiting: boolean }
}

export type StageKey = 'waiting' | 'approved' | 'part_dispatched' | 'on_the_way' | 'part_received' | 'received' | 'billed' | 'closed'
export type Transit = {
  orderId: string; orderNumber: string; shipmentId: string; carrier: string; trackingNo: string; dispatchedOn: string | null; expectedOn: string | null
  status: string; statusLabel: string; late: boolean; hasInvoice: boolean
  /** It lists goods and no invoice of the vendor is recorded for it: the same dispatches the strip counts. */
  needsInvoice: boolean
}
export type OrdersBlock = {
  open: number; waiting: number
  quotes: { toQuote: number; quoted: number }
  pipeline: { key: StageKey; count: number; value: number }[]
  transit: { total: number; late: number; items: Transit[] }
  recent: Order[]
  topItems: { days: number; items: { name: string; unit: string; qty: number; value: number; orders: number }[] }
}

export type StockBlock = {
  totals: { products: number; out: number; low: number; onOrder: number }
  items: { productId: string; name: string; unit: string; available: number; lowAt: number; onOrder: number; level: Level }[]
}

export type ClaimsBlock = {
  open: { count: number; amount: number }
  toAnswer: { count: number; amount: number }
  agreed: { count: number; amount: number }
  disputed: { count: number; amount: number }
  items: { id: string; number: string; kind: 'shortage' | 'damage'; state: 'open' | 'acknowledged' | 'disputed'; amount: number; createdAt: string }[]
}

export type SalesBlock = {
  totals: { sent: number; market: number; sold: number; back: number }
  soldPct: number | null
  last30: { days: number; sent: number; sold: number }
  top: { productId: string | null; name: string; sent: number; sold: number }[]
}

export type Dashboard = {
  today: string
  attention: Attention[]
  /** What waits for an answer this login can see but not give (the same keys as `attention`; no messages). */
  others: Attention[]
  money: MoneyBlock | null
  orders: OrdersBlock | null
  stock: StockBlock | null
  claims: ClaimsBlock | null
  sales: SalesBlock | null
}
