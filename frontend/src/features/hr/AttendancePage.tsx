import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { CalendarHeart, CalendarPlus, Camera, Clock, Loader2, LogIn, LogOut, MapPin, MapPinned, Palmtree, Sunrise, X } from 'lucide-react'
import { ApiError, get, post, qs } from '@/lib/api'
import { getPosition, type GeoPoint } from '@/lib/geo'
import { uploadPhoto } from '@/lib/files'
import type { FileRef } from '@/lib/types'
import { cn } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Empty, ErrorState, PageHeader, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import type { LeaveReq, Punch, TodayRes } from './types'
import { CODE, RequestCard, SLOT, Tabs, WAITING, currentMonth, dayLabel, distText, hm, istTime, monthLabel, t12, useClock } from './ui'
import { RegisterView } from './register'
import { MdOverview, PersonCalendar, TeamReport } from './attendance-team'
import { Requests, SettingsForm, SpecialLeaveDialog } from './attendance-admin'
import { ApplyDialog, AttendanceRequestDialog, type ApplyKind, type OutsideInfo } from './apply'

type Tab = 'overview' | 'team' | 'requests' | 'me' | 'settings'
type Outside = { type: 'in' | 'out'; point: GeoPoint; info: OutsideInfo }
type ApplyState = { kind: ApplyKind; date?: string } | null
type RequestState = { date?: string; outside?: Outside } | null

/**
 * Attendance. Today's check-in and the three asks (leave, permission, attendance request) sit above
 * the tabs for everyone; everyone lands on their own month (My attendance), managers also see the MD
 * overview and team report. `?user=<id>&month=YYYY-MM` opens one person's calendar (when the viewer
 * may see them); `?tab=` picks a tab.
 */
export default function AttendancePage() {
  const can = useCan()
  const myId = useAuth((s) => s.profile?.user.id)
  const [sp, setSp] = useSearchParams()
  const [special, setSpecial] = useState(false)
  const [apply, setApply] = useState<ApplyState>(null)
  const [request, setRequest] = useState<RequestState>(null)
  // The MD overview is the Super Admin's alone: HR and every other login do not see the tab (the API refuses them too).
  const superAdmin = useAuth((s) => s.profile?.role.key) === 'tenant_admin'
  const seesTeam = can('attendance.view_team') || can('attendance.manage')
  const canApply = can('leave.apply')
  // HR and the Super Admin decide requests; branch admins and Sales admins see their branch's requests.
  const seesRequests = can('leave.approve') || seesTeam
  // Same query (and cache) as the "Waiting" list on the Requests tab.
  const waitingParams = { scope: 'team', status: 'waiting' }
  const waiting = useQuery({ queryKey: ['attendance', 'leave', 'team', waitingParams], queryFn: () => get<LeaveReq[]>(`/leave${qs(waitingParams)}`), enabled: seesRequests })
  const tabs: { value: Tab; label: string; show: boolean }[] = [
    { value: 'me', label: 'My attendance', show: true },
    { value: 'overview', label: 'MD overview', show: superAdmin && can('attendance.manage') },
    { value: 'team', label: 'Team report', show: seesTeam },
    { value: 'requests', label: waiting.data?.length ? `Requests (${waiting.data.length})` : 'Requests', show: seesRequests },
    { value: 'settings', label: 'Settings', show: can('attendance.manage') },
  ]
  const visible = tabs.filter((t) => t.show)
  const user = sp.get('user')
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.get('month') || '') ? sp.get('month')! : currentMonth()
  const asked = sp.get('tab') as Tab | null
  const own = !!user && user === myId
  const tab = own ? 'me' : visible.find((t) => t.value === asked)?.value || visible[0].value
  const person = user && !own && seesTeam ? user : null

  const params = (next: Record<string, string | null>) => {
    const o: Record<string, string> = {}
    for (const [k, v] of Object.entries({ tab: asked, user, month: sp.get('month'), ...next })) if (v) o[k] = v
    if (o.tab === visible[0].value) delete o.tab
    if (o.month === currentMonth()) delete o.month
    setSp(o, { replace: true })
  }
  const setTab = (t: Tab) => params({ tab: t, user: null, month: null })
  const openPerson = (id: string, m: string) => params({ user: id, month: m })
  const onApply = canApply ? (kind: ApplyKind, date?: string) => setApply({ kind, date }) : undefined

  return (
    <div className="page-in">
      <PageHeader
        kicker="HR"
        title="Attendance"
        subtitle="Month-wise attendance, leave & permission"
        actions={can('attendance.manage') && <Button variant="secondary" onClick={() => setSpecial(true)}><CalendarHeart className="h-4 w-4" /> Special leave given</Button>}
      />
      <div className="mb-5 space-y-3">
        <TodayBanner onRequest={(outside) => setRequest({ outside })} />
        <QuickActions onApply={onApply} onRequest={() => setRequest({})} />
      </div>
      {person ? (
        <PersonCalendar
          userId={person}
          month={month}
          onMonth={(m) => params({ month: m })}
          onBack={() => params({ user: null, month: null })}
          backLabel={tab === 'overview' ? 'Overview' : 'Team'}
        />
      ) : (
        <>
          {visible.length > 1 && <Tabs value={tab} onChange={setTab} items={visible} />}
          {tab === 'overview' && <MdOverview onPerson={openPerson} />}
          {tab === 'team' && <TeamReport onPerson={openPerson} />}
          {tab === 'requests' && <Requests onMine={() => setTab('me')} />}
          {tab === 'me' && <Mine month={month} onMonth={(m) => params({ month: m, user: null, tab: 'me' })} onApply={onApply} onRequest={(date) => setRequest({ date })} />}
          {tab === 'settings' && <SettingsForm />}
        </>
      )}
      {special && <SpecialLeaveDialog onClose={() => setSpecial(false)} />}
      {apply && <ApplyDialog initial={apply.kind} date={apply.date} onClose={() => setApply(null)} />}
      {request && <AttendanceRequestDialog date={request.date} outside={request.outside} onClose={() => setRequest(null)} />}
    </div>
  )
}

/** Apply leave, apply permission, attendance request. */
function QuickActions({ onApply, onRequest }: { onApply?: (kind: ApplyKind) => void; onRequest: () => void }) {
  const items = [
    ...(onApply ? [
      { key: 'leave', Icon: Palmtree, title: 'Apply leave', sub: 'Full or half days off', color: CODE.leave.color, onClick: () => onApply('leave') },
      { key: 'permission', Icon: Sunrise, title: 'Apply permission', sub: 'Morning or evening', color: SLOT.morning.color, onClick: () => onApply('permission') },
    ] : []),
    { key: 'request', Icon: MapPinned, title: 'Attendance request', sub: 'Outside office / forgot', color: '#c2410c', onClick: onRequest },
  ]
  return (
    <div className="grid gap-2 sm:grid-cols-3 xl:max-w-4xl">
      {items.map(({ key, Icon, title, sub, color, onClick }) => (
        <button key={key} type="button" onClick={onClick} className="flex min-w-0 items-center gap-3 rounded-2xl border border-card-line bg-surface p-3 text-left shadow-panel outline-none transition hover:bg-hover focus-visible:ring-2 focus-visible:ring-accent">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in srgb, ${color} 13%, var(--surface))`, color }}>
            <Icon className="h-5 w-5" aria-hidden />
          </span>
          <span className="min-w-0">
            <b className="block truncate text-[13.5px]">{title}</b>
            <span className="block truncate text-xs text-dim">{sub}</span>
          </span>
        </button>
      ))}
    </div>
  )
}

function Mine({ month, onMonth, onApply, onRequest }: { month: string; onMonth: (m: string) => void; onApply?: (kind: ApplyKind, date?: string) => void; onRequest: (date: string) => void }) {
  return (
    <div className="space-y-4">
      <Panel title="My calendar">
        <RegisterView month={month} onMonth={onMonth} onChangeWeek={onApply && (() => onApply('weekoff'))} onApply={onApply} onRequest={onRequest} />
      </Panel>
      <MyRequests month={month} onApply={onApply} />
    </div>
  )
}

type GeoState = 'granted' | 'denied' | 'prompt' | 'unknown'
/** The browser's location permission for this site, kept up to date ('unknown' where it cannot be read). */
function useGeoPermission() {
  const [state, setState] = useState<GeoState>('unknown')
  useEffect(() => {
    let status: PermissionStatus | null = null
    let live = true
    const update = () => { if (status && live) setState(status.state as GeoState) }
    navigator.permissions?.query({ name: 'geolocation' }).then((s) => {
      status = s
      update()
      s.addEventListener('change', update)
    }, () => {})
    return () => {
      live = false
      status?.removeEventListener('change', update)
    }
  }, [])
  return state
}

/** Front-camera selfie for the punch, uploaded as an `attendance.selfie` file. */
function BannerSelfie({ value, onChange, required }: { value: FileRef | null; onChange: (f: FileRef | null) => void; required: boolean }) {
  const [busy, setBusy] = useState(false)
  const pick = async (file?: File) => {
    if (!file) return
    setBusy(true)
    try {
      onChange(await uploadPhoto(file, 'attendance.selfie'))
    } catch (e) {
      errMsg(e)
    } finally {
      setBusy(false)
    }
  }
  if (value) {
    return (
      <span className="relative shrink-0">
        <img src={value.url} alt="Your selfie" className="h-12 w-12 rounded-xl border-2 border-white/60 object-cover" />
        <button type="button" aria-label="Remove selfie" onClick={() => onChange(null)} className="absolute -right-1.5 -top-1.5 grid h-5 w-5 place-items-center rounded-full bg-white text-[color:var(--accent)] shadow">
          <X className="h-3 w-3" />
        </button>
      </span>
    )
  }
  return (
    <label className={cn('flex h-12 cursor-pointer items-center gap-1.5 rounded-2xl bg-black/20 px-3 text-xs font-bold transition hover:bg-black/30', busy && 'pointer-events-none opacity-70')}>
      {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Camera className="h-4 w-4" />}
      {busy ? 'Uploading' : required ? 'Selfie (required)' : 'Selfie'}
      <input type="file" accept="image/*" capture="user" className="sr-only" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = '' }} />
    </label>
  )
}

/** "45 m from Head office" / "at Lakshmi Traders · approved request" for a punch. */
const punchWhere = (p: Punch) =>
  p.place ? `at ${p.place} · approved request` : p.officeName ? `${distText(p.distanceM)} from ${p.officeName}${p.outside ? ' (outside the office radius)' : ''}` : null

/**
 * Today: checked in or not, the live clock, in / out / worked, whether the browser's location is
 * on, and the check-in or check-out button. "Not at office? Send request" (and a punch refused
 * outside the office radius) opens the check in / out request.
 */
function TodayBanner({ onRequest }: { onRequest: (outside?: Outside) => void }) {
  const qc = useQueryClient()
  const now = useClock(1000)
  const geo = useGeoPermission()
  const [selfie, setSelfie] = useState<FileRef | null>(null)
  const [locating, setLocating] = useState(false)
  const last = useRef<GeoPoint | null>(null)
  const q = useQuery({ queryKey: ['attendance', 'today'], queryFn: () => get<TodayRes>('/attendance/today'), refetchInterval: 5 * 60_000 })
  const punch = useMutation({
    mutationFn: async (kind: 'check-in' | 'check-out') => {
      // Every check-in and check-out saves where you are: without a location there is no punch.
      last.current = null
      setLocating(true)
      let p: GeoPoint
      try {
        p = await getPosition()
      } finally {
        setLocating(false)
      }
      last.current = p
      return post<TodayRes>(`/attendance/${kind}`, { lat: p.lat, lng: p.lng, ...(p.accuracy != null ? { accuracy: p.accuracy } : {}), ...(selfie ? { selfieId: selfie.id } : {}) })
    },
    onSuccess: (d, kind) => {
      // Outside the office ("Allow and flag"): saved without approval; HR and the Super Admin are told.
      const p = kind === 'check-in' ? d?.checkIn : d?.checkOut
      const done = kind === 'check-in' ? 'Checked in' : 'Checked out'
      toast.success(p?.outside && p.officeName ? `${done}, ${distText(p.distanceM)} from ${p.officeName}. HR and the Super Admin are told.` : done)
      setSelfie(null)
      qc.invalidateQueries({ queryKey: ['attendance'] })
    },
    onError: (e, kind) => {
      const d = e instanceof ApiError ? e.details : undefined
      if (e instanceof ApiError && e.code === 'OUTSIDE_OFFICE' && d?.request && last.current) {
        onRequest({ type: kind === 'check-in' ? 'in' : 'out', point: last.current, info: { distanceM: Number(d.distanceM), radius: Number(d.radius), office: String(d.office) } })
        return
      }
      errMsg(e)
    },
  })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <div className="h-[132px] animate-pulse rounded-[22px] bg-tint" aria-label="Loading today" />
  const { day, checkIn, checkOut, settings, siteRequests } = q.data
  const selfies = Object.fromEntries(q.data.selfies.map((f) => [f.id, f]))
  const withSelfie = (p: Punch | null) => (p ? { ...p, selfie: p.selfieId ? selfies[p.selfieId] || null : null } : null)
  const inP = withSelfie(checkIn)
  const outP = withSelfie(checkOut)
  const worked = inP && !outP ? Math.max(0, (now.getTime() - new Date(inP.at).getTime()) / 60000) : day.minutes
  const waitingIn = siteRequests.find((r) => r.type !== 'out' && r.status === 'pending')
  const waitingOut = siteRequests.find((r) => r.type !== 'in' && r.status === 'pending')
  const next = !inP ? (waitingIn ? null : 'check-in') : !outP ? (waitingOut ? null : 'check-out') : null
  const needSelfie = settings.selfie === 'required' && !selfie
  const offices = settings.offices
  // Office names can hold commas ("Head office, Anna Salai"), so a list of them would not read.
  const where = offices.length === 1 ? offices[0].name : 'the nearest office'
  const verb = next === 'check-out' ? 'check out' : 'check in'
  const geoOff = geo === 'denied'
  const location = geoOff ? `Location is off — turn on GPS to ${verb}. Your location is saved with your attendance`
    : !offices.length ? (geo === 'granted' ? 'Location is on · saved with your check-in and check-out' : `Your location is saved when you ${verb}`)
      : geo === 'granted' ? `Location is on · saved and checked against ${where}`
        : `Your location is saved and checked against ${where} when you ${verb}`
  const headline = outP ? 'You are checked out'
    : inP ? 'You are checked in'
      : waitingIn ? 'Your check-in is waiting for approval'
        : day.code === 'leave' ? `You are on ${day.leaveType || 'leave'} today`
          : day.off ? `Today is ${day.holiday || CODE[day.code].label.toLowerCase()}`
            : 'You have not checked in yet'
  const notes = [
    (day.off || day.code === 'leave') && !inP ? 'You can still check in if you are working.' : null,
    day.permissions.length ? `Permission today: ${day.permissions.map((p) => `${p.slot ? `${SLOT[p.slot].label.split(' ')[0]} ` : ''}${t12(p.from)} – ${t12(p.to)}`).join(', ')}` : null,
  ].filter(Boolean)
  return (
    <section aria-label="Today" className="relative overflow-hidden rounded-[22px] bg-accent p-4 text-accent-fg shadow-[0_14px_30px_color-mix(in_srgb,var(--accent)_32%,transparent)] sm:p-5">
      <div className="flex flex-wrap items-center gap-4">
        <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-white/15" aria-hidden><Clock className="h-6 w-6" /></span>
        <div className="min-w-0 flex-1 basis-[220px]">
          <h2 className="text-[17px] font-extrabold leading-tight">{headline}</h2>
          <p className="mt-0.5 text-[12.5px] opacity-95">
            {dayLabel(q.data.date, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })} · <time className="tabular-nums" data-testid="clock">{istTime(now, true)}</time> IST
          </p>
          <p className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px]">
            <span>In <b>{inP ? t12(inP.time) : '—'}</b></span>
            <span>Out <b>{outP ? t12(outP.time) : '—'}</b></span>
            <span>Worked <b>{hm(worked)}</b></span>
            {day.late && <span className="rounded-full bg-black/20 px-2 py-0.5 text-[11.5px] font-bold">Late by {day.lateMinutes} min</span>}
            {day.extra && <span className="rounded-full bg-black/20 px-2 py-0.5 text-[11.5px] font-bold">Working on a day off</span>}
          </p>
          {inP && punchWhere(inP) && <p className="mt-0.5 text-[12px] opacity-95">In {punchWhere(inP)}{outP && punchWhere(outP) ? ` · Out ${punchWhere(outP)}` : ''}</p>}
          <p className={cn('mt-1.5 inline-flex items-center gap-1.5 text-[12px] font-semibold', geoOff ? 'rounded-lg bg-black/20 px-2 py-1' : 'opacity-95')}>
            <MapPin className="h-3.5 w-3.5 shrink-0" /> {location}
          </p>
          {notes.map((n) => <p key={n} className="mt-1 text-[12px] opacity-95">{n}</p>)}
        </div>
        <div className="flex flex-col items-stretch gap-2 sm:items-end">
          {(inP?.selfie || outP?.selfie) && (
            <span className="flex gap-1.5">
              {[inP?.selfie, outP?.selfie].filter(Boolean).map((f, i) => <img key={f!.id} src={f!.url} alt={i === 0 && inP?.selfie ? 'Check-in selfie' : 'Check-out selfie'} className="h-10 w-10 rounded-xl border-2 border-white/50 object-cover" />)}
            </span>
          )}
          {next && (
            <div className="flex items-center gap-2">
              {settings.selfie !== 'off' && <BannerSelfie value={selfie} onChange={setSelfie} required={settings.selfie === 'required'} />}
              {/* The banner's white pill (`light`); the primary variant's gradient would hide a plain bg-white. Its words take the brand colour itself: the deeper/paler text-accent follows the theme, and pale on a white pill is unreadable in dark. */}
              <Button size="lg" variant="light" className="text-[color:var(--accent)]" loading={punch.isPending} disabled={needSelfie} onClick={() => punch.mutate(next)}>
                {next === 'check-in' ? <LogIn className="h-4 w-4" /> : <LogOut className="h-4 w-4" />}
                {locating ? 'Getting location…' : next === 'check-in' ? 'Check in' : 'Check out'}
              </Button>
            </div>
          )}
          {inP && outP ? <span className="text-[12.5px] font-bold">Day complete. See you tomorrow.</span> : (
            <button type="button" onClick={() => onRequest()} className="text-xs font-bold underline underline-offset-2 opacity-95 hover:opacity-100">
              {/* Outside the office a check-in needs no request unless the company asks for approval or blocks it. */}
              {offices.length && settings.geofence !== 'flag' ? 'Not at office? Send request' : 'Forgot to check in or out? Send request'}
            </button>
          )}
        </div>
      </div>
      {siteRequests.length > 0 && (
        <ul className="mt-3 space-y-1.5" aria-label="Today's attendance requests">
          {siteRequests.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-2 rounded-xl bg-black/20 px-3 py-2 text-[12.5px]">
              <MapPin className="h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 flex-1 truncate">
                {r.type === 'both' ? `Check-in & check-out request · ${t12(r.time)} – ${t12(r.outTime)}` : `${r.type === 'in' ? 'Check-in' : 'Check-out'} request · ${t12(r.time)}`} · {r.place}
              </span>
              {/* The status colours are mid-tones (amber and green read at about 3.5:1 on white): darkened a fifth to read at 4.5:1. */}
              <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-bold" style={{ color: `color-mix(in srgb, ${r.status === 'pending' ? WAITING : r.status === 'approved' ? CODE.present.color : CODE.absent.color} 80%, #000)` }}>
                {r.status === 'pending' ? 'Waiting for approval' : r.status === 'approved' ? `Approved${r.decidedByName ? ` by ${r.decidedByName}` : ''}` : 'Rejected'}
              </span>
            </li>
          ))}
        </ul>
      )}
      {(waitingIn && !inP) || (waitingOut && !outP) ? (
        <p className="mt-2 text-[12.5px] font-semibold">Your attendance request is waiting for approval. The punch shows here once it is approved.</p>
      ) : null}
    </section>
  )
}

/** Does the request touch the month (its dates, or the week-off it moves)? */
const inMonth = (r: LeaveReq, m: string) => (r.from <= `${m}-31` && r.to >= `${m}-01`) || !!r.workDate?.startsWith(m)

/** My requests: the month shown on the calendar, then every other month ("Other requests"). */
function MyRequests({ month, onApply }: { month: string; onApply?: (kind: ApplyKind) => void }) {
  const [all, setAll] = useState(false)
  const q = useQuery({ queryKey: ['attendance', 'leave', 'mine'], queryFn: () => get<LeaveReq[]>(`/leave${qs({ scope: 'mine' })}`) })
  const label = monthLabel(month)
  if (q.error) return <Panel title="My requests"><ErrorState error={q.error} onRetry={q.refetch} /></Panel>
  if (!q.data) return <Panel title="My requests"><SkeletonRows rows={3} /></Panel>
  const these = q.data.filter((r) => inMonth(r, month)).sort((a, b) => a.from.localeCompare(b.from))
  const others = q.data.filter((r) => !inMonth(r, month))
  const shown = all ? others : others.slice(0, 6)
  return (
    <>
      <Panel title="My requests" actions={<span className="text-xs font-bold text-faint">{label}</span>}>
        {these.length ? (
          <div className="grid gap-2 lg:grid-cols-2">{these.map((r) => <RequestCard key={r.id} r={r} />)}</div>
        ) : (
          <Empty title={`No requests in ${label}`} action={onApply && <Button size="sm" onClick={() => onApply('leave')}><CalendarPlus className="h-4 w-4" /> Apply leave</Button>}>
            Leave, permission, week-off changes and attendance requests for this month show here; your approver is notified of each.
          </Empty>
        )}
      </Panel>
      {others.length > 0 && (
        <Panel title="Other requests" actions={<span className="text-xs font-bold text-faint">{others.length} in other months</span>}>
          <div className="grid gap-2 lg:grid-cols-2">{shown.map((r) => <RequestCard key={r.id} r={r} />)}</div>
          {others.length > 6 && <Button size="sm" variant="ghost" className="mt-2" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${others.length}`}</Button>}
        </Panel>
      )}
    </>
  )
}
