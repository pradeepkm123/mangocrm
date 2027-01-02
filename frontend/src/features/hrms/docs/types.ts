/**
 * What the employee documents pages read from /hrms (docs/modules/hrms.md, "Phase H3"). Dates are ISO moments, or
 * `YYYY-MM-DD` for a last day or a joining date. Money is integer paise. A list or a detail never carries a file id or a
 * link: a document opens only through the audited opener (`Opened`).
 */
import type { Meta } from '../types'

export type { Listed } from '../types'
export type { Meta }

export type Who = { id: string; name: string; title: string | null }

// ---------- Documents ----------

export type DocStatus = 'draft' | 'approved' | 'released' | 'revoked'
export type DocSource = 'generated' | 'uploaded' | 'payslip'
export type DocHow = 'template' | 'upload' | 'payroll' | 'service'
export type Expiry = 'valid' | 'expiring' | 'expired' | null
export type DocTypeInfo = { key: string; label: string; how: DocHow }

export type DocVersion = {
  n: number
  current: boolean
  createdAt: string
  createdBy: Who | null
  note: string | null
  mime: string | null
  size: number
  sha256: string | null
  /** False for the watermarked preview of a letter that is still a draft. */
  final: boolean
  letterDate: string | null
  subject: string | null
  templateVersion: number | null
  approvedAt: string | null
  approvedBy: Who | null
  releasedAt: string | null
  releasedBy: Who | null
}

export type EmpDoc = {
  id: string
  userId: string
  employee: (Who & { employeeCode: string | null }) | null
  type: string
  typeLabel: string
  title: string
  referenceNo: string | null
  /** A payslip's month, `YYYY-MM`. */
  period: string | null
  status: DocStatus
  source: DocSource
  currentVersion: number
  template: { id: string; name: string | null } | null
  validUntil: string | null
  expiry: Expiry
  approvedAt: string | null
  approvedBy: Who | null
  releasedAt: string | null
  releasedBy: Who | null
  revokedAt: string | null
  revokedBy: Who | null
  revokedReason: string | null
  versions: DocVersion[]
  createdBy: Who | null
  createdAt: string
  updatedAt: string
}

export type DocList = { items: EmpDoc[]; counts: Record<DocStatus, number>; types: DocTypeInfo[]; today: string }

export type TypeRef = { type: string; label: string }

export type MissingRow = {
  employee: { id: string; name: string; title: string | null; employeeCode: string | null; department: string | null; branch: string | null }
  missing: TypeRef[]
  have: number
}
export type MissingList = { required: TypeRef[]; summary: { employees: number; incomplete: number; complete: number; truncated?: boolean; cap?: number }; items: MissingRow[] }

export type Vault = {
  employee: { id: string; name: string; title: string | null; status: string; branch: { id: string; name: string } | null; employeeCode: string | null; department: string | null; joinDate: string | null }
  required: TypeRef[]
  missing: TypeRef[]
  expired: { id: string; type: string; typeLabel: string; title: string; validUntil: string }[]
  counts: { documents: number; missing: number }
  documents: EmpDoc[]
  types: DocTypeInfo[]
}

/** The audited opener's answer: a link that lasts five minutes. */
export type Opened = {
  id: string
  name: string
  mime: string
  size: number
  url: string
  expiresAt: string
  expiresInSeconds: number
  document: { id: string; title: string; version: number; status: DocStatus; preview: boolean }
}

export type AccessAction = 'view' | 'download' | 'modify' | 'release' | 'approve' | 'revoke' | 'generate'
export type AccessRow = { id: string; action: AccessAction; versionN: number | null; userId: string | null; userName: string | null; at: string; ip: string | null; note: string | null }
export type AccessLog = { document: { id: string; title: string; type: string; typeLabel: string; referenceNo: string | null; employee: Who | null }; items: AccessRow[] }

export type MissingDetail = { key: string; label: string }

/** What a release says about the email, plainly. */
export type EmailResult = { requested: boolean; delivered: boolean; status: string; attached: boolean; reason: string | null; note: string | null }
export type Released = { document: EmpDoc; notified: boolean; email: EmailResult }

// ---------- Templates and settings ----------

export type TemplateStatus = 'draft' | 'approved'
export type Template = {
  id: string
  type: string
  typeLabel: string
  name: string
  subject: string
  status: TemplateStatus
  version: number
  isDefault: boolean
  notice: string | null
  /** The `extra.` values HR must type each time a letter is made from it. */
  extras: string[]
  approvedAt: string | null
  approvedBy: Who | null
  approvedVersion: number | null
  createdBy: Who | null
  updatedBy: Who | null
  createdAt: string
  updatedAt: string
  body?: string
  revisions?: { version: number; name: string; subject: string; body: string; savedAt: string }[]
}
export type Placeholder = { key: string; label: string; salary: boolean; token: string }
export type TemplateList = {
  items: Template[]
  approved: Record<string, number>
  types: { key: string; label: string; salary: boolean }[]
  placeholders: Placeholder[]
  extraSyntax: string
}
export type DefaultsResult = { created: Template[]; skipped: { type: string; typeLabel: string }[]; notice: string }

export type LetterSettings = {
  signatoryName: string
  signatoryTitle: string
  placeSignature: boolean
  referenceFormats: Record<string, string>
  requiredTypes: string[]
  expiryWarnDays: number
  signatureAvailable: boolean
  tokens: string[]
  types: { key: string; label: string; how: DocHow; salary: boolean; hasSeries: boolean; requirable: boolean }[]
  examples: Record<string, string>
}

// ---------- Payslip files ----------

export type PayslipState = 'none' | 'current' | 'outdated' | 'revoked'
export type PayslipRow = {
  userId: string
  name: string
  employeeCode: string | null
  title: string | null
  branch: string | null
  state: PayslipState
  documentId: string | null
  documentStatus: DocStatus | null
  version: number | null
  generatedAt: string | null
  releasedAt: string | null
}
export type PayslipList = {
  month: string
  label: string
  finalised: boolean
  canGenerate: boolean
  summary: { employees: number } & Record<PayslipState, number>
  items: PayslipRow[]
}
export type PayslipRun = {
  month: string
  label: string
  created: number
  newVersions: number
  unchanged: number
  failed: { userId: string; name: string | null; reason: string }[]
  items: { userId: string; name: string | null; status: 'created' | 'new_version' | 'unchanged'; documentId: string; version: number; lossyLetters?: number }[]
}

// ---------- The directory ----------

export type EmployeeRow = {
  id: string
  name: string
  email: string
  title: string | null
  status: 'active' | 'invited' | 'disabled'
  branch: { id: string; name: string | null } | null
  employeeCode: string | null
  department: string | null
  joinDate: string | null
  documentCount: number
  missingCount: number
  missing: string[]
  expiredCount: number
}
export type EmployeeList = { items: EmployeeRow[]; filters: { departments: string[]; statuses: string[] } }

export type Pay = {
  salary: {
    mode: 'monthly' | 'structured'
    monthly: number
    basic: number
    hra: number
    allowances: number
    gross: number
    pfEnabled: boolean
    pfCapped: boolean
    esiEnabled: boolean
    ptEnabled: boolean
    tds: number
    tdsMode: string
  } | null
  bank: { accountName: string | null; bankName: string | null; accountMasked: string | null; ifsc: string | null; branch: string | null } | null
}

export type EmployeeDetail = {
  id: string
  name: string
  email: string
  phone: string | null
  title: string | null
  status: 'active' | 'invited' | 'disabled'
  role: string | null
  manager: { id: string; name: string } | null
  branch: { id: string; name: string } | null
  profile: { employeeCode: string | null; department: string | null; joinDate: string | null; dob: string | null }
  documents: { count: number; missing: TypeRef[]; expiry: { id: string; type: string; title: string; validUntil: string; expiry: 'expired' | 'expiring' }[] }
  /** Only in the answer to `?include=pay`, which is audited. */
  pay?: Pay
}
