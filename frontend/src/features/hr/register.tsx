import { useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { AlertTriangle, Lock, MapPin } from 'lucide-react'
import { get, post, qs } from '@/lib/api'
import { cn, fmtDateTime } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Select, Textarea } from '@/components/ui/form'
import { Badge, ErrorState, KV, SkeletonRows } from '@/components/ui/misc'
import { Dialog } from '@/components/ui/dialog'
import type { Day, Punch, RegisterRes, Summary } from './types'
import { CODE, LEGEND, MonthNav, Stat, dayLabel, distText, hm, t12, useServerErrors } from './ui'

const num = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1))

export function SummaryStats({ s }: { s: Summary }) {
  return (
    <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
      <Stat label="Present" value={num(s.present)} color={CODE.present.color} sub={`of ${s.elapsedWorking} working day${s.elapsedWorking === 1 ? '' : 's'}`} />
      <Stat label="Absent" value={num(s.absent)} color={s.absent ? CODE.absent.color : undefined} sub={s.lopDays ? `${num(s.lopDays)} loss of pay` : undefined} />
      <Stat label="Leave" value={num(s.leave)} color={CODE.leave.color} sub={s.unpaidLeave ? `${num(s.unpaidLeave)} unpaid` : undefined} />
      <Stat label="Late marks" value={s.late} color={s.late ? CODE.today.color : undefined} sub={s.permissions ? `${s.permissions} permission${s.permissions === 1 ? '' : 's'}` : undefined} />
      <Stat label="Hours" value={num(s.hours)} sub={s.avgIn ? `avg in ${t12(s.avgIn)}` : undefined} />
      <Stat label="Attendance" value={s.pct == null ? '—' : `${s.pct}%`} sub={s.halfDays ? `${s.halfDays} half day${s.halfDays === 1 ? '' : 's'}` : undefined} />
    </div>
  )
}

export function Legend() {
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11.5px] text-dim">
      {LEGEND.map((c) => (
        <span key={c} className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full" style={{ background: CODE[c].color }} />
          {CODE[c].label}
        </span>
      ))}
      <span className="inline-flex items-center gap-1.5">
        <span className="h-2.5 w-2.5 rounded-full border-2" style={{ borderColor: CODE.today.color }} />
        Late
      </span>
    </div>
  )
}

/** Month calendar. Week starts on Monday. */
export function Calendar({ days, today, onPick }: { days: Day[]; today: string; onPick: (d: Day) => void }) {
  if (!days.length) return null
  const first = new Date(`${days[0].date}T12:00:00Z`).getUTCDay()
  const lead = (first + 6) % 7
  return (
    <div>
      <div className="grid grid-cols-7 gap-1 pb-1 text-center text-[10.5px] font-bold uppercase tracking-wider text-faint">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <span key={d}>{d}</span>)}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {Array.from({ length: lead }, (_, i) => <span key={`b${i}`} />)}
        {days.map((d) => {
          const c = CODE[d.code]
          const tint = c.color && d.code !== 'future' && d.code !== 'na'
          return (
            <button
              key={d.date}
              type="button"
              onClick={() => onPick(d)}
              aria-label={`${dayLabel(d.date, { weekday: 'long', day: 'numeric', month: 'long' })}: ${c.label}${d.late ? ', late' : ''}${d.in ? `, in ${t12(d.in)}` : ''}`}
              className={cn(
                'relative flex min-h-[52px] flex-col items-start rounded-xl border p-1 text-left transition hover:brightness-95 sm:min-h-[68px] sm:p-1.5',
                d.date === today ? 'border-accent' : 'border-line',
                d.code === 'future' || d.code === 'na' ? 'bg-surface text-faint' : '',
              )}
              style={tint ? { background: `color-mix(in srgb, ${c.color} 13%, var(--surface))` } : undefined}
            >
              <span className="flex w-full items-center gap-1">
                <b className="text-[12.5px] leading-none">{Number(d.date.slice(8))}</b>
                {d.late && <span className="h-2 w-2 rounded-full border-2" style={{ borderColor: CODE.today.color }} />}
                {(d.outside || d.missingOut) && <AlertTriangle className="ml-auto h-3 w-3 text-warn" />}
              </span>
              <span className="mt-auto w-full truncate text-[9.5px] font-bold leading-tight sm:text-[10.5px]" style={c.color ? { color: c.color } : undefined}>
                {d.in ? <span className="hidden sm:inline">{t12(d.in)}</span> : null}
                {d.in ? <span className="sm:hidden">{d.minutes ? `${Math.round(d.minutes / 60)}h` : 'In'}</span> : d.holiday && d.code === 'holiday' ? d.holiday : c.short}
              </span>
              {d.extra && <span className="w-full truncate text-[9.5px] font-bold text-ok">Worked</span>}
            </button>
          )
        })}
      </div>
    </div>
  )
}

function PunchView({ label, p }: { label: string; p?: Punch | null }) {
  if (!p) return <KV k={label} v="—" />
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-bold uppercase tracking-wider text-faint">{label}</dt>
      <dd className="mt-0.5 text-[13.5px] font-semibold">{t12(p.time)} {p.by === 'admin' && <Badge className="ml-1">Set by admin</Badge>}</dd>
      {(p.officeName || p.lat != null) && (
        <dd className={cn('mt-0.5 flex items-center gap-1 text-xs', p.outside ? 'text-warn' : 'text-dim')}>
          <MapPin className="h-3 w-3 shrink-0" />
          <span className="truncate">{p.officeName ? `${distText(p.distanceM)} from ${p.officeName}${p.outside ? ' (outside)' : ''}` : 'Location recorded'}</span>
        </dd>
      )}
      {p.selfie && <img src={p.selfie.url} alt={`${label} selfie`} className="mt-1.5 h-20 w-20 rounded-xl border border-line object-cover" />}
    </div>
  )
}

const STATUS_OPTIONS = [
  ['auto', 'Automatic (from punches, leave, holidays)'],
  ['present', 'Present'],
  ['half', 'Half day'],
  ['absent', 'Absent'],
  ['leave', 'Leave'],
  ['holiday', 'Holiday'],
  ['weekoff', 'Week-off'],
] as const

function CorrectionForm({ day, userId, onDone }: { day: Day; userId: string; onDone: () => void }) {
  const qc = useQueryClient()
  const current = day.override?.status || 'auto'
  const [f, setF] = useState({ status: current, checkIn: day.checkIn?.time || '', checkOut: day.checkOut?.time || '', reason: '' })
  const { errors, onError } = useServerErrors()
  const body = {
    userId,
    date: day.date,
    reason: f.reason,
    ...(f.status !== current ? { status: f.status } : {}),
    ...(f.checkIn !== (day.checkIn?.time || '') ? { checkIn: f.checkIn } : {}),
    ...(f.checkOut !== (day.checkOut?.time || '') ? { checkOut: f.checkOut } : {}),
  }
  const changed = Object.keys(body).length > 3
  const save = useMutation({
    mutationFn: () => post<Day>('/attendance/corrections', body),
    onSuccess: () => {
      toast.success('Attendance corrected')
      qc.invalidateQueries({ queryKey: ['attendance'] })
      qc.invalidateQueries({ queryKey: ['payroll'] })
      onDone()
    },
    onError,
  })
  return (
    <form className="mt-4 space-y-3 rounded-2xl border border-line p-3" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
      <b className="block text-[13.5px]">Correct this day</b>
      <Field label="Day status" error={errors.status}>
        <Select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
          {STATUS_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </Select>
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Check-in" error={errors.checkIn} hint="Clear to remove">
          <Input type="time" value={f.checkIn} onChange={(e) => setF({ ...f, checkIn: e.target.value })} />
        </Field>
        <Field label="Check-out" error={errors.checkOut}>
          <Input type="time" value={f.checkOut} onChange={(e) => setF({ ...f, checkOut: e.target.value })} disabled={!f.checkIn} />
        </Field>
      </div>
      <Field label="Reason (kept in the audit log and sent to the person)" error={errors.reason}>
        <Textarea value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} maxLength={300} rows={2} />
      </Field>
      <Button type="submit" size="sm" loading={save.isPending} disabled={!changed || f.reason.trim().length < 3}>Save correction</Button>
    </form>
  )
}

export function DayDialog({ day, userId, name, locked, today, onClose }: { day: Day | null; userId: string; name: string; locked: boolean; today: string; onClose: () => void }) {
  const can = useCan()
  const [fixing, setFixing] = useState(false)
  const close = () => {
    setFixing(false)
    onClose()
  }
  if (!day) return null
  const c = CODE[day.code]
  const canFix = can('attendance.manage') && day.date <= today
  return (
    <Dialog open onOpenChange={(o) => !o && close()} title={dayLabel(day.date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} description={name}>
      <div className="flex flex-wrap items-center gap-2">
        <Badge color={c.color || undefined}>{c.label}</Badge>
        {day.late && <Badge tone="warn">Late by {day.lateMinutes} min</Badge>}
        {day.extra && <Badge tone="ok">Worked on a day off</Badge>}
        {day.outside && <Badge tone="warn">Punched outside office</Badge>}
        {day.missingOut && <Badge tone="warn">No check-out</Badge>}
        {day.leaveType && <Badge tone="accent">{day.leaveType}</Badge>}
        {day.holiday && <Badge>{day.holiday}</Badge>}
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3">
        <PunchView label="Check-in" p={day.checkIn} />
        <PunchView label="Check-out" p={day.checkOut} />
        <KV k="Worked" v={day.minutes ? hm(day.minutes) : '—'} />
      </dl>
      {day.permissions.length > 0 && (
        <div className="mt-4 text-[13px]">
          <b className="block text-xs font-bold uppercase tracking-wider text-faint">Permission</b>
          {day.permissions.map((p, i) => (
            <p key={i}>{t12(p.from)} – {t12(p.to)} {p.company ? '(company)' : ''} {p.reason && <span className="text-dim">· {p.reason}</span>}</p>
          ))}
        </div>
      )}
      {day.pending.length > 0 && <p className="mt-3 text-[13px] text-warn">Waiting for approval: {day.pending.join(', ')}</p>}
      {day.override && (
        <p className="mt-3 text-[13px] text-dim">
          Marked <b>{CODE[day.override.status as keyof typeof CODE]?.label || day.override.status}</b> by {day.override.byName || 'an admin'}{day.override.reason ? ` — ${day.override.reason}` : ''}
        </p>
      )}
      {!!day.corrections?.length && (
        <div className="mt-4">
          <b className="block text-xs font-bold uppercase tracking-wider text-faint">Corrections</b>
          <ul className="mt-1 space-y-1 text-[12.5px]">
            {day.corrections.map((x, i) => <li key={i}><span className="text-faint">{fmtDateTime(x.at)} · {x.byName}:</span> {x.reason}</li>)}
          </ul>
        </div>
      )}
      {canFix && locked && (
        <p className="mt-4 flex items-center gap-1.5 text-[13px] text-dim"><Lock className="h-4 w-4" /> Payroll for this month is finalised. Reopen it in Payroll to correct this day.</p>
      )}
      {canFix && !locked && (fixing ? <CorrectionForm day={day} userId={userId} onDone={close} /> : (
        <Button className="mt-4" size="sm" variant="secondary" onClick={() => setFixing(true)}>Correct this day</Button>
      ))}
    </Dialog>
  )
}

/** One person's month: summary, calendar and day details. `userId` omitted = the signed-in user. */
export function RegisterView({ userId, month, onMonth, extra }: { userId?: string; month: string; onMonth: (m: string) => void; extra?: ReactNode }) {
  const [pick, setPick] = useState<string | null>(null)
  const q = useQuery({ queryKey: ['attendance', 'register', userId || 'me', month], queryFn: () => get<RegisterRes>(`/attendance/register${qs({ month, userId })}`) })
  const d = q.data
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <MonthNav month={month} onChange={onMonth} />
        {d?.locked && <Badge tone="neutral"><Lock className="mr-1 inline h-3 w-3" />Payroll finalised</Badge>}
        <span className="flex-1" />
        {extra}
      </div>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !d ? <SkeletonRows rows={5} /> : (
        <>
          <SummaryStats s={d.summary} />
          <Calendar days={d.days} today={d.today} onPick={(x) => setPick(x.date)} />
          <Legend />
          <p className="text-xs text-faint">
            Shift {t12(d.rules.shiftStart)} – {t12(d.rules.shiftEnd)}, {d.rules.graceMinutes} min grace. Under {d.rules.halfDayHours} h counts as a half day.
          </p>
          <DayDialog day={d.days.find((x) => x.date === pick) || null} userId={d.user.id} name={d.user.name} locked={d.locked} today={d.today} onClose={() => setPick(null)} />
        </>
      )}
    </div>
  )
}
