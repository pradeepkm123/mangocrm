import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ChevronDown, ChevronRight, Clock3, Hourglass } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { cn, ymd } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Avatar, ErrorState, Panel, Skeleton } from '@/components/ui/misc'
import type { BoardPerson, BoardRes, LeaveReq } from '../hr/types'
import { CODE, LATE, RequestCard, SLOT, Stat, WAITING, dayLabel, t12 } from '../hr/ui'

/** Dashboard card for managers: who is in, on leave, on permission or not in yet today. */
export function AttendanceToday() {
  const can = useCan()
  const attendance = useAuth((s) => !!s.profile && (s.profile.platformRole === 'superadmin' || s.profile.features.includes('attendance')))
  if (!attendance || !(can('attendance.view_team') || can('attendance.manage'))) return null
  return <TodayCard approver={can('leave.approve')} />
}

const person = (id: string) => `/attendance${qs({ user: id })}`

function TodayCard({ approver }: { approver: boolean }) {
  const today = ymd()
  const q = useQuery({ queryKey: ['attendance', 'board', today], queryFn: () => get<BoardRes>(`/attendance/board${qs({ date: today })}`), refetchInterval: 60_000 })
  const d = q.data
  const of = (...g: BoardPerson['group'][]) => (d?.people || []).filter((p) => g.includes(p.group))
  const perms = (d?.people || []).filter((p) => p.day.permissions.length)
  const holiday = d?.people.find((p) => p.day.holiday)?.day.holiday
  return (
    <section className="mb-6">
      <Panel
        title={<span>Today <span className="text-[13px] font-bold text-dim">· {dayLabel(today, { weekday: 'long', day: 'numeric', month: 'short' })}</span></span>}
        actions={<Link to="/attendance" className="inline-flex items-center gap-0.5 text-xs font-bold text-accent hover:underline">Attendance <ChevronRight className="h-3.5 w-3.5" /></Link>}
      >
        {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !d ? <Skeleton className="h-28 w-full" /> : !d.counts.total ? (
          <p className="text-[13px] text-dim">No active team members to show.</p>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
              <Stat label="In office" value={<>{d.counts.in + d.counts.late}<small className="text-[13px] font-bold text-faint">/{d.counts.total}</small></>} color={CODE.present.color} sub={d.counts.late ? `${d.counts.late} late` : undefined} />
              <Stat label="On leave" value={d.counts.leave} color={CODE.leave.color} />
              <Stat label="Permission" value={d.counts.permission} color={SLOT.morning.color} />
              <Stat label="Not in yet" value={d.counts.notIn} color={CODE.today.color} sub={d.counts.absent ? `${d.counts.absent} absent` : d.counts.off ? `${d.counts.off} off today` : undefined} />
              {approver ? (
                <Link to="/attendance?tab=requests" className="rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-accent" aria-label={`${d.counts.waiting} waiting for approval`}>
                  <Stat label="Waiting approval" value={d.counts.waiting} color={d.counts.waiting ? WAITING : undefined} />
                </Link>
              ) : (
                <Stat label="Waiting approval" value={d.counts.waiting} color={d.counts.waiting ? WAITING : undefined} />
              )}
            </div>
            {d.counts.off === d.counts.total && <p className="mt-3 text-[13px] text-dim">{holiday ? `${holiday} — the office is closed today.` : 'Everyone has the day off today.'}</p>}
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <List title="On leave today" empty="Nobody is on leave." people={of('leave')} render={(p) => p.day.leaveType || CODE[p.day.code]?.label || 'Leave'} />
              <List
                title="Permission today"
                empty="No permissions today."
                people={perms}
                render={(p) => p.day.permissions.map((x) => `${x.slot ? (x.slot === 'morning' ? 'Morning' : 'Evening') : x.company ? 'Given' : ''} ${x.from || x.to ? `${t12(x.from)}–${t12(x.to)}` : ''}`.trim()).join(', ')}
              />
            </div>
            {approver && <WaitingForYou />}
            <div className="mt-3 space-y-2">
              <Fold title={`Not checked in yet · ${of('notIn', 'absent').length}`}>
                {of('notIn', 'absent').length ? (
                  <div className="flex flex-wrap gap-1.5">
                    {of('notIn', 'absent').map((p) => (
                      <Link key={p.user.id} to={person(p.user.id)} className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface py-0.5 pl-0.5 pr-2.5 text-xs font-semibold hover:bg-hover">
                        <Avatar name={p.user.name} src={p.user.photoUrl} size="sm" />
                        {p.user.name}
                        {p.group === 'absent' && <span style={{ color: CODE.absent.color }}>· absent</span>}
                      </Link>
                    ))}
                  </div>
                ) : <p className="text-[13px] text-dim">Everyone working today has checked in.</p>}
              </Fold>
              <Fold title={`Checked in · ${of('in', 'late').length}`}>
                {of('in', 'late').length ? (
                  <ul className="grid gap-1 sm:grid-cols-2">
                    {of('in', 'late').sort((a, b) => (a.day.in || '').localeCompare(b.day.in || '')).map((p) => (
                      <li key={p.user.id}>
                        <Link to={person(p.user.id)} className="flex items-center gap-2 rounded-xl px-2 py-1.5 text-[13px] hover:bg-hover">
                          <Avatar name={p.user.name} src={p.user.photoUrl} size="sm" />
                          <span className="min-w-0 flex-1 truncate font-semibold">{p.user.name}</span>
                          <span className="inline-flex items-center gap-1 text-xs text-dim"><Clock3 className="h-3 w-3" />{t12(p.day.in)}</span>
                          {p.group === 'late' && <span className="text-[11px] font-bold" style={{ color: LATE }}>Late</span>}
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-[13px] text-dim">Nobody has checked in yet.</p>}
              </Fold>
            </div>
          </>
        )}
      </Panel>
    </section>
  )
}

const WAITING_SHOWN = 3
const WAITING_PARAMS = { scope: 'team', status: 'waiting' }

/**
 * Leave, permission, week-off and attendance (site) requests waiting for this approver, with
 * Approve / Reject on each card. Shows the first few and links to the full list; hidden when
 * nothing is waiting. Same query as Attendance → Requests, so deciding here refreshes both.
 */
function WaitingForYou() {
  const q = useQuery({ queryKey: ['attendance', 'leave', 'team', WAITING_PARAMS], queryFn: () => get<LeaveReq[]>(`/leave${qs(WAITING_PARAMS)}`), refetchInterval: 60_000 })
  const items = q.data || []
  if (q.error) return <div className="mt-4"><ErrorState error={q.error} onRetry={q.refetch} /></div>
  if (!items.length) return null
  return (
    <div className="mt-4">
      <h4 className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide" style={{ color: WAITING }}>
        <Hourglass className="h-3.5 w-3.5" aria-hidden /> Waiting for your approval · {items.length}
      </h4>
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
        {items.slice(0, WAITING_SHOWN).map((r) => <RequestCard key={r.id} r={r} showPerson />)}
      </div>
      {items.length > WAITING_SHOWN && (
        <Link to="/attendance?tab=requests" className="mt-2 inline-flex items-center gap-0.5 text-xs font-bold text-accent hover:underline">
          All {items.length} requests <ChevronRight className="h-3.5 w-3.5" />
        </Link>
      )}
    </div>
  )
}

function List({ title, empty, people, render }: { title: string; empty: string; people: BoardPerson[]; render: (p: BoardPerson) => ReactNode }) {
  return (
    <div className="min-w-0">
      <h4 className="mb-1.5 text-xs font-bold uppercase tracking-wide text-faint">{title}</h4>
      {people.length ? (
        <ul className="space-y-0.5">
          {people.map((p) => (
            <li key={p.user.id}>
              <Link to={person(p.user.id)} className="flex items-center gap-2 rounded-xl px-2 py-1.5 text-[13px] hover:bg-hover">
                <Avatar name={p.user.name} src={p.user.photoUrl} size="sm" />
                <span className="min-w-0 flex-1 truncate font-semibold">{p.user.name}</span>
                <span className="truncate text-xs text-dim">{render(p)}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : <p className="px-2 text-[13px] text-dim">{empty}</p>}
    </div>
  )
}

function Fold({ title, children }: { title: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="rounded-2xl border border-line">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] font-bold hover:bg-hover">
        <ChevronDown className={cn('h-4 w-4 text-faint transition-transform', !open && '-rotate-90')} />
        {title}
      </button>
      {open && <div className="px-3 pb-3">{children}</div>}
    </div>
  )
}
