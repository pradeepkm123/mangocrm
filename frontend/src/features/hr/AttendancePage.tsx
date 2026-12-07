import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { CalendarPlus, LogIn, LogOut, MapPin } from 'lucide-react'
import { get, post, qs } from '@/lib/api'
import { getPosition } from '@/lib/geo'
import type { FileRef } from '@/lib/types'
import { ymd } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Badge, Empty, ErrorState, PageHeader, Panel, SkeletonRows } from '@/components/ui/misc'
import { Dialog } from '@/components/ui/dialog'
import { errMsg } from '../shared'
import type { AttSettings, LeaveReq, Punch, TodayRes } from './types'
import { CODE, RequestCard, SelfieCapture, Tabs, currentMonth, dayLabel, distText, hm, t12, useServerErrors } from './ui'
import { RegisterView } from './register'
import { Board, Overview, TeamRegister } from './attendance-team'
import { CompanyLeave, Requests, SettingsForm } from './attendance-admin'

type Tab = 'me' | 'today' | 'team' | 'requests' | 'overview' | 'company' | 'settings'

export default function AttendancePage() {
  const can = useCan()
  const [sp, setSp] = useSearchParams()
  const seesTeam = can('attendance.view_team') || can('attendance.manage')
  const tabs: { value: Tab; label: string; show: boolean }[] = [
    { value: 'me', label: 'My attendance', show: true },
    { value: 'today', label: 'Team today', show: seesTeam },
    { value: 'team', label: 'Team register', show: seesTeam },
    { value: 'requests', label: 'Requests', show: can('leave.approve') },
    { value: 'overview', label: 'Overview', show: can('attendance.manage') },
    { value: 'company', label: 'Company leave', show: can('attendance.manage') },
    { value: 'settings', label: 'Settings', show: can('attendance.manage') },
  ]
  const visible = tabs.filter((t) => t.show)
  const asked = sp.get('tab') as Tab | null
  const tab = visible.find((t) => t.value === asked)?.value || 'me'
  const setTab = (t: Tab) => setSp(t === 'me' ? {} : { tab: t }, { replace: true })
  return (
    <div className="page-in">
      <PageHeader kicker="HR" title="Attendance" subtitle="Check in and out, leave and permission, and the monthly register" />
      {visible.length > 1 && <Tabs value={tab} onChange={setTab} items={visible} />}
      {tab === 'me' && <Mine />}
      {tab === 'today' && <Board />}
      {tab === 'team' && <TeamRegister />}
      {tab === 'requests' && <Requests />}
      {tab === 'overview' && <Overview />}
      {tab === 'company' && <CompanyLeave />}
      {tab === 'settings' && <SettingsForm />}
    </div>
  )
}

function Mine() {
  const can = useCan()
  const [sp, setSp] = useSearchParams()
  const month = sp.get('month') || currentMonth()
  const setMonth = (m: string) => setSp(m === currentMonth() ? {} : { month: m }, { replace: true })
  const [apply, setApply] = useState(false)
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
      <div className="min-w-0 space-y-4">
        <TodayCard />
        <Panel title="My register">
          <RegisterView month={month} onMonth={setMonth} />
        </Panel>
      </div>
      <div className="min-w-0 space-y-4">
        <Panel title="Leave & permission" actions={can('leave.apply') && <Button size="sm" onClick={() => setApply(true)}><CalendarPlus className="h-4 w-4" /> Apply</Button>}>
          <MyRequests />
        </Panel>
      </div>
      {apply && <ApplyDialog onClose={() => setApply(false)} />}
    </div>
  )
}

function useClock() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 15_000)
    return () => clearInterval(t)
  }, [])
  return now
}

function PunchLine({ label, p }: { label: string; p: Punch }) {
  return (
    <div className="flex min-w-0 items-center gap-3 rounded-2xl border border-line p-2.5">
      {p.selfie ? <img src={p.selfie.url} alt={`${label} selfie`} className="h-11 w-11 shrink-0 rounded-xl object-cover" /> : null}
      <div className="min-w-0">
        <small className="block text-[11px] font-bold uppercase tracking-wider text-faint">{label}</small>
        <b className="block text-[15px]">{t12(p.time)}</b>
        {p.officeName && (
          <span className={`flex items-center gap-1 text-xs ${p.outside ? 'text-warn' : 'text-dim'}`}>
            <MapPin className="h-3 w-3 shrink-0" />
            <span className="truncate">{distText(p.distanceM)} from {p.officeName}{p.outside ? ' — outside the office radius' : ''}</span>
          </span>
        )}
      </div>
    </div>
  )
}

function TodayCard() {
  const qc = useQueryClient()
  const now = useClock()
  const [selfie, setSelfie] = useState<FileRef | null>(null)
  const [locating, setLocating] = useState(false)
  const q = useQuery({ queryKey: ['attendance', 'today'], queryFn: () => get<TodayRes>('/attendance/today'), refetchInterval: 5 * 60_000 })
  const punch = useMutation({
    mutationFn: async (kind: 'check-in' | 'check-out') => {
      const s = q.data!.settings
      let loc: { lat?: number; lng?: number; accuracy?: number } = {}
      setLocating(true)
      try {
        const p = await getPosition()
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
    onError: errMsg,
  })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <Panel><SkeletonRows rows={3} /></Panel>
  const { day, checkIn, checkOut, settings } = q.data
  const selfies = Object.fromEntries(q.data.selfies.map((f) => [f.id, f]))
  const withSelfie = (p: Punch | null) => (p ? { ...p, selfie: p.selfieId ? selfies[p.selfieId] || null : null } : null)
  const inP = withSelfie(checkIn)
  const outP = withSelfie(checkOut)
  const time = now.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true })
  const worked = inP && !outP ? Math.max(0, (now.getTime() - new Date(inP.at).getTime()) / 60000) : day.minutes
  const next = !inP ? 'check-in' : !outP ? 'check-out' : null
  const needSelfie = settings.selfie === 'required' && !selfie
  const c = CODE[day.code]
  return (
    <Panel>
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <small className="block text-xs font-bold text-dim">{dayLabel(q.data.date, { weekday: 'long', day: 'numeric', month: 'long' })}</small>
          <b className="block text-[30px] font-extrabold leading-tight tracking-tight">{time}</b>
          <span className="text-xs text-faint">Shift {t12(settings.shiftStart)} – {t12(settings.shiftEnd)} · {settings.graceMinutes} min grace</span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {day.code !== 'today' && day.code !== 'future' && <Badge color={c.color || undefined}>{c.label}</Badge>}
          {day.late && <Badge tone="warn">Late by {day.lateMinutes} min</Badge>}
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
        <p className="mt-3 text-[13px] text-dim">Permission today: {day.permissions.map((p) => `${t12(p.from)} – ${t12(p.to)}`).join(', ')}</p>
      )}
      {(inP || outP) && (
        <div className="mt-4 grid gap-2 sm:grid-cols-2">
          {inP && <PunchLine label="Checked in" p={inP} />}
          {outP && <PunchLine label="Checked out" p={outP} />}
        </div>
      )}
      {inP && <p className="mt-2 text-[13px] text-dim">{outP ? 'Worked' : 'Working for'} <b className="text-fg">{hm(worked)}</b></p>}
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
                ? `Your location is checked against ${settings.offices.map((o) => o.name).join(', ')}${settings.geofence === 'block' ? '; punches outside the office are not allowed' : '; punches outside are flagged'}.`
                : 'Your location is recorded with the punch when the browser allows it.'}
            </p>
          </div>
        </div>
      )}
      {!next && <p className="mt-3 text-[13px] font-semibold text-ok">Day complete. See you tomorrow.</p>}
    </Panel>
  )
}

function MyRequests() {
  const [all, setAll] = useState(false)
  const q = useQuery({ queryKey: ['attendance', 'leave', 'mine'], queryFn: () => get<LeaveReq[]>(`/leave${qs({ scope: 'mine' })}`) })
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!q.data) return <SkeletonRows rows={3} />
  if (!q.data.length) return <Empty title="No requests yet">Apply for leave or a short permission; your approver is notified.</Empty>
  const shown = all ? q.data : q.data.slice(0, 6)
  return (
    <div className="space-y-2">
      {shown.map((r) => <RequestCard key={r.id} r={r} />)}
      {q.data.length > 6 && <Button size="sm" variant="ghost" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${q.data.length}`}</Button>}
    </div>
  )
}

function ApplyDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient()
  const settings = useQuery({ queryKey: ['attendance', 'settings'], queryFn: () => get<AttSettings>('/attendance/settings') })
  const today = ymd()
  const [kind, setKind] = useState<'leave' | 'permission'>('leave')
  const [f, setF] = useState({ leaveType: '', from: today, to: today, half: '', date: today, fromTime: '10:00', toTime: '11:00', reason: '' })
  const { errors, onError } = useServerErrors()
  const types = settings.data?.leaveTypes || []
  const leaveType = f.leaveType || types[0]?.name || ''
  const save = useMutation({
    mutationFn: () =>
      post('/leave', kind === 'leave'
        ? { kind, leaveType, from: f.from, ...(f.half ? { half: f.half } : { to: f.to }), reason: f.reason }
        : { kind, date: f.date, fromTime: f.fromTime, toTime: f.toTime, reason: f.reason }),
    onSuccess: () => {
      toast.success('Request sent for approval')
      qc.invalidateQueries({ queryKey: ['attendance'] })
      onClose()
    },
    onError,
  })
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Apply for leave or permission"
      description="Your approver is notified. Approved leave shows on your register."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button form="apply-form" type="submit" loading={save.isPending}>Send request</Button></>}
    >
      <form id="apply-form" className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
        <Field label="Type of request">
          <Segmented value={kind} onChange={setKind} options={[{ value: 'leave', label: 'Leave' }, { value: 'permission', label: 'Permission (a few hours)' }]} />
        </Field>
        {kind === 'leave' ? (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Leave type" error={errors.leaveType}>
                <Select value={leaveType} onChange={set('leaveType')}>
                  {types.map((t) => <option key={t.name} value={t.name}>{t.name}{t.paid ? '' : ' (unpaid)'}</option>)}
                </Select>
              </Field>
              <Field label="Duration" error={errors.half}>
                <Select value={f.half} onChange={set('half')}>
                  <option value="">Full day(s)</option>
                  <option value="first">First half of a day</option>
                  <option value="second">Second half of a day</option>
                </Select>
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label={f.half ? 'Date' : 'From'} error={errors.from}>
                <Input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value, to: f.to < e.target.value ? e.target.value : f.to })} />
              </Field>
              {!f.half && (
                <Field label="To" error={errors.to}>
                  <Input type="date" value={f.to} min={f.from} onChange={set('to')} />
                </Field>
              )}
            </div>
          </>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Field label="Date" error={errors.date} className="col-span-2 sm:col-span-1">
              <Input type="date" value={f.date} onChange={set('date')} />
            </Field>
            <Field label="From" error={errors.fromTime}>
              <Input type="time" value={f.fromTime} onChange={set('fromTime')} />
            </Field>
            <Field label="To" error={errors.toTime} hint="Up to 4 hours">
              <Input type="time" value={f.toTime} onChange={set('toTime')} />
            </Field>
          </div>
        )}
        <Field label="Reason" error={errors.reason}>
          <Textarea value={f.reason} onChange={set('reason')} maxLength={500} rows={3} />
        </Field>
      </form>
    </Dialog>
  )
}
