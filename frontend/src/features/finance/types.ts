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
  portal?: boolean
  limit: number
  days: number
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
  now?: { limit: number; outstanding: number; overdue?: number; active?: boolean } | null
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
