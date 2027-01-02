import type { FileRef } from '@/lib/types'
import type { Listed, Person } from '../types'

/** What the feedback and complaint pages read from /hrms/my/feedback and /hrms/grievances (docs/modules/hrms.md, phase H2). Dates are ISO moments. */

export type Kind = 'feedback' | 'complaint'
export type Concerns = 'none' | 'hr' | 'super_admin'
export type Status = 'submitted' | 'in_review' | 'waiting_employee' | 'resolved' | 'acknowledged' | 'closed' | 'reopened' | 'reopen_requested'
export type TicketPriority = 'low' | 'medium' | 'high' | 'urgent'

// ---------- What the form offers (sent with the person's own list) ----------

export type FormCategory = { key: string; label: string; kind: Kind; confidential: boolean }
export type ConcernOption = { key: Concerns; label: string; hint: string }
export type FormLimits = { subject: number; description: number; files: number; message: number; reopenReason: number; perHour: number }
export type FormOptions = {
  categories: FormCategory[]
  concerns: ConcernOption[]
  limits: FormLimits
  /** Statuses with the words the employee reads. */
  statuses: { key: Status; label: string }[]
}

// ---------- The employee's side ----------

export type MyRow = {
  id: string
  ticketId: string
  kind: Kind
  kindLabel: string
  category: string
  categoryLabel: string
  subject: string
  status: Status
  statusLabel: string
  replies: number
  attachments: number
  createdAt: string
  updatedAt: string
  lastActivityAt: string
}
export type MyList = { items: MyRow[]; counts: { open: number } } & FormOptions

/** One step of the tracking page: when the ticket last entered it, and whether it is there now. */
export type Step = { key: Status; label: string; at: string | null; current: boolean }

export type MyMessage = {
  id: string
  from: 'you' | 'officer'
  /** What the officer signed as: HR, Super Admin or Escalation contact. */
  label: string | null
  authorName: string | null
  text: string
  isResolution: boolean
  at: string
}
export type MyReopen = { id: string; reason: string; at: string; status: 'pending' | 'approved' | 'refused'; decidedAt: string | null; decisionReason: string | null }
export type MyTicket = {
  id: string
  ticketId: string
  kind: Kind
  kindLabel: string
  category: string
  categoryLabel: string
  subject: string
  description: string
  concerns: Concerns
  status: Status
  statusLabel: string
  steps: Step[]
  officer: { name: string } | null
  thread: MyMessage[]
  timeline: { at: string; status: Status; statusLabel: string; by: 'you' | 'officer'; reason: string | null }[]
  resolution: { text: string; at: string } | null
  acknowledgedAt: string | null
  closedAt: string | null
  closeReason: string | null
  reopenRequests: MyReopen[]
  attachments: FileRef[]
  canReply: boolean
  canAcknowledge: boolean
  canRequestReopen: boolean
  createdAt: string
  updatedAt: string
  lastActivityAt: string
}

// ---------- HR's side ----------

export type InboxRow = {
  id: string
  ticketId: string
  kind: Kind
  kindLabel: string
  category: string
  categoryLabel: string
  /** The server's word for a ticket the sender or the category keeps private. */
  sensitive: boolean
  concerns: Concerns
  priority: TicketPriority
  status: Status
  statusLabel: string
  /** Null for a confidential ticket: it is shown only when opened (and opening is audited). */
  subject: string | null
  submittedBy: Person | null
  assignedTo: Person | null
  attachments: number
  messages: number
  reopenPending: boolean
  sample: boolean
  createdAt: string
  updatedAt: string
  lastActivityAt: string
}
export type InboxCounts = {
  total: number
  open: number
  unassigned: number
  assignedToMe: number
  urgent: number
  reopenRequests: number
  byStatus: Record<Status, number>
}
export type Inbox = {
  items: InboxRow[]
  counts: InboxCounts
  categories: FormCategory[]
  priorities: TicketPriority[]
  statuses: { key: Status; label: string }[]
  kinds: { key: Kind; label: string }[]
}
export type InboxResult = Listed<Inbox>

export type OfficerMessage = {
  id: string
  by: 'employee' | 'officer'
  label: string | null
  kind: 'reply' | 'note'
  text: string
  isResolution: boolean
  at: string
  author: Person | null
}
export type OfficerStep = { at: string; from: Status | null; to: Status; statusLabel: string; by: 'employee' | 'officer'; user: Person | null; reason: string | null }
export type OfficerReopen = {
  id: string
  reason: string
  at: string
  from: Status
  status: 'pending' | 'approved' | 'refused'
  decidedAt: string | null
  decidedBy: Person | null
  decisionReason: string | null
}
export type ViewerRole = 'super_admin' | 'hr' | 'escalation_contact'

export type OfficerTicket = {
  id: string
  ticketId: string
  kind: Kind
  kindLabel: string
  category: string
  categoryLabel: string
  subject: string
  description: string
  concerns: Concerns
  sensitive: boolean
  priority: TicketPriority
  status: Status
  statusLabel: string
  submittedBy: (Person & { branch: string | null }) | null
  assignedTo: Person | null
  assignedAt: string | null
  assignedBy: Person | null
  thread: OfficerMessage[]
  timeline: OfficerStep[]
  resolution: { text: string; at: string; by: Person | null } | null
  acknowledgedAt: string | null
  closedAt: string | null
  closeReason: string | null
  reopenRequests: OfficerReopen[]
  attachments: FileRef[]
  nextStatuses: Status[]
  sample: boolean
  createdAt: string
  updatedAt: string
  lastActivityAt: string
  viewerRole: ViewerRole
  can: {
    reply: boolean
    note: boolean
    triage: boolean
    assign: boolean
    setStatus: Status[]
    resolve: boolean
    close: boolean
    decideReopen: boolean
  }
  assignees: Person[]
  /** Sent back by an action that told the employee: how many were told, through which channel. */
  told?: { notified: number; channels?: { app: number }; note?: string }
}

export type GrievanceSettings = {
  escalationUserId: string | null
  escalationUser: Person | null
  needsAttention: boolean
  canEdit: boolean
  candidates?: Person[]
  note: string
}

/** The five-minute link an audited opener gives for a confidential file. It is used at once and never kept. */
export type OpenedFile = FileRef & { url: string; expiresAt: string; expiresInSeconds: number }
