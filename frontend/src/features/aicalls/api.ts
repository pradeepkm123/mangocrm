import { useQuery } from '@tanstack/react-query'
import { get } from '@/lib/api'
import { fmtDateTime } from '@/lib/utils'
import type { Campaign, Settings } from './types'

export const useAiSettings = () => useQuery({ queryKey: ['aicalls', 'settings'], queryFn: () => get<Settings>('/ai-calls/settings') })

export function whenText(c: Campaign) {
  if (c.status === 'draft') return `Prepared ${fmtDateTime(c.createdAt)}`
  if (c.finishedAt && c.status !== 'running') return `${c.status === 'cancelled' ? 'Cancelled' : 'Finished'} ${fmtDateTime(c.finishedAt)}`
  return `Started ${fmtDateTime(c.startedAt || c.createdAt)}`
}
