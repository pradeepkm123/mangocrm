import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { get, qs } from '@/lib/api'
import { ymd } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { usePwa } from '@/lib/pwa'
import type { Overview } from '../billing/types'
import { useGuide } from '../guide/data'
import { crmAllowed, networkAllowed } from './access'
import { useCrmData, useNetworkData } from './sources'
import { DashProvider, type AccessCtx, type Dash, type DashCtx } from './layout/context'
import { LayoutBoard } from './layout/LayoutBoard'
import { wantedSources } from './layout/registry'
import { RANGES } from './layout/ranges'
import { useDashboardLayout } from './layout/useLayout'

/**
 * The dashboard: a 12-column grid of widgets (./layout/registry.ts). Everyone sees the standard arrangement; the Super Admin may
 * rearrange their own (hide, order, resize: ./layout/LayoutBoard.tsx), saved on the server. The figures several widgets share are asked
 * for here, and only while a widget that shows them is drawn.
 */
export default function DashboardPage() {
  const profile = useAuth((s) => s.profile)
  const can = useCan()
  const installEvent = usePwa((s) => !!s.installEvent)
  const [range, setRange] = useState<string>('month')
  const [custom, setCustom] = useState({ from: ymd(new Date(Date.now() - 30 * 864e5)), to: ymd() })
  const params: Record<string, string> = range === 'custom' ? { range, ...custom } : { range }
  const rangeLabel = RANGES.find((r) => r[0] === range)?.[1].toLowerCase() || 'this month'
  // The greeting speaks from the guide. The shell asks for it on every page (the guide host), so this costs no request of its own.
  const guide = useGuide().data

  const layout = useDashboardLayout(profile)
  const access: AccessCtx = { profile, can, installEvent, finance: profile?.role.key === 'finance' || profile?.role.worksLike === 'finance' }
  // What a hidden widget would show is not asked for. Until the saved arrangement is known nothing is drawn, so nothing is asked for.
  const hidden = new Set((layout.entries || []).filter((e) => e.hidden).map((e) => e.id))
  const wants = wantedSources(access, hidden, layout.editing)
  const on = (s: keyof typeof wants) => wants[s] && !layout.waiting

  const dash = useQuery({ queryKey: ['dashboard', params], queryFn: () => get<Dash>(`/dashboard${qs(params)}`), refetchInterval: 60_000, enabled: on('dash') })
  const network = useNetworkData(params, on('network') && networkAllowed(profile))
  const crm = useCrmData(on('crm') && crmAllowed(profile))
  const money = useQuery({ queryKey: ['billing', 'overview'], queryFn: () => get<Overview>('/billing/overview'), enabled: on('money') })

  const ctx: DashCtx = {
    ...access,
    guide,
    dash: { data: dash.data, error: dash.error, refetch: dash.refetch },
    network: { data: network.data, error: network.error, refetch: network.refetch },
    crm: { data: crm.data, error: crm.error, refetch: crm.refetch },
    money: { data: money.data, error: money.error, refetch: money.refetch },
    range,
    setRange,
    custom,
    setCustom,
    rangeLabel,
    params,
  }
  return (
    <div className="page-in">
      <DashProvider value={ctx}>
        <LayoutBoard ctx={ctx} layout={layout} />
      </DashProvider>
    </div>
  )
}
