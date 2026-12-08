import { lazy, Suspense, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { CalendarPlus, Download, Users } from 'lucide-react'
import { del, download, get, patch, qs } from '@/lib/api'
import { addDays, ago, cn, fmtYmd, inr, ymd } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Input, Select } from '@/components/ui/form'
import { Avatar, Badge, Empty, ErrorState, Panel, Skeleton, SkeletonRows } from '@/components/ui/misc'
import { useConfirm } from '@/components/ui/dialog'
import type { MapPoint } from '@/components/map'
import { errMsg } from '../shared'
import { Stat, targetLink } from './parts'
import { PlanDialog } from './dialogs'
import { STATUS_COLOR, STATUS_LABEL, STATUS_TONE, fmtMin, fmtTime, type FieldMeta, type Month, type Plan, type Report, type Team, type TeamRow } from './types'

const MapView = lazy(() => import('@/components/map'))
const th = 'whitespace-nowrap px-3 py-2 text-[11px] font-extrabold uppercase tracking-wider text-faint'
const td = 'px-3 py-2.5 align-middle'

/** Everyone on the field for a day: live status, last location, visits, km and travel claim. */
export function TeamView({ date, onDate, onOpen }: { date: string; onDate: (d: string) => void; onOpen: (userId: string) => void }) {
  const q = useQuery({ queryKey: ['field', 'team', date], queryFn: () => get<Team>(`/field/team${qs({ date })}`), refetchInterval: 60_000 })
  const points = useMemo<MapPoint[]>(() => (q.data?.rows || []).filter((r) => r.lastPoint).map((r) => ({ lat: r.lastPoint!.lat, lng: r.lastPoint!.lng, color: STATUS_COLOR[r.status], label: `${r.user.name} · ${r.at || STATUS_LABEL[r.status]} · ${fmtTime(r.lastPoint!.at)}` })), [q.data])
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Date"><Input type="date" value={date} max={ymd()} onChange={(e) => onDate(e.target.value || ymd())} className="w-auto" /></Field>
      </div>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : (
        <>
          <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
            <Stat label="On the field" value={`${q.data.totals.onField} / ${q.data.totals.staff}`} color="#2e9e6a" />
            <Stat label="Visits" value={q.data.totals.visits} color="#b07d0e" />
            <Stat label="Km counted" value={q.data.totals.km.toFixed(1)} color="#4a6fd1" />
            <Stat label="Travel claim" value={inr(q.data.totals.claim)} color="#8a63d2" hint={`petrol ${inr(q.data.totals.petrol)}`} />
          </div>
          <Panel title="Where everyone is" pad={false}>
            <div className="px-5 pb-5">
              {points.length ? (
                <Suspense fallback={<Skeleton className="h-72" />}><MapView points={points} height={300} /></Suspense>
              ) : <p className="text-[13px] text-faint">Nobody has shared a location on this day.</p>}
              <div className="mt-2 flex flex-wrap gap-3 text-xs text-dim">
                {(['at_site', 'active', 'ended'] as const).map((s) => <span key={s} className="inline-flex items-center gap-1"><i className="h-2.5 w-2.5 rounded-full" style={{ background: STATUS_COLOR[s] }} />{STATUS_LABEL[s]}</span>)}
              </div>
            </div>
          </Panel>
          <Panel title="Team" pad={false}>
            <PeopleList rows={q.data.rows} onOpen={onOpen} />
          </Panel>
        </>
      )}
    </div>
  )
}

/** One line per person for a day: status, where they are, visits, km and travel claim. Opens the person's day. */
export function PeopleList({ rows, onOpen }: { rows: TeamRow[]; onOpen: (userId: string) => void }) {
  if (!rows.length) return <Empty title="No field staff" icon={<Users className="h-6 w-6" />}>Give a role the “field.use” permission in Team → Roles.</Empty>
  return (
    <ul className="divide-y divide-line">
      {rows.map((r) => (
        <li key={r.user.id}>
          <button type="button" onClick={() => onOpen(r.user.id)} className="flex w-full flex-wrap items-center gap-3 px-5 py-3 text-left hover:bg-hover/60">
            <Avatar name={r.user.name} size="sm" />
            <span className="min-w-0 flex-1">
              <b className="block truncate text-[13.5px]">{r.user.name}</b>
              <span className="block truncate text-xs text-dim">{r.at ? `At ${r.at}` : r.lastPoint ? `Last seen ${ago(r.lastPoint.at)}` : r.user.title || '—'}</span>
            </span>
            <Badge tone={STATUS_TONE[r.status]}>{STATUS_LABEL[r.status]}</Badge>
            <span className="grid grid-cols-3 gap-3 text-right text-xs tabular-nums sm:w-72">
              <span><b className="block text-[13px] text-fg">{r.visits}</b>visits</span>
              <span><b className={cn('block text-[13px]', r.kmFlag ? 'text-bad' : 'text-fg')}>{r.km.toFixed(1)}</b>km</span>
              <span><b className="block text-[13px] text-fg">{inr(r.claim)}</b>claim</span>
            </span>
            <span className="hidden w-28 text-right text-xs text-faint md:block">{r.firstIn ? `${fmtTime(r.firstIn)} – ${r.lastOut ? fmtTime(r.lastOut) : '…'}` : ''}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}

/** Planned visits: managers plan and cancel; field staff see what is planned for them. */
export function PlansView({ meta, canPlan }: { meta: FieldMeta; canPlan: boolean }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [from, setFrom] = useState(ymd())
  const [to, setTo] = useState(addDays(ymd(), 13))
  const [userId, setUserId] = useState('')
  const [status, setStatus] = useState('planned')
  const [open, setOpen] = useState(false)
  const q = useQuery({ queryKey: ['field', 'plans', from, to, userId, status], queryFn: () => get<Plan[]>(`/field/plans${qs({ from, to, userId, status })}`) })
  const done = () => qc.invalidateQueries({ queryKey: ['field'] })
  const cancel = useMutation({ mutationFn: ({ id, reason }: { id: string; reason?: string }) => patch(`/field/plans/${id}`, { status: 'cancelled', cancelReason: reason }), onSuccess: () => { toast.success('Planned visit cancelled'); done() }, onError: errMsg })
  const remove = useMutation({ mutationFn: (id: string) => del(`/field/plans/${id}`), onSuccess: () => { toast.success('Planned visit deleted'); done() }, onError: errMsg })
  const groups = useMemo(() => {
    const m = new Map<string, Plan[]>()
    for (const p of q.data || []) m.set(p.date, [...(m.get(p.date) || []), p])
    return [...m.entries()]
  }, [q.data])
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="From"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-auto" /></Field>
        <Field label="To"><Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} className="w-auto" /></Field>
        {meta.staff.length > 0 && (
          <Field label="Person">
            <Select value={userId} onChange={(e) => setUserId(e.target.value)} className="w-auto">
              <option value="">Everyone</option>
              {meta.staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </Field>
        )}
        <Field label="Status">
          <Select value={status} onChange={(e) => setStatus(e.target.value)} className="w-auto">
            <option value="">All</option><option value="planned">Planned</option><option value="visited">Visited</option><option value="cancelled">Cancelled</option>
          </Select>
        </Field>
        <span className="flex-1" />
        {canPlan && <Button onClick={() => setOpen(true)}><CalendarPlus className="h-4 w-4" /> Plan a visit</Button>}
      </div>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : !groups.length ? (
        <Panel><Empty title="No planned visits" icon={<CalendarPlus className="h-6 w-6" />}>{canPlan ? 'Plan visits to customers or leads for your field team.' : 'Visits your manager plans for you appear here and in your day.'}</Empty></Panel>
      ) : groups.map(([day, items]) => (
        <Panel key={day} title={day === ymd() ? 'Today' : fmtYmd(day)}>
          <ul className="space-y-2">
            {items.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-line px-3 py-2">
                <div className="min-w-0 flex-1 basis-56">
                  <Link to={targetLink(p.target)} className="block truncate text-[13.5px] font-bold hover:text-accent">{p.target.label}</Link>
                  <span className="block truncate text-xs text-dim">{[p.user.name, p.note, p.cancelReason && `Cancelled: ${p.cancelReason}`].filter(Boolean).join(' · ')}</span>
                </div>
                <Badge tone={p.status === 'visited' ? 'ok' : p.status === 'cancelled' ? 'neutral' : 'info'}>{p.status === 'visited' ? 'Visited' : p.status === 'cancelled' ? 'Cancelled' : 'Planned'}</Badge>
                {canPlan && p.status === 'planned' && (
                  <Button size="sm" variant="ghost" onClick={async () => { const r = await confirm({ title: 'Cancel this planned visit?', body: `${p.user.name} is told it is cancelled.`, confirm: 'Cancel visit', danger: true, reason: { label: 'Reason (optional)' } }); if (r.ok) cancel.mutate({ id: p.id, reason: r.reason }) }}>Cancel</Button>
                )}
                {canPlan && p.status !== 'visited' && (
                  <Button size="sm" variant="ghost" onClick={async () => { const r = await confirm({ title: 'Delete this planned visit?', confirm: 'Delete', danger: true }); if (r.ok) remove.mutate(p.id) }}>Delete</Button>
                )}
              </li>
            ))}
          </ul>
        </Panel>
      ))}
      {canPlan && <PlanDialog open={open} onOpenChange={setOpen} meta={meta} defaultUser={userId} />}
    </div>
  )
}

/** One person's month, day by day. */
export function MonthView({ meta, userId, onUser, onOpenDay }: { meta: FieldMeta; userId: string; onUser: (u: string) => void; onOpenDay: (date: string) => void }) {
  const [month, setMonth] = useState(ymd().slice(0, 7))
  const q = useQuery({ queryKey: ['field', 'month', month, userId], queryFn: () => get<Month>(`/field/month${qs({ month, userId })}`) })
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Month"><Input type="month" value={month} max={ymd().slice(0, 7)} onChange={(e) => setMonth(e.target.value || ymd().slice(0, 7))} className="w-auto" /></Field>
        {meta.staff.length > 0 && <PersonSelect meta={meta} value={userId} onChange={onUser} />}
      </div>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : (
        <>
          <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
            <Stat label="Days on the field" value={q.data.totals.days} color="#2e9e6a" />
            <Stat label="Visits" value={q.data.totals.visits} color="#b07d0e" />
            <Stat label="Km counted" value={q.data.totals.km.toFixed(1)} color="#4a6fd1" />
            <Stat label="Travel claim" value={inr(q.data.totals.claim)} color="#8a63d2" hint={`petrol ${inr(q.data.totals.petrol)}`} />
          </div>
          <Panel title={q.data.user.name} pad={false}>
            {!q.data.rows.length ? <Empty title="No field days this month" /> : (
              <div className="overflow-x-auto pb-2">
                <table className="w-full text-[13px]">
                  <thead><tr className="text-left"><th className={th}>Day</th><th className={cn(th, 'text-right')}>Visits</th><th className={cn(th, 'text-right')}>GPS km</th><th className={cn(th, 'text-right')}>Km counted</th><th className={cn(th, 'text-right')}>Allowance</th><th className={cn(th, 'text-right')}>Petrol</th><th className={cn(th, 'text-right')}>Claim</th><th className={cn(th, 'text-right')}>On site</th><th className={th}>Hours</th></tr></thead>
                  <tbody>
                    {q.data.rows.map((r) => (
                      <tr key={r.date} className="cursor-pointer border-t border-line hover:bg-hover/60" onClick={() => onOpenDay(r.date)}>
                        <td className={cn(td, 'font-semibold')}><button type="button" className="hover:text-accent">{fmtYmd(r.date)}</button>{r.autoEnded && <Badge tone="warn" className="ml-1">auto-closed</Badge>}</td>
                        <td className={cn(td, 'text-right tabular-nums')}>{r.visits}{r.created ? <span className="text-faint"> ({r.created} new)</span> : null}</td>
                        <td className={cn(td, 'text-right tabular-nums')}>{r.trackKm.toFixed(1)}</td>
                        <td className={cn(td, 'text-right tabular-nums', r.kmFlag && 'font-bold text-bad')}>{r.km.toFixed(1)}{(r.manualKm != null || r.addedKm > 0) && <span className="text-faint"> ✎</span>}</td>
                        <td className={cn(td, 'text-right tabular-nums')}>{inr(r.allowance)}</td>
                        <td className={cn(td, 'text-right tabular-nums')}>{inr(r.petrol)}</td>
                        <td className={cn(td, 'text-right tabular-nums font-semibold')}>{inr(r.claim)}</td>
                        <td className={cn(td, 'text-right tabular-nums')}>{fmtMin(r.onSiteMinutes)}</td>
                        <td className={cn(td, 'whitespace-nowrap text-dim')}>{fmtTime(r.startedAt)} – {r.endedAt ? fmtTime(r.endedAt) : 'running'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </>
      )}
    </div>
  )
}

export function PersonSelect({ meta, value, onChange }: { meta: FieldMeta; value: string; onChange: (u: string) => void }) {
  return (
    <Field label="Person">
      <Select value={value} onChange={(e) => onChange(e.target.value)} className="w-auto">
        <option value="">Me</option>
        {meta.staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </Select>
    </Field>
  )
}

/** Per-person totals for a date range, with CSV export. */
export function ReportView({ onOpen }: { onOpen: (userId: string) => void }) {
  const [from, setFrom] = useState(`${ymd().slice(0, 7)}-01`)
  const [to, setTo] = useState(ymd())
  const valid = from && to && from <= to
  const q = useQuery({ queryKey: ['field', 'report', from, to], queryFn: () => get<Report>(`/field/report${qs({ from, to })}`), enabled: !!valid })
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="From"><Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className="w-auto" /></Field>
        <Field label="To"><Input type="date" value={to} min={from} max={ymd()} onChange={(e) => setTo(e.target.value)} className="w-auto" /></Field>
        <span className="flex-1" />
        <Button variant="secondary" disabled={!valid} onClick={() => download(`/field/report/export${qs({ from, to })}`, `field-visits-${from}-to-${to}.csv`).catch(errMsg)}><Download className="h-4 w-4" /> CSV</Button>
      </div>
      {!valid ? <p className="text-[13px] text-bad">Choose a From date on or before the To date.</p> : q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : (
        <>
          <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
            <Stat label="Field days" value={q.data.totals.days} color="#2e9e6a" />
            <Stat label="Visits" value={q.data.totals.visits} color="#b07d0e" hint={`${q.data.totals.created} new customers / leads`} />
            <Stat label="Km counted" value={q.data.totals.km.toFixed(1)} color="#4a6fd1" />
            <Stat label="Travel claim" value={inr(q.data.totals.claim)} color="#8a63d2" hint={`petrol ${inr(q.data.totals.petrol)}`} />
          </div>
          <Panel pad={false}>
            {!q.data.rows.length ? <Empty title="No field staff" /> : (
              <div className="overflow-x-auto py-2">
                <table className="w-full text-[13px]">
                  <thead><tr className="text-left"><th className={th}>Person</th><th className={cn(th, 'text-right')}>Days</th><th className={cn(th, 'text-right')}>Visits</th><th className={cn(th, 'text-right')}>New</th><th className={cn(th, 'text-right')}>On site</th><th className={cn(th, 'text-right')}>GPS km</th><th className={cn(th, 'text-right')}>Km counted</th><th className={cn(th, 'text-right')}>Allowance</th><th className={cn(th, 'text-right')}>Petrol</th><th className={cn(th, 'text-right')}>Claim</th></tr></thead>
                  <tbody>
                    {q.data.rows.map((r) => (
                      <tr key={r.user.id} className="cursor-pointer border-t border-line hover:bg-hover/60" onClick={() => onOpen(r.user.id)}>
                        <td className={cn(td, 'font-semibold')}><button type="button" className="hover:text-accent">{r.user.name}</button></td>
                        <td className={cn(td, 'text-right tabular-nums')}>{r.days}</td>
                        <td className={cn(td, 'text-right tabular-nums')}>{r.visits}</td>
                        <td className={cn(td, 'text-right tabular-nums')}>{r.created}</td>
                        <td className={cn(td, 'text-right tabular-nums')}>{fmtMin(r.onSiteMinutes)}</td>
                        <td className={cn(td, 'text-right tabular-nums')}>{r.trackKm.toFixed(1)}</td>
                        <td className={cn(td, 'text-right tabular-nums')}>{r.km.toFixed(1)}{r.manualDays ? <span className="text-faint"> ({r.manualDays}✎)</span> : null}</td>
                        <td className={cn(td, 'text-right tabular-nums')}>{inr(r.allowance)}</td>
                        <td className={cn(td, 'text-right tabular-nums')}>{inr(r.petrol)}</td>
                        <td className={cn(td, 'text-right tabular-nums font-semibold')}>{inr(r.claim)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot><tr className="border-t border-line font-extrabold"><td className={td}>Total</td><td className={cn(td, 'text-right')}>{q.data.totals.days}</td><td className={cn(td, 'text-right')}>{q.data.totals.visits}</td><td className={cn(td, 'text-right')}>{q.data.totals.created}</td><td className={cn(td, 'text-right')}>{fmtMin(q.data.totals.onSiteMinutes)}</td><td className={td} /><td className={cn(td, 'text-right')}>{q.data.totals.km.toFixed(1)}</td><td className={cn(td, 'text-right')}>{inr(q.data.totals.allowance)}</td><td className={cn(td, 'text-right')}>{inr(q.data.totals.petrol)}</td><td className={cn(td, 'text-right')}>{inr(q.data.totals.claim)}</td></tr></tfoot>
                </table>
              </div>
            )}
          </Panel>
        </>
      )}
    </div>
  )
}
