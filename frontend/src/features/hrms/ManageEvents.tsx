import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { CalendarDays, MapPin, Plus, Search } from 'lucide-react'
import { api, qs } from '@/lib/api'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input, Segmented } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import type { EventState, Listed, ManageEventList } from './types'
import { DateTile } from './ui'
import { EVENT_STATE, audienceText, eventTimes, useDebounced, usePage } from './util'

export type EventFilter = 'all' | EventState

/** HR's list of events: filter by state and words; open one for its page. */
export function ManageEvents({ state, onState, onOpen, onCreate }: { state: EventFilter; onState: (s: EventFilter) => void; onOpen: (id: string) => void; onCreate: () => void }) {
  const [search, setSearch] = useState('')
  const q = useDebounced(search.trim())
  const [page, setPage] = usePage(JSON.stringify([q, state]))
  const list = useQuery({
    queryKey: ['hrms', 'events', 'manage', { state, q, page }],
    queryFn: () => api<Listed<ManageEventList>>(`/hrms/events${qs({ state: state === 'all' ? '' : state, q, page })}`),
    placeholderData: keepPreviousData,
  })
  const d = list.data?.data
  const meta = list.data?.meta
  const c = d?.counts
  const count = (s: EventState) => (c ? ` (${c[s]})` : '')
  const total = c ? Object.values(c).reduce((a, b) => a + b, 0) : undefined
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          label="Show"
          value={state}
          onChange={onState}
          options={[
            { value: 'upcoming', label: `Coming up${count('upcoming')}` },
            { value: 'scheduled', label: `Scheduled${count('scheduled')}` },
            { value: 'draft', label: `Drafts${count('draft')}` },
            { value: 'past', label: `Over${count('past')}` },
            { value: 'cancelled', label: `Cancelled${count('cancelled')}` },
            { value: 'archived', label: `Archived${count('archived')}` },
            { value: 'all', label: `All${total === undefined ? '' : ` (${total})`}` },
          ]}
        />
        <div className="relative ml-auto w-full sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search events and places" aria-label="Search events" className="pl-9" />
        </div>
      </div>
      {list.error && !d ? <ErrorState error={list.error} onRetry={list.refetch} /> : !d ? <SkeletonRows rows={4} /> : !d.items.length ? (
        total === 0 ? (
          <Empty title="No events yet" icon={<CalendarDays className="h-6 w-6" />} action={<Button onClick={onCreate}><Plus className="h-4 w-4" /> New event</Button>}>
            Set up a lunch, a training day or a get-together: choose who is invited and when, and they answer Attending or Not attending.
          </Empty>
        ) : (
          <Empty title={q ? 'No events match' : `No ${state === 'all' ? '' : `${EVENT_STATE[state].label.toLowerCase()} `}events`} icon={<Search className="h-6 w-6" />}>
            {q ? 'Try another word, or clear the search.' : 'Choose another group above, or set up a new event.'}
          </Empty>
        )
      ) : (
        <>
          <Panel pad={false}>
            <ul className="divide-y divide-line" aria-label="Events">
              {d.items.map((ev) => {
                const s = ev.stats
                const out = ev.status === 'published' || ev.status === 'cancelled'
                return (
                  <li key={ev.id}>
                    <button type="button" onClick={() => onOpen(ev.id)} aria-label={`${ev.name}: open, ${EVENT_STATE[ev.state].label.toLowerCase()}`} className={cn('flex w-full gap-3.5 px-4 py-3.5 text-left hover:bg-hover md:px-5', (ev.state === 'archived' || ev.state === 'cancelled') && 'opacity-75')}>
                      <DateTile at={ev.startsAt} />
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-1.5">
                          <Badge tone={EVENT_STATE[ev.state].tone}>{EVENT_STATE[ev.state].label}</Badge>
                        </span>
                        <b className="mt-1 block break-words text-[14.5px]">{ev.name}</b>
                        <span className="block text-xs text-dim">{eventTimes(ev.startsAt, ev.endsAt)}</span>
                        {ev.place && <span className="flex items-center gap-1 text-xs text-dim"><MapPin className="h-3 w-3 shrink-0" aria-hidden /> <span className="min-w-0 break-words">{ev.place}</span></span>}
                        <span className="mt-1 block text-xs text-dim">For {audienceText(ev.audience)}</span>
                        {out && (
                          <span className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-xs font-semibold text-dim">
                            <span>{s.invited} invited</span>
                            <span>{s.attending} attending</span>
                            <span>{s.notAttending} not attending</span>
                            <span>{s.pending} not answered</span>
                            {(s.attended > 0 || s.absent > 0) && <span>{s.attended} came{s.absent ? `, ${s.absent} did not` : ''}</span>}
                          </span>
                        )}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          </Panel>
          {meta && <Pagination page={meta.page} pages={meta.pages} total={meta.total} onPage={setPage} />}
        </>
      )}
    </div>
  )
}
