import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Bar, BarChart, CartesianGrid, Rectangle, ResponsiveContainer, Tooltip, XAxis, YAxis, type BarShapeProps } from 'recharts'
import { CalendarPlus, ChevronLeft, Clock3, Download } from 'lucide-react'
import { download, get, put, qs } from '@/lib/api'
import { cn, ymd } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Select } from '@/components/ui/form'
import { Avatar, Badge, Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { Dialog } from '@/components/ui/dialog'
import { useBranchName } from '../settings/Branches'
import { errMsg } from '../shared'
import type { BoardPerson, BoardRes, DailyBar, Day, LeaveReq, OverviewRes, PersonRef, Rank, RegisterRes, Summary, TeamRes, TeamRow } from './types'
import { ApplyDialog } from './apply'
import { OFF_DAY, RegisterView, useRegister } from './register'
import {
  CODE, LATE, MonthNav, PersonLine, RequestCard, SLOT, Stat, WEEKDAYS, currentMonth, dayLabel, distText, istTime, monthLabel, num, personOf, plural, reqTitle, reqWhen, rulesLine, t12, toMin, useClock, useServerErrors,
} from './ui'

type Sort = 'best' | 'late' | 'absent' | 'hours'
const SORTS: { value: Sort; label: string }[] = [
  { value: 'best', label: 'Best attendance' },
  { value: 'late', label: 'Most late' },
  { value: 'absent', label: 'Most absent' },
  { value: 'hours', label: 'Most hours' },
]
/** Same order as the server's CSV export. */
const sortRows = <T extends { user: PersonRef; summary: Summary }>(rows: T[], sort: Sort) => {
  const by: Record<Sort, (a: T, b: T) => number> = {
    best: (a, b) => (b.summary.pct ?? -1) - (a.summary.pct ?? -1) || a.summary.late - b.summary.late,
    late: (a, b) => b.summary.late - a.summary.late || b.summary.lateMinutes - a.summary.lateMinutes,
    absent: (a, b) => b.summary.absent - a.summary.absent,
    hours: (a, b) => b.summary.hours - a.summary.hours,
  }
  return [...rows].sort((a, b) => by[sort](a, b) || a.user.name.localeCompare(b.user.name))
}

function useCsv() {
  const [busy, setBusy] = useState(false)
  const run = async (month: string, sort: Sort = 'best') => {
    setBusy(true)
    try {
      await download(`/attendance/team/export${qs({ month, sort })}`, `attendance-${month}.csv`)
    } catch (e) {
      errMsg(e)
    } finally {
      setBusy(false)
    }
  }
  return { busy, run }
}

function LiveClock() {
  const now = useClock(1000)
  return <b className="text-[26px] font-extrabold leading-none tracking-tight tabular-nums">{istTime(now, true)}</b>
}

// ---------- MD overview ----------
function TodayColumn({ title, color, people, render, empty, onPerson }: { title: string; color: string; people: BoardPerson[]; render: (p: BoardPerson) => ReactNode; empty: string; onPerson: (id: string) => void }) {
  return (
    <div className="min-w-0 rounded-2xl border border-line p-3">
      <div className="mb-2 flex items-center gap-2">
        <span className="h-2.5 w-2.5 rounded-full" style={{ background: color }} />
        <b className="flex-1 text-[12.5px] font-extrabold">{title}</b>
        <Badge color={color}>{people.length}</Badge>
      </div>
      {!people.length ? <p className="text-xs text-faint">{empty}</p> : (
        <ul className="max-h-60 space-y-1.5 overflow-y-auto">
          {people.map((p) => (
            <li key={p.user.id}>
              <button type="button" className="flex w-full min-w-0 items-center gap-2 rounded-lg px-1 py-0.5 text-left hover:bg-hover" onClick={() => onPerson(p.user.id)}>
                <Avatar name={p.user.name} src={p.user.photoUrl} size="sm" />
                <span className="min-w-0 flex-1">
                  <b className="block truncate text-[12.5px]">{p.user.name}</b>
                  <span className="block truncate text-[11.5px] text-dim">{render(p)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** Today at a glance: who is in, late, at a customer site, on leave, on permission, not in yet. */
export function TodayBoard({ onPerson }: { onPerson: (id: string) => void }) {
  const today = ymd()
  const q = useQuery({ queryKey: ['attendance', 'board', today], queryFn: () => get<BoardRes>(`/attendance/board${qs({ date: today })}`), refetchInterval: 60_000 })
  const d = q.data
  const of = (g: BoardPerson['group']) => (d?.people || []).filter((p) => p.group === g)
  return (
    <Panel
      title={<span>Today <span className="text-[13px] font-bold text-dim">· {dayLabel(today, { weekday: 'long', day: 'numeric', month: 'long' })}</span></span>}
      actions={<span className="flex items-center gap-2 text-dim"><Clock3 className="h-4 w-4" /><LiveClock /></span>}
    >
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !d ? <SkeletonRows rows={4} /> : (
        <>
          <p className="mb-3 text-[13px] text-dim">
            {d.counts.in + d.counts.late} of {d.counts.total} in{d.counts.waiting ? <> · <Link to="/attendance?tab=requests" className="font-bold text-accent">{d.counts.waiting} waiting for approval</Link></> : null}
          </p>
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            <TodayColumn title="In on time" color={CODE.present.color} people={of('in')} empty="Nobody yet" onPerson={onPerson}
              render={(p) => <>{t12(p.day.in)}{p.day.distanceM != null ? ` · ${distText(p.day.distanceM)}` : ''}</>} />
            <TodayColumn title="Late in" color={LATE} people={of('late')} empty="Nobody late" onPerson={onPerson}
              render={(p) => <><span className="font-bold" style={{ color: LATE }}>{t12(p.day.in)}</span> (after {t12(p.lateAfter)})</>} />
            <TodayColumn title="At customer site" color="#c2410c" people={(d.people || []).filter((p) => p.site)} empty="Everyone is at the office" onPerson={onPerson}
              render={(p) => <>{p.site!.place || 'Site'} · {t12(p.site!.time)} · {p.site!.status === 'approved' ? 'approved' : p.site!.status === 'pending' ? 'waiting' : p.site!.status}</>} />
            <TodayColumn title="On leave" color={CODE.leave.color} people={of('leave')} empty="Nobody on leave" onPerson={onPerson}
              render={(p) => p.day.leaveType || 'Leave'} />
            <TodayColumn title="Permission" color={SLOT.morning.color} people={(d.people || []).filter((p) => p.day.permissions.length)} empty="No permissions today" onPerson={onPerson}
              render={(p) => p.day.permissions.map((x) => `${x.slot ? (x.slot === 'morning' ? 'Morning' : 'Evening') : ''} ${t12(x.from)}–${t12(x.to)}`.trim()).join(', ')} />
            <TodayColumn title="Not in yet" color={CODE.today.color} people={of('notIn')} empty={d.counts.absent ? `${d.counts.absent} absent after the shift` : 'Everyone is in'} onPerson={onPerson}
              render={(p) => p.user.role || p.user.title || 'Team member'} />
          </div>
        </>
      )}
    </Panel>
  )
}

function ChartTip({ active, payload }: { active?: boolean; payload?: { payload: DailyBar }[] }) {
  if (!active || !payload?.length) return null
  const d = payload[0].payload
  return (
    <div className="rounded-xl border border-line bg-surface px-3 py-2 text-xs shadow-pop">
      <b className="text-fg">{dayLabel(d.date)}: </b>
      <span className="text-dim">
        {d.future ? 'upcoming' : d.off ? (d.holiday || 'week off') : `${d.present} present, ${d.late} late, ${d.leave} on leave, ${d.absent} absent`}
      </span>
    </div>
  )
}

/** Present people per day; the red top is the late share. Days off are hatched, future days empty. */
export function DailyChart({ daily, label }: { daily: DailyBar[]; label: string }) {
  const top = Math.max(1, ...daily.map((d) => d.staff || d.present))
  const data = daily.map((d) => {
    const on = !d.future && !d.off
    return { ...d, label: String(Number(d.date.slice(8))), onTime: on ? Math.max(0, d.present - d.late) : 0, lateN: on ? d.late : 0, offN: d.off && !d.future ? top : 0 }
  })
  const axis = { fill: 'var(--faint)', fontSize: 11, fontWeight: 600 }
  const rounded = (key: 'onTime' | 'lateN') => (p: BarShapeProps) => {
    const roundTop = key === 'lateN' || !(p.payload as { lateN: number }).lateN
    return <Rectangle x={p.x} y={p.y} width={p.width} height={p.height} fill={p.fill} radius={roundTop ? [4, 4, 0, 0] : 0} />
  }
  return (
    <div>
      <svg width="0" height="0" className="absolute" aria-hidden>
        <defs>
          <pattern id="att-hatch" patternUnits="userSpaceOnUse" width="6" height="6" patternTransform="rotate(45)">
            <rect width="6" height="6" style={{ fill: 'var(--s2)' }} />
            <line x1="0" y1="0" x2="0" y2="6" style={{ stroke: 'var(--faint)', strokeWidth: 1.5, opacity: 0.5 }} />
          </pattern>
        </defs>
      </svg>
      <div role="img" aria-label={label} style={{ height: 220 }}>
        <ResponsiveContainer>
          <BarChart data={data} margin={{ top: 8, right: 4, left: -24, bottom: 0 }} barCategoryGap="22%">
            <CartesianGrid vertical={false} stroke="var(--grid)" />
            <XAxis dataKey="label" tick={axis} axisLine={false} tickLine={false} interval="preserveStartEnd" />
            <YAxis tick={axis} axisLine={false} tickLine={false} allowDecimals={false} domain={[0, top]} width={40} />
            <Tooltip content={<ChartTip />} cursor={{ fill: 'var(--hover)', opacity: 0.6 }} />
            <Bar dataKey="onTime" stackId="a" fill="var(--ok)" maxBarSize={22} shape={rounded('onTime')} isAnimationActive={false} />
            <Bar dataKey="lateN" stackId="a" fill="var(--bad)" maxBarSize={22} shape={rounded('lateN')} isAnimationActive={false} />
            <Bar dataKey="offN" stackId="a" fill="url(#att-hatch)" maxBarSize={22} radius={[4, 4, 0, 0]} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] text-dim">
        <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: 'var(--ok)' }} />Present on time</span>
        <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: 'var(--bad)' }} />Late</span>
        <span className="inline-flex items-center gap-1.5"><svg width="10" height="10" aria-hidden><rect width="10" height="10" rx="2" fill="url(#att-hatch)" /></svg>Week off / holiday</span>
      </div>
    </div>
  )
}

function RankList({ title, rows, value, empty, onPerson }: { title: string; rows: Rank[]; value: (r: Rank) => ReactNode; empty: string; onPerson: (id: string) => void }) {
  return (
    <Panel title={title}>
      {!rows.length ? <p className="text-[13px] text-faint">{empty}</p> : (
        <ol className="space-y-1">
          {rows.map((r, i) => (
            <li key={r.user.id}>
              <button type="button" className="flex w-full items-center gap-2.5 rounded-xl px-1 py-1 text-left hover:bg-hover" onClick={() => onPerson(r.user.id)}>
                <span className="w-4 text-xs font-bold text-faint">{i + 1}</span>
                <Avatar name={r.user.name} src={r.user.photoUrl} size="sm" />
                <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">{r.user.name}</span>
                <span className="text-right text-xs">{value(r)}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  )
}

/** Whole-team month for management: today, tiles, daily bars, most late / absent and the ranking table. */
export function MdOverview({ onPerson }: { onPerson: (id: string, month: string) => void }) {
  const [month, setMonth] = useState(currentMonth())
  const [sort, setSort] = useState<Sort>('best')
  const csv = useCsv()
  const branchName = useBranchName()
  const q = useQuery({ queryKey: ['attendance', 'overview', month], queryFn: () => get<OverviewRes>(`/attendance/overview${qs({ month })}`) })
  const d = q.data
  const open = (id: string) => onPerson(id, month)
  return (
    <div className="space-y-4">
      <TodayBoard onPerson={(id) => onPerson(id, currentMonth())} />
      <div className="flex flex-wrap items-center gap-2">
        <MonthNav month={month} onChange={setMonth} />
        {d && d.pending > 0 && <Link to="/attendance?tab=requests" className="text-[13px] font-bold text-accent">{d.pending} request{d.pending === 1 ? '' : 's'} waiting →</Link>}
      </div>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !d ? <SkeletonRows /> : (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
            <Stat label="Attendance" value={d.totals.pct == null ? '—' : `${d.totals.pct}%`} color={CODE.present.color} sub={`${num(d.totals.present)} of ${d.totals.elapsedWorking} person-days`} />
            <Stat label="Late arrivals" value={d.totals.late} color={d.totals.late ? LATE : undefined} />
            <Stat label="Absent days" value={num(d.totals.absent)} color={d.totals.absent ? CODE.absent.color : undefined} />
            <Stat label="Leave days" value={num(d.totals.leave)} color={CODE.leave.color} />
            <Stat label="Permissions" value={d.totals.permissions} sub={`${d.totals.morningPerms} morning · ${d.totals.eveningPerms} evening`} />
            <Stat label="Hours worked" value={num(d.totals.hours)} sub={`${num(d.totals.hoursPerPresentDay)} h per present day`} />
          </div>
          <Panel title={`Daily attendance · ${d.label}`}>
            <DailyChart daily={d.daily} label={`People present each day in ${d.label}`} />
          </Panel>
          <div className="grid gap-4 lg:grid-cols-2">
            <RankList title="Most late" rows={d.rankings.mostLate} empty="Nobody was late" onPerson={open}
              value={(r) => <><b style={{ color: LATE }}>{plural(r.value, 'late day')}</b>{r.avgIn && <span className="block text-faint">avg in {t12(r.avgIn)}</span>}</>} />
            <RankList title="Most absent" rows={d.rankings.mostAbsent} empty="No absences" onPerson={open}
              value={(r) => <b style={{ color: CODE.absent.color }}>{plural(r.value, 'day')}</b>} />
          </div>
          <Panel
            pad={false}
            title={`Team ranking · ${d.staff} people`}
            actions={
              <div className="flex flex-wrap items-center gap-2">
                <Select aria-label="Sort" className="h-9 w-auto" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
                  {SORTS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                </Select>
                <Button size="sm" variant="secondary" loading={csv.busy} onClick={() => csv.run(month, sort)}><Download className="h-4 w-4" /> CSV</Button>
              </div>
            }
          >
            {!d.rows.length ? <div className="p-5"><Empty title="Nobody to show" /></div> : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[760px] text-[13px]">
                  <thead>
                    <tr className="border-y border-line text-left text-[11px] font-bold uppercase tracking-wider text-faint">
                      <th className="px-5 py-2">Person</th>
                      <th className="px-2 py-2 text-right">Attendance</th>
                      <th className="px-2 py-2 text-right">Present</th>
                      <th className="px-2 py-2 text-right">Absent</th>
                      <th className="px-2 py-2 text-right">Leave</th>
                      <th className="px-2 py-2 text-right">Late</th>
                      <th className="px-2 py-2 text-right">Perm.</th>
                      <th className="px-2 py-2 text-right">Avg in</th>
                      <th className="px-5 py-2 text-right">Avg hrs</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {sortRows(d.rows, sort).map(({ user, summary: s }) => (
                      <tr key={user.id} className="cursor-pointer hover:bg-hover" onClick={() => open(user.id)}>
                        <td className="px-5 py-2.5">
                          <span className="flex items-center gap-2.5">
                            <Avatar name={user.name} src={user.photoUrl} size="sm" />
                            <span className="min-w-0">
                              <b className="block truncate">{user.name}</b>
                              <span className="block truncate text-xs text-dim">{[user.role || user.title, branchName(user.branchId)].filter(Boolean).join(' · ')}</span>
                            </span>
                          </span>
                        </td>
                        <td className="px-2 py-2.5 text-right font-bold">{s.pct == null ? '—' : `${s.pct}%`}</td>
                        <td className="px-2 py-2.5 text-right">{num(s.present)}<span className="text-faint">/{s.elapsedWorking}</span></td>
                        <td className={cn('px-2 py-2.5 text-right', s.absent > 0 && 'font-bold text-bad')}>{num(s.absent)}</td>
                        <td className="px-2 py-2.5 text-right">{num(s.leave)}</td>
                        <td className="px-2 py-2.5 text-right" style={s.late ? { color: LATE, fontWeight: 700 } : undefined}>{s.late}</td>
                        <td className="px-2 py-2.5 text-right">{s.permissions}</td>
                        <td className="px-2 py-2.5 text-right">{s.avgIn ? t12(s.avgIn) : '—'}</td>
                        <td className="px-5 py-2.5 text-right">{s.avgHours ? num(s.avgHours) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
          {d.upcoming.length > 0 && (
            <Panel title="Approved leave in the next two weeks">
              <ul className="divide-y divide-line">
                {d.upcoming.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-2 py-2 text-[13px]">
                    <b className="min-w-0 flex-1 truncate">{personOf(r.userId).name}</b>
                    <span className="text-dim">{reqTitle(r)}</span>
                    <span className="text-faint">{reqWhen(r)}</span>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </>
      )}
    </div>
  )
}

// ---------- Team report ----------
function TodayPill({ day }: { day: Day }) {
  if (day.in) return <Badge color={day.late ? LATE : CODE.present.color}>In {t12(day.in)}</Badge>
  if (day.code === 'today') return <Badge color={CODE.today.color}>Not in yet</Badge>
  if (day.code === 'leave' || day.code === 'leave_half') return <Badge color={CODE.leave.color}>On leave</Badge>
  if (day.off) return <Badge color={day.off === 'company' ? undefined : OFF_DAY.text}>{day.off === 'holiday' ? 'Holiday' : day.off === 'company' ? 'Special leave' : 'Off'}</Badge>
  return <Badge color={CODE[day.code].color || undefined}>{CODE[day.code].label}</Badge>
}

const Chip = ({ n, label, color }: { n: number; label: string; color?: string }) => (
  <span className="inline-flex items-center gap-1 rounded-lg bg-s2 px-2 py-0.5 text-[11.5px] font-bold text-dim">
    <b style={color && n ? { color } : undefined} className={cn(!n && 'text-faint')}>{num(n)}</b>{label}
  </span>
)

/** Everyone's month as cards; a name opens their calendar. */
export function TeamReport({ onPerson }: { onPerson: (id: string, month: string) => void }) {
  const [month, setMonth] = useState(currentMonth())
  const csv = useCsv()
  const q = useQuery({ queryKey: ['attendance', 'team', month], queryFn: () => get<TeamRes>(`/attendance/team${qs({ month })}`) })
  const isNow = q.data ? q.data.month === q.data.today.slice(0, 7) : false
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <MonthNav month={month} onChange={setMonth} />
        {q.data && <span className="text-[13px] text-dim">{plural(q.data.rows.length, 'person', 'people')} · tap a name for their calendar</span>}
        <span className="flex-1" />
        <Button size="sm" variant="secondary" loading={csv.busy} onClick={() => csv.run(month)}><Download className="h-4 w-4" /> Export CSV</Button>
      </div>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : !q.data.rows.length ? <Empty title="Nobody to show" /> : (
        <Panel pad={false}>
          <ul className="divide-y divide-line">
            {q.data.rows.map((row: TeamRow) => {
              const s = row.summary
              return (
                <li key={row.user.id}>
                  <button type="button" className="flex w-full flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3 text-left hover:bg-hover" onClick={() => onPerson(row.user.id, month)}>
                    <span className="min-w-[200px] flex-1"><PersonLine p={row.user} /></span>
                    {isNow && row.today && <TodayPill day={row.today} />}
                    <span className="flex flex-wrap gap-1">
                      <Chip n={s.present} label="Present" color={CODE.present.color} />
                      <Chip n={s.leave} label="Leave" color={CODE.leave.color} />
                      <Chip n={s.late} label="Late" color={LATE} />
                      <Chip n={s.absent} label="Absent" color={CODE.absent.color} />
                      <Chip n={s.morningPerms} label="M Perm" color={SLOT.morning.color} />
                      <Chip n={s.eveningPerms} label="E Perm" color={SLOT.evening.color} />
                      <span className="inline-flex items-center rounded-lg bg-s2 px-2 py-0.5 text-[11.5px] font-bold text-dim">{num(s.hours)} h</span>
                      <span className="inline-flex items-center px-1 text-[11.5px] text-faint">of {s.elapsedWorking} days</span>
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        </Panel>
      )}
    </div>
  )
}

// ---------- One person's calendar ----------
function EditShiftDialog({ reg, onClose }: { reg: RegisterRes; onClose: () => void }) {
  const qc = useQueryClient()
  const base = { ...reg.orgRules, ...(reg.personal || {}) }
  const [own, setOwn] = useState(!!reg.personal)
  const [f, setF] = useState({ shiftStart: base.shiftStart, shiftEnd: base.shiftEnd, graceMinutes: base.graceMinutes, weeklyOff: [...(base.weeklyOff || [])] })
  const { errors, onError } = useServerErrors()
  const save = useMutation({
    mutationFn: () => put(`/attendance/rules/${reg.user.id}`, { rules: own ? f : null }),
    onSuccess: () => {
      toast.success(own ? `Shift saved; ${reg.user.name} is told` : `${reg.user.name} follows the organization's shift`)
      qc.invalidateQueries({ queryKey: ['attendance'] })
      qc.invalidateQueries({ queryKey: ['payroll'] })
      onClose()
    },
    onError,
  })
  const lateAfter = `${String(Math.floor((toMin(f.shiftStart) + Number(f.graceMinutes || 0)) / 60) % 24).padStart(2, '0')}:${String((toMin(f.shiftStart) + Number(f.graceMinutes || 0)) % 60).padStart(2, '0')}`
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Shift for ${reg.user.name}`}
      description={`Organization: ${rulesLine(reg.orgRules)}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button form="shift-form" type="submit" loading={save.isPending}>Save</Button></>}
    >
      <form id="shift-form" className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
        <Checkbox checked={own} onChange={setOwn} label={<b>Own shift for this person</b>} />
        {own ? (
          <>
            <div className="grid grid-cols-3 gap-3">
              <Field label="Starts" error={errors['rules.shiftStart']}><Input type="time" value={f.shiftStart} onChange={(e) => setF({ ...f, shiftStart: e.target.value })} /></Field>
              <Field label="Ends" error={errors['rules.shiftEnd']}><Input type="time" value={f.shiftEnd} onChange={(e) => setF({ ...f, shiftEnd: e.target.value })} /></Field>
              <Field label="Grace (min)" error={errors['rules.graceMinutes']}><Input type="number" min={0} max={240} value={f.graceMinutes} onChange={(e) => setF({ ...f, graceMinutes: Number(e.target.value) })} /></Field>
            </div>
            <Field label="Week off" error={errors['rules.weeklyOff']}>
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {WEEKDAYS.map((d, i) => (
                  <Checkbox key={d} checked={f.weeklyOff.includes(i)} onChange={(v) => setF({ ...f, weeklyOff: v ? [...f.weeklyOff, i].sort() : f.weeklyOff.filter((x) => x !== i) })} label={d.slice(0, 3)} />
                ))}
              </div>
            </Field>
            <p className="rounded-xl bg-tint px-3 py-2 text-[13px] font-semibold text-accent">{f.shiftStart && f.shiftEnd ? rulesLine({ ...f, lateAfter }) : 'Set the shift times'}</p>
            <p className="text-xs text-faint">Late marks from now on, week-offs on the calendar and payroll working days follow this shift.</p>
          </>
        ) : <p className="text-[13px] text-dim">{reg.user.name} follows the organization's shift and week off.</p>}
      </form>
    </Dialog>
  )
}

function PersonRequests({ userId, month, person, onApply }: { userId: string; month: string; person: PersonRef; onApply?: () => void }) {
  const me = useAuth((s) => s.profile?.user.id) === userId
  const q = useQuery({
    queryKey: ['attendance', 'leave', me ? 'mine' : 'person', userId, month],
    queryFn: () => get<LeaveReq[]>(`/leave${qs(me ? { scope: 'mine', month } : { scope: 'team', userId, month })}`),
  })
  return (
    <Panel title={`Requests · ${monthLabel(month)}`} actions={onApply && <Button size="sm" variant="secondary" onClick={onApply}><CalendarPlus className="h-4 w-4" /> Apply leave</Button>}>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows rows={3} /> : !q.data.length ? (
        <Empty title="No requests this month" action={onApply && <Button size="sm" onClick={onApply}><CalendarPlus className="h-4 w-4" /> Apply leave</Button>}>
          {onApply ? `Apply leave or a permission for ${person.name}; it goes for approval like their own.` : undefined}
        </Empty>
      ) : (
        <div className="grid gap-2 lg:grid-cols-2">{q.data.map((r) => <RequestCard key={r.id} r={r} />)}</div>
      )}
    </Panel>
  )
}

/** One person's calendar for managers and team leaders, with their requests. */
export function PersonCalendar({ userId, month, onMonth, onBack, backLabel = 'Team' }: { userId: string; month: string; onMonth: (m: string) => void; onBack: () => void; backLabel?: string }) {
  const can = useCan()
  const reg = useRegister(userId, month)
  const [shift, setShift] = useState(false)
  const [apply, setApply] = useState(false)
  const manage = can('attendance.manage')
  const person: PersonRef = reg.data?.user || { id: userId, name: '…' }
  useEffect(() => { window.scrollTo({ top: 0 }) }, [userId])
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" variant="ghost" onClick={onBack}><ChevronLeft className="h-4 w-4" /> {backLabel}</Button>
        <span className="min-w-0 flex-1">{reg.data && <PersonLine p={reg.data.user} />}</span>
        {manage && reg.data && <Button size="sm" variant="secondary" onClick={() => setShift(true)}><Clock3 className="h-4 w-4" /> Edit shift</Button>}
      </div>
      {reg.error ? <ErrorState error={reg.error} onRetry={reg.refetch} /> : (
        <>
          <Panel><RegisterView userId={userId} month={month} onMonth={onMonth} /></Panel>
          <PersonRequests userId={userId} month={month} person={person} onApply={manage && reg.data ? () => setApply(true) : undefined} />
        </>
      )}
      {shift && reg.data && <EditShiftDialog reg={reg.data} onClose={() => setShift(false)} />}
      {apply && <ApplyDialog person={person} onClose={() => setApply(false)} />}
    </div>
  )
}

