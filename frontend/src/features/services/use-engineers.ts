import { useQuery } from '@tanstack/react-query'
import { get } from '@/lib/api'
import type { EngineersBoard } from './ops'

/** Service engineers right now: free, busy or away today (GET /crew/engineers, services.assign). */
export const useEngineers = (enabled: boolean) =>
  useQuery({ queryKey: ['services', 'engineers'], queryFn: () => get<EngineersBoard>('/crew/engineers'), enabled, refetchInterval: 60_000 })
