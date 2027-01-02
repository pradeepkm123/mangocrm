import type { FileRef } from '@/lib/types'

/** What the HRMS pages read from /hrms (docs/modules/hrms.md). Dates are ISO moments, or `YYYY-MM-DD` for `expiresOn`. */

export type Meta = { total: number; page: number; limit: number; pages: number }
/** A list answer: `data` is whatever the route sends, `meta` the paging. */
export type Listed<T> = { data: T; meta: Meta }

export type Priority = 'normal' | 'important' | 'urgent'
export type Category = { key: string; label: string }
export type Ref = { id: string; name: string }
export type Person = { id: string; name: string; title: string | null }

// ---------- Audience ----------

export type AudienceMode = 'all' | 'branches' | 'people'
/** What is sent when a post or an event is saved. */
export type AudienceInput = { mode: AudienceMode; branchIds: string[]; userIds: string[] }
/** What HR reads back: the branches and the people named. */
export type AudienceView = { mode: AudienceMode; branches: Ref[]; people: Ref[] }

// ---------- Announcements ----------

export type PostState = 'draft' | 'scheduled' | 'published' | 'expired' | 'archived'

/** A post as HR sees it. */
export type ManagePost = {
  id: string
  title: string
  body: string
  category: string
  categoryLabel: string
  priority: Priority
  status: 'draft' | 'scheduled' | 'published' | 'archived'
  state: PostState
  audience: AudienceView
  attachments: FileRef[]
  pinned: boolean
  expiresOn: string | null
  commentsEnabled: boolean
  ackRequired: boolean
  publishAt: string | null
  publishedAt: string | null
  editedAt: string | null
  archivedAt: string | null
  remindedAt: string | null
  author: Person | null
  updatedBy: Person | null
  createdAt: string
  updatedAt: string
  stats: { audience: number; viewed: number; acknowledged: number; comments: number }
  /** Sent back when the save published the post: how many it is for and how many were told. */
  told?: { audience: number; notified: number }
}
export type ManagePostList = { items: ManagePost[]; counts: Record<PostState, number>; categories: Category[]; priorities: Priority[]; today: string }

/** A post as an employee sees it (`body` only on the one opened). */
export type FeedPost = {
  id: string
  title: string
  snippet: string
  body?: string
  category: string
  categoryLabel: string
  priority: Priority
  pinned: boolean
  publishedAt: string
  expiresOn: string | null
  edited: boolean
  author: { name: string; title: string | null } | null
  attachments: FileRef[]
  commentsEnabled: boolean
  commentCount: number
  ackRequired: boolean
  viewed: boolean
  acknowledged: boolean
  acknowledgedAt: string | null
}
export type FeedList = { items: FeedPost[]; counts: { unread: number; needsAck: number }; categories: Category[] }

export type PostComment = { id: string; text: string; createdAt: string; author: Person; mine: boolean }
export type CommentList = { enabled: boolean; items: PostComment[] }

export type TrackRow = { id: string; name: string; title: string | null; viewedAt: string | null; acknowledgedAt: string | null }
export type Tracking = {
  post: { id: string; title: string; ackRequired: boolean; state: PostState }
  summary: { audience: number; viewed: number; acknowledged: number }
  items: TrackRow[]
}
export type RemindResult = { pending: number; notified: number; remindedAt: string; nextAt: string; channels: { app: number }; note: string }

// ---------- Events ----------

export type EventState = 'draft' | 'scheduled' | 'upcoming' | 'past' | 'cancelled' | 'archived'
export type Response = 'attending' | 'not_attending' | 'pending'

export type EventReminder = { minutes: number; at: string; sentAt: string | null; skipped: boolean }
export type EventStats = { invited: number; attending: number; notAttending: number; pending: number; attended: number; absent: number }

/** An event as HR sees it. */
export type ManageEvent = {
  id: string
  name: string
  description: string
  place: string
  startsAt: string
  endsAt: string | null
  closesAt: string
  status: 'draft' | 'scheduled' | 'published' | 'cancelled' | 'archived'
  state: EventState
  audience: AudienceView
  image: FileRef | null
  photos: FileRef[]
  reminders: EventReminder[]
  publishAt: string | null
  publishedAt: string | null
  cancelledAt: string | null
  cancelReason: string | null
  editedAt: string | null
  archivedAt: string | null
  author: Person | null
  createdAt: string
  updatedAt: string
  stats: EventStats
  /** Sent back by a save that sent invitations or told people of a change. */
  told?: EventTold
}
export type ManageEventList = { items: ManageEvent[]; counts: Record<EventState, number>; now: string }

/** An event as an invitee sees it. */
export type MyEvent = {
  id: string
  name: string
  description: string
  place: string
  startsAt: string
  endsAt: string | null
  status: 'published' | 'cancelled'
  state: 'upcoming' | 'cancelled' | 'past'
  cancelReason: string | null
  image: FileRef | null
  photos: FileRef[]
  myResponse: Response
  myNote: string | null
  respondedAt: string | null
  attended: boolean | null
  canRespond: boolean
  attendingCount: number
}

export type Invitee = {
  id: string
  name: string
  title: string | null
  response: Response
  note: string | null
  respondedAt: string | null
  attended: boolean | null
  attendedAt: string | null
}
export type InviteeList = { event: { id: string; name: string; state: EventState; startsAt: string }; summary: EventStats; items: Invitee[] }

// ---------- HR landing and audit ----------

export type Overview = {
  today: string
  employees: { active: number }
  /** `awaitingTruncated`: more live posts ask for acknowledgement than the count reads (the newest `awaitingCap`). */
  announcements: Record<PostState, number> & { pinned: number; awaitingAcknowledgement: number; awaitingTruncated?: boolean; awaitingCap?: number }
  /** `awaitingTruncated`: more events are coming up than the count reads (the nearest `awaitingCap`). */
  events: Record<EventState, number> & { awaitingReplies: number; awaitingTruncated?: boolean; awaitingCap?: number }
  /** Tickets the caller may read (the server counts them under the same rule as the inbox). */
  grievances?: { total: number; open: number; unassigned: number; assignedToMe: number; urgent: number; reopenRequests: number; byStatus: Record<string, number> }
  /** Employee documents still missing (phase H3), as the server counts them. */
  documents?: { employeesMissing: number; missing: number; required: number; truncated?: boolean; cap?: number }
  /** Resignations in progress (phase H4), and those past the last working day. */
  exits?: { open: number; overdue: number }
  /** Settlements waiting for someone (phase H5). */
  settlements?: { awaitingApproval: number; awaitingHrApproval: number; awaitingSuperAdminApproval: number; awaitingPayment: number }
  /** The policy library (phase H7): how many are current and how many are still drafts. */
  policies?: { current: number; draft: number }
  recent: AuditRow[]
}

export type AuditRow = {
  id: string
  action: string
  summary: string
  userId?: string | null
  userName: string | null
  entity?: string | null
  entityId?: string | null
  changes?: Record<string, { from: unknown; to: unknown }> | null
  ip?: string | null
  createdAt: string
}
export type AuditList = { items: AuditRow[]; actions: string[]; people: Ref[] }

/**
 * Who a save of an event told. Sending the invitations: `invited` people it is for and `notified` told. Changing a live event:
 * `moved` people told of a new time or place, and `invited` (an answer in its own right) for people added to the audience.
 * Cancelling: `notified`.
 */
export type EventTold = { invited?: number | { invited: number; notified: number }; notified?: number; moved?: number }
