export type ActionSource =
  | 'purchase_request' | 'vendor_quote' | 'credit_request' | 'credit_approval' | 'dealer_registration' | 'vendor_claim'
  | 'partner_return' | 'partner_order' | 'overdue_invoice' | 'gift_request' | 'payment_check' | 'warranty_claim' | 'vendor_note'
export type Priority = 'urgent' | 'high' | 'normal' | 'low'
/** How it is decided in the centre: approve or reject; a credit request also in part; a dealer is reviewed; else on its own page. */
export type DecideKind = 'simple' | 'credit' | 'review' | null

export type ActionRemark = { text: string; byName: string; at: string }
export type ActionMeta = {
  assignee: { id: string; name: string } | null
  assignedAt: string | null
  assignedByName: string | null
  priority: Priority
  due: string | null
  remarks: ActionRemark[]
}
export type ActionItem = ActionMeta & {
  key: string
  source: ActionSource
  sourceLabel: string
  id: string
  number: string | null
  title: string
  party: string
  amount: number | null
  since: string
  hint: string | null
  link: string | null
  flagged?: boolean
  late: boolean
  mine: boolean
  decide: DecideKind
  canManage: boolean
}
export type ActionCount = { source: ActionSource; label: string; n: number; mine: number; listed: number; see: string; act: string }
export type ActionsList = {
  counts: ActionCount[]
  total: number
  mine: number
  cap: number
  items: ActionItem[]
  found: number
  page: number
  limit: number
}
