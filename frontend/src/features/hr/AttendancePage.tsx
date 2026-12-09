import { useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { CalendarHeart, CalendarPlus, LogIn, LogOut, MapPin } from 'lucide-react'
import { ApiError, get, post, qs } from '@/lib/api'
import { getPosition, type GeoPoint } from '@/lib/geo'
import type { FileRef } from '@/lib/types'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Badge, Empty, ErrorState, PageHeader, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import type { LeaveReq, Punch, TodayRes } from './types'
import { CODE, LATE, RequestCard, SLOT, SelfieCapture, Tabs, WAITING, currentMonth, dayLabel, distText, hm, istTime, rulesLine, t12, useClock } from './ui'
import { RegisterView } from './register'
import { MdOverview, PersonCalendar, TeamReport } from './attendance-team'
import { Requests, SettingsForm, SpecialLeaveDialog } from './attendance-admin'
import { ApplyDialog, SiteRequestDialog, type OutsideInfo } from './apply'

type Tab = 'overview' | 'team' | 'requests' | 'me' | 'settings'

/**
 * Attendance. Managers land on the MD overview, team leaders on the team report, everyone else on
 * their own calendar. `?user=<id>&month=YYYY-MM` opens one person's calendar (when the viewer may
 * see them); `?tab=` picks a tab.
 */
export default function AttendancePage() {
  const can = useCan()
  const myId = useAuth((s) => s.profile?.user.id)
  const [sp, setSp] = useSearchParams()
  const [special, setSpecial] = useState(false)
  const [apply, setApply] = useState(false)
  const seesTeam = can('attendance.view_team') || can('attendance.manage')
  // Same query (and cache) as the "Waiting" list on the Requests tab.
  const waitingParams = { scope: 'team', status: 'waiting' }
  const waiting = useQuery({ queryKey: ['attendance', 'leave', 'team', waitingParams], queryFn: () => get<LeaveReq[]>(`/leave${qs(waitingParams)}`), enabled: can('leave.approve') })
  const tabs: { value: Tab; label: string; show: boolean }[] = [
    { value: 'overview', label: 'MD overview', show: can('attendance.manage') },
    { value: 'team', label: 'Team report', show: seesTeam },
    { value: 'requests', label: waiting.data?.length ? `Requests (${waiting.data.length})` : 'Requests', show: can('leave.approve') },
    { value: 'me', label: 'My attendance', show: true },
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

  return (
    <div className="page-in">
      <PageHeader
        kicker="HR"
        title="Attendance"
        subtitle="Check in and out, leave and permission, and everyone's month"
        actions={
          <>
            {can('attendance.manage') && <Button variant="secondary" onClick={() => setSpecial(true)}><CalendarHeart className="h-4 w-4" /> Special leave given</Button>}
            {can('leave.apply') && <Button onClick={() => setApply(true)}><CalendarPlus className="h-4 w-4" /> Apply</Button>}
          </>
        }
      />
      {person ? (
        <PersonCalendar
          userId={person}
          month={month}
          onMonth={(m) => params({ month: m })}
          onBack={() => params({ user: null, month: null })}
          backLabel={asked === 'overview' || (!asked && visible[0].value === 'overview') ? 'Overview' : 'Team'}
        />
      ) : (
        <>
          {visible.length > 1 && <Tabs value={tab} onChange={setTab} items={visible} />}
          {tab === 'overview' && <MdOverview onPerson={openPerson} />}
          {tab === 'team' && <TeamReport onPerson={openPerson} />}
          {tab === 'requests' && <Requests onMine={() => setTab('me')} />}
          {tab === 'me' && <Mine month={month} onMonth={(m) => params({ month: m, user: null, tab: 'me' })} onApply={() => setApply(true)} />}
          {tab === 'settings' && <SettingsForm />}
        </>
      )}
      {special && <SpecialLeaveDialog onClose={() => setSpecial(false)} />}
      {apply && <ApplyDialog onClose={() => setApply(false)} />}
    </div>
  )
}

function Mine({ month, onMonth, onApply }: { month: string; onMonth: (m: string) => void; onApply: () => void }) {
  const can = useCan()
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
      <div className="min-w-0 space-y-4">
        <TodayCard />
        <Panel title="My calendar">
          <RegisterView month={month} onMonth={onMonth} />
        </Panel>
      </div>
      <div className="min-w-0 space-y-4">
        <Panel title="My requests" actions={can('leave.apply') && <Button size="sm" onClick={onApply}><CalendarPlus className="h-4 w-4" /> Apply</Button>}>
          <MyRequests onApply={can('leave.apply') ? onApply : undefined} />
        </Panel>
      </div>
    </div>
  )
}

function PunchLine({ label, p }: { label: string; p: Punch }) {
  return (
    <div className="flex min-w-0 items-center gap-3 rounded-2xl border border-line p-2.5">
      {p.selfie ? <img src={p.selfie.url} alt={`${label} selfie`} className="h-11 w-11 shrink-0 rounded-xl object-cover" /> : null}
      <div className="min-w-0">
        <small className="block text-[11px] font-bold uppercase tracking-wider text-faint">{label}</small>
        <b className="block text-[15px]">{t12(p.time)}</b>
        {p.place && <span className="flex items-center gap-1 text-xs font-semibold"><MapPin className="h-3 w-3 shrink-0 text-accent" /><span className="truncate">{p.place} · approved request</span></span>}
        {p.officeName && !p.place && (
          <span className={`flex items-center gap-1 text-xs ${p.outside ? 'text-warn' : 'text-dim'}`}>
            <MapPin className="h-3 w-3 shrink-0" />
            <span className="truncate">{distText(p.distanceM)} from {p.officeName}{p.outside ? ' — outside the office radius' : ''}</span>
          </span>
        )}
      </div>
    </div>
  )
}

type Outside = { type: 'in' | 'out'; point: GeoPoint; info: OutsideInfo }

function TodayCard() {
  const qc = useQueryClient()
  const now = useClock()
  const [selfie, setSelfie] = useState<FileRef | null>(null)
  const [locating, setLocating] = useState(false)
  const [outside, setOutside] = useState<Outside | null>(null)
  const last = useRef<GeoPoint | null>(null)
  const q = useQuery({ queryKey: ['attendance', 'today'], queryFn: () => get<TodayRes>('/attendance/today'), refetchInterval: 5 * 60_000 })
  const punch = useMutation({
    mutationFn: async (kind: 'check-in' | 'check-out') => {
      const s = q.data!.settings
      let loc: { lat?: number; lng?: number; accuracy?: number } = {}
      last.current = null
      setLocating(true)
      try {
        const p = await getPosition()
        last.current = p
        loc = { lat: p.lat, lng: p.lng, accuracy: p.accuracy }
      } catch (e) {
        // Location is required when the organization has set up offices.
        if (s.offices.length) throw e
      } finally {
        setLocating(false)
      }
      return post(`/attendance/${kind}`, { ...loc, ...(selfie ? { selfieId: selfie.id } : {}) })
    },
    onSuccess: (_d, kind) => {
      toast.success(kind === 'check-in' ? 'Checked in' : 'Checked out')
      setSelfie(null)
      qc.invalidateQueries({ queryKey: ['attendance'] })
    },
    onError: (e, kind) => {
      const d = e instanceof ApiError ? e.details : undefined
      if (e instanceof ApiError && e.code === 'OUTSIDE_OFFICE' && d?.request && last.current) {
        setOutside({ type: kind === 'check-in' ? 'in' : 'out', point: last.current, info: { distanceM: Number(d.distanceM), radius: Number(d.radius), office: String(d.office) } })
        return
      }
      errMsg(e)
    },
  })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <Panel><SkeletonRows rows={3} /></Panel>
  const { day, checkIn, checkOut, settings, rules, siteRequests } = q.data
  const selfies = Object.fromEntries(q.data.selfies.map((f) => [f.id, f]))
  const withSelfie = (p: Punch | null) => (p ? { ...p, selfie: p.selfieId ? selfies[p.selfieId] || null : null } : null)
  const inP = withSelfie(checkIn)
  const outP = withSelfie(checkOut)
  const worked = inP && !outP ? Math.max(0, (now.getTime() - new Date(inP.at).getTime()) / 60000) : day.minutes
  const waitingIn = siteRequests.find((r) => r.type === 'in' && r.status === 'pending')
  const waitingOut = siteRequests.find((r) => r.type === 'out' && r.status === 'pending')
  const next = !inP ? (waitingIn ? null : 'check-in') : !outP ? (waitingOut ? null : 'check-out') : null
  const needSelfie = settings.selfie === 'required' && !selfie
  const c = CODE[day.code]
  const where = settings.offices.map((o) => o.name).join(', ')
  return (
    <Panel>
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <small className="block text-xs font-bold text-dim">{dayLabel(q.data.date, { weekday: 'long', day: 'numeric', month: 'long' })}</small>
          <b className="block text-[30px] font-extrabold leading-tight tracking-tight">{istTime(now)}</b>
          <span className="text-xs text-faint">{rulesLine(rules)}</span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {day.code !== 'today' && day.code !== 'future' && <Badge color={c.color || undefined}>{c.label}</Badge>}
          {day.late && <Badge color={LATE}>Late by {day.lateMinutes} min</Badge>}
          {day.holiday && <Badge>{day.holiday}</Badge>}
          {day.extra && <Badge tone="ok">Working on a day off</Badge>}
        </div>
      </div>
      {(day.off || day.code === 'leave') && !inP && (
        <p className="mt-3 rounded-xl bg-s2 px-3 py-2 text-[13px] text-dim">
          {day.code === 'leave' ? `You are on ${day.leaveType || 'leave'} today.` : `Today is ${day.holiday || CODE[day.code].label.toLowerCase()}.`} You can still check in if you are working.
        </p>
      )}
      {day.permissions.length > 0 && (
        <p className="mt-3 text-[13px] text-dim">
          Permission today: {day.permissions.map((p) => `${p.slot ? `${SLOT[p.slot].label.split(' ')[0]} ` : ''}${t12(p.from)} – ${t12(p.to)}`).join(', ')}
        </p>
      )}
      {(inP || outP) && (
        <div className="mt-4 grid gap-2 sm:grid-cols-2">
          {inP && <PunchLine label="Checked in" p={inP} />}
          {outP && <PunchLine label="Checked out" p={outP} />}
        </div>
      )}
      {inP && <p className="mt-2 text-[13px] text-dim">{outP ? 'Worked' : 'Working for'} <b className="text-fg">{hm(worked)}</b></p>}
      {siteRequests.length > 0 && (
        <ul className="mt-3 space-y-1.5">
          {siteRequests.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-2 rounded-xl bg-s2 px-3 py-2 text-[13px]">
              <MapPin className="h-3.5 w-3.5 text-accent" />
              <span className="min-w-0 flex-1 truncate">{r.type === 'in' ? 'Check-in' : 'Check-out'} request · {t12(r.time)} · {r.place}</span>
              <Badge tone={r.status === 'approved' ? 'ok' : r.status === 'rejected' ? 'bad' : 'warn'}>{r.status === 'pending' ? 'Waiting for approval' : r.status === 'approved' ? `Approved${r.decidedByName ? ` by ${r.decidedByName}` : ''}` : 'Rejected'}</Badge>
            </li>
          ))}
        </ul>
      )}
      {(waitingIn && !inP) || (waitingOut && !outP) ? (
        <p className="mt-3 text-[13px] font-semibold" style={{ color: WAITING }}>Your attendance request is waiting for approval. The punch shows here once it is approved.</p>
      ) : null}
      {next && (
        <div className="mt-4 flex flex-wrap items-end gap-4">
          {settings.selfie !== 'off' && <SelfieCapture value={selfie} onChange={setSelfie} required={settings.selfie === 'required'} />}
          <div className="space-y-1.5">
            <Button size="lg" loading={punch.isPending} disabled={needSelfie} onClick={() => punch.mutate(next)}>
              {next === 'check-in' ? <LogIn className="h-4 w-4" /> : <LogOut className="h-4 w-4" />}
              {locating ? 'Getting location…' : next === 'check-in' ? 'Check in' : 'Check out'}
            </Button>
            <p className="max-w-xs text-xs text-faint">
              {settings.offices.length
                ? `Your location is checked against ${where}${settings.geofence === 'block' ? '; punches outside the office are not allowed' : settings.geofence === 'request' ? '; outside the office you can send an attendance request with the place' : '; punches outside are flagged'}.`
                : 'Your location is recorded with the punch when the browser allows it.'}
            </p>
          </div>
        </div>
      )}
      {inP && outP && <p className="mt-3 text-[13px] font-semibold text-ok">Day complete. See you tomorrow.</p>}
      {outside && <SiteRequestDialog type={outside.type} point={outside.point} info={outside.info} onClose={() => setOutside(null)} />}
    </Panel>
  )
}

function MyRequests({ onApply }: { onApply?: () => void }) {
  const [all, setAll] = useState(false)
  const q = useQuery({ queryKey: ['attendance', 'leave', 'mine'], queryFn: () => get<LeaveReq[]>(`/leave${qs({ scope: 'mine' })}`) })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows rows={3} />
  if (!q.data.length) {
    return (
      <Empty title="No requests yet" action={onApply && <Button size="sm" onClick={onApply}><CalendarPlus className="h-4 w-4" /> Apply leave</Button>}>
        Apply for leave, a permission or a week-off change; your approver is notified.
      </Empty>
    )
  }
  const shown = all ? q.data : q.data.slice(0, 6)
  return (
    <div className="space-y-2">
      {shown.map((r) => <RequestCard key={r.id} r={r} />)}
      {q.data.length > 6 && <Button size="sm" variant="ghost" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${q.data.length}`}</Button>}
    </div>
  )
}
