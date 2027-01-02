import { useQuery } from '@tanstack/react-query'
import { get, qs } from '@/lib/api'
import type { CrmOverview, NetworkData } from './network'

/** The partner network figures for the dashboard's date range; asked for only while a widget that shows them is drawn. */
export const useNetworkData = (params: Record<string, string>, enabled: boolean) =>
  useQuery({ queryKey: ['dashboard', 'network', params], queryFn: () => get<NetworkData>(`/partners/dashboard${qs(params)}`), enabled, refetchInterval: 120_000 })

/** The customer CRM figures of this month; asked for only while a widget that shows them is drawn. */
export const useCrmData = (enabled: boolean) => useQuery({ queryKey: ['outreach', 'overview'], queryFn: () => get<CrmOverview>('/outreach/overview'), enabled, refetchInterval: 120_000 })
