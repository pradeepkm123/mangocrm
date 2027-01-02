import type { Listed, Meta } from '../types'

/** What the policy library reads from /hrms/policies (docs/modules/hrms.md, "Phase H7"). */
export type { Listed, Meta }
export type Status = 'draft' | 'current' | 'retired'
export type Option = { key: string; label: string }
export type PersonRef = { id: string; name: string; title: string | null }

/** A row of the list: no file, no link, no text of any paper. */
export type Policy = {
  id: string
  title: string
  category: string
  categoryLabel: string
  status: Status
  statusLabel: string
  summary: string | null
  versionCount: number
  latestVersion: { n: number; effectiveFrom: string; fileName: string | null } | null
  /** The revision this copy was read at: an edit carries it, and a change by someone else since is refused with 409. */
  rev: number
  createdAt: string
  updatedAt: string
}

export type PolicyList = {
  items: Policy[]
  counts: { draft: number; current: number; retired: number; all: number }
  categories: Option[]
  statuses: Option[]
  /** The purpose a policy paper is uploaded with. */
  filePurpose: string
  limits: { versions: number; title: number; summary: number; note: number }
  /** How a policy reaches employees, in the server's words. */
  reach: string
}

export type Version = {
  n: number
  fileName: string | null
  mime: string | null
  size: number
  effectiveFrom: string
  note: string | null
  addedBy: PersonRef | null
  addedAt: string
}

export type PolicyDetail = Policy & {
  versions: Version[]
  retiredReason: string | null
  statusAt: string | null
  statusBy: PersonRef | null
  createdBy: PersonRef | null
  publishAsAnnouncement: { how: string; announcementCategory: string; path: string; notified: false }
  /** What the server will accept now: the moves it lists are the only ones offered. */
  can: { edit: boolean; addVersion: boolean; moveTo: Status[] }
}

export type HistoryItem = {
  id: string
  action: string
  summary: string
  changes: Record<string, unknown> | null
  userName: string | null
  userId: string | null
  at: string
}
export type History = { items: HistoryItem[] }

// ---------- The settings overview ----------

export type SettingsSection = {
  key: string
  title: string
  /** The page that changes it, as an address in the app. */
  where: string
  lastChanged: { at: string; by: string | null } | null
  values: Record<string, unknown>
}
export type SettingsOverview = { readOnly: boolean; note: string; sections: SettingsSection[] }
