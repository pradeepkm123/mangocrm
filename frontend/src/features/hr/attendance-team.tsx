import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Download, MapPin } from 'lucide-react'
import { download, get, qs } from '@/lib/api'
import { cn, ymd } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/form'
import { Avatar, Badge, Empty, ErrorState, Panel, SkeletonRows, StatTabs } from '@/components/ui/misc'
import { Dialog } from '@/components/ui/dialog'
import { ColumnChart } from '@/components/charts'
import { errMsg } from '../shared'
import type { BoardRes, Day, LeaveReq, PersonRef, Rankings, Summary } from './types'
import { CODE, MonthNav, Stat, currentMonth, dayLabel, monthLabel, personOf, reqTitle, reqWhen, t12 } from './ui'
import { RegisterView } from './register'

const GROUP: Record<BoardRes['people'][number]['group'], { label: string; color: string }> = {
  in: { label: 'In', color: CODE.present.color },
  late: { label: 'Late', color: CODE.today.color },
  notIn: { label: 'Not in yet', color: '#7a7891' },
  leave: { label: 'On leave', color: CODE.leave.color },
  absent: { label: 'Absent', color: CODE.absent.color },
  off: { label: 'Off', color: '#7a7891' },
}

/** One person's register in a dialog (team drill-down). */
export function PersonRegister({ person, month: initial, onClose }: { person: PersonRef | null; month?: string; onClose: () => void }) {
  const [month, setMonth] = useState(initial || currentMonth())
  if (!person) return null
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={person.name} description={person.title || 'Attendance register'} className="max-w-3xl">
      <RegisterView userId={person.id} month={month} onMonth={setMonth} />
    </Dialog>
  )
}

export function Board() {
  const today = ymd()
  const [date, setDate] = useState(today)
  const [filter, setFilter] = useState('all')
  const [open, setOpen] = useState<PersonRef | null>(null)
  const q = useQuery({ queryKey: ['attendance', 'board', date], queryFn: () => get<BoardRes>(`/attendance/board${qs({ date })}`), refetchInterval: date === today ? 60_000 : false })
  const d = q.data
  const people = d ? (filter === 'all' ? d.people : d.people.filter((p) => p.group === filter)) : []
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Day" className="w-44">
          <Input type="date" value={date} max={today} onChange={(e) => e.target.value && setDate(e.target.value)} />
        </Field>
        {date !== today && <Button variant="ghost" size="sm" className="mb-1" onClick={() => setDate(today)}>Back to today</Button>}
      </div>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !d ? <SkeletonRows /> : (
        <>
          <StatTabs
            active={filter}
            onSelect={setFilter}
            items={[
              { key: 'all', label: 'Everyone', value: d.counts.total },
              { key: 'in', label: 'In on time', value: d.counts.in, color: GROUP.in.color },
              { key: 'late', label: 'Late', value: d.counts.late, color: GROUP.late.color },
              ...(d.date === d.today ? [{ key: 'notIn', label: 'Not in yet', value: d.counts.notIn, color: GROUP.notIn.color }] : []),
              { key: 'leave', label: 'On leave', value: d.counts.leave, color: GROUP.leave.color },
              { key: 'absent', label: 'Absent', value: d.counts.absent, color: GROUP.absent.color },
              { key: 'off', label: 'Off', value: d.counts.off, color: GROUP.off.color },
            ]}
          />
          <Panel pad={false}>
            {!people.length ? <div className="p-5"><Empty title="Nobody here">No one in this group for {dayLabel(d.date)}.</Empty></div> : (
              <ul className="divide-y divide-line">
                {people.map(({ user, group, day }) => (
                  <li key={user.id}>
                    <button type="button" className="flex w-full flex-wrap items-center gap-3 px-4 py-3 text-left hover:bg-hover" onClick={() => setOpen(user)}>
                      <Avatar name={user.name} />
                      <span className="min-w-0 flex-1">
                        <b className="block truncate text-[13.5px]">{user.name}</b>
                        <span className="block truncate text-xs text-dim">
                          {day.in ? `In ${t12(day.in)}${day.out ? ` · Out ${t12(day.out)}` : ''}` : day.leaveType || day.holiday || user.title || CODE[day.code].label}
                        </span>
                      </span>
                      <span className="flex flex-wrap gap-1">
                        {day.late && <Badge tone="warn">{day.lateMinutes} min late</Badge>}
                        {day.outside && <Badge tone="warn"><MapPin className="h-3 w-3" /> Outside</Badge>}
                        {day.permissions.length > 0 && <Badge tone="info">Permission {t12(day.permissions[0].from)}</Badge>}
                        <Badge color={GROUP[group].color}>{GROUP[group].label}</Badge>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </>
      )}
      <PersonRegister person={open} month={date.slice(0, 7)} onClose={() => setOpen(null)} />
    </div>
  )
}

function RankList({ title, rows, fmt, empty }: { title: string; rows: Rankings['mostAbsent']; fmt: (v: number) => string; empty: string }) {
  return (
    <div className="min-w-0 rounded-2xl border border-line p-3">
      <b className="block text-[12.5px] font-extrabold">{title}</b>
      {!rows.length ? <p className="mt-1 text-xs text-faint">{empty}</p> : (
        <ol className="mt-1.5 space-y-1">
          {rows.map((r, i) => (
            <li key={r.user.id} className="flex items-center gap-2 text-[13px]">
              <span className="w-4 text-xs font-bold text-faint">{i + 1}</span>
              <span className="min-w-0 flex-1 truncate">{r.user.name}</span>
              <b className="text-xs">{fmt(r.value)}</b>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

export function RankingsGrid({ r }: { r: Rankings }) {
  const n = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1))
  return (
    <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
      <RankList title="Best attendance" rows={r.bestAttendance} fmt={(v) => `${v}%`} empty="No working days yet" />
      <RankList title="Most hours" rows={r.mostHours} fmt={(v) => `${n(v)} h`} empty="No hours logged" />
      <RankList title="Most late marks" rows={r.mostLate} fmt={(v) => `${v}×`} empty="Nobody was late" />
      <RankList title="Most absent" rows={r.mostAbsent} fmt={(v) => `${n(v)} d`} empty="No absences" />
    </div>
  )
}

type TeamRes = { month: string; today: string; rows: { user: PersonRef; summary: Summary; today: Day | null }[]; rankings: Rankings }

export function TeamRegister() {
  const [month, setMonth] = useState(currentMonth())
  const [open, setOpen] = useState<PersonRef | null>(null)
  const [busy, setBusy] = useState(false)
  const q = useQuery({ queryKey: ['attendance', 'team', month], queryFn: () => get<TeamRes>(`/attendance/team${qs({ month })}`) })
  const exportCsv = async () => {
    setBusy(true)
    try {
      await download(`/attendance/team/export${qs({ month })}`, `attendance-${month}.csv`)
    } catch (e) {
      errMsg(e)
    } finally {
      setBusy(false)
    }
  }
  const n = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1))
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <MonthNav month={month} onChange={setMonth} />
        <span className="flex-1" />
        <Button size="sm" variant="secondary" loading={busy} onClick={exportCsv}><Download className="h-4 w-4" /> Export CSV</Button>
      </div>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : (
        <>
          <RankingsGrid r={q.data.rankings} />
          <Panel pad={false} title={`${q.data.rows.length} people · ${monthLabel(month)}`}>
            {!q.data.rows.length ? <div className="p-5"><Empty title="Nobody to show" /></div> : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-[13px]">
                  <thead>
                    <tr className="border-y border-line text-left text-[11px] font-bold uppercase tracking-wider text-faint">
                      <th className="px-4 py-2">Person</th>
                      <th className="px-2 py-2 text-right">Present</th>
                      <th className="px-2 py-2 text-right">Absent</th>
                      <th className="px-2 py-2 text-right">Leave</th>
                      <th className="px-2 py-2 text-right">Late</th>
                      <th className="px-2 py-2 text-right">Hours</th>
                      <th className="px-2 py-2 text-right">Attendance</th>
                      {q.data.month === q.data.today.slice(0, 7) && <th className="px-4 py-2">Today</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {q.data.rows.map(({ user, summary: s, today }) => (
                      <tr key={user.id} className="cursor-pointer hover:bg-hover" onClick={() => setOpen(user)}>
                        <td className="px-4 py-2.5">
                          <button type="button" className="text-left" onClick={(e) => { e.stopPropagation(); setOpen(user) }}>
                            <b className="block">{user.name}</b>
                            {user.title && <span className="text-xs text-dim">{user.title}</span>}
                          </button>
                        </td>
                        <td className="px-2 py-2.5 text-right">{n(s.present)}<span className="text-faint">/{s.elapsedWorking}</span></td>
                        <td className={cn('px-2 py-2.5 text-right', s.absent > 0 && 'font-bold text-bad')}>{n(s.absent)}</td>
                        <td className="px-2 py-2.5 text-right">{n(s.leave)}</td>
                        <td className={cn('px-2 py-2.5 text-right', s.late > 0 && 'font-bold text-warn')}>{s.late}</td>
                        <td className="px-2 py-2.5 text-right">{n(s.hours)}</td>
                        <td className="px-2 py-2.5 text-right font-bold">{s.pct == null ? '—' : `${s.pct}%`}</td>
                        {q.data.month === q.data.today.slice(0, 7) && (
                          <td className="px-4 py-2.5">{today && <Badge color={CODE[today.code].color || undefined}>{today.in ? `In ${t12(today.in)}` : CODE[today.code].label}</Badge>}</td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </>
      )}
      <PersonRegister person={open} month={month} onClose={() => setOpen(null)} />
    </div>
  )
}

type OverviewRes = {
  month: string
  label: string
  today: string
  staff: number
  totals: { present: number; absent: number; leave: number; late: number; hours: number; permissions: number; elapsedWorking: number; halfDays: number; missingOut: number; outside: number; pct: number | null }
  daily: { date: string; staff: number; present: number; late: number; leave: number; absent: number; future: boolean }[]
  rankings: Rankings
  upcoming: LeaveReq[]
  pending: number
  board: BoardRes | null
}

export function Overview() {
  const [month, setMonth] = useState(currentMonth())
  const q = useQuery({ queryKey: ['attendance', 'overview', month], queryFn: () => get<OverviewRes>(`/attendance/overview${qs({ month })}`) })
  const d = q.data
  const n = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1))
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <MonthNav month={month} onChange={setMonth} />
        {d && d.pending > 0 && <Link to="/attendance?tab=requests" className="text-[13px] font-bold text-accent">{d.pending} request{d.pending === 1 ? '' : 's'} waiting →</Link>}
      </div>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !d ? <SkeletonRows /> : (
        <>
          {d.board && (
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
              <Stat label="Staff today" value={d.board.counts.total} />
              <Stat label="In" value={d.board.counts.in + d.board.counts.late} color={CODE.present.color} />
              <Stat label="Late today" value={d.board.counts.late} color={CODE.today.color} />
              <Stat label="Not in yet" value={d.board.counts.notIn} />
              <Stat label="On leave" value={d.board.counts.leave} color={CODE.leave.color} />
              <Stat label="Absent" value={d.board.counts.absent} color={CODE.absent.color} />
            </div>
          )}
          <Panel title={`${d.label} · ${d.staff} staff`}>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-8">
              <Stat label="Attendance" value={d.totals.pct == null ? '—' : `${d.totals.pct}%`} />
              <Stat label="Present days" value={n(d.totals.present)} sub={`of ${d.totals.elapsedWorking}`} />
              <Stat label="Absent days" value={n(d.totals.absent)} color={d.totals.absent ? CODE.absent.color : undefined} />
              <Stat label="Leave days" value={n(d.totals.leave)} />
              <Stat label="Late marks" value={d.totals.late} />
              <Stat label="Permissions" value={d.totals.permissions} />
              <Stat label="Hours" value={n(d.totals.hours)} />
              <Stat label="No check-out" value={d.totals.missingOut} sub={d.totals.outside ? `${d.totals.outside} outside punches` : undefined} />
            </div>
            <div className="mt-5">
              <b className="mb-2 block text-[13px] text-dim">People present each day</b>
              <ColumnChart ariaLabel={`People present each day in ${d.label}`} data={d.daily.filter((x) => !x.future && (x.staff > 0 || x.present > 0)).map((x) => ({ label: String(Number(x.date.slice(8))), value: x.present }))} height={200} />
            </div>
          </Panel>
          <RankingsGrid r={d.rankings} />
          <Panel title="Leave in the next two weeks">
            {!d.upcoming.length ? <Empty title="No approved leave coming up" /> : (
              <ul className="divide-y divide-line">
                {d.upcoming.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center gap-2 py-2 text-[13px]">
                    <b className="min-w-0 flex-1 truncate">{personOf(r.userId).name}</b>
                    <span className="text-dim">{reqTitle(r)}</span>
                    <span className="text-faint">{reqWhen(r)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </>
      )}
    </div>
  )
}
