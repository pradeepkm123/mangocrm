import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { CalendarCheck, Car, Flag, LogIn, LogOut, MapPin, Navigation, Pencil, Play, Plus, Radio } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { isApp } from '@/lib/app'
import { ago, cn, fmtYmd, inr } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button, buttonClass } from '@/components/ui/button'
import { Badge, Empty, ErrorState, Panel, Skeleton, SkeletonRows } from '@/components/ui/misc'
import { FileList } from '@/components/media'
import type { MapPoint } from '@/components/map'
import { Stat, targetLink } from './parts'
import { AddKmDialog, CheckInDialog, CheckOutDialog, EndDayDialog, ManualKmDialog, StartDayDialog } from './dialogs'
import { startTracking, stopTracking, useTracker } from './tracker'
import { STATUS_LABEL, STATUS_TONE, directionsUrl, fmtMin, fmtTime, targetTitle, type DayView, type FieldMeta, type Plan } from './types'

const MapView = lazy(() => import('@/components/map'))

/** One person's field day. The caller's own day today has the controls; any other day is read-only. */
export function DayPanel({ meta, userId, date }: { meta: FieldMeta; userId?: string; date: string }) {
  const can = useCan()
  const q = useQuery({ queryKey: ['field', 'day', userId || 'me', date], queryFn: () => get<DayView>(`/field/day${qs({ userId, date })}`), refetchInterval: 60_000 })
  const v = q.data
  const live = !!v && v.mine && v.date === v.today
  const running = live && (v.status === 'active' || v.status === 'at_site')
  const tracker = useTracker()
  const [dlg, setDlg] = useState<'start' | 'checkin' | 'checkout' | 'end' | 'km' | 'addkm' | null>(null)
  const [plan, setPlan] = useState<Plan | null>(null)

  // Keep the route recording while the person's own day is running.
  useEffect(() => {
    if (!v || !live) return
    if (running) startTracking(meta.settings.trackingIntervalSec)
    else stopTracking(false)
  }, [v, live, running, meta.settings.trackingIntervalSec])

  const points = useMemo<MapPoint[]>(() => {
    if (!v) return []
    const pts: MapPoint[] = []
    if (v.day?.start) pts.push({ lat: v.day.start.lat, lng: v.day.start.lng, label: `Start · ${fmtTime(v.day.startedAt)}`, color: '#2e9e6a' })
    v.visits.forEach((x, i) => pts.push({ lat: x.checkIn.lat, lng: x.checkIn.lng, label: `${i + 1}. ${x.target.label} · ${fmtTime(x.checkIn.at)}`, color: x.open ? '#e07b2e' : '#b07d0e' }))
    if (v.day?.lastPoint && v.status === 'active') pts.push({ lat: v.day.lastPoint.lat, lng: v.day.lastPoint.lng, label: `Last seen ${fmtTime(v.day.lastPoint.at)}`, color: '#2f6fe4' })
    if (v.day?.end) pts.push({ lat: v.day.end.lat, lng: v.day.end.lng, label: `End · ${fmtTime(v.day.endedAt)}`, color: '#8a63d2' })
    return pts
  }, [v])

  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!v) return <SkeletonRows rows={5} />
  const d = v.day
  // Earlier plans still not done first, then the day's own plans.
  const plans = [...v.overdue, ...v.plans.filter((p) => p.status !== 'cancelled')]
  const canCheckIn = live && v.status === 'active' && can('field.use')
  const canAddKm = running && can('field.use') && d?.manualKm == null
  const handKm = d ? (d.manualKm ?? d.addedKm) : null
  const isToday = v.date === v.today

  return (
    <div className="space-y-4">
      {/* Status card with the actions of the moment */}
      <Panel>
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1 basis-60">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={STATUS_TONE[v.status]}>{STATUS_LABEL[v.status]}</Badge>
              {!v.mine && <b className="text-[13.5px]">{v.user.name}</b>}
              <span className="text-xs text-faint">{v.date === v.today ? 'Today' : fmtYmd(v.date)}</span>
              {d?.autoEnded && <Badge tone="warn">Closed automatically</Badge>}
            </div>
            {v.open ? (
              <p className="mt-2 text-[15px] font-extrabold"><MapPin className="mr-1 inline h-4 w-4 text-ok" />{v.open.target.label}<span className="ml-2 text-xs font-semibold text-dim">since {fmtTime(v.open.checkIn.at)} · {fmtMin(v.open.minutes)}</span></p>
            ) : v.status === 'not_started' ? (
              <p className="mt-2 text-[13.5px] text-dim">{live ? 'Tap Start day when you leave home or the office, then Check in at every place you visit.' : 'No field day recorded.'}</p>
            ) : v.status === 'ended' ? (
              <p className="mt-2 text-[13.5px] text-dim">Started {fmtTime(d?.startedAt)} · ended {fmtTime(d?.endedAt)}</p>
            ) : (
              <p className="mt-2 text-[13.5px] text-dim">Started {fmtTime(d?.startedAt)}{d?.lastPoint ? ` · last location ${ago(d.lastPoint.at)}` : ''}</p>
            )}
          </div>
          {live && can('field.use') && (
            <div className="flex w-full flex-wrap gap-2 sm:w-auto [&>button]:flex-1 sm:[&>button]:flex-none">
              {v.status === 'not_started' && <Button size="lg" onClick={() => setDlg('start')}><Play className="h-4 w-4" /> Start day</Button>}
              {v.status === 'active' && <Button size="lg" onClick={() => { setPlan(null); setDlg('checkin') }}><LogIn className="h-4 w-4" /> Check in</Button>}
              {v.status === 'at_site' && <Button size="lg" onClick={() => setDlg('checkout')}><LogOut className="h-4 w-4" /> Check out</Button>}
              {v.status === 'active' && <Button size="lg" variant="secondary" onClick={() => setDlg('end')}><Flag className="h-4 w-4" /> End day</Button>}
            </div>
          )}
          {d && v.status === 'ended' && (v.mine || can('field.manage')) && (
            <Button variant="secondary" size="sm" onClick={() => setDlg('km')}><Pencil className="h-4 w-4" /> Correct km</Button>
          )}
        </div>
        {running && (
          <div className={cn('mt-3 flex flex-wrap items-center gap-2 rounded-xl px-3 py-2 text-xs', tracker.error ? 'bg-warn-d text-warn' : 'bg-info-d text-info')} role="status">
            <Radio className={cn('h-4 w-4', tracker.on && !tracker.error && 'animate-pulse')} />
            <span className="min-w-0 flex-1">
              {tracker.error || (tracker.lastFixAt ? `Recording your route · last fix ${ago(tracker.lastFixAt)}${tracker.accuracy ? ` (±${tracker.accuracy} m)` : ''}` : 'Waiting for the first GPS fix…')}
              <span className="block text-faint">
                {isApp()
                  ? 'The MangoFlo app records your route with the screen off too, and shows a “Field day running” notification until you end the day.'
                  : 'Keep this app open while you travel. Phones pause location when the screen is off or the app is in the background, so the distance may be short — you can note the meter reading at the end of the day.'}
              </span>
            </span>
          </div>
        )}
      </Panel>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="Visits" value={v.summary.visits} color="#b07d0e" />
        <Stat label="KM (GPS)" value={d ? d.trackKm.toFixed(1) : '—'} color="#2fa38a" hint={d ? `${d.points} points${d.dropped ? ` · ${d.dropped} dropped` : ''}` : undefined} />
        <Stat
          label="KM noted by hand"
          value={handKm != null ? handKm.toFixed(1) : '—'}
          color={d?.kmFlag ? 'var(--bad)' : '#4a6fd1'}
          hint={d ? <>{d.manualKm != null ? 'replaces GPS · ' : ''}{d.km.toFixed(1)} km counted{d.kmFlag && <span className="font-bold text-bad"> · differs from GPS</span>}</> : undefined}
        >
          {canAddKm && <Button size="sm" variant="soft" className="mt-2" onClick={() => setDlg('addkm')}><Plus className="h-3.5 w-3.5" /> Add km</Button>}
        </Stat>
        <Stat label="Travel claim" value={inr(d?.claim)} color="#8a63d2" hint={d ? (d.rate || d.petrolRate ? `petrol ${inr(d.petrol)}` : 'No rate set') : undefined} />
        <Stat label="Time on site" value={fmtMin(v.summary.onSiteMinutes)} color="#2f6fe4" />
        <Stat label="New customers" value={v.summary.created} color="#e07b2e" />
      </div>
      {d?.manualReason && <p className="rounded-xl bg-s2 px-3 py-2 text-xs text-dim"><b>Kilometres noted by hand:</b> {d.manualReason}</p>}
      {d && d.kmEntries.length > 0 && (
        <p className="rounded-xl bg-s2 px-3 py-2 text-xs text-dim">
          <b>Km added during the day:</b> {d.kmEntries.map((e) => `${e.km} km at ${fmtTime(e.at)}${e.note ? ` (${e.note})` : ''}`).join(' · ')}
        </p>
      )}
      {d?.startOdometer != null && (
        <p className="rounded-xl bg-s2 px-3 py-2 text-xs text-dim">
          <b>Meter:</b> {d.startOdometer}{d.endOdometer != null ? ` → ${d.endOdometer} · ${(d.endOdometer - d.startOdometer).toFixed(1)} km` : ' at the start'}
        </p>
      )}

      {plans.length > 0 && (
        <Panel
          title={<span className="flex items-center gap-2"><CalendarCheck className="h-4 w-4 text-accent" /> Planned visits</span>}
          actions={v.overdue.length > 0 ? <Badge tone="warn">{v.overdue.length} overdue</Badge> : undefined}
        >
          <ul className="space-y-2">
            {plans.map((p) => {
              const go = p.status === 'planned' ? directionsUrl(p.target) : null
              const title = targetTitle(p.target)
              return (
                <li key={p.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-line px-3 py-2">
                  <div className="min-w-0 flex-1 basis-56">
                    {p.overdue && <Badge tone="warn" className="mb-1">Overdue · {fmtYmd(p.date)}</Badge>}
                    <Link to={targetLink(p.target)} className="block truncate text-[13.5px] font-bold hover:text-accent">{title}</Link>
                    {(p.target.phone || p.target.address) && <span className="block truncate text-xs text-dim">{[p.target.phone, p.target.address].filter(Boolean).join(' · ')}</span>}
                    {(p.note || p.createdBy) && (
                      <span className="block text-xs text-dim">
                        {p.note}{p.note && p.createdBy ? ' · ' : ''}{p.createdBy && <span className="text-faint">by {p.createdBy.name}</span>}
                      </span>
                    )}
                  </div>
                  {go && (
                    <a href={go} target="_blank" rel="noreferrer" className={buttonClass({ variant: 'secondary', size: 'sm' })} aria-label={`Go: directions to ${title}`}>
                      <Navigation className="h-4 w-4" /> Go
                    </a>
                  )}
                  {p.status === 'visited' ? <Badge tone="ok">Visited</Badge> : canCheckIn ? <Button size="sm" onClick={() => { setPlan(p); setDlg('checkin') }}><LogIn className="h-4 w-4" /> Check in</Button> : !p.overdue ? <Badge tone="info">Planned</Badge> : null}
                </li>
              )
            })}
          </ul>
        </Panel>
      )}

      {(v.track.length > 1 || v.visits.length > 0) && (
        <Panel title="Route" pad={false} actions={v.visits.length > 0 ? <a className="text-xs font-bold text-accent" target="_blank" rel="noreferrer" href={`https://www.google.com/maps/dir/${[d?.start, ...v.visits.map((x) => x.checkIn)].filter(Boolean).slice(0, 10).map((p) => `${p!.lat},${p!.lng}`).join('/')}`}><Navigation className="mr-1 inline h-3.5 w-3.5" />Open in Google Maps</a> : undefined}>
          <div className="px-5 pb-5">
            <Suspense fallback={<Skeleton className="h-72" />}>
              <MapView points={points} path={v.track} height={300} />
            </Suspense>
            <p className="mt-2 text-xs text-faint">Distance is measured on the server from the GPS route in straight segments between fixes; low-accuracy fixes and impossible jumps are left out.</p>
          </div>
        </Panel>
      )}

      <Panel title={`${v.mine ? 'Your' : 'Their'} visits · ${fmtYmd(v.date)}`}>
        {v.visits.length === 0 ? (
          <Empty title={isToday ? 'No visits yet today.' : 'No visits on this day.'} icon={<Car className="h-6 w-6" />}>{live && v.status === 'active' ? 'Check in when you reach a customer or lead.' : undefined}</Empty>
        ) : (
          <ol className="space-y-3">
            {v.visits.map((x, i) => (
              <li key={x.id} className="rounded-2xl border border-line p-3">
                <div className="flex flex-wrap items-start gap-2">
                  <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-tint text-xs font-extrabold text-accent">{i + 1}</span>
                  <div className="min-w-0 flex-1 basis-44">
                    <Link to={targetLink(x.target)} className="block truncate text-[14px] font-extrabold hover:text-accent">{x.target.label}</Link>
                    <span className="block text-xs text-dim">
                      {fmtTime(x.checkIn.at)} – {x.open ? 'now' : fmtTime(x.checkOut?.at)} · {fmtMin(x.minutes)}{x.purpose ? ` · ${x.purpose}` : ''}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {x.createdHere && <Badge tone="warn">New {x.target.kind}</Badge>}
                    {x.planId && <Badge tone="info">Planned</Badge>}
                    {x.open ? <Badge tone="ok">At site</Badge> : x.outcome ? <Badge tone="accent">{x.outcome}</Badge> : x.autoClosed ? <Badge>Not checked out</Badge> : null}
                  </div>
                </div>
                {x.notes && <p className="mt-2 whitespace-pre-line text-[13px]">{x.notes}</p>}
                {x.nextStep && (
                  <p className="mt-1 text-xs text-dim">Next: {x.nextStep.kind === 'followup' ? 'lead follow-up' : x.nextStep.title || 'to-do'} on {fmtYmd(x.nextStep.date)}{x.nextStep.kind === 'task' && <Link to={`/todo?date=${x.nextStep.date}`} className="ml-1 font-bold text-accent">Open to-do</Link>}</p>
                )}
                <FileList files={x.photos} className="mt-2" />
              </li>
            ))}
          </ol>
        )}
      </Panel>

      {d?.startPhoto || d?.endPhoto ? (
        <Panel title="Meter photos"><FileList files={[d.startPhoto, d.endPhoto].filter((f): f is NonNullable<typeof f> => !!f)} /></Panel>
      ) : null}

      <StartDayDialog open={dlg === 'start'} onOpenChange={(o) => setDlg(o ? 'start' : null)} meta={meta} />
      <CheckInDialog open={dlg === 'checkin'} onOpenChange={(o) => setDlg(o ? 'checkin' : null)} meta={meta} plan={plan} />
      {v.open && <CheckOutDialog open={dlg === 'checkout'} onOpenChange={(o) => setDlg(o ? 'checkout' : null)} meta={meta} visit={v.open} />}
      {d && <EndDayDialog open={dlg === 'end'} onOpenChange={(o) => setDlg(o ? 'end' : null)} meta={meta} view={v} />}
      {d && <ManualKmDialog open={dlg === 'km'} onOpenChange={(o) => setDlg(o ? 'km' : null)} view={v} />}
      {d && <AddKmDialog open={dlg === 'addkm'} onOpenChange={(o) => setDlg(o ? 'addkm' : null)} view={v} />}
    </div>
  )
}
