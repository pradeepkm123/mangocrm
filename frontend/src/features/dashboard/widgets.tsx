import { useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  Bell, CalendarClock, Check, CheckSquare, ChevronLeft, ChevronRight, ClipboardList, Download, FileText, Fingerprint, Gift, MessageSquare, Mic, MoreHorizontal, Pencil, Phone, Plus, Target, Users, Wrench,
} from 'lucide-react'
import { get, patch, post, qs } from '@/lib/api'
import { addDays, ago, cn, fmtYmd, ymd } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { useUi } from '@/store/ui'
import { promptInstall, usePwa } from '@/lib/pwa'
import type { Notification, Task } from '@/lib/types'
import { Avatar, Badge, Panel } from '@/components/ui/misc'
import { LineArt } from '@/components/ui/art'
import { Button } from '@/components/ui/button'
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/menu'
import { errMsg } from '../shared'

type Quick = NonNullable<ReturnType<typeof useUi.getState>['quick']>
type DayView = { date: string; today: string; items: (Task & { createdBy?: string })[] }

const time12 = (t?: string) => {
  if (!t) return 'Any time'
  const [h, m] = t.split(':').map(Number)
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}
const assigneeName = (t: Task) => (typeof t.assigneeId === 'object' && t.assigneeId ? t.assigneeId.name : '')
const TYPE_ICON = { Task: CheckSquare, Call: Phone, Meeting: Users, 'Follow-up': ClipboardList } as const
const PRIORITY_TONE = { High: 'bad', Normal: 'accent', Low: 'neutral' } as const

/** What the signed-in person may create, in the order shown. */
export function useCreates() {
  const can = useCan()
  return [
    can('leads.create') && (['lead', 'New lead'] as const),
    can('services.create') && (['service', 'New service ticket'] as const),
    can('customers.create') && (['customer', 'New customer'] as const),
    can('tasks.create') && (['task', 'New to-do'] as const),
    can('billing.create') && (['quotation', 'New quotation'] as const),
  ].filter(Boolean) as [Quick, string][]
}

// ---------- Hero row ----------

export function Hero({ sub }: { sub: ReactNode }) {
  const profile = useAuth((s) => s.profile)
  const first = profile?.user.name.split(' ')[0]
  return (
    <div className="flex min-w-0 flex-col justify-center py-2">
      <h1 className="text-[30px] font-extrabold leading-[1.15] tracking-tight md:text-[38px]">
        Hi, {first}!{' '}
        <span className="block">What are your plans for today?</span>
      </h1>
      <p className="mt-3 max-w-md text-[15px] leading-relaxed text-dim">{sub}</p>
    </div>
  )
}

/** The dashed "+" card: opens the same create menu as the top bar. */
export function AddCard() {
  const creates = useCreates()
  const openQuick = useUi((s) => s.openQuick)
  if (!creates.length) return null
  return (
    <Menu>
      <MenuTrigger asChild>
        <button className="dash-box group grid min-h-[170px] place-items-center rounded-[26px] transition hover:border-accent/60 md:min-h-[190px]" aria-label="Create new">
          <span className="grid h-12 w-12 place-items-center rounded-2xl bg-accent text-white shadow-[0_10px_24px_color-mix(in_srgb,var(--accent)_35%,transparent)] transition group-hover:scale-105">
            <Plus className="h-6 w-6" />
          </span>
        </button>
      </MenuTrigger>
      <MenuContent>
        {creates.map(([k, l]) => (
          <MenuItem key={k} onSelect={() => openQuick(k)}>
            <Plus className="h-4 w-4" /> {l}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  )
}

type Shortcut = { key: string; title: string; sub: string; icon: typeof Target; a: typeof Target; b: typeof Target; quick?: Quick; to?: string; perm: string }
const SHORTCUTS: Shortcut[] = [
  { key: 'lead', title: 'Capture a lead', sub: 'Add an enquiry and its follow-up', icon: Target, a: Plus, b: Phone, quick: 'lead', perm: 'leads.create' },
  { key: 'service', title: 'Log a service job', sub: 'Create a ticket and assign it', icon: Wrench, a: Users, b: Check, quick: 'service', perm: 'services.create' },
  { key: 'quote', title: 'Send a quotation', sub: 'Price it with GST in a minute', icon: FileText, a: Check, b: Pencil, quick: 'quotation', perm: 'billing.create' },
  { key: 'task', title: 'Plan your day', sub: 'Add a to-do or a reminder', icon: CalendarClock, a: Plus, b: Bell, quick: 'task', perm: 'tasks.create' },
  { key: 'chat', title: 'Talk to your team', sub: 'Messages, photos and voice notes', icon: MessageSquare, a: Users, b: Mic, to: '/chat', perm: 'chat.use' },
  { key: 'attendance', title: 'Mark attendance', sub: 'Check in with your location', icon: Fingerprint, a: Check, b: CalendarClock, to: '/attendance', perm: 'attendance.mark' },
]

export function Shortcuts() {
  const can = useCan()
  const openQuick = useUi((s) => s.openQuick)
  const navigate = useNavigate()
  const list = SHORTCUTS.filter((s) => can(s.perm)).slice(0, 3)
  return (
    <>
      {list.map((s) => (
        <button
          key={s.key}
          onClick={() => (s.quick ? openQuick(s.quick) : navigate(s.to!))}
          className="flex min-h-[170px] min-w-0 flex-col justify-between rounded-[26px] border border-card-line bg-surface p-4 text-left shadow-panel transition hover:-translate-y-1 hover:shadow-pop md:min-h-[190px] md:p-5"
        >
          <LineArt icon={s.icon} a={s.a} b={s.b} className="mx-auto max-sm:origin-top max-sm:scale-[0.85] max-sm:-mb-3" />
          <span className="mt-4 block">
            <b className="block text-[16px] font-extrabold tracking-tight">{s.title}</b>
            <small className="block truncate text-[12.5px] text-faint">{s.sub}</small>
          </span>
        </button>
      ))}
    </>
  )
}

// ---------- Notifications ----------

export function NotificationsPanel() {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const { data } = useQuery({ queryKey: ['notifications'], queryFn: () => get<{ items: Notification[]; unread: number }>('/notifications'), refetchInterval: 120_000 })
  const readAll = useMutation({ mutationFn: () => post('/notifications/read'), onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }), onError: errMsg })
  const items = (data?.items || []).slice(0, 3)
  return (
    <Panel title="Notifications" actions={!!data?.unread && <button className="flex items-center gap-1 text-[13px] font-bold text-faint hover:text-fg" onClick={() => readAll.mutate()}><Check className="h-4 w-4" /> Mark all read</button>}>
      {!items.length ? (
        <p className="py-10 text-center text-[13px] text-faint">You’re all caught up.</p>
      ) : (
        <ul className="space-y-3">
          {items.map((n, i) => (
            <li key={n.id}>
              <button
                onClick={() => { post(`/notifications/${n.id}/read`).then(() => qc.invalidateQueries({ queryKey: ['notifications'] })); if (n.link) navigate(n.link) }}
                className={cn('w-full rounded-[20px] p-4 text-left transition', i === 0 ? 'bg-surface shadow-[0_14px_34px_rgba(76,74,180,0.14)] ring-1 ring-[var(--border)]' : 'bg-s2 hover:bg-hover')}
              >
                <span className="flex items-center gap-2">
                  <b className="min-w-0 flex-1 truncate text-[14.5px]">{n.title}</b>
                  {!n.readAt && <span className="h-2 w-2 shrink-0 rounded-full bg-ok" aria-label="Unread" />}
                </span>
                {n.body && <span className="mt-0.5 line-clamp-2 block text-[12.5px] text-dim [overflow-wrap:anywhere]">{n.body}</span>}
                <span className="mt-2 flex items-center gap-1.5 text-[11.5px] font-semibold text-faint"><CalendarClock className="h-3.5 w-3.5" /> {ago(n.createdAt)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}

// ---------- Assignments (open to-dos given to me, then the most urgent) ----------

function useDay(date: string, enabled = true) {
  return useQuery({ queryKey: ['tasks', 'day', date, ''], queryFn: () => get<DayView>(`/tasks${qs({ date })}`), enabled })
}

export function AssignmentsPanel() {
  const me = useAuth((s) => s.profile?.user.id)
  const can = useCan()
  const openQuick = useUi((s) => s.openQuick)
  const today = ymd()
  const { data } = useDay(today, can('tasks.view'))
  const rank = { High: 0, Normal: 1, Low: 2 }
  const open = (data?.items || []).filter((t) => !t.done)
  const list = [...open].sort((a, b) => Number(a.createdBy === me) - Number(b.createdBy === me) || rank[a.priority] - rank[b.priority]).slice(0, 2)
  return (
    <Panel title="Assignments" actions={<Link to="/todo" className="flex items-center gap-1 text-[13px] font-bold text-faint hover:text-fg"><Pencil className="h-3.5 w-3.5" /> Open to-do</Link>}>
      <ul className="space-y-3">
        {list.map((t) => (
          <li key={t.id} className="rounded-[20px] bg-surface p-4 shadow-[0_10px_28px_rgba(76,74,180,0.1)] ring-1 ring-[var(--border)]">
            <div className="flex items-center gap-2 text-[12.5px]">
              {t.related ? <span className="truncate font-bold text-accent">{t.related.label}</span> : <span className="font-bold text-accent">{t.type}</span>}
              <span className="font-semibold text-dim">{t.createdBy && t.createdBy !== me ? 'Assigned to you' : 'Yours'}</span>
              <MoreHorizontal className="ml-auto h-4 w-4 text-faint" aria-hidden />
            </div>
            <div className="mt-2 flex items-start gap-3">
              <b className="min-w-0 flex-1 text-[15px] leading-snug [overflow-wrap:anywhere]">{t.title}</b>
              <Badge tone={PRIORITY_TONE[t.priority]}>{t.priority}</Badge>
            </div>
            <div className="mt-3 flex items-center gap-2">
              <span className="rounded-lg bg-ok px-2.5 py-1 text-[11.5px] font-bold text-white">{t.type}</span>
              <span className={cn('text-[12px] font-semibold', t.date < today ? 'text-bad' : 'text-dim')}>{t.date < today ? `Overdue since ${fmtYmd(t.date)}` : time12(t.time)}</span>
              {assigneeName(t) && <span className="ml-auto flex items-center gap-1.5 text-[12px] text-dim">{assigneeName(t)} <Avatar name={assigneeName(t)} size="sm" /></span>}
            </div>
          </li>
        ))}
        {!list.length && <li className="rounded-[20px] bg-s2 px-4 py-6 text-center text-[13px] text-faint">Nothing open for today.</li>}
      </ul>
      {can('tasks.create') && (
        <button onClick={() => openQuick('task')} className="dash-box mt-3 flex h-14 w-full items-center justify-center gap-2.5 rounded-[18px] text-[13.5px] font-bold transition hover:border-accent/60">
          <span className="grid h-6 w-6 place-items-center rounded-lg bg-accent text-white"><Plus className="h-4 w-4" /></span> Add new assignment
        </button>
      )}
    </Panel>
  )
}

// ---------- Week calendar with the day's timed items ----------

export function WeekCalendar() {
  const can = useCan()
  const today = ymd()
  const [sel, setSel] = useState(today)
  const dow = (new Date(`${sel}T12:00:00Z`).getUTCDay() + 6) % 7
  const monday = addDays(sel, -dow)
  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i))
  const month = new Date(`${sel}T12:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
  const counts = useQuery({ queryKey: ['tasks', 'days', days[0], days[6]], queryFn: () => get<Record<string, { n: number; open: number }>>(`/tasks/days${qs({ from: days[0], to: days[6] })}`), enabled: can('tasks.view') })
  const { data } = useDay(sel, can('tasks.view'))
  const items = (data?.items || []).filter((t) => t.date === sel).sort((a, b) => (a.time || '99').localeCompare(b.time || '99')).slice(0, 4)
  const nav = (n: number) => setSel(addDays(sel, n))
  return (
    <Panel
      title={month}
      actions={
        <div className="flex gap-1">
          <button onClick={() => nav(-7)} className="grid h-7 w-7 place-items-center rounded-full bg-s2 text-dim hover:bg-hover" aria-label="Previous week"><ChevronLeft className="h-4 w-4" /></button>
          <button onClick={() => nav(7)} className="grid h-7 w-7 place-items-center rounded-full bg-s2 text-dim hover:bg-hover" aria-label="Next week"><ChevronRight className="h-4 w-4" /></button>
        </div>
      }
    >
      <div className="grid grid-cols-7 gap-1 text-center" role="group" aria-label="Choose a day">
        {days.map((d) => {
          const date = new Date(`${d}T12:00:00Z`)
          const on = d === sel
          const busy = counts.data?.[d]?.open
          return (
            <button key={d} onClick={() => setSel(d)} aria-pressed={on} aria-label={date.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })} className="flex flex-col items-center gap-1.5 rounded-xl py-1">
              <span className="text-[11.5px] font-semibold text-faint">{date.toLocaleDateString('en-IN', { weekday: 'short', timeZone: 'UTC' })}</span>
              <span className={cn('grid h-9 w-9 place-items-center rounded-full text-[14px] font-extrabold transition', on ? 'bg-accent text-white shadow-[0_8px_18px_color-mix(in_srgb,var(--accent)_40%,transparent)]' : d === today ? 'text-accent' : 'hover:bg-s2')}>{date.getUTCDate()}</span>
              <span className={cn('h-1.5 w-1.5 rounded-full', busy ? 'bg-accent/60' : 'bg-transparent')} />
            </button>
          )
        })}
      </div>
      <ul className="mt-3 space-y-1">
        {items.map((t) => {
          const I = TYPE_ICON[t.type] || CheckSquare
          return (
            <li key={t.id}>
              <p className="flex items-center gap-3 py-1.5 text-[13px] font-bold">
                {time12(t.time)} <span className="h-px flex-1 border-t border-dashed border-line" />
              </p>
              <Link to={`/todo?date=${sel}`} className="flex items-center gap-3 rounded-2xl px-1 py-1.5 hover:bg-s2">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-s2 text-dim"><I className="h-4 w-4" /></span>
                <span className="min-w-0 flex-1">
                  <b className={cn('block truncate text-[14px]', t.done && 'text-faint line-through')}>{t.title}</b>
                  <small className="flex items-center gap-1.5 truncate text-[11.5px] text-faint">{t.type}{t.related && <><span className="h-1 w-1 rounded-full bg-bad" />{t.related.label}</>}</small>
                </span>
              </Link>
            </li>
          )
        })}
        {!items.length && <li className="py-6 text-center text-[13px] text-faint">Nothing scheduled on this day.</li>}
      </ul>
    </Panel>
  )
}

// ---------- Today's tasks ----------

export function TodayTasks() {
  const can = useCan()
  const qc = useQueryClient()
  const today = ymd()
  const { data } = useDay(today, can('tasks.view'))
  const items = (data?.items || []).slice(0, 5)
  const people = [...new Map(items.map((t) => [assigneeName(t), t])).keys()].filter(Boolean).slice(0, 4)
  const toggle = useMutation({
    mutationFn: (t: Task) => patch(`/tasks/${t.id}`, { done: !t.done }),
    onSuccess: (_r, t) => { qc.invalidateQueries({ queryKey: ['tasks'] }); if (!t.done) toast.success('Marked done') },
    onError: errMsg,
  })
  return (
    <Panel
      title={<span className="flex items-center gap-3">Today tasks <span className="flex -space-x-2">{people.map((p) => <Avatar key={p} name={p} size="sm" className="ring-2 ring-[var(--surface)]" />)}</span></span>}
      actions={<Link to="/todo" className="flex items-center gap-1 text-[13px] font-bold text-faint hover:text-fg"><Pencil className="h-3.5 w-3.5" /> Edit</Link>}
    >
      <ul className="space-y-2">
        {items.map((t, i) => {
          const overdue = !t.done && t.date < today
          return (
            <li key={t.id} className={cn('grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 rounded-[18px] px-4 py-3 sm:grid-cols-[auto_minmax(0,1.4fr)_minmax(0,0.8fr)_auto]', i === 0 ? 'bg-surface shadow-[0_12px_30px_rgba(76,74,180,0.12)] ring-1 ring-[var(--border)]' : 'hover:bg-s2')}>
              <input type="checkbox" checked={t.done} onChange={() => toggle.mutate(t)} className="h-[18px] w-[18px] cursor-pointer accent-[var(--accent)]" aria-label={`${t.done ? 'Reopen' : 'Done'}: ${t.title}`} />
              <span className="min-w-0">
                <b className={cn('block truncate text-[14px]', t.done && 'text-faint line-through')}>{t.title}</b>
                <small className={cn('text-[11.5px]', overdue ? 'font-bold text-bad' : 'text-faint')}>{overdue ? `Overdue since ${fmtYmd(t.date)}` : time12(t.time)}</small>
              </span>
              <span className="hidden min-w-0 sm:block">
                <small className="block text-[11px] text-faint">Type</small>
                <b className="block truncate text-[12.5px]">{t.type}{t.related ? ` · ${t.related.label}` : ''}</b>
              </span>
              <Badge tone={PRIORITY_TONE[t.priority]}>{t.priority}</Badge>
            </li>
          )
        })}
        {!items.length && <li className="py-8 text-center text-[13px] text-faint">No to-dos for today.</li>}
      </ul>
    </Panel>
  )
}

// ---------- Violet call-to-action card ----------

export function PromoCard() {
  const profile = useAuth((s) => s.profile)
  const navigate = useNavigate()
  const installEvent = usePwa((s) => s.installEvent)
  const s = profile?.subscription
  const admin = profile?.permissions.includes('settings.manage') && profile.platformRole !== 'superadmin'
  let card: { title: string; body: string; cta: string; icon: typeof Gift; go: () => void } | null = null
  if (admin && s && (s.kind === 'trial' || s.kind === 'free' || (s.daysLeft != null && s.daysLeft <= 14))) {
    card = { title: s.kind === 'paid' ? 'Renew your plan' : 'Choose your plan', body: 'Keep leads, service, GST billing and field sales on for your whole team.', cta: 'See plans', icon: Gift, go: () => navigate('/plan?renew=1') }
  } else if (installEvent) {
    card = { title: 'Get the app', body: 'Install it on this phone or computer: quicker to open, with notifications.', cta: 'Install', icon: Download, go: () => promptInstall() }
  } else if (profile?.permissions.includes('tasks.create')) {
    card = { title: 'Speak a reminder', body: 'Say it in English, Tamil or Hindi — it lands on your to-do list with the time.', cta: 'Try it', icon: Mic, go: () => navigate('/todo') }
  }
  if (!card) return null
  const I = card.icon
  return (
    <div className="flex flex-col items-center justify-between rounded-[26px] bg-accent p-6 text-center text-white shadow-[0_20px_44px_color-mix(in_srgb,var(--accent)_38%,transparent)]">
      <span className="relative mt-2 grid h-24 w-24 place-items-center" aria-hidden>
        <span className="absolute inset-0 rotate-6 rounded-[28px] border-2 border-white/40" />
        <span className="grid h-20 w-20 place-items-center rounded-[24px] border-2 border-[#17173c] bg-white text-[#17173c] shadow-[4px_4px_0_#17173c]"><I className="h-9 w-9" strokeWidth={1.6} /></span>
      </span>
      <div className="my-4">
        <b className="block text-[22px] font-extrabold tracking-tight">{card.title}</b>
        <p className="mt-2 text-[13px] leading-relaxed text-white/85">{card.body}</p>
      </div>
      <Button variant="dark" onClick={card.go}>{card.cta}</Button>
    </div>
  )
}

// ---------- Progress rings ----------

export function Ring({ value, label }: { value: number; label: string }) {
  const v = Math.max(0, Math.min(100, Math.round(value)))
  const r = 26, c = 2 * Math.PI * r
  return (
    <svg width="60" height="60" viewBox="0 0 68 68" role="img" aria-label={`${label}: ${v}%`} className="shrink-0">
      <circle cx="34" cy="34" r={r} fill="none" stroke="var(--s2)" strokeWidth="6" />
      <circle cx="34" cy="34" r={r} fill="none" stroke="var(--accent)" strokeWidth="6" strokeLinecap="round" strokeDasharray={`${(v / 100) * c} ${c}`} transform="rotate(-90 34 34)" />
      <text x="34" y="38.5" textAnchor="middle" fontSize="13.5" fontWeight="800" fill="var(--text)">{v}%</text>
    </svg>
  )
}

export function RingCard({ kicker, title, value, note, to, action }: { kicker: string; title: string; value: number; note: string; to?: string; action?: string }) {
  return (
    <div className="rounded-[26px] border border-card-line bg-surface p-5 shadow-panel">
      <div className="flex items-center gap-3">
        <Ring value={value} label={title} />
        <div className="min-w-0">
          <small className="block text-[10.5px] font-extrabold uppercase tracking-wider text-accent">{kicker}</small>
          <b className="block text-[15px] leading-tight">{title}</b>
        </div>
      </div>
      <div className="mt-3 flex items-end gap-2">
        <p className="min-w-0 flex-1 text-[11.5px] leading-snug text-faint">{note}</p>
        {to && <Link to={to} className="shrink-0 rounded-lg bg-accent px-3 py-1.5 text-[12px] font-bold text-white hover:brightness-110">{action || 'Open'}</Link>}
      </div>
    </div>
  )
}

// ---------- Next meeting ----------

export function NextMeeting({ meetings }: { meetings: { id: string; title: string; time?: string; type: string }[] }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const openQuick = useUi((s) => s.openQuick)
  const can = useCan()
  const now = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })
  const next = meetings.find((m) => !m.time || m.time >= now) || meetings[0]
  const done = useMutation({
    mutationFn: (id: string) => patch(`/tasks/${id}`, { done: true }),
    onSuccess: () => { toast.success('Marked done'); qc.invalidateQueries({ queryKey: ['dashboard'] }); qc.invalidateQueries({ queryKey: ['tasks'] }) },
    onError: errMsg,
  })
  return (
    <div className="rounded-[26px] border border-card-line bg-surface p-5 shadow-panel md:p-6">
      <div className="flex items-center gap-2">
        <h3 className="flex-1 text-[19px] font-extrabold tracking-tight">{next ? next.title : 'Meetings today'}</h3>
        <Link to="/todo" className="flex items-center gap-1 text-[13px] font-bold text-faint hover:text-fg"><Pencil className="h-3.5 w-3.5" /> Edit</Link>
      </div>
      <p className="mt-1 flex items-center gap-1.5 text-[12px] font-semibold text-faint"><span className="h-2.5 w-2.5 rounded-full bg-accent/70" />{next ? `Today at ${time12(next.time)} · ${next.type}` : 'Nothing scheduled'}</p>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 text-[13px] text-dim">{meetings.length > 1 ? `${meetings.length - 1} more call(s) or meeting(s) today.` : next ? 'Your next call or meeting.' : 'Plan a call or meeting for today.'}</p>
        {next ? (
          <>
            <Button variant="secondary" onClick={() => navigate(`/todo?date=${ymd()}`)}>Reschedule</Button>
            <Button onClick={() => done.mutate(next.id)} loading={done.isPending}>Mark done</Button>
          </>
        ) : can('tasks.create') ? (
          <Button onClick={() => openQuick('task')}><Plus className="h-4 w-4" /> Plan one</Button>
        ) : null}
      </div>
    </div>
  )
}
