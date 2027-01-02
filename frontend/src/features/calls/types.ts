import { apiOrigin } from '@/lib/utils'

export type CallStatus = 'pending' | 'missed' | 'called_back' | 'accepted' | 'existing' | 'ignore_requested' | 'ignored'
export type Direction = 'incoming' | 'outgoing' | 'missed' | 'rejected'
export type Track = 'all' | 'sim1' | 'sim2'

type Named = { id: string; name: string } | null
export type Call = {
  id: string
  userId: Named
  deviceId: string | null
  source: 'device' | 'manual'
  phone: string
  rawNumber?: string
  contactName?: string
  direction: Direction
  startedAt: string
  durationSec: number
  simSlot?: number
  simLabel?: string
  match: { kind: 'lead' | 'customer' | 'staff' | null; id?: string; label?: string }
  status: CallStatus | null
  leadId: { id: string; leadNo: number; firstName: string; lastName?: string; stage: string; open?: boolean } | null // open false: another person's lead
  ignoreReason?: string
  ignoreNote?: string
  requestedBy: Named
  requestedAt?: string
  decidedBy: Named
  decisionNote?: string
  calledBackAt?: string
  calledBackBy: Named
  calledBackCallId?: string | null
  note?: string
}

export type Counts = Record<CallStatus, number> & { all: number }
export type CallSettings = { minCallMinutes: number; reasons: string[]; incomingCalls: boolean; outgoingCalls: boolean; missedCalls: boolean; appDownloadUrl: string | null }
export type Device = {
  id: string
  name: string
  tokenTail: string
  deviceModel: string | null
  sims: string[]
  user: { id: string; name?: string; role?: string | null; photoUrl?: string | null; track: Track }
  lastSeenAt: string | null
  lastBatch: { received: number; created: number; at: string } | null
  totalCalls: number
  createdAt: string
  /** No sync for over a day. */
  stale: boolean
}

export type ReportRow = { user: { id: string; name: string }; calls: number; incoming: number; outgoing: number; missed: number; talkSec: number; accepted: number; existing: number; ignored: number; ignoreRequested: number; pending: number }
export type CallReport = { from: string; to: string; rows: ReportRow[]; totals: Omit<ReportRow, 'user'>; days: { date: string; calls: number; accepted: number }[] }

export type ItemStatus = 'pending' | 'called' | 'not_reachable' | 'interested' | 'not_interested'
export const ITEM_LABEL: Record<ItemStatus, string> = { pending: 'To call', called: 'Called', not_reachable: 'Not reachable', interested: 'Interested', not_interested: 'Not interested' }
export const ITEM_TONE = { pending: 'neutral', called: 'info', not_reachable: 'warn', interested: 'ok', not_interested: 'bad' } as const
export type Progress = Record<ItemStatus, number> & { total: number; done: number }
export type LeadListSummary = { id: string; name: string; description: string | null; assignee: { id: string; name?: string }; createdBy: { id: string; name: string } | null; progress: Progress; createdAt: string; updatedAt: string }
export type LeadListItem = {
  leadId: string
  status: ItemStatus
  note: string | null
  updatedAt: string | null
  updatedBy: string | null
  // `open: false`: the list gives the contact details, but the lead's own page is not this login's.
  lead: { id: string; leadNo: number; name: string; company?: string; phone?: string; stage: string; priority: string; followUp?: string; location?: string; open?: boolean } | null
}
export type LeadListFull = LeadListSummary & { canManage: boolean; items: LeadListItem[] }

export const STATUS_TABS: { key: CallStatus | 'all'; label: string; color: string }[] = [
  { key: 'pending', label: 'Waiting', color: '#b07d0e' },
  { key: 'missed', label: 'Missed — call back', color: 'var(--bad)' },
  { key: 'accepted', label: 'Added to leads', color: '#2e9e6a' },
  { key: 'existing', label: 'Already leads', color: '#4a6fd1' },
  { key: 'ignore_requested', label: 'Ignore — waiting approval', color: '#d9363e' },
  { key: 'ignored', label: 'Ignored', color: '#8b8a9b' },
  { key: 'all', label: 'All calls', color: '#8a63d2' },
]

export const TRACK_OPTIONS: { value: Track; label: string }[] = [
  { value: 'all', label: 'All SIMs' },
  { value: 'sim1', label: 'SIM 1' },
  { value: 'sim2', label: 'SIM 2' },
]
export const DIR_LABEL: Record<Direction, string> = { incoming: 'Incoming', outgoing: 'Outgoing', missed: 'Missed', rejected: 'Rejected' }
export const isMissed = (d: Direction) => d === 'missed' || d === 'rejected'
/** "SIM 1", "SIM 1 (Jio)" or the phone's own SIM name (same rule as the server). */
export const simText = (c: Pick<Call, 'simSlot' | 'simLabel'>) => {
  if (!c.simSlot) return c.simLabel || null
  return c.simLabel && !/^sim\s*\d$/i.test(c.simLabel) ? `SIM ${c.simSlot} (${c.simLabel})` : `SIM ${c.simSlot}`
}
export const leadName = (c: Pick<Call, 'leadId'>) => (c.leadId ? [c.leadId.firstName, c.leadId.lastName].filter(Boolean).join(' ') : null)
export const fmtDur = (s: number) => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`)
export const ingestUrl = () => `${apiOrigin()}/api/v1/calls/ingest`
