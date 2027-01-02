/**
 * What the exit pages read from /hrms/exits (docs/modules/hrms.md, "Phase H4"). Dates are IST `YYYY-MM-DD` texts (the
 * last working day, the resignation date) or ISO moments (`at`, `scheduledFor`). There is no money in the exit area.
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

export type CaseStatus = 'recorded' | 'under_review' | 'approved' | 'completed' | 'withdrawn'
export type NoticeState = 'serving' | 'last_day' | 'overdue' | 'completed' | 'withdrawn'
export type Reason = { key: string; label: string }

/** The counted progress of a clearance: "3 of 10 completed, 30%". */
export type Progress = { completed: number; total: number; percent: number; cleared: number; waived: number; notApplicable: number; pending: number }

/** A row of the case list and of the notice list: no text anyone typed. */
export type ExitRow = {
  id: string
  caseNo: string
  status: CaseStatus
  statusLabel: string
  open: boolean
  sample: boolean
  employee: Employee | null
  recordedBy: Person | null
  recordedAt: string
  receivedOn: string
  resignationDate: string
  proposedLastDay: string
  confirmedLastDay: string | null
  lastWorkingDay: string
  lastDayKind: 'proposed' | 'confirmed' | 'waived'
  daysLeft: number | null
  noticeState: NoticeState
  noticeDays: number
  noticeWaived: boolean
  reason: { category: string; label: string }
  clearance: Progress | null
}

export type ExitList = {
  items: ExitRow[]
  counts: { recorded: number; under_review: number; approved: number; completed: number; withdrawn: number; all: number; open: number; overdue: number }
  statuses: { key: CaseStatus; label: string }[]
  reasons: Reason[]
  today: string
}

export type NoticeList = { items: ExitRow[]; counts: { serving: number; lastDay: number; overdue: number; open: number }; today: string }

// ---------- The case ----------

export type FileMeta = { id: string; name: string; mime: string; size: number; createdAt: string }
export type ItemStatus = 'pending' | 'cleared' | 'waived' | 'not_applicable'
export type ItemKey =
  | 'work_handover' | 'customer_handover' | 'pending_expense_claims' | 'laptop_returned' | 'mobile_returned'
  | 'id_card_returned' | 'keys_accessories_returned' | 'access_revoked' | 'financial_clearance' | 'exit_interview_done'

export type HeldAsset = {
  id: string
  assignmentId: string
  tag: string
  category: string | null
  categoryLabel: string | null
  name: string
  since: string
  expectedReturn: string | null
  status: 'assigned' | 'return_pending'
}
/** What a person did not give back (information only: the purchase value the server sends is never shown here). */
export type Concern = { id: string; assignmentId: string | null; tag: string; category: string; categoryLabel: string; name: string; state: 'unreturned' | 'missing' | 'damaged'; note: string }

/** Something of this kind that was LOST (a loan closed as lost): information only, never an amount to recover. */
export type LostAsset = { id: string; assignmentId: string | null; tag: string; name: string; categoryLabel: string | null; note: string | null }

export type ClearanceItem = {
  key: ItemKey
  label: string
  group: string
  groupLabel: string
  how: 'handover' | 'assets' | 'interview' | 'manual'
  rule: string
  status: ItemStatus
  storedStatus: ItemStatus
  auto: boolean
  approver: Person | null
  reason: string | null
  notes: string | null
  completedAt: string | null
  completedBy: Person | null
  evidenceCount: number
  evidence: FileMeta[]
  /** Counts what people changed in the item: sent back with a save, so a save over someone else's newer change is refused (409) instead of replacing it. */
  version: number
  allowed: ItemStatus[]
  stale?: boolean
  counts?: { leads?: number; customers?: number; tasks?: number }
  outstanding?: HeldAsset[]
  lost?: LostAsset[]
  /** True when something of the kind was lost and nothing is held: the only time HR may waive an asset item. */
  waivable?: boolean
  concerns?: Concern[]
  neverHeld?: boolean
  interview?: { status: string } | null
}

export type StepState = 'done' | 'current' | 'pending' | 'skipped'
export type SettlementState = 'not_set_up' | 'not_started' | 'draft' | 'approved' | 'paid' | 'unknown'
export type TrackerStep = { n: number; key: string; label: string; state: StepState; at: string | null; detail: string; settlementState?: SettlementState }

export type LetterType = 'relieving_letter' | 'experience_certificate'
export type LetterState = { state: 'missing' | 'draft' | 'approved' | 'released' | 'revoked'; documentId: string | null; referenceNo: string | null }

export type HistoryEvent = { id: string; type: string; at: string; by: Person | null; summary: string }
export type Note = { id: string; by: Person | null; at: string; text: string }

export type CaseDetail = {
  id: string
  caseNo: string
  status: CaseStatus
  statusLabel: string
  open: boolean
  sample: boolean
  employee: Employee | null
  recordedBy: Person | null
  recordedAt: string
  updatedAt: string
  receivedOn: string
  resignationDate: string
  proposedLastDay: string
  confirmedLastDay: string | null
  lastWorkingDay: string
  reason: { category: string; label: string; text: string | null }
  remarks: string | null
  notice: {
    lastDay: string
    kind: 'proposed' | 'confirmed' | 'waived'
    confirmed: boolean
    daysLeft: number | null
    state: NoticeState
    noticeDays: number
    endsOn: string
    shorterThanNotice: boolean
    shortBy: number
    waived: boolean
    defaultDays: number
    overridden: boolean
    overrideReason: string | null
    waiver: { by: Person | null; at: string; reason: string; newLastDay: string; previousLastDay: string } | null
  }
  supportingFiles: FileMeta[]
  review: { by: Person | null; at: string; notes: string | null } | null
  approval: { by: Person | null; at: string; notes: string | null } | null
  managementNotes: Note[]
  withdrawal: { by: Person | null; at: string; reason: string | null } | null
  closing: { completedBy: Person | null; completedAt: string; forced: boolean; forcedBy: Person | null; forcedReason: string | null; bypassed: string[] } | null
  clearance: { items: ClearanceItem[]; progress: Progress; recoveryNotice: string }
  interview: { status: 'scheduled' | 'completed'; scheduledFor: string | null; conductedOn: string | null; conductedBy: Person | null } | null
  handover: { leads: number; customers: number; tasks: number }
  settlement: { registered: boolean; state: SettlementState; label: string; paid: boolean }
  letters: Record<LetterType, LetterState> & { released: boolean }
  account: { status: string | null; closed: boolean }
  tracker: { steps: TrackerStep[]; completed: number; total: number; current: number | null }
  events: HistoryEvent[]
  can: { edit: boolean; review: boolean; approve: boolean; waiveNotice: boolean; addNote: boolean; withdraw: boolean; complete: boolean; forceComplete: boolean }
  options: { reasons: Reason[]; noticeDefault: number }
}

// ---------- Lists and settings ----------

export type ClearanceRow = {
  caseId: string
  caseNo: string
  status: CaseStatus
  lastWorkingDay: string
  employee: { id: string; name: string; title: string | null; employeeCode: string | null } | null
  key: ItemKey
  label: string
  group: string
  how: ClearanceItem['how']
  approver: Person | null
  counts?: { leads?: number; customers?: number; tasks?: number }
  outstanding?: number
}
export type ClearanceList = {
  items: ClearanceRow[]
  counts: { cases: number; pending: number; byItem: Record<string, number> }
  keys: { key: ItemKey; label: string; group: string }[]
  capped: boolean
}

export type InterviewRow = {
  id: string
  caseId: string
  caseNo: string
  caseStatus: CaseStatus
  lastWorkingDay: string
  employee: Employee | null
  status: 'scheduled' | 'completed'
  scheduledFor: string | null
  conductedOn: string | null
  conductedBy: Person | null
  dueToday: boolean
}
export type InterviewList = { items: InterviewRow[]; counts: { scheduled: number; completed: number }; statuses: string[]; caseStatuses: string[] }

export type Rehire = 'yes' | 'no' | 'conditional'
export type InterviewRead = {
  /** The case this interview belongs to, named by the interview's own answer (the list row it was opened from may be on another page). */
  case: { id: string; caseNo: string; status: CaseStatus; lastWorkingDay: string; employee: { id: string; name: string; employeeCode: string | null } | null }
  rehireOptions: { key: Rehire; label: string }[]
  canEdit: boolean
  interview: null | {
    status: 'scheduled' | 'completed'
    scheduledFor: string | null
    conductedOn: string | null
    conductedBy: Person | null
    completedAt: string | null
    /** When the row last changed: sent back with a save, so a page that is older than someone else's save is refused. */
    updatedAt: string | null
    reasonForLeaving: string | null
    experience: string | null
    managementFeedback: string | null
    workplaceConcerns: string | null
    suggestions: string | null
    rehireEligible: Rehire | null
    /** Only in the answer to `?include=notes`. */
    confidentialNotes?: string | null
  }
}
export type InterviewStatus = { status: 'scheduled' | 'completed'; scheduledFor: string | null; conductedOn: string | null; conductedBy: Person | null; completedAt: string | null; updatedAt: string | null; changed?: string[] }

export type HandoverKind = 'leads' | 'customers' | 'tasks'
export type HandoverRow = { id: string; name: string; detail: string | null; status: string | null; dueDate: string | null }
export type Handover = {
  case: { id: string; caseNo: string; status: CaseStatus }
  kind: HandoverKind
  counts: { leads: number; customers: number; tasks: number; total: number }
  visible: number
  rows: HandoverRow[]
  canReassign: boolean
}
export type Reassigned = { case: { id: string; caseNo: string }; kind: HandoverKind; moved: number; asked: number | null; counts: Handover['counts'] }

export type ExitSettings = {
  noticeDays: number
  own: { noticeDays: boolean }
  defaults: { noticeDays: number }
  items: { key: ItemKey; label: string; group: string; how: string; approver: Person | null }[]
  note: string
}

export type Opened = { id: string; name: string; mime: string; size: number; url: string; expiresAt: string; expiresInSeconds: number; document?: { title: string; version: number } }

export type MadeLetter = { case: { id: string; caseNo: string }; document: { id: string; referenceNo: string | null; title: string; status: string }; letters: CaseDetail['letters'] }
export type Completed = { case: { id: string; caseNo: string; status: CaseStatus }; forced: boolean; bypassed: string[]; accountClosed: boolean; completedAt: string }
export type Missing = { key: string; label: string }
