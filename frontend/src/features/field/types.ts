import type { FileRef } from '@/lib/types'

export type Fix = { lat: number; lng: number; accuracy?: number; at: string }
/** `name` is the contact, `location` where the last check-in at this customer / lead was made (plans only). */
export type Target = { open?: boolean; kind: 'customer' | 'lead'; id: string; label: string; name?: string | null; company?: string | null; phone?: string; address?: string; location?: { lat: number; lng: number } | null }
export type DayStatus = 'not_started' | 'active' | 'at_site' | 'ended'

export type FieldSettings = { ratePerKm: number; petrolPerKm: number; minAccuracyM: number; maxSpeedKmh: number; requireCheckinPhoto: boolean; trackingIntervalSec: number }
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
  addedKm: number
  kmEntries: { km: number; note: string | null; at: string }[]
  rate: number
  allowance: number
  petrolRate: number
  petrol: number
  claim: number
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
  overdue?: boolean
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
  /** Earlier plans still not done. */
  overdue: Plan[]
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
  created: number
  km: number
  allowance: number
  petrol: number
  claim: number
  kmFlag: boolean
  firstIn: string | null
  lastOut: string | null
}
export type TeamTotals = { staff: number; onField: number; visits: number; created: number; km: number; allowance: number; petrol: number; claim: number }
export type Team = { date: string; rows: TeamRow[]; totals: TeamTotals }

export type Dashboard = {
  date: string
  today: string
  /** True when the caller only sees their own figures (no field.view_team). */
  self: boolean
  totals: TeamTotals
  plans: { total: number; visited: number; pending: number; overdue: number; items: Plan[] }
  rows: TeamRow[]
  /** Live today: people at a site, on the move, done for the day, not started. */
  live?: { atSite: number; moving: number; ended: number; notStarted: number }
  /** How the day's visits went: count per recorded outcome ("In progress" while still on site). */
  outcomes?: { outcome: string; count: number }[]
  /** The day's latest visits, newest first. */
  latest?: { id: string; user: { id: string; name: string }; target: { kind: 'customer' | 'lead'; id: string | null; label: string; open?: boolean }; at: string; outAt: string | null; outcome: string | null; createdHere: boolean }[]
  trend: { date: string; visits: number }[]
}

export type MonthRow = { date: string; startedAt: string; endedAt: string | null; autoEnded: boolean; visits: number; created: number; onSiteMinutes: number; trackKm: number; manualKm: number | null; addedKm: number; km: number; allowance: number; petrol: number; claim: number; kmFlag: boolean }
export type Month = { month: string; user: { id: string; name: string }; rows: MonthRow[]; totals: { days: number; visits: number; km: number; allowance: number; petrol: number; claim: number } }

export type ReportRow = { user: { id: string; name: string; title: string | null }; days: number; visits: number; created: number; onSiteMinutes: number; trackKm: number; km: number; manualDays: number; allowance: number; petrol: number; claim: number }
export type Report = { from: string; to: string; rows: ReportRow[]; totals: { days: number; visits: number; created: number; onSiteMinutes: number; km: number; allowance: number; petrol: number; claim: number } }

export type TargetHit = Target & { company?: string; stage?: string; priority?: string; assignee?: string | null; visits?: number; lastVisit?: string | null; visible: boolean }

export const STATUS_LABEL: Record<DayStatus, string> = { not_started: 'Not started', active: 'Travelling', at_site: 'At a site', ended: 'Day ended' }
export const STATUS_TONE = { not_started: 'neutral', active: 'info', at_site: 'ok', ended: 'accent' } as const
export const STATUS_COLOR: Record<DayStatus, string> = { not_started: '#8b8a9b', active: '#2f6fe4', at_site: '#2e9e6a', ended: '#8a63d2' }

/** "Company · contact" for a plan or visit target, falling back to the label snapshot. */
export const targetTitle = (t: Target) => (t.company || t.name ? [t.company, t.name].filter(Boolean).join(' · ') : t.label)

/** Google Maps directions to the saved location of a target, else its address; null when neither is known. */
export const directionsUrl = (t: Target) => {
  const dest = t.location ? `${t.location.lat},${t.location.lng}` : t.address?.trim()
  return dest ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(dest)}` : null
}

export const fmtMin = (m: number) => (m < 60 ? `${Math.round(m)} min` : `${Math.floor(m / 60)} h ${Math.round(m % 60)} min`)
export const fmtTime = (d?: string | null) => (d ? new Date(d).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' }) : '—')
