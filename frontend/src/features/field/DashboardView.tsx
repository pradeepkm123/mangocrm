import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { CalendarCheck, MapPin } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { fmtYmd, inr, ymd } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { ColumnChart } from '@/components/charts'
import { Stat, targetLink } from './parts'
import { PeopleList } from './views'
import { fmtTime, targetTitle, type Dashboard } from './types'

const SHOWN = 8
const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', timeZone: 'UTC' })

/**
 * The field dashboard for a date: who is out, visits, km, travel claim and new customers; live
 * today (at a site, on the move, done, not started); how the visits went; the day's planned visits
 * (with the overdue ones) and the latest visits; one line per person and a 7-day visits trend.
 * People without field.view_team see the same view limited to themselves (the API scopes it).
 */
export function DashboardView({ date, onDate, onOpen }: { date: string; onDate: (d: string) => void; onOpen: (userId: string) => void }) {
  const q = useQuery({ queryKey: ['field', 'dashboard', date], queryFn: () => get<Dashboard>(`/field/dashboard${qs({ date })}`), refetchInterval: 60_000 })
  const b = q.data
  // Items hold up to 20 overdue plans and the day's plans; the counts cover all of them.
  const hidden = b ? b.plans.total + b.plans.overdue - Math.min(SHOWN, b.plans.items.length) : 0
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Date"><Input type="date" value={date} max={ymd()} onChange={(e) => onDate(e.target.value || ymd())} className="w-auto" /></Field>
        {date !== ymd() && <Button variant="ghost" size="sm" onClick={() => onDate(ymd())}>Back to today</Button>}
      </div>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !b ? <SkeletonRows /> : (
        <>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
            <Stat label="Staff on field" value={`${b.totals.onField} / ${b.totals.staff}`} color="#2e9e6a" hint={b.self ? undefined : 'on the field / total staff'} />
            <Stat label="Visits" value={b.totals.visits} color="#b07d0e" />
            <Stat label="KM" value={b.totals.km.toFixed(1)} color="#4a6fd1" hint="counted" />
            <Stat label="Travel claim" value={inr(b.totals.claim)} color="#8a63d2" hint={`petrol ${inr(b.totals.petrol)}`} />
            <Stat label="New customers" value={b.totals.created} color="#e07b2e" hint="added on visits" />
          </div>

          {!b.self && b.live && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <Panel title={b.date === b.today ? 'Live today' : `Field status · ${fmtYmd(b.date)}`}>
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  <Stat label="At a site" value={b.live.atSite} color="#2e9e6a" />
                  <Stat label="On the move" value={b.live.moving} color="#4a6fd1" />
                  <Stat label="Day ended" value={b.live.ended} color="#8a63d2" />
                  <Stat label="Not started" value={b.live.notStarted} color="#9aa0ac" />
                </div>
              </Panel>
              <Panel title="How visits went" actions={<span className="text-xs text-faint">{b.totals.visits} visits</span>}>
                {!b.outcomes?.length ? <p className="text-[13px] text-faint">No visits on this day yet.</p> : (
                  <ul className="space-y-2">
                    {b.outcomes.map((o) => (
                      <li key={o.outcome} className="flex items-center gap-3 text-[13px]">
                        <span className="w-36 shrink-0 truncate font-semibold">{o.outcome}</span>
                        <span className="h-2.5 flex-1 overflow-hidden rounded-full bg-s2"><span className="block h-full rounded-full bg-accent" style={{ width: `${Math.round((o.count / Math.max(1, b.totals.visits)) * 100)}%` }} /></span>
                        <b className="w-8 text-right tabular-nums">{o.count}</b>
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Panel
              title={`Planned visits · ${fmtYmd(b.date)}`}
              actions={
                <div className="flex flex-wrap gap-1.5">
                  <Badge tone="info">{b.plans.pending} to visit</Badge>
                  <Badge tone="ok">{b.plans.visited} visited</Badge>
                  {b.plans.overdue > 0 && <Badge tone="warn">{b.plans.overdue} overdue</Badge>}
                </div>
              }
            >
              {!b.plans.items.length ? (
                <Empty title="No planned visits" icon={<CalendarCheck className="h-6 w-6" />}>{b.self ? 'Visits your manager plans for you appear here.' : 'Plan visits for your field team in Plans.'}</Empty>
              ) : (
                <>
                  <ul className="space-y-2">
                    {b.plans.items.slice(0, SHOWN).map((p) => (
                      <li key={p.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-line px-3 py-2">
                        <div className="min-w-0 flex-1 basis-48">
                          <Link to={targetLink(p.target)} className="block truncate text-[13.5px] font-bold hover:text-accent">{targetTitle(p.target)}</Link>
                          <span className="block truncate text-xs text-dim">{[!b.self && p.user.name, p.note].filter(Boolean).join(' · ') || p.target.address || p.target.phone || '—'}</span>
                        </div>
                        {p.overdue ? <Badge tone="warn">Overdue · {fmtYmd(p.date)}</Badge> : p.status === 'visited' ? <Badge tone="ok">Visited</Badge> : <Badge tone="info">Planned</Badge>}
                      </li>
                    ))}
                  </ul>
                  {hidden > 0 && <p className="mt-2 text-xs text-faint">+{hidden} more — {b.self ? 'see them under Person' : 'open a person below to see their plans'}.</p>}
                </>
              )}
            </Panel>
            <Panel title="Latest visits">
              {!b.latest?.length ? (
                <Empty title="No visits yet" icon={<MapPin className="h-6 w-6" />}>Check-ins of the day appear here as they happen.</Empty>
              ) : (
                <ul className="space-y-2">
                  {b.latest.map((v) => (
                    <li key={v.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-line px-3 py-2">
                      <div className="min-w-0 flex-1 basis-48">
                        {v.target.id ? <Link to={targetLink({ kind: v.target.kind, id: v.target.id })} className="block truncate text-[13.5px] font-bold hover:text-accent">{v.target.label}</Link> : <b className="block truncate text-[13.5px]">{v.target.label}</b>}
                        <span className="block truncate text-xs text-dim">{[!b.self && v.user.name, `in ${fmtTime(v.at)}`, v.outAt && `out ${fmtTime(v.outAt)}`, v.createdHere && 'new record'].filter(Boolean).join(' · ')}</span>
                      </div>
                      {!v.outAt ? <Badge tone="ok">On site</Badge> : v.outcome ? <Badge tone="accent">{v.outcome}</Badge> : <Badge>Done</Badge>}
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </div>

          <Panel title="Visits · last 7 days">
            <ColumnChart ariaLabel={`Visits per day for the 7 days ending ${fmtYmd(b.date)}`} data={b.trend.map((t) => ({ label: dayLabel(t.date), value: t.visits }))} height={220} />
          </Panel>

          <Panel title={b.self ? 'Your day' : 'By person'} pad={false}>
            <PeopleList rows={b.rows} onOpen={onOpen} />
          </Panel>
        </>
      )}
    </div>
  )
}
