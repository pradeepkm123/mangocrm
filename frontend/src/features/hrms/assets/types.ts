import type { Listed } from '../types'

/**
 * What the asset pages read from /hrms/assets (docs/modules/hrms.md, "Phase H6"). Money is integer paise, dates are `YYYY-MM-DD` (India time)
 * or ISO moments where a time is meant. The lists the forms need (categories, conditions, outcomes, limits) come from the server, never from here.
 */

export type { Listed }
export type Person = { id: string; name: string; title: string | null; employeeCode: string | null }
export type BranchRef = { id: string; name: string | null }

export type Status = 'available' | 'assigned' | 'under_repair' | 'missing' | 'quarantine' | 'retired'
export type Option = { key: string; label: string }
export type AssetOptions = {
  categories: (Option & { code: string; needsSerial: boolean })[]
  conditions: Option[]
  statuses: Option[]
  outcomes: Option[]
  auditResults: string[]
  filePurpose: string
  limits: { accessories: number; photos: number; marks: number; auditLines: number; approvalNoteChanged: number; approvalNoteMismatch: number }
}

export type FileMeta = { id: string; name: string; mime: string; size: number; createdAt?: string }

export type Warranty = { expiry: string | null; state: 'none' | 'valid' | 'expiring' | 'expired'; daysLeft: number | null; window: number | null }
export type BookValue = {
  estimate: true
  method: string
  asOf: string
  valuePaise: number | null
  reason?: string
  purchaseValuePaise?: number
  salvagePaise?: number
  depreciationPaise?: number
  usefulLifeYears?: number
  salvagePercent?: number
  elapsedDays?: number
  lifeDays?: number
  fullyDepreciated?: boolean
}

export type Asset = {
  id: string
  tag: string
  category: string
  categoryLabel: string
  name: string
  customName: string | null
  brand: string | null
  model: string | null
  serial: string | null
  purchaseDate: string | null
  purchaseValuePaise: number | null
  warrantyExpiry: string | null
  warranty: Warranty
  location: string | null
  branch: BranchRef | null
  condition: string
  conditionLabel: string
  status: Status
  statusLabel: string
  assignedTo: Person | null
  lastAssignedTo: Person | null
  photoCount: number
  notes: string | null
  usefulLifeYears: number | null
  salvagePercent: number | null
  bookValue: BookValue
  missingAt: string | null
  retiredAt: string | null
  retiredReason: string | null
  sample: boolean
  createdAt: string
  updatedAt: string
}

export type StatusCounts = Record<Status, number> & { total: number }
export type AssetList = { items: Asset[]; counts: StatusCounts; today: string; estimate: true; options: AssetOptions }

// ---------- Assignments ----------

export type AssignmentStatus = 'active' | 'return_pending' | 'closed'
export type Acknowledgement = { acknowledged: boolean; at: string | null; by: Person | null; mode: 'signed_copy' | 'recorded' | null; note: string | null; hasScan: boolean }
export type Comparison = { conditionOut: string; conditionIn: string | null; change: 'same' | 'worse' | 'better' | null; worse: boolean }
export type Inspection = {
  conditionIn: string | null
  conditionInLabel: string | null
  comparison: Comparison
  accessoriesReturned: string[]
  missing: string[]
  damaged: string[]
  serialVerified: boolean | null
  serialSeen: string | null
  note: string | null
  outcome: string
  outcomeLabel: string
  photosInCount: number
  recordedBy: Person | null
  recordedAt: string | null
  approvedBy: Person | null
  approvedAt: string | null
  approvalNote: string | null
  formStored: boolean
  acknowledgement: Acknowledgement
}
export type Rejection = {
  at: string
  by: Person | null
  recordedBy: Person | null
  reason: string | null
  inspection: {
    conditionIn: string | null
    conditionInLabel: string | null
    accessoriesReturned: string[]
    missing: string[]
    damaged: string[]
    serialVerified: boolean | null
    note: string | null
    outcome: string
    outcomeLabel: string
    photosInCount: number
    hasSignedCopy: boolean
    acknowledged: boolean
  } | null
}
export type AssignmentFiles = {
  photosOut: FileMeta[]
  photosIn: FileMeta[]
  signedCopy: FileMeta | null
  returnSignedCopy: FileMeta | null
  rejected?: { at: string; photosIn: FileMeta[]; signedCopy: FileMeta | null }[]
}
export type AssetRef = { id: string; tag: string; name?: string; category?: string; categoryLabel?: string; serial?: string | null; status?: Status }
export type Assignment = {
  id: string
  status: AssignmentStatus
  open: boolean
  asset: AssetRef
  employee: Person | null
  assignedAt: string
  assignedOn: string
  assignedBy: Person | null
  conditionOut: string
  conditionOutLabel: string
  accessoriesOut: string[]
  photosOutCount: number
  expectedReturn: string | null
  overdue: boolean
  note: string | null
  handover: { documentId: string | null; formStored: boolean }
  acknowledgement: Acknowledgement
  returnedAt: string | null
  closedAt: string | null
  return: Inspection | null
  rejections: Rejection[]
  repairId: string | null
  files?: AssignmentFiles
  sample: boolean
  /** Sent back by a save: whether the handover or return form was stored in the vault. */
  handoverForm?: FormResult
  returnForm?: FormResult
  approval?: { by: string; notified: number }
  assetStatus?: { status: Status; label: string }
  form?: FormResult
}
export type FormResult = { stored: boolean; documentId?: string; version?: number; note?: string; reason?: string }
export type AssignmentList = { items: Assignment[]; counts: { holding: number; returnPending: number; unacknowledged: number; overdue: number }; today: string }

// ---------- Repairs ----------

export type RepairStatus = 'requested' | 'in_repair' | 'completed' | 'cancelled'
export type Repair = {
  id: string
  status: RepairStatus
  open: boolean
  asset: AssetRef
  assignmentId: string | null
  previousStatus: string
  previousStatusLabel: string
  heldBy: Person | null
  raisedAt: string
  raisedBy: Person | null
  issue: string
  underWarranty: boolean
  provider: string | null
  warrantyService: boolean
  expectedBack: string | null
  costPaise: number | null
  temporaryReplacementAssetId: string | null
  temporaryAssignmentId: string | null
  startedAt: string | null
  completedAt: string | null
  completedBy: Person | null
  conditionAfter: string | null
  returnedTo: Person | null
  note: string | null
  cancelledAt: string | null
  cancelReason: string | null
  sample: boolean
  temporaryReplacementStillOut?: { assignmentId: string; assetId: string; tag: string; note: string } | null
}
export type RepairList = {
  items: Repair[]
  counts: { requested: number; in_repair: number; completed: number; cancelled: number; open: number }
  completedCostPaise: number
}

// ---------- One asset ----------

export type AssetEvent = {
  id: string
  type: string
  at: string
  by: Person | null
  user: Person | null
  assignmentId: string | null
  summary: string | null
  details: unknown
}
export type AssetDetail = Asset & {
  photos: FileMeta[]
  currentAssignment: Assignment | null
  assignments: Assignment[]
  repairs: Repair[]
  history: AssetEvent[]
  historyTotal: number
  options: AssetOptions
}
export type HistoryPage = { asset: { id: string; tag: string; name: string; status: Status; statusLabel: string }; items: AssetEvent[] }

// ---------- Dashboard and reports ----------

export type Dashboard = {
  today: string
  counts: StatusCounts
  byCategory: { key: string; label: string; code: string; total: number; byStatus: Partial<Record<Status, number>> }[]
  warranty: { windows: { days: number; within: number }[]; expiring: number; expired: number }
  attention: { openRepairs: number; returnsWaitingApproval: number; overdueReturns: number; handoversNotAcknowledged: number; openAudits: number; missing: number; quarantine: number }
  holding: number
}
export type WarrantyReport = { items: Asset[]; counts: { expiring: number; expired: number }; windows: number[]; within: number; today: string }
export type PlanReason = { key: string; text: string }
export type PlanItem = Asset & { reasons: PlanReason[]; repairs: { count: number; costPaise: number } }
export type ReplacementPlan = {
  estimate: true
  today: string
  note: string
  thresholds: { repeatRepairCount: number; repairCostPercent: number; usefulLifeYears: Record<string, number | null> }
  counts: { total: number; past_useful_life: number; poor_condition: number; repeated_repairs: number; repair_cost: number }
  items: PlanItem[]
  truncated: boolean
}
export type BookValueReport = {
  estimate: true
  method: string
  asOf: string
  note: string
  totals: { purchasePaise: number; depreciationPaise: number; bookValuePaise: number; assets: number; estimated: number; notEstimated: number }
  byCategory: { key: string; label: string; assets: number; estimated: number; purchasePaise: number; bookValuePaise: number }[]
  items: { id: string; tag: string; name: string; category: string; categoryLabel: string; status: Status; purchaseDate: string | null; bookValue: BookValue }[]
  truncated: boolean
}
export type ConditionReport = {
  conditions: Option[]
  byCategory: { key: string; label: string; total: number; byCondition: Record<string, number> }[]
  totals: Record<string, number>
  total: number
  needAttention: number
}

export type AssetSettings = {
  usefulLifeYears: Record<string, number | null>
  salvagePercent: number
  warrantyAlertDays: number[]
  repairCostPercent: number
  repeatRepairCount: number
  handoverTerms: string
  own: { usefulLifeYears: Record<string, number>; salvagePercent: boolean; warrantyAlertDays: boolean; repairCostPercent: boolean; repeatRepairCount: boolean }
  defaults: { usefulLifeYears: Record<string, number>; salvagePercent: number; warrantyAlertDays: number[]; repairCostPercent: number; repeatRepairCount: number }
  standardTerms: string[]
} & AssetOptions

// ---------- Audits ----------

export type AuditResult = 'found' | 'missing' | 'wrong_place' | 'damaged' | 'not_checked'
export type AuditProgress = { total: number; found: number; missing: number; wrongPlace: number; damaged: number; notChecked: number; checked: number; percent: number }
export type AuditApplied = { missing: string[]; found: string[]; skipped: { tag: string; reason: string }[] }
export type AuditSummary = Omit<AuditProgress, 'checked' | 'percent'>
export type AuditRow = {
  id: string
  title: string
  scope: 'all' | 'branch' | 'category'
  category: string | null
  categoryLabel: string | null
  branch: BranchRef | null
  status: 'open' | 'closed'
  startedAt: string
  startedBy: Person | null
  closedAt: string | null
  closedBy: Person | null
  progress: AuditProgress
  summary: AuditSummary | null
  sample: boolean
}
export type AuditLine = {
  assetId: string
  tag: string
  name: string | null
  expectedStatus: Status
  expectedStatusLabel: string
  expectedAssignee: Person | null
  result: AuditResult
  note: string | null
  checkedAt: string | null
  checkedBy: Person | null
}
export type AuditRun = Omit<AuditRow, 'summary'> & {
  counts: AuditSummary
  summary: AuditSummary | null
  applied: AuditApplied | null
  lines: AuditLine[]
  appliedNow?: { applyMissing: boolean; applyFound: boolean }
}
export type AuditList = { items: AuditRow[]; open: number }

export type Reconciliation = {
  employee: Person & { status: string }
  holds: {
    assignmentId: string
    asset: AssetRef & { statusLabel?: string }
    since: string
    accessories: string[]
    expectedReturn: string | null
    overdue: boolean
    assignmentStatus: AssignmentStatus
  }[]
  missing: { id: string; tag: string; name: string; category: string; categoryLabel: string; serial: string | null; missingAt: string | null }[]
  note: string
}

/** One employee's assets (the block on the employee's page). */
export type EmployeeAssets = {
  employee: Person & { branch: BranchRef | null; status: string }
  current: Assignment[]
  missing: Asset[]
  history: Assignment[]
  counts: { holding: number; missing: number; returned: number }
  estimate: true
}

/** What the employee search (`GET /hrms/employees`) gives a picker. */
export type PickedPerson = { id: string; name: string; employeeCode?: string | null; title?: string | null }
