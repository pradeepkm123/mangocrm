import { useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { AlertTriangle, CalendarSync, ChevronDown, Lock, MapPin, MapPinned, Palmtree, Sunrise } from 'lucide-react'
import { get, post, qs } from '@/lib/api'
import { mapsLink } from '@/lib/geo'
import { cn, fmtDateTime } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Select, Textarea } from '@/components/ui/form'
import { Badge, ErrorState, KV, SkeletonRows } from '@/components/ui/misc'
import { Dialog } from '@/components/ui/dialog'
import type { Day, DayCode, Punch, RegisterRes, Summary } from './types'
import type { ApplyKind } from './apply'
import { CODE, LATE, MonthNav, SLOT, Stat, WAITING, dayLabel, distText, hm, num, rulesLine, t12, useServerErrors } from './ui'

const PENDING: Record<string, string> = { leave: 'leave', permission: 'permission', weekoff: 'week-off change', attendance: 'attendance request' }

/**
 * Week offs and holidays are green: a lime fill, with darker lime text that keeps contrast. Present
 * is a bluer green, and each day also carries its label (time vs Off / the holiday's name).
 */
export const OFF_DAY = { fill: '#65a30d', text: '#4d7c0f' }
const isOffDay = (code: DayCode) => code === 'weekoff' || code === 'holiday'
/** Text / badge colour of a day status. */
const dayColor =(code: DayCode) => (isOffDay(code) ? OFF_DAY.text : CODE[code].color)
/** The words in a calendar cell: the status colour alone reads at about 4:1 on its own tint in light and under 3:1 in dark, so half of it is the theme's text colour (5:1 or more on either). */
const inkOf = (color: string) => `color-mix(in srgb, ${color} 50%, var(--text))`

/** Month tiles: present, absent, leave, morning / evening permissions, late, hours, working days. */
export function SummaryStats({ s }: { s: Summary }) {
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-8">
      <Stat label="Present" value={num(s.present)} color={CODE.present.color} sub={`of ${s.elapsedWorking} day${s.elapsedWorking === 1 ? '' : 's'} so far`} />
      <Stat label="Absent" value={num(s.absent)} color={s.absent ? CODE.absent.color : undefined} sub={s.lopDays ? `${num(s.lopDays)} loss of pay` : undefined} />
      <Stat label="Leave" value={num(s.leave)} color={CODE.leave.color} sub={s.unpaidLeave ? `${num(s.unpaidLeave)} unpaid` : s.companyLeave ? `+${s.companyLeave} special` : undefined} />
      <Stat label="Morning perm." value={s.morningPerms} color={s.morningPerms ? SLOT.morning.color : undefined} sub={SLOT.morning.hint} />
      <Stat label="Evening perm." value={s.eveningPerms} color={s.eveningPerms ? SLOT.evening.color : undefined} sub={SLOT.evening.hint} />
      <Stat label="Late in" value={s.late} color={s.late ? LATE : undefined} sub={s.late ? `${s.lateMinutes} min in all` : undefined} />
      <Stat label="Hours worked" value={num(s.hours)} sub={s.avgHours ? `${num(s.avgHours)} h a day` : undefined} />
      <Stat label="Working days" value={s.workingDays} sub={[s.weekOffs && `${s.weekOffs} off`, s.holidays && `${s.holidays} holiday${s.holidays === 1 ? '' : 's'}`].filter(Boolean).join(' · ') || undefined} />
    </div>
  )
}

const LEGEND: { label: string; color: string; kind?: 'dot' | 'ring' | 'dash' }[] = [
  { label: 'Present', color: CODE.present.color },
  { label: 'Absent', color: CODE.absent.color },
  { label: 'Leave', color: CODE.leave.color },
  { label: SLOT.morning.label, color: SLOT.morning.color },
  { label: SLOT.evening.label, color: SLOT.evening.color },
  { label: 'Half day', color: CODE.half.color },
  { label: 'Week off & holiday', color: OFF_DAY.fill },
  { label: 'Waiting for approval', color: WAITING, kind: 'dash' },
  { label: 'Late in', color: LATE, kind: 'dot' },
]

export function Legend() {
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11.5px] text-dim">
      {LEGEND.map((l) => (
        <span key={l.label} className="inline-flex items-center gap-1.5">
          {l.kind === 'dash' ? (
            <span className="h-3 w-3 rounded-[4px] border-[1.5px] border-dashed" style={{ borderColor: l.color }} />
          ) : l.kind === 'dot' ? (
            <span className="h-2 w-2 rounded-full" style={{ background: l.color }} />
          ) : (
            <span className="h-3 w-3 rounded-[4px]" style={{ background: `color-mix(in srgb, ${l.color} 30%, var(--surface))` }} />
          )}
          {l.label}
        </span>
      ))}
    </div>
  )
}

const cellLabel = (d: Day) => {
  if (d.code === 'weekoff') return d.swap === 'off' ? 'Off (moved)' : 'Off'
  if (d.code === 'holiday') return d.holiday || 'Holiday'
  if (d.code === 'future' && d.swap === 'work') return 'Work day'
  return CODE[d.code].short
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
          const off = isOffDay(d.code)
          const waiting = d.pending.length > 0
          const slots = [...new Set(d.permissions.map((p) => p.slot).filter(Boolean))] as ('morning' | 'evening')[]
          return (
            <button
              key={d.date}
              type="button"
              onClick={() => onPick(d)}
              aria-label={`${dayLabel(d.date, { weekday: 'long', day: 'numeric', month: 'long' })}: ${c.label}${d.late ? ', late' : ''}${d.in ? `, in ${t12(d.in)}` : ''}${waiting ? ', waiting for approval' : ''}`}
              className={cn(
                'relative flex min-h-[54px] flex-col items-start rounded-xl border p-1 text-left transition hover:brightness-95 sm:min-h-[70px] sm:p-1.5',
                d.date === today ? 'border-accent ring-2 ring-accent/40' : 'border-line',
                waiting && d.date !== today && 'border-dashed',
                d.code === 'future' || d.code === 'na' ? 'bg-surface text-faint' : '',
              )}
              style={{
                ...(tint ? { background: off ? `color-mix(in srgb, ${OFF_DAY.fill} 18%, var(--surface))` : `color-mix(in srgb, ${c.color} 13%, var(--surface))` } : {}),
                ...(waiting && d.date !== today ? { borderColor: WAITING } : {}),
              }}
            >
              <span className="flex w-full items-center gap-1">
                <b className="text-[12.5px] leading-none">{Number(d.date.slice(8))}</b>
                {d.late && <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: LATE }} title="Late in" />}
                {d.site && <MapPin className="h-3 w-3 shrink-0 text-accent" aria-label="At a customer site" />}
                {(d.missingOut || (d.outside && !d.site)) && <AlertTriangle className="ml-auto h-3 w-3 text-warn" />}
              </span>
              {slots.length > 0 && (
                <span className="mt-0.5 flex gap-0.5">
                  {slots.map((s) => <span key={s} className="rounded px-1 text-[9px] font-extrabold leading-tight text-white" style={{ background: SLOT[s].color }} title={SLOT[s].label}>{SLOT[s].short}</span>)}
                </span>
              )}
              <span className="mt-auto w-full truncate text-[9.5px] font-bold leading-tight sm:text-[10.5px]" style={c.color ? { color: inkOf(d.late ? LATE : dayColor(d.code)) } : undefined}>
                {d.in ? <span className="hidden sm:inline">{t12(d.in)}</span> : null}
                {d.in ? <span className="sm:hidden">{d.minutes ? `${Math.round(d.minutes / 60)}h` : 'In'}</span> : cellLabel(d)}
              </span>
              {d.extra && <span className="w-full truncate text-[9.5px] font-bold text-ok">Worked</span>}
            </button>
          )
        })}
      </div>
    </div>
  )
}

/** Collapsible table of the days with a check-in. */
export function DailyLog({ days }: { days: Day[] }) {
  const [open, setOpen] = useState(false)
  const worked = days.filter((d) => d.in).reverse()
  return (
    <div className="rounded-2xl border border-line">
      <button type="button" className="flex w-full items-center gap-2 px-4 py-3 text-left text-[13px] font-bold" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="flex-1">Daily log · {worked.length} day{worked.length === 1 ? '' : 's'}</span>
        <ChevronDown className={cn('h-4 w-4 text-faint transition', open && 'rotate-180')} />
      </button>
      {open && (
        worked.length ? (
          <div className="overflow-x-auto border-t border-line">
            <table className="w-full min-w-[460px] text-[13px]">
              <thead>
                <tr className="text-left text-[11px] font-bold uppercase tracking-wider text-faint">
                  <th className="px-4 py-2">Date</th>
                  <th className="px-2 py-2">In</th>
                  <th className="px-2 py-2">Out</th>
                  <th className="px-2 py-2 text-right">Hours</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {worked.map((d) => (
                  <tr key={d.date}>
                    <td className="px-4 py-2 font-semibold">{dayLabel(d.date)}</td>
                    <td className={cn('px-2 py-2', d.late && 'font-bold')} style={d.late ? { color: LATE } : undefined}>{t12(d.in)}</td>
                    <td className="px-2 py-2">{d.out ? t12(d.out) : <span className="text-faint">{d.missingOut ? 'No check-out' : '—'}</span>}</td>
                    <td className="px-2 py-2 text-right">{d.minutes ? hm(d.minutes) : '—'}</td>
                    <td className="px-4 py-2">
                      <span className="flex flex-wrap gap-1">
                        {d.late && <Badge tone="bad">Late {d.lateMinutes} min</Badge>}
                        {d.site && <Badge tone="info"><MapPin className="h-3 w-3" /> {d.site.place || 'Site'}</Badge>}
                        {d.extra && <Badge tone="ok">Day off</Badge>}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="border-t border-line px-4 py-3 text-[13px] text-dim">No check-ins this month yet.</p>
      )}
    </div>
  )
}

function PunchView({ label, p }: { label: string; p?: Punch | null }) {
  if (!p) return <KV k={label} v="—" />
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-bold uppercase tracking-wider text-faint">{label}</dt>
      <dd className="mt-0.5 text-[13.5px] font-semibold">
        {t12(p.time)} {p.by === 'admin' && <Badge className="ml-1">Set by admin</Badge>}{p.by === 'request' && <Badge tone="info" className="ml-1">Approved request</Badge>}
      </dd>
      {p.place && <dd className="mt-0.5 flex items-center gap-1 text-xs font-semibold"><MapPin className="h-3 w-3 shrink-0 text-accent" /><span className="truncate">{p.place}</span></dd>}
      {(p.officeName || p.lat != null) && (
        <dd className={cn('mt-0.5 flex items-center gap-1 text-xs', p.outside ? 'text-warn' : 'text-dim')}>
          {!p.place && <MapPin className="h-3 w-3 shrink-0" />}
          <span className="truncate">{p.officeName ? `${distText(p.distanceM)} from ${p.officeName}${p.outside && !p.place ? ' (outside)' : ''}` : 'Location saved'}</span>
        </dd>
      )}
      {p.lat != null && p.lng != null && (
        <dd className="mt-0.5 text-xs">
          <a href={mapsLink({ lat: p.lat, lng: p.lng })} target="_blank" rel="noreferrer" className="font-bold text-accent hover:underline">View on map</a>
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
  ['weekoff', 'Week off'],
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

/** What the signed-in person can ask for from a day of their own calendar. */
export type DayActions = { onApply?: (kind: ApplyKind, date: string) => void; onRequest?: (date: string) => void }
const REQUEST_DAYS_BACK = 30
const daysBefore = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5)

export function DayDialog({ day, userId, name, locked, today, onClose, onApply, onRequest }: { day: Day | null; userId: string; name: string; locked: boolean; today: string; onClose: () => void } & DayActions) {
  const can = useCan()
  const [fixing, setFixing] = useState(false)
  const close = () => {
    setFixing(false)
    onClose()
  }
  if (!day) return null
  const c = CODE[day.code]
  const canFix = can('attendance.manage') && day.date <= today
  // Ask for a day ahead (leave, permission, week-off swap); a recent day not fully punched gets a check in / out request.
  const ahead = !!onApply && day.date >= today && !day.off && day.code !== 'leave'
  const missing = !!onRequest && day.date <= today && daysBefore(day.date, today) <= REQUEST_DAYS_BACK && !(day.in && day.out) && !day.off && day.code !== 'leave' && day.code !== 'na'
  const act = (fn: () => void) => { close(); fn() }
  return (
    <Dialog open onOpenChange={(o) => !o && close()} title={dayLabel(day.date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} description={name}>
      <div className="flex flex-wrap items-center gap-2">
        <Badge color={dayColor(day.code) || undefined}>{c.label}</Badge>
        {day.late && <Badge tone="bad">Late by {day.lateMinutes} min</Badge>}
        {day.extra && <Badge tone="ok">Worked on a day off</Badge>}
        {day.site && <Badge tone="info"><MapPin className="h-3 w-3" /> At a customer site</Badge>}
        {day.outside && !day.site && <Badge tone="warn">Punched outside office</Badge>}
        {day.missingOut && <Badge tone="warn">No check-out</Badge>}
        {day.leaveType && <Badge tone="accent">{day.leaveType}</Badge>}
        {day.holiday && <Badge>{day.holiday}</Badge>}
        {day.swap === 'off' && <Badge>Week off moved here</Badge>}
        {day.swap === 'work' && <Badge>Working instead of the week off</Badge>}
      </div>
      {can('holidays.manage') && (day.holiday || (day.date >= today && !day.off)) && (
        <p className="mt-3 text-[13px] text-dim">
          {day.holiday ? 'Rename, move or remove this holiday' : 'Make this day an office holiday'} on the{' '}
          <Link to="/holidays" onClick={close} className="font-bold text-accent hover:underline">Holidays page</Link>.
        </p>
      )}
      <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3">
        <PunchView label="Check-in" p={day.checkIn} />
        <PunchView label="Check-out" p={day.checkOut} />
        <KV k="Worked" v={day.minutes ? hm(day.minutes) : '—'} />
      </dl>
      {day.permissions.length > 0 && (
        <div className="mt-4 text-[13px]">
          <b className="block text-xs font-bold uppercase tracking-wider text-faint">Permission</b>
          {day.permissions.map((p, i) => (
            <p key={i}>
              {p.slot ? <span className="font-semibold" style={{ color: SLOT[p.slot].color }}>{SLOT[p.slot].label}: </span> : null}
              {t12(p.from)} – {t12(p.to)} {p.company ? '(given by the company)' : ''} {p.reason && <span className="text-dim">· {p.reason}</span>}
            </p>
          ))}
        </div>
      )}
      {day.pending.length > 0 && <p className="mt-3 text-[13px]" style={{ color: WAITING }}>Waiting for approval: {[...new Set(day.pending.map((k) => PENDING[k] || k))].join(', ')}</p>}
      {day.override && (
        <p className="mt-3 text-[13px] text-dim">
          Marked <b>{CODE[day.override.status as keyof typeof CODE]?.label || day.override.status}</b> by {day.override.byName || 'an admin'}{day.override.reason ? ` — ${day.override.reason}` : ''}
        </p>
      )}
      {!!day.corrections?.length && (
        <div className="mt-4">
          <b className="block text-xs font-bold uppercase tracking-wider text-faint">Changes</b>
          <ul className="mt-1 space-y-1 text-[12.5px]">
            {day.corrections.map((x, i) => <li key={i}><span className="text-faint">{fmtDateTime(x.at)} · {x.byName}:</span> {x.reason}</li>)}
          </ul>
        </div>
      )}
      {(ahead || missing) && (
        <div className="mt-4 rounded-2xl border border-line p-3">
          <b className="block text-[13px]">{ahead ? 'Ask for this day' : day.in ? 'Forgot to check out?' : 'Forgot to check in, or at a customer site?'}</b>
          <div className="mt-2 flex flex-wrap gap-2">
            {ahead && (
              <>
                <Button size="sm" variant="secondary" onClick={() => act(() => onApply!('leave', day.date))}><Palmtree className="h-3.5 w-3.5" /> Leave</Button>
                <Button size="sm" variant="secondary" onClick={() => act(() => onApply!('permission', day.date))}><Sunrise className="h-3.5 w-3.5" /> Permission</Button>
                <Button size="sm" variant="secondary" onClick={() => act(() => onApply!('weekoff', day.date))}><CalendarSync className="h-3.5 w-3.5" /> Week off on this day</Button>
              </>
            )}
            {missing && <Button size="sm" variant="secondary" onClick={() => act(() => onRequest!(day.date))}><MapPinned className="h-3.5 w-3.5" /> Check in / out request</Button>}
          </div>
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

export const registerKey = (userId: string | undefined, month: string) => ['attendance', 'register', userId || 'me', month]
export const useRegister = (userId: string | undefined, month: string) =>
  useQuery({ queryKey: registerKey(userId, month), queryFn: () => get<RegisterRes>(`/attendance/register${qs({ month, userId })}`) })

/**
 * One person's month: rules, tiles, calendar, legend and daily log. `userId` omitted = the signed-in
 * user. `onChangeWeek` adds "Change this week" by the week-off; `onApply` / `onRequest` let a day of
 * the person's own calendar open the apply and check in / out request dialogs.
 */
export function RegisterView({ userId, month, onMonth, extra, onChangeWeek, onApply, onRequest }: { userId?: string; month: string; onMonth: (m: string) => void; extra?: ReactNode; onChangeWeek?: () => void } & DayActions) {
  const [pick, setPick] = useState<string | null>(null)
  const q = useRegister(userId, month)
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
          <p className="text-[13px] font-semibold text-dim">
            {rulesLine(d.rules)}
            {onChangeWeek && d.rules.weeklyOff.length > 0 && (
              <button type="button" onClick={onChangeWeek} className="ml-2 font-bold text-accent underline-offset-2 hover:underline">Change this week</button>
            )}
            {d.personal && <Badge tone="accent" className="ml-2">Own shift</Badge>}
          </p>
          <SummaryStats s={d.summary} />
          <Calendar days={d.days} today={d.today} onPick={(x) => setPick(x.date)} />
          <Legend />
          <DailyLog days={d.days} />
          <DayDialog day={d.days.find((x) => x.date === pick) || null} userId={d.user.id} name={d.user.name} locked={d.locked} today={d.today} onClose={() => setPick(null)} onApply={onApply} onRequest={onRequest} />
        </>
      )}
    </div>
  )
}
