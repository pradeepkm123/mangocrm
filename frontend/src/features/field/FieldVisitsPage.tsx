import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Settings2 } from 'lucide-react'
import { get } from '@/lib/api'
import { isRealDay, ymd } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented } from '@/components/ui/form'
import { ErrorState, PageHeader, ScrollRow, SkeletonRows } from '@/components/ui/misc'
import { DayPanel } from './DayPanel'
import { DashboardView } from './DashboardView'
import { MonthView, PersonSelect, PlansView, ReportView, TeamView } from './views'
import { SettingsDialog } from './dialogs'
import type { FieldMeta } from './types'

type Tab = 'dashboard' | 'day' | 'team' | 'month' | 'plans' | 'report'
/** Tabs that look at one date; the date is kept when switching between them. */
const DATED: Tab[] = ['dashboard', 'day', 'team']

export default function FieldVisitsPage() {
  const can = useCan()
  const me = useAuth((s) => s.profile?.user.id)
  const [sp, setSp] = useSearchParams()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const team = can('field.view_team')
  const meta = useQuery({ queryKey: ['field', 'meta'], queryFn: () => get<FieldMeta>('/field/meta'), staleTime: 60_000 })
  const tab = (sp.get('tab') as Tab) || 'dashboard'
  // A day typed into the address bar that is not a real day (2027-02-30) falls back to today.
  const date = isRealDay(sp.get('date')) ? sp.get('date')! : ymd()
  const user = sp.get('user') || ''
  const set = (p: Record<string, string | undefined>) => {
    const n = new URLSearchParams(sp)
    for (const [k, v] of Object.entries(p)) v ? n.set(k, v) : n.delete(k)
    setSp(n, { replace: true })
  }
  const openPerson = (userId: string, d?: string) => set({ tab: 'day', user: userId === me ? undefined : userId, date: d && d !== ymd() ? d : undefined })

  const tabs = [
    { value: 'dashboard' as const, label: 'Dashboard' },
    { value: 'day' as const, label: 'Person' },
    ...(team ? [{ value: 'team' as const, label: 'Team today' }] : []),
    { value: 'month' as const, label: 'Month report' },
    { value: 'plans' as const, label: 'Plans' },
    ...(team ? [{ value: 'report' as const, label: 'Report' }] : []),
  ]
  const subtitle =
    tab === 'dashboard'
      ? team ? 'Your field team at a glance — who is out, visits, kilometres, travel claims and planned visits' : 'Your field day at a glance — visits, kilometres, travel claim and planned visits'
      : tab === 'team'
        ? 'Your field team today — status, location, visits, kilometres and travel claim'
        : 'Start the day, check in at every customer, and the route and kilometres are recorded'

  return (
    <div className="page-in">
      <PageHeader
        kicker="Field sales"
        title="Field Visits"
        subtitle={subtitle}
        actions={can('field.manage') && meta.data ? <Button variant="secondary" onClick={() => setSettingsOpen(true)}><Settings2 className="h-4 w-4" /> Km &amp; rate</Button> : undefined}
      />
      <ScrollRow className="mb-4">
        <Segmented value={tab} onChange={(t) => set({ tab: t, ...(DATED.includes(t) ? {} : { date: undefined }) })} options={tabs} />
      </ScrollRow>
      {meta.error ? <ErrorState error={meta.error} onRetry={meta.refetch} /> : !meta.data ? <SkeletonRows /> : (
        <>
          {tab === 'dashboard' && <DashboardView date={date} onDate={(d) => set({ date: d === ymd() ? undefined : d })} onOpen={(u) => openPerson(u, date)} />}
          {tab === 'day' && (
            <div className="space-y-4">
              {/* Everyone can look back at an earlier day of their own; team viewers also pick the person. */}
              <div className="flex flex-wrap items-end gap-3">
                {team && meta.data.staff.length > 0 && <PersonSelect meta={meta.data} value={user} onChange={(u) => set({ user: u || undefined })} />}
                <Field label="Date"><Input type="date" value={date} max={ymd()} onChange={(e) => set({ date: e.target.value && e.target.value !== ymd() ? e.target.value : undefined })} className="w-auto" /></Field>
                {date !== ymd() && <Button variant="ghost" size="sm" onClick={() => set({ date: undefined })}>Back to today</Button>}
              </div>
              <DayPanel meta={meta.data} userId={user || undefined} date={date} />
            </div>
          )}
          {tab === 'team' && team && <TeamView date={date} onDate={(d) => set({ date: d === ymd() ? undefined : d })} onOpen={(u) => openPerson(u, date)} />}
          {tab === 'plans' && <PlansView meta={meta.data} canPlan={team} />}
          {tab === 'month' && <MonthView meta={meta.data} userId={user} onUser={(u) => set({ user: u || undefined })} onOpenDay={(d) => set({ tab: 'day', date: d === ymd() ? undefined : d })} />}
          {tab === 'report' && team && <ReportView onOpen={(u) => set({ tab: 'month', user: u === me ? undefined : u })} />}
          {can('field.manage') && <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} settings={meta.data.settings} />}
        </>
      )}
    </div>
  )
}
