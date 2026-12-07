export type CallStatus = 'pending' | 'accepted' | 'existing' | 'ignore_requested' | 'ignored'
export type Direction = 'incoming' | 'outgoing' | 'missed'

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
  match: { kind: 'lead' | 'customer' | 'staff' | null; id?: string; label?: string }
  status: CallStatus | null
  leadId: { id: string; leadNo: number; firstName: string; lastName?: string; stage: string } | null
  ignoreReason?: string
  ignoreNote?: string
  requestedBy: Named
  requestedAt?: string
  decidedBy: Named
  decisionNote?: string
  note?: string
}

export type Counts = Record<CallStatus, number> & { all: number }
export type CallSettings = { minCallMinutes: number; reasons: string[] }
export type Device = { id: string; name: string; tokenTail: string; user: { id: string; name?: string }; lastSeenAt: string | null; lastBatch: { received: number; created: number; at: string } | null; totalCalls: number; createdAt: string }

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
  lead: { id: string; leadNo: number; name: string; company?: string; phone?: string; stage: string; priority: string; followUp?: string; location?: string } | null
}
export type LeadListFull = LeadListSummary & { canManage: boolean; items: LeadListItem[] }

export const STATUS_TABS: { key: CallStatus | 'all'; label: string; color: string }[] = [
  { key: 'pending', label: 'Waiting', color: '#b07d0e' },
  { key: 'accepted', label: 'Added to leads', color: '#2e9e6a' },
  { key: 'existing', label: 'Already leads', color: '#4a6fd1' },
  { key: 'ignore_requested', label: 'Ignore — waiting approval', color: '#d9363e' },
  { key: 'ignored', label: 'Ignored', color: '#8b8a9b' },
  { key: 'all', label: 'All calls', color: '#8a63d2' },
]

export const fmtDur = (s: number) => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`)
export const ingestUrl = () => `${import.meta.env.VITE_API_URL || window.location.origin}/api/v1/calls/ingest`
