import type { Tone } from '@/components/ui/misc'

/** GET /assist/actions: Mango's action log. */
export type AiActionRow = {
  id: string
  at: string
  actor: 'person' | 'agent' | 'rule'
  userName: string | null
  agent: string | null
  skill: string | null
  level: number | null
  kind: string
  title: string | null
  reason: string | null
  records: { entity: string; id: string; label?: string; open?: boolean }[]
  approvalId: string | null
  error: string | null
  provider?: string
  model?: string
  tokensIn?: number | null
  tokensOut?: number | null
  costCents?: number | null
}
export type ActionsPage = { items: AiActionRow[]; more: boolean; all: boolean }

/** GET /assist/approvals: the approval queue. */
export type ApprovalRow = {
  id: string
  skill: string
  agent: string
  level: number
  title: string
  say: string | null
  stats: { label: string; value: string; note?: string; tone?: Tone }[]
  action: string | null
  reason: string | null
  records: { entity: string; id: string; label?: string; open?: boolean }[]
  source: 'person' | 'agent' | 'rule'
  requestedBy: string | null
  requestedByName: string | null
  status: 'pending' | 'running' | 'done' | 'rejected' | 'expired' | 'failed'
  decidedByName: string | null
  decidedAt: string | null
  note: string | null
  result: string | null
  error: string | null
  expiresAt: string
  createdAt: string
  needsPassword: boolean
  canDecide: boolean
  canWithdraw: boolean
  mine: boolean
}
export type ApprovalsPage = { items: ApprovalRow[]; pending: number; waitingForMe: number; all: boolean }

/** Where a record in the log opens. */
export const RECORD_PATH: Record<string, (id: string) => string> = {
  Payment: () => '/payments',
  Service: (id) => `/services/${id}`,
  CreditApproval: () => '/billing?tab=invoice&approvals=1',
  Task: () => '/todo',
  BillingDoc: (id) => `/billing/${id}`,
  Customer: (id) => `/customers/${id}`,
  Lead: (id) => `/leads/${id}`,
  Product: () => '/billing?tab=inventory',
  LeaveRequest: () => '/attendance',
  PurchaseRequest: (id) => `/billing?tab=buying&pr=${id}`,
  PurchaseOrder: (id) => `/billing?tab=buying&po=${id}`,
  Objective: (id) => `/mango?tab=targets&id=${id}`,
  KnowledgeDoc: (id) => `/mango?tab=knowledge&id=${id}`,
  ImprovementProposal: (id) => `/mango?tab=improvements&id=${id}`,
}
