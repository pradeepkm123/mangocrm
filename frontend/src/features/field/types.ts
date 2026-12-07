import type { FileRef } from '@/lib/types'

export type Fix = { lat: number; lng: number; accuracy?: number; at: string }
export type Target = { kind: 'customer' | 'lead'; id: string; label: string; phone?: string; address?: string }
export type DayStatus = 'not_started' | 'active' | 'at_site' | 'ended'

export type FieldSettings = { ratePerKm: number; minAccuracyM: number; maxSpeedKmh: number; requireCheckinPhoto: boolean; trackingIntervalSec: number }
export type FieldMeta = { today: string; settings: FieldSettings; outcomes: string[]; purposes: string[]; staff: { id: string; name: string; title?: string }[] }

export type FieldDay = {
  id: string
  date: string
  startedAt: string
  endedAt: string | null
  autoEnded: boolean
  start: Fix | null
  end: Fix | null
  lastPoint: Fix | null
  startPhoto: FileRef | null
  endPhoto: FileRef | null
  startOdometer: number | null
  endOdometer: number | null
  trackKm: number
  manualKm: number | null
  manualReason: string | null
  km: number
  rate: number
  allowance: number
  points: number
  dropped: number
  kmFlag: boolean
}

export type Visit = {
  id: string
  date: string
  planId: string | null
  target: Target
  createdHere: boolean
  purpose: string | null
  checkIn: Fix
  checkOut: Fix | null
  outcome: string | null
  notes: string | null
  nextStep: { kind: 'followup' | 'task'; date: string; title?: string; taskId: string | null } | null
  minutes: number
  open: boolean
  autoClosed: boolean
  photos: FileRef[]
}

export type Plan = {
  id: string
  date: string
  status: 'planned' | 'visited' | 'cancelled'
  note: string | null
  cancelReason: string | null
  target: Target
  user: { id: string; name?: string }
  createdBy: { id: string; name: string } | null
  visitId: string | null
}

export type DayView = {
  date: string
  today: string
  user: { id: string; name: string }
  mine: boolean
  status: DayStatus
  day: FieldDay | null
  open: Visit | null
  visits: Visit[]
  track: { lat: number; lng: number; at: string }[]
  plans: Plan[]
  summary: { visits: number; created: number; onSiteMinutes: number }
}

export type TeamRow = {
  user: { id: string; name: string; title: string | null }
  status: DayStatus
  at: string | null
  startedAt: string | null
  endedAt: string | null
  lastPoint: Fix | null
  visits: number
  km: number
  allowance: number
  kmFlag: boolean
  firstIn: string | null
  lastOut: string | null
}
export type Team = { date: string; rows: TeamRow[]; totals: { staff: number; onField: number; visits: number; km: number; allowance: number } }

export type MonthRow = { date: string; startedAt: string; endedAt: string | null; autoEnded: boolean; visits: number; created: number; onSiteMinutes: number; trackKm: number; manualKm: number | null; km: number; allowance: number; kmFlag: boolean }
export type Month = { month: string; user: { id: string; name: string }; rows: MonthRow[]; totals: { days: number; visits: number; km: number; allowance: number } }

export type ReportRow = { user: { id: string; name: string; title: string | null }; days: number; visits: number; created: number; onSiteMinutes: number; trackKm: number; km: number; manualDays: number; allowance: number }
export type Report = { from: string; to: string; rows: ReportRow[]; totals: { days: number; visits: number; created: number; onSiteMinutes: number; km: number; allowance: number } }

export type TargetHit = Target & { company?: string; stage?: string; visits?: number; lastVisit?: string | null; visible: boolean }

export const STATUS_LABEL: Record<DayStatus, string> = { not_started: 'Not started', active: 'Travelling', at_site: 'At a site', ended: 'Day ended' }
export const STATUS_TONE = { not_started: 'neutral', active: 'info', at_site: 'ok', ended: 'accent' } as const
export const STATUS_COLOR: Record<DayStatus, string> = { not_started: '#8b8a9b', active: '#2f6fe4', at_site: '#2e9e6a', ended: '#8a63d2' }

export const fmtMin = (m: number) => (m < 60 ? `${Math.round(m)} min` : `${Math.floor(m / 60)} h ${Math.round(m % 60)} min`)
export const fmtTime = (d?: string | null) => (d ? new Date(d).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' }) : '—')
