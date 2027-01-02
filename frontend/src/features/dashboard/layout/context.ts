import { createContext, useContext } from 'react'
import type { AuditEntry, Profile } from '@/lib/types'
import type { Overview } from '../../billing/types'
import type { GuideToday } from '../../guide/data'
import type { CrmOverview, NetworkData } from '../network'

/** GET /dashboard: each part is there only when the caller has its permission (the server leaves out the rest). */
export type Dash = {
  range: { from: string; to: string; key: string }
  leads?: {
    total: number; created: number; open: number; pipelineValue: number; expectedRevenue: number; won: number; wonValue: number; lost: number; conversion: number
    followUpsToday: number; followUpsOverdue: number; funnel: { stage: string; n: number; value: number }[]; bySource: { source: string; n: number }[]
  }
  services?: { created: number; resolved: number; unassigned: number; new: number; assigned: number; inProgress: number; pending: number; awaiting: number; byType: { type: string; n: number }[]; load: { name: string; n: number }[] }
  revenue?: { collected: number; payments: number; collectedToday: number; paymentsToday: number; billed: number; invoices: number; outstanding: number; overdue: number; unpaidInvoices: number; trend: { month: string; total: number; n: number }[] }
  tasks: { pending: number; todayMeetings: { id: string; title: string; time?: string; type: string }[] }
  activity?: AuditEntry[]
  performance?: { id: string; name: string; newLeads: number; won: number; wonValue: number; conversion: number; jobsResolved: number; tasksDone: number }[]
}

/** The figures several widgets share, each asked for only while a widget that shows them is drawn. */
export type SourceKey = 'dash' | 'network' | 'crm' | 'money'
export type Source<T> = { data: T | undefined; error: unknown; refetch: () => void }

/** Who is looking: all that decides whether a widget may be had at all (no figures needed). */
export type AccessCtx = {
  profile: Profile | null
  can: (perm: string) => boolean
  /** Finance logins (or a company role that works like Finance) also see where the money stands. */
  finance: boolean
  /** The browser offers to install the app (the suggestion card may say so). */
  installEvent: boolean
}

/** Everything a widget may need from the page: who is looking, the shared figures and the date range. */
export type DashCtx = AccessCtx & {
  guide: GuideToday | undefined
  dash: Source<Dash>
  network: Source<NetworkData>
  crm: Source<CrmOverview>
  money: Source<Overview>
  range: string
  setRange: (k: string) => void
  custom: { from: string; to: string }
  setCustom: (c: { from: string; to: string }) => void
  /** The range in words, lower case: "this month". */
  rangeLabel: string
  /** The query string values the figures are asked for with. */
  params: Record<string, string>
}

const Ctx = createContext<DashCtx | null>(null)
export const DashProvider = Ctx.Provider
export function useDash(): DashCtx {
  const c = useContext(Ctx)
  if (!c) throw new Error('useDash needs the dashboard')
  return c
}
