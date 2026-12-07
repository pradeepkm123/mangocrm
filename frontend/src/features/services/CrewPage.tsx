import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { ArrowLeft, ChevronLeft, ChevronRight, Star } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { inr, ymd } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Avatar, Empty, ErrorState, PageHeader, Panel } from '@/components/ui/misc'

type Row = {
  id: string; name: string; phone?: string; role?: string
  doneAsTech: number; doneAsHelper: number; avgMinutes: number | null; rating: number | null
  openAsTech: number; openAsHelper: number; collected: number; payments: number; withCollector: number; openIssues: number
}
const shift = (m: string, n: number) => {
  const [y, mo] = m.split('-').map(Number)
  return new Date(Date.UTC(y, mo - 1 + n, 1)).toISOString().slice(0, 7)
}
const label = (m: string) => new Date(`${m}-15T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const hours = (min: number | null) => (min == null ? '—' : min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} m`)

export default function CrewPage() {
  const now = ymd().slice(0, 7)
  const [month, setMonth] = useState(now)
  const { data, error, refetch, isLoading } = useQuery({ queryKey: ['services', 'crew', month], queryFn: () => get<{ month: string; rows: Row[] }>(`/crew/stats${qs({ month })}`), placeholderData: keepPreviousData })
  const columns = useMemo<Column<Row>[]>(() => [
    { key: 'name', header: 'Technician', fixed: true, cell: (r) => <span className="flex items-center gap-2"><Avatar name={r.name} size="sm" /><span className="min-w-0"><b className="block truncate">{r.name}</b><span className="block truncate text-xs text-dim">{r.role}</span></span></span> },
    { key: 'done', header: 'Jobs done', className: 'text-right', cell: (r) => <span className="tabular-nums"><b>{r.doneAsTech}</b>{r.doneAsHelper ? <span className="text-dim"> + {r.doneAsHelper} as helper</span> : null}</span> },
    { key: 'avg', header: 'Avg. time on site', className: 'text-right', cell: (r) => <span className="tabular-nums">{hours(r.avgMinutes)}</span> },
    { key: 'open', header: 'Open now', className: 'text-right', cell: (r) => <span className="tabular-nums">{r.openAsTech}{r.openAsHelper ? <span className="text-dim"> + {r.openAsHelper}</span> : null}</span> },
    { key: 'collected', header: 'Collected', className: 'text-right', cell: (r) => <span className="tabular-nums">{inr(r.collected)}<span className="block text-xs text-faint">{r.payments} payment(s)</span></span> },
    { key: 'with', header: 'To hand over', className: 'text-right', cell: (r) => (r.withCollector ? <b className="tabular-nums text-warn">{inr(r.withCollector)}</b> : <span className="text-faint">—</span>) },
    { key: 'rating', header: 'Rating', className: 'text-right', cell: (r) => (r.rating ? <span className="inline-flex items-center gap-0.5 tabular-nums"><Star className="h-3.5 w-3.5 fill-[#f5a623] text-[#f5a623]" /> {r.rating}</span> : <span className="text-faint">—</span>) },
    { key: 'issues', header: 'Open issues', className: 'text-right', hidden: true, cell: (r) => (r.openIssues ? <b className="text-bad">{r.openIssues}</b> : <span className="text-faint">0</span>) },
  ], [])
  return (
    <div className="page-in">
      <Link to="/services" className="mb-3 mt-2 inline-flex items-center gap-1.5 text-[13px] font-bold text-dim hover:text-accent"><ArrowLeft className="h-4 w-4" /> Service flow</Link>
      <PageHeader
        kicker="Service desk"
        title="Crew stats"
        subtitle="Jobs finished, time on site and money collected per technician."
        actions={
          <div className="flex items-center gap-1">
            <Button size="icon" variant="secondary" aria-label="Previous month" onClick={() => setMonth(shift(month, -1))}><ChevronLeft className="h-4 w-4" /></Button>
            <span className="min-w-36 text-center text-[13.5px] font-bold">{label(month)}</span>
            <Button size="icon" variant="secondary" aria-label="Next month" disabled={month >= now} onClick={() => setMonth(shift(month, 1))}><ChevronRight className="h-4 w-4" /></Button>
          </div>
        }
      />
      <Panel>
        {error ? <ErrorState error={error} onRetry={refetch} /> : (
          <DataTable id="crew-stats" rows={data?.rows} columns={columns} loading={isLoading} empty={<Empty title="No technicians yet">People whose role can work on service tickets appear here.</Empty>} />
        )}
        <p className="mt-3 text-xs text-faint">Time on site runs from “Start work” to “Work done”. Collections are payments the person recorded this month; “to hand over” is what accounts have not confirmed yet.</p>
      </Panel>
    </div>
  )
}
