import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { PhoneCall, Settings2 } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/form'
import { PageHeader, StatTabs } from '@/components/ui/misc'
import { usePeople } from '@/features/shared'
import { CallList } from './CallList'
import { CallReport } from './CallReport'
import { CallSettingsDialog, LogCallDialog } from './dialogs'
import { LeadListsView } from './LeadLists'
import { CompanionNote, PhonesView, useDevices } from './PhonesView'
import { STATUS_TABS, type CallStatus, type Counts } from './types'

type Tab = 'calls' | 'lists' | 'report' | 'phones'
const STATUSES = STATUS_TABS.map((t) => t.key)

export default function CallsPage() {
  const can = useCan()
  const [sp, setSp] = useSearchParams()
  const [logOpen, setLogOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const team = can('calls.view_team')
  const lists = can('leads.view')
  const listId = sp.get('list')
  const raw = sp.get('tab') as Tab | null
  const tab: Tab = raw && ['calls', 'lists', 'report', 'phones'].includes(raw) && (raw !== 'lists' || lists) ? raw : listId && lists ? 'lists' : 'calls'
  const st = sp.get('status') as CallStatus | 'all' | null
  const status = st && STATUSES.includes(st) ? st : 'pending'
  const user = sp.get('user') || ''
  const set = (p: Record<string, string | undefined | null>) => {
    const n = new URLSearchParams(sp)
    for (const [k, v] of Object.entries(p)) if (v) n.set(k, v); else n.delete(k)
    setSp(n, { replace: true })
  }
  const people = usePeople()
  const devices = useDevices()
  const counts = useQuery({ queryKey: ['calls', 'counts', user], queryFn: () => get<Counts>(`/calls/counts${qs({ userId: user || undefined })}`), enabled: tab === 'calls' })

  const tabs = [
    { value: 'calls' as const, label: 'Calls' },
    ...(lists ? [{ value: 'lists' as const, label: 'Calling lists' }] : []),
    { value: 'report' as const, label: 'Report' },
    { value: 'phones' as const, label: 'Phones' },
  ]
  const noPhones = devices.data && !devices.data.length

  return (
    <div className="page-in">
      <PageHeader
        kicker="Sales"
        title="Call leads"
        subtitle="Calls from staff phones become leads — add them, or ignore them with a reason"
        actions={
          <>
            {can('calls.manage') && <Button variant="secondary" onClick={() => setSettingsOpen(true)}><Settings2 className="h-4 w-4" /> Settings</Button>}
            <Button onClick={() => setLogOpen(true)}><PhoneCall className="h-4 w-4" /> Log a call</Button>
          </>
        }
      />
      <div className="scrollbar-thin -mx-1 mb-4 overflow-x-auto px-1 pb-1">
        <Segmented value={tab} onChange={(t) => set({ tab: t === 'calls' ? undefined : t, list: undefined })} options={tabs} />
      </div>

      {tab === 'calls' && (
        <>
          {noPhones && <CompanionNote compact onSetup={() => set({ tab: 'phones' })} />}
          <StatTabs
            active={status}
            onSelect={(k) => set({ status: k === 'pending' ? undefined : k })}
            items={STATUS_TABS.map((t) => ({ key: t.key, label: t.label, color: t.color, value: counts.data ? counts.data[t.key] : '–' }))}
          />
          <CallList status={status} userId={user} people={team ? people.data : undefined} onUser={(u) => set({ user: u })} />
        </>
      )}
      {tab === 'lists' && lists && <LeadListsView openId={listId} onOpen={(id) => set({ tab: 'lists', list: id })} />}
      {tab === 'report' && <CallReport onOpen={team ? (u) => set({ tab: undefined, status: 'all', user: u }) : undefined} />}
      {tab === 'phones' && <PhonesView />}

      <LogCallDialog open={logOpen} onOpenChange={setLogOpen} />
      {can('calls.manage') && <CallSettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />}
    </div>
  )
}
