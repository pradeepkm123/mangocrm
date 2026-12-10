import { useQuery } from '@tanstack/react-query'
import { get } from '@/lib/api'
import { useCan } from '@/store/auth'

/** On site: our engineer's work on the product. */
export const WORK_LABEL = { not_started: 'Not started', started: 'Started', done: 'Done' } as const
export type WorkStatus = keyof typeof WORK_LABEL

/** Off site: where the product is between us and the W&S vendor (from the case's status). */
export const MATERIAL_LABEL = { not_sent: 'Not sent', with_vendor: 'With vendor', returned: 'Returned to us' } as const
export const materialOf = (c: { status: string; backOn?: string }): keyof typeof MATERIAL_LABEL => (c.status === 'With partner' ? 'with_vendor' : c.backOn ? 'returned' : 'not_sent')

/** A service engineer with how available they are today (GET /warranty/engineers: counts only, no job details). */
export type EngineerChoice = {
  id: string
  name: string
  role: string | null
  state: 'free' | 'busy' | 'away'
  jobs: number
  leave: { kind: 'leave' | 'weekoff'; half: 'first' | 'second' | null } | null
  permission: { from: string; to: string; now: boolean } | null
}

/** Engineers the warranty desk can pick, for people who open or update cases. */
export function useWarrantyEngineers() {
  const can = useCan()
  const enabled = can('warranty.create') || can('warranty.edit')
  return useQuery({ queryKey: ['warranty-engineers'], queryFn: () => get<EngineerChoice[]>('/warranty/engineers'), enabled, staleTime: 60_000, refetchInterval: 120_000 })
}

/** e.g. "Free now", "Busy · 2 open jobs", "On leave today", "On permission till 12:00". */
export function availability(e: EngineerChoice) {
  if (e.leave) return e.leave.kind === 'weekoff' ? 'Week-off today' : e.leave.half ? `On leave (${e.leave.half} half)` : 'On leave today'
  if (e.permission) return e.permission.now ? `On permission till ${e.permission.to}` : `Permission ${e.permission.from}–${e.permission.to}`
  if (e.state === 'busy') return `Busy · ${e.jobs} open job${e.jobs === 1 ? '' : 's'}`
  return 'Free now'
}
