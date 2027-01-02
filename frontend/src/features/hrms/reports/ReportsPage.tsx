import { useQuery } from '@tanstack/react-query'
import { Link, useSearchParams } from 'react-router-dom'
import { ArrowRight, FileBarChart } from 'lucide-react'
import { get } from '@/lib/api'
import { Badge, Empty, ErrorState, PageHeader, Panel, Skeleton } from '@/components/ui/misc'
import { Callout } from '../docs/ui'
import type { Catalogue } from './types'
import { Workspace } from './Workspace'

/** Every report of the catalogue as a card: what it counts, and whether it is an estimate or recorded at each look. */
function Gallery({ catalogue, unknown }: { catalogue: Catalogue; unknown: boolean }) {
  return (
    <div className="space-y-4">
      {unknown && <Callout tone="warn" role="alert" title="There is no report by that name">Choose one of the reports below.</Callout>}
      <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3" aria-label="The reports">
        {catalogue.reports.map((r) => (
          <li key={r.key}>
            <Link
              to={`/hrms/reports?report=${encodeURIComponent(r.key)}`}
              aria-label={`${r.title}${r.estimate ? ' (ESTIMATE)' : ''}${r.recordsEachLook ? ', every look is recorded' : ''}: open the report`}
              className="group flex h-full flex-col rounded-panel border border-card-line bg-surface p-4 shadow-panel transition hover:-translate-y-0.5 hover:border-line focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <span className="flex items-start gap-2">
                <b className="min-w-0 flex-1 text-[15px] leading-snug [overflow-wrap:anywhere]">{r.title}</b>
                <ArrowRight className="mt-0.5 h-4 w-4 shrink-0 text-faint transition group-hover:translate-x-0.5 group-hover:text-accent" aria-hidden />
              </span>
              <span className="mt-1.5 block text-[13px] text-dim [overflow-wrap:anywhere]">{r.counts}</span>
              {(r.estimate || r.recordsEachLook) && (
                <span className="mt-2 flex flex-wrap gap-1.5">
                  {r.estimate && <Badge tone="warn">ESTIMATE</Badge>}
                  {r.recordsEachLook && <Badge tone="info">Every look is recorded</Badge>}
                </span>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  )
}

/**
 * HR Reports (HR and the Super Admin): the reports are listed from the catalogue the server sends, so a report the server adds shows up here
 * with its own filters and columns. The chosen report is the address's (?report=<key>, checked against the catalogue), so a link to another
 * report while this page is open changes what is shown. Every figure, column and note comes from the server.
 */
export default function ReportsPage() {
  const [params, setParams] = useSearchParams()
  const key = params.get('report')
  const cat = useQuery({ queryKey: ['hrms', 'reports', 'catalogue'], queryFn: () => get<Catalogue>('/hrms/reports'), staleTime: 5 * 60_000 })
  const c = cat.data
  const report = c && key ? c.reports.find((r) => r.key === key) : undefined
  return (
    <div className="page-in">
      <PageHeader
        kicker="Human Resources"
        title="HR Reports"
        subtitle="Choose a report, set its filters and run it. Only HR and the Super Admin see this page. Every CSV export is recorded in the audit history."
      />
      {cat.error ? (
        <ErrorState error={cat.error} onRetry={() => void cat.refetch()} />
      ) : !c ? (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3" aria-busy="true" aria-label="Loading the reports"><Skeleton className="h-28" /><Skeleton className="h-28" /><Skeleton className="h-28" /></div>
      ) : !c.reports.length ? (
        <Panel><Empty title="No report is available" icon={<FileBarChart className="h-6 w-6" />}>The server lists no report for this company.</Empty></Panel>
      ) : report ? (
        <Workspace key={report.key} report={report} reports={c.reports} limits={c.limits} onChoose={(k) => setParams({ report: k })} />
      ) : (
        <Gallery catalogue={c} unknown={Boolean(key)} />
      )}
    </div>
  )
}
