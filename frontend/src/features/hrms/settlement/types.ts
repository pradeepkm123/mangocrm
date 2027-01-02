/**
 * What the settlement pages read from /hrms/settlements (docs/modules/hrms.md, "Phase H5"). Money is integer paise; dates are IST `YYYY-MM-DD`
 * texts (the last working day, the payment day) or ISO moments (`at`). Every total is the server's: the page never adds lines up itself.
 */
import type { Listed, Meta, Person } from '../types'

export type { Listed, Meta, Person }

export type Branch = { id: string; name: string }
export type Employee = {
  id: string
  name: string
  title: string | null
  email: string
  status: string
  employeeCode: string | null
  department: string | null
  joinDate: string | null
  branch: Branch | null
}

export type Status = 'draft' | 'verified' | 'hr_approved' | 'approved' | 'paid' | 'released' | 'cancelled'
export type Side = 'earning' | 'deduction'
export type Direction = 'to_employee' | 'from_employee' | 'nil'
export type VerifyKey = 'attendanceSalary' | 'incentivesClaims' | 'benefitsDeductions'
export type FinanceState = 'pending' | 'posted' | 'failed' | 'billing_off' | 'not_needed'

// ---------- The list ----------

/** A row of the list: no amounts and no text anyone typed. */
export type SettlementRow = {
  id: string
  settlementNo: string
  caseNo: string
  resignationId: string
  status: Status
  statusLabel: string
  sample: boolean
  employee: Employee | null
  lastDay: string
  confirmations: { done: number; of: number }
  preparedBy: Person | null
  preparedAt: string
  hrApprovedAt: string | null
  saApprovedAt: string | null
  paidOn: string | null
  /** Which way the recorded payment went; null until one is recorded. Only `to_employee` means money was paid to the employee. */
  direction: Direction | null
  hasStatement: boolean
  createdAt: string
  updatedAt: string
}

export type SettlementList = {
  items: SettlementRow[]
  counts: Record<Status | 'all', number>
  statuses: { key: Status; label: string }[]
  today: string
}

/** The approved resignations the "ready to start" block reads (the exit list's row, the parts this page uses). */
export type CaseRow = {
  id: string
  caseNo: string
  employee: Employee | null
  lastWorkingDay: string
  daysLeft: number | null
  sample: boolean
}
export type CaseList = { items: CaseRow[]; counts: { approved: number } }

// ---------- One settlement ----------

export type Basis = { summary?: string; suggestedPaise?: number | null; tag?: string; state?: string; notice?: string; [k: string]: unknown }

export type Line = {
  key: string
  side: Side
  topic: string
  topicLabel: string
  label: string
  kind: 'system' | 'manual'
  source: string | null
  basis: Basis | null
  amountPaise: number
  systemPaise: number | null
  reason: string | null
  note: string | null
  order: number
  info: boolean
  capped: boolean
  needsConfirmation: boolean
  confirmed: boolean | null
  override: { reason: string; originalPaise: number; by: string | null; at: string | null } | null
}

export type Totals = { earningsPaise: number; deductionsPaise: number; netPaise: number; direction: Direction }

export type Step = { key: VerifyKey; label: string; covers: string; done: boolean; by: Person | null; at: string | null; note: string | null }
export type Blocker = { code: string; text: string; keys?: string[]; key?: string }
export type Difference = { key: string; label: string; change: 'new' | 'changed' | 'gone'; storedPaise?: number; nowPaise?: number; was?: string; now?: string }
export type Warning = { code: string; text: string }

export type Finance = { state: FinanceState; label: string; expenseId: string | null; reason: string | null }
export type Payment = {
  reference: string
  date: string
  mode: string
  modeLabel: string
  note: string | null
  netPaise: number
  direction: Direction
  recordedBy: Person | null
  recordedAt: string
  finance: Finance | null
}

export type Statement = {
  documentId: string
  referenceNo: string | null
  version: number
  final: boolean
  generatedAt: string
  generatedBy: Person | null
  documentStatus: 'draft' | 'approved' | 'released' | 'revoked' | 'missing' | string
  outdated: boolean
  printsNetPaise: number
}

export type LineChange = { key: string; label: string; change: 'added' | 'changed' | 'removed'; before?: { amountPaise: number }; after?: { amountPaise: number } }
export type HistoryEntry = { at: string; by: Person | null; type: string; summary: string; lines: LineChange[] | null }

export type Settlement = {
  id: string
  settlementNo: string
  caseNo: string
  resignationId: string
  status: Status
  statusLabel: string
  version: number
  sample: boolean
  lastDay: string
  calcAt: string
  calcBy: Person | null
  employee: Employee | null
  resignation: { id: string; caseNo: string; status: string; lastDay: string; noticeDays: number; resignationDate: string } | null
  lines: Line[]
  totals: Totals
  verification: Step[]
  approvals: {
    preparedBy: Person | null
    preparedAt: string
    hr: { by: Person | null; at: string } | null
    superAdmin: { by: Person | null; at: string } | null
  }
  payment: Payment | null
  statement: Statement | null
  cancelled: { by: Person | null; at: string; reason: string; from: Status } | null
  readiness: Blocker[]
  freshness: { checkedAt: string; stale: boolean; differences: Difference[] } | null
  warnings: Warning[]
  notes: string[]
  can: { edit: boolean; verify: boolean; hrApprove: boolean; superAdminApprove: boolean; pay: boolean; cancel: boolean; statement: boolean }
  history: HistoryEntry[]
  catalog: {
    statuses: { key: Status; label: string }[]
    topics: Record<Side, { key: string; label: string }[]>
    manualTopics: { side: Side; key: string; label: string }[]
    manualComponents: { topic: string; side: Side; why: string }[]
    payModes: { key: string; label: string }[]
    assetNotice: string
  }
  banner: string
  negativeNotice: string | null
  createdAt: string
  updatedAt: string
}

/** A change to the lines, as the server takes it (amounts in rupees). */
export type Op =
  | { op: 'add'; side: Side; topic: string; label: string; amount: number; reason: string; note?: string }
  | { op: 'change'; key: string; label?: string; amount?: number; reason?: string; note?: string }
  | { op: 'remove'; key: string }
  | { op: 'override'; key: string; amount: number; reason: string }
  | { op: 'restore'; key: string }

export type Opened = { url: string; expiresInSeconds: number; name?: string }

// ---------- The settings ----------

export type SettlementSettings = {
  encashableLeaveTypes: string[]
  dailyRateDays: number
  encashCapDays: number | null
  recoverShortNotice: boolean
  own: { encashableLeaveTypes: boolean; dailyRateDays: boolean; encashCapDays: boolean; recoverShortNotice: boolean }
  defaults: { encashableLeaveTypes: string[]; dailyRateDays: number; encashCapDays: number | null; recoverShortNotice: boolean }
  leaveTypes: { name: string; paid: boolean; perYear: number | null }[]
  notes: string[]
}
