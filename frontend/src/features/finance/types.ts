import type { FileRef } from '@/lib/types'

/** Finance and credit (docs/CHANNEL_NETWORK_PLAN.md phase G). Money is integer paise. */

export type AccountKind = 'company' | 'network' | 'vendor'
export type Party = { id: string | null; name: string; kind: string; code?: string; status?: string }
export type PendingBrief = { id: string; number: string; date: string; additional: number; requestedLimit: number }

/** One credit account: who gives the credit (provider) and who gets it (party). */
export type Account = {
  key: string
  kind: AccountKind
  provider: Party
  party: Party
  customerId: string | null
  linkId: string | null
  vendorId: string | null
  active: boolean
  /** The reader may change this row's terms (the pencil): the server worked it out with the rules of the save behind it. */
  canEdit: boolean
  /** False when this login cannot open the account's statement (another branch's customer). */
  open?: boolean
  portal?: boolean
  limit: number
  /** 'monthly': the limit is the most bought on credit in a calendar month, and `used` is what was bought this month. */
  period?: 'total' | 'monthly'
  days: number
  /** The days come from the company's default (a partner whose billing terms have none of their own). */
  daysIsDefault?: boolean
  /** A vendor with no limit of its own, given the company's default limit. */
  isDefault?: boolean
  blockOverdue: boolean | null
  outstanding: number
  committed: number
  used: number
  available: number | null
  usedPct: number | null
  over: boolean
  near: boolean
  overdue: { n: number; amount: number }
  pendingRequest: PendingBrief | null
}
export type Summary = { n: number; limit: number; used: number; over: number; near: number; overdue: number; overdueAmount: number; pending: number; noLimit: number }
export type AccountList = { items: Account[]; total: number; page: number; limit: number; summary: Record<'all' | AccountKind, Summary>; kinds: AccountKind[] }

export type RequestState = 'pending' | 'approved' | 'partly_approved' | 'rejected' | 'withdrawn'
export type CreditReq = {
  id: string
  number: string
  date: string
  buyer: { id: string; name: string; kind: 'distributor' | 'dealer' }
  provider: { id: string; name: string; kind: 'company' | 'distributor' }
  limitBefore: number
  additional: number
  requestedLimit: number
  outstanding: number
  overdue: number
  reason: string
  files: FileRef[]
  state: RequestState
  approvedLimit: number | null
  decisionNote: string
  decidedAt: string | null
  decidedByName: string
  createdByName: string
  customerId?: string | null
  linkId?: string | null
  canDecide?: boolean
  now?: { limit: number; outstanding: number; overdue?: number; active?: boolean; /** 'monthly': the limit is the most bought on credit in a month, and `used` is what was bought this month. */ period?: 'monthly'; used?: number } | null
}
export type RequestList = { items: CreditReq[]; total: number; page: number; limit: number; pending: { company: number; network: number } }

export type Change = {
  id: string
  kind: AccountKind
  at: string
  from: { limit: number; days: number }
  to: { limit: number; days: number }
  why: 'request' | 'edit'
  requestNumber: string
  note: string
  byName: string
  /** No person made it (the start-up limit of 30 credit days): it is not "changed by hand". */
  auto?: boolean
  providerName?: string
  partyName?: string
  /** The portal's view: whose account, as "from" and "to" ("You" for the partner itself). */
  account?: { from: string; to: string }
}

export const KIND_LABEL: Record<AccountKind, string> = { company: 'Company → partner', network: 'Distributor → dealer', vendor: 'Vendor → company' }
export const REQ_STATE: Record<RequestState, [string, 'warn' | 'ok' | 'info' | 'bad' | 'neutral']> = {
  pending: ['Waiting', 'warn'],
  approved: ['Approved', 'ok'],
  partly_approved: ['Part approved', 'info'],
  rejected: ['Rejected', 'bad'],
  withdrawn: ['Withdrawn', 'neutral'],
}

// ------------------------------------------------------------------ G2: aging and the dashboard

export type AgingSide = 'receivable' | 'payable' | 'network'
export type BucketKey = 'notDue' | 'd1_30' | 'd31_60' | 'd61_90' | 'd90'
export type Bucket = { key: BucketKey; label: string }
export type AgingRow = {
  key: string
  side: AgingSide
  name: string
  kind: string
  customerId: string | null
  vendorId: string | null
  provider: { id: string; name: string } | null
  /** Receivables: false when this login cannot read the customer (another branch's): no statement, no to-do. */
  open?: boolean
  /** Receivables: the customer was archived. The statement opens; no to-do can be linked to the record. */
  archived?: boolean
  bills: number
  total: number
  overdue: number
  oldestDays: number
  buckets: Record<BucketKey, number>
  limit: number
  /** Receivables and payables: the ledger balance (with advances and the opening balance). */
  balance?: number
  /** Receivables: open to-dos about the customer. */
  todos?: number
}
export type AgingTotals = { parties: number; bills: number; total: number; overdue: number; overdueParties: number; buckets: Record<BucketKey, number> }
export type AgingPage = { side: AgingSide; buckets: Bucket[]; items: AgingRow[]; total: number; page: number; limit: number; totals: AgingTotals }

type Sum = { amount: number; n: number }
export type AgeSummary = { total: number; overdue: number; bills: number; parties: number; overdueParties: number; buckets: (Bucket & { amount: number })[] }
export type Use = { accounts: number; limited: number; limit: number; used: number; pct: number | null; over: number; near: number; noLimit: number }
export type FinanceDashboard = {
  period: { from: string; to: string }
  receivable: { owed: number; aging: AgeSummary }
  payable: { owed: number; aging: AgeSummary } | null
  collected: Sum
  paid: Sum | null
  advances: { fromCustomers: number; toVendors: number | null }
  credit: { given: Use; taken: Use | null; network: Use }
  pending: { paymentChecks: Sum | null; vendorNotes: Sum | null; creditApprovals: number; creditRequests: number; networkRequests: number }
  bank: {
    statement: null | { id: string; name: string; uploadedAt: string; from: string | null; to: string | null; lines: number; linked: number; credits: number; unmatchedCredits: Sum }
    notInStatement?: Sum
  } | null
  network: { owed: number; aging: AgeSummary; accounts: number }
}
