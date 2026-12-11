import { useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  Bell, CalendarClock, Check, CheckSquare, ChevronLeft, ChevronRight, ClipboardList, Download, ExternalLink, FileText, Fingerprint, Gift, ListTodo, MessageSquare, Mic, MoreHorizontal, Pencil, Phone, Plus, Target, Users, Wrench,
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
import { Dialog } from '@/components/ui/dialog'
import { Field, Input } from '@/components/ui/form'
import { allowed } from '@/components/layout/nav'
import { errMsg } from '../shared'
import { TaskForm } from '../tasks/TaskForm'
import { SpeakReminder } from '../tasks/SpeakReminder'
import { useLeadSheet } from '../leads/sheet-store'
import { useTicketSheet } from '../services/sheet-store'

type Quick = NonNullable<ReturnType<typeof useUi.getState>['quick']>

const time12 = (t?: string) => {
  if (!t) return 'Any time'
  const [h, m] = t.split(':').map(Number)
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}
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

/** The greeting. With MangoFlo Guide loaded: "Good morning", designation and date, and Start my day. */
export function Hero({ sub, greet = 'Hi', meta, actions }: { sub: ReactNode; greet?: string; meta?: ReactNode; actions?: ReactNode }) {
  const profile = useAuth((s) => s.profile)
  const first = profile?.user.name.split(' ')[0]
  return (
    <div className="flex min-w-0 flex-col justify-center py-2">
      {meta && <p className="mb-2 text-[12.5px] font-bold text-faint">{meta}</p>}
      <h1 className="text-[30px] font-extrabold leading-[1.15] tracking-tight md:text-[38px]">
        {greet}, {first}!{' '}
        <span className="block">What are your plans for today?</span>
      </h1>
      <p className="mt-3 max-w-md text-[15px] leading-relaxed text-dim">{sub}</p>
      {actions && <div className="mt-4 flex flex-wrap gap-2">{actions}</div>}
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

// ---------- My day: the signed-in person's own to-dos (the To-do page's "My list") ----------

type MyDay = { date: string; today: string; items: Task[] }
const refOf = (v: Task['assigneeId'] | Task['createdBy']) => (typeof v === 'object' && v ? v : null)
const RANK = { High: 0, Normal: 1, Low: 2 } as const
const byTime = (a: Task, b: Task) => (a.time || '99').localeCompare(b.time || '99')

/** One day of the caller's own to-dos. Today also carries open to-dos from earlier days (overdue). */
function useMyDay(date: string, enabled = true) {
  return useQuery({ queryKey: ['tasks', 'day', date, 'me'], queryFn: () => get<MyDay>(`/tasks${qs({ date, userId: 'me' })}`), enabled })
}

/** Done / move / reschedule a to-do, then refresh every list and the dashboard numbers. */
function useTaskUpdate() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ t, body }: { t: Task; body: Partial<Pick<Task, 'done' | 'date' | 'time'>>; msg: string }) => patch(`/tasks/${t.id}`, body),
    onSuccess: (_r, v) => {
      toast.success(v.msg)
      qc.invalidateQueries({ queryKey: ['tasks'] })
      qc.invalidateQueries({ queryKey: ['dashboard'] })
    },
    onError: errMsg,
  })
}

/**
 * Opening a to-do goes where the work is: its lead or ticket in the side panel, its customer's page,
 * or otherwise the to-do itself in the editor.
 */
function useOpenTask(edit: (t: Task) => void) {
  const profile = useAuth((s) => s.profile)
  const navigate = useNavigate()
  return {
    target: (t: Task) => {
      const r = t.related
      if (r?.kind === 'lead' && allowed(profile, { perm: 'leads.view', feature: 'leads' })) return 'Open lead'
      if (r?.kind === 'service' && allowed(profile, { perm: 'services.view', feature: 'service' })) return 'Open ticket'
      if (r?.kind === 'customer' && allowed(profile, { perm: 'customers.view' })) return 'Open customer'
      return null
    },
    open: (t: Task) => {
      const r = t.related
      if (r?.kind === 'lead' && allowed(profile, { perm: 'leads.view', feature: 'leads' })) return useLeadSheet.getState().open(r.id)
      if (r?.kind === 'service' && allowed(profile, { perm: 'services.view', feature: 'service' })) return useTicketSheet.getState().open(r.id)
      if (r?.kind === 'customer' && allowed(profile, { perm: 'customers.view' })) return navigate(`/customers/${r.id}`)
      edit(t)
    },
  }
}

/** The to-do editor (same form as the To-do page), opened from any dashboard card. */
function useEditor() {
  const [task, setTask] = useState<Task | null>(null)
  return { edit: setTask, editor: task && <TaskForm open onOpenChange={(o) => !o && setTask(null)} task={task} /> }
}

/** The "…" menu on a to-do: mark done, move to tomorrow, reschedule, edit, open what it is about. */
function TaskMenu({ t, onEdit, onReschedule, opener }: { t: Task; onEdit: () => void; onReschedule: () => void; opener: ReturnType<typeof useOpenTask> }) {
  const can = useCan()
  const navigate = useNavigate()
  const update = useTaskUpdate()
  const tomorrow = addDays(ymd(), 1)
  const go = opener.target(t)
  return (
    <Menu>
      <MenuTrigger asChild>
        <button type="button" aria-label={`More for “${t.title}”`} className="-my-1 ml-auto grid h-8 w-8 shrink-0 place-items-center rounded-full text-faint transition hover:bg-s2 hover:text-fg">
          <MoreHorizontal className="h-4 w-4" />
        </button>
      </MenuTrigger>
      <MenuContent>
        {can('tasks.edit') && !t.done && <MenuItem onSelect={() => update.mutate({ t, body: { done: true }, msg: 'Marked done' })}><Check className="h-4 w-4" /> Mark done</MenuItem>}
        {can('tasks.edit') && !t.done && t.date <= ymd() && <MenuItem onSelect={() => update.mutate({ t, body: { date: tomorrow }, msg: 'Moved to tomorrow' })}><CalendarClock className="h-4 w-4" /> Move to tomorrow</MenuItem>}
        {can('tasks.edit') && <MenuItem onSelect={onReschedule}><CalendarClock className="h-4 w-4" /> Reschedule…</MenuItem>}
        {can('tasks.edit') && <MenuItem onSelect={onEdit}><Pencil className="h-4 w-4" /> Edit</MenuItem>}
        {go && <MenuItem onSelect={() => opener.open(t)}><ExternalLink className="h-4 w-4" /> {go}</MenuItem>}
        <MenuItem onSelect={() => navigate(`/todo?date=${t.date}`)}><ListTodo className="h-4 w-4" /> Show in to-do list</MenuItem>
      </MenuContent>
    </Menu>
  )
}

/** Pick a new day and time for a to-do (calls and meetings mostly). */
function RescheduleDialog({ t, onClose }: { t: Task; onClose: () => void }) {
  const update = useTaskUpdate()
  const today = ymd()
  const [date, setDate] = useState(t.date < today ? today : t.date)
  const [time, setTime] = useState(t.time || '')
  const same = date === t.date && time === (t.time || '')
  const save = () => update.mutate({ t, body: { date, ...(time ? { time } : {}) }, msg: `Moved to ${fmtYmd(date)}${time ? ` · ${time12(time)}` : ''}` }, { onSuccess: onClose })
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Reschedule"
      description={t.title}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!date || same} loading={update.isPending} onClick={save}>Save</Button></>}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Day"><Input type="date" value={date} min={today} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Time" hint={t.time ? undefined : 'Optional'}><Input type="time" value={time} onChange={(e) => setTime(e.target.value)} /></Field>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        {[['Today', today], ['Tomorrow', addDays(today, 1)], ['Next week', addDays(today, 7)]].map(([l, d]) => (
          <button key={l} type="button" onClick={() => setDate(d)} aria-pressed={date === d} className={cn('rounded-full border px-3 py-1 text-xs font-bold transition', date === d ? 'border-accent bg-tint text-accent' : 'border-line text-dim hover:bg-hover')}>{l}</button>
        ))}
      </div>
    </Dialog>
  )
}

/** Shared state for the editor and the reschedule dialog of one card. */
function useTaskDialogs() {
  const { edit, editor } = useEditor()
  const [moving, setMoving] = useState<Task | null>(null)
  const opener = useOpenTask(edit)
  return { edit, opener, reschedule: setMoving, dialogs: <>{editor}{moving && <RescheduleDialog t={moving} onClose={() => setMoving(null)} />}</> }
}

const whenText = (t: Task, today: string) => (t.date < today ? `Overdue since ${fmtYmd(t.date)}` : t.date > today ? `${fmtYmd(t.date)} · ${time12(t.time)}` : time12(t.time))

// ---------- Assignments (my open to-dos: the ones others gave me first, then the most urgent) ----------

export function AssignmentsPanel() {
  const me = useAuth((s) => s.profile?.user.id)
  const can = useCan()
  const openQuick = useUi((s) => s.openQuick)
  const today = ymd()
  const { data, isLoading } = useMyDay(today, can('tasks.view'))
  const d = useTaskDialogs()
  const given = (t: Task) => { const c = refOf(t.createdBy); return c && c.id !== me ? c : null }
  const open = (data?.items || []).filter((t) => !t.done)
  const list = [...open].sort((a, b) => Number(!!given(b)) - Number(!!given(a)) || RANK[a.priority] - RANK[b.priority] || byTime(a, b)).slice(0, 2)
  return (
    <Panel title="Assignments" actions={<Link to="/todo" className="flex items-center gap-1 text-[13px] font-bold text-faint hover:text-fg"><Pencil className="h-3.5 w-3.5" /> Open to-do</Link>}>
      <ul className="space-y-3">
        {list.map((t) => {
          const from = given(t)
          return (
            <li key={t.id} className="rounded-[20px] bg-surface p-4 shadow-[0_10px_28px_rgba(76,74,180,0.1)] ring-1 ring-[var(--border)]">
              <div className="flex items-center gap-2 text-[12.5px]">
                {t.related ? <span className="min-w-0 truncate font-bold text-accent">{t.related.label}</span> : <span className="font-bold text-accent">{t.type}</span>}
                <span className="shrink-0 font-semibold text-dim">{from ? 'Assigned to you' : 'Yours'}</span>
                <TaskMenu t={t} onEdit={() => d.edit(t)} onReschedule={() => d.reschedule(t)} opener={d.opener} />
              </div>
              <button type="button" onClick={() => d.opener.open(t)} className="mt-2 flex w-full items-start gap-3 text-left">
                <b className="min-w-0 flex-1 text-[15px] leading-snug hover:text-accent [overflow-wrap:anywhere]">{t.title}</b>
                <Badge tone={PRIORITY_TONE[t.priority]}>{t.priority}</Badge>
              </button>
              <div className="mt-3 flex items-center gap-2">
                <span className="rounded-lg bg-ok px-2.5 py-1 text-[11.5px] font-bold text-white">{t.type}</span>
                <span className={cn('text-[12px] font-semibold', t.date < today ? 'text-bad' : 'text-dim')}>{whenText(t, today)}</span>
                {from && <span className="ml-auto flex min-w-0 items-center gap-1.5 text-[12px] text-dim" title={`Given to you by ${from.name}`}><span className="truncate">from {from.name}</span> <Avatar name={from.name} size="sm" /></span>}
              </div>
            </li>
          )
        })}
        {!list.length && <li className="rounded-[20px] bg-s2 px-4 py-6 text-center text-[13px] text-faint">{isLoading ? 'Loading…' : 'Nothing open for today.'}</li>}
      </ul>
      {open.length > list.length && <Link to="/todo" className="mt-3 block text-center text-[12.5px] font-bold text-accent hover:underline">+{open.length - list.length} more open on your to-do list</Link>}
      {can('tasks.create') && (
        <button onClick={() => openQuick('task')} className="dash-box mt-3 flex h-14 w-full items-center justify-center gap-2.5 rounded-[18px] text-[13.5px] font-bold transition hover:border-accent/60">
          <span className="grid h-6 w-6 place-items-center rounded-lg bg-accent text-white"><Plus className="h-4 w-4" /></span> Add new assignment
        </button>
      )}
      {d.dialogs}
    </Panel>
  )
}

// ---------- Week calendar with the day's items ----------

const CAL_MAX = 5

export function WeekCalendar() {
  const can = useCan()
  const today = ymd()
  const [sel, setSel] = useState(today)
  const dow = (new Date(`${sel}T12:00:00Z`).getUTCDay() + 6) % 7
  const monday = addDays(sel, -dow)
  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i))
  const month = new Date(`${sel}T12:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
  const counts = useQuery({ queryKey: ['tasks', 'days', days[0], days[6], 'me'], queryFn: () => get<Record<string, { n: number; open: number }>>(`/tasks/days${qs({ from: days[0], to: days[6], userId: 'me' })}`), enabled: can('tasks.view') })
  const { data, isLoading } = useMyDay(sel, can('tasks.view'))
  const d = useTaskDialogs()
  // Open items first in time order (any-time ones after the timed ones), then the finished ones.
  const all = (data?.items || []).filter((t) => t.date === sel).sort((a, b) => Number(a.done) - Number(b.done) || byTime(a, b))
  const items = all.slice(0, CAL_MAX)
  const nav = (n: number) => setSel(addDays(sel, n))
  return (
    <Panel
      title={month}
      actions={
        <div className="flex gap-1">
          {sel !== today && <button onClick={() => setSel(today)} className="h-7 rounded-full bg-s2 px-2.5 text-[11.5px] font-bold text-accent hover:bg-hover">Today</button>}
          <button onClick={() => nav(-7)} className="grid h-7 w-7 place-items-center rounded-full bg-s2 text-dim hover:bg-hover" aria-label="Previous week"><ChevronLeft className="h-4 w-4" /></button>
          <button onClick={() => nav(7)} className="grid h-7 w-7 place-items-center rounded-full bg-s2 text-dim hover:bg-hover" aria-label="Next week"><ChevronRight className="h-4 w-4" /></button>
        </div>
      }
    >
      <div className="grid grid-cols-7 gap-1 text-center" role="group" aria-label="Choose a day">
        {days.map((day) => {
          const date = new Date(`${day}T12:00:00Z`)
          const on = day === sel
          const c = counts.data?.[day]
          return (
            <button
              key={day}
              onClick={() => setSel(day)}
              aria-pressed={on}
              aria-label={`${date.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })}${c?.open ? `, ${c.open} open` : ''}`}
              className="flex flex-col items-center gap-1.5 rounded-xl py-1"
            >
              <span className="text-[11.5px] font-semibold text-faint">{date.toLocaleDateString('en-IN', { weekday: 'short', timeZone: 'UTC' })}</span>
              <span className={cn('grid h-9 w-9 place-items-center rounded-full text-[14px] font-extrabold transition', on ? 'bg-accent text-white shadow-[0_8px_18px_color-mix(in_srgb,var(--accent)_40%,transparent)]' : day === today ? 'text-accent ring-1 ring-accent/40' : 'hover:bg-s2')}>{date.getUTCDate()}</span>
              <span className={cn('h-1.5 w-1.5 rounded-full', c?.open ? 'bg-accent/60' : c?.n ? 'bg-line' : 'bg-transparent')} />
            </button>
          )
        })}
      </div>
      <ul className="mt-3 space-y-1">
        {items.map((t, i) => {
          const I = TYPE_ICON[t.type] || CheckSquare
          const head = i === 0 || items[i - 1].done !== t.done || (items[i - 1].time || '') !== (t.time || '')
          return (
            <li key={t.id}>
              {head && (
                <p className="flex items-center gap-3 py-1.5 text-[13px] font-bold">
                  {t.done ? 'Done' : time12(t.time)} <span className="h-px flex-1 border-t border-dashed border-line" />
                </p>
              )}
              <div className="flex items-center gap-1">
                <button type="button" onClick={() => d.opener.open(t)} className="flex min-w-0 flex-1 items-center gap-3 rounded-2xl px-1 py-1.5 text-left hover:bg-s2">
                  <span className={cn('grid h-9 w-9 shrink-0 place-items-center rounded-xl', t.done ? 'bg-ok-d text-ok' : 'bg-s2 text-dim')}>{t.done ? <Check className="h-4 w-4" /> : <I className="h-4 w-4" />}</span>
                  <span className="min-w-0 flex-1">
                    <b className={cn('block truncate text-[14px]', t.done && 'font-semibold text-faint line-through')}>{t.title}</b>
                    <small className="flex items-center gap-1.5 truncate text-[11.5px] text-faint">{t.type}{t.related && <><span className="h-1 w-1 shrink-0 rounded-full bg-accent/60" /><span className="truncate">{t.related.label}</span></>}</small>
                  </span>
                </button>
                <TaskMenu t={t} onEdit={() => d.edit(t)} onReschedule={() => d.reschedule(t)} opener={d.opener} />
              </div>
            </li>
          )
        })}
        {!items.length && <li className="py-6 text-center text-[13px] text-faint">{isLoading ? 'Loading…' : 'Nothing on your list this day.'}</li>}
      </ul>
      {all.length > items.length && <Link to={`/todo?date=${sel}`} className="mt-2 block text-center text-[12.5px] font-bold text-accent hover:underline">+{all.length - items.length} more on {sel === today ? 'today' : fmtYmd(sel)}</Link>}
      {d.dialogs}
    </Panel>
  )
}

// ---------- Today's tasks (mine, overdue ones included) ----------

const TODAY_MAX = 5

export function TodayTasks() {
  const can = useCan()
  const me = useAuth((s) => s.profile?.user.id)
  const update = useTaskUpdate()
  const today = ymd()
  const { data, isLoading } = useMyDay(today, can('tasks.view'))
  const d = useTaskDialogs()
  const all = data?.items || []
  const items = all.slice(0, TODAY_MAX)
  const left = all.filter((t) => !t.done).length
  // The people who gave me today's to-dos.
  const givers = [...new Map(all.map((t) => refOf(t.createdBy)).filter((c): c is NonNullable<typeof c> => !!c && c.id !== me).map((c) => [c.id, c.name])).values()].slice(0, 4)
  return (
    <Panel
      title={
        <span className="flex items-center gap-3">
          Today tasks
          {givers.length > 0 && <span className="flex -space-x-2" title={`From ${givers.join(', ')}`}>{givers.map((p) => <Avatar key={p} name={p} size="sm" className="ring-2 ring-[var(--surface)]" />)}</span>}
          {all.length > 0 && <span className="text-[12.5px] font-bold text-faint">{all.length - left}/{all.length} done</span>}
        </span>
      }
      actions={<Link to="/todo" className="flex items-center gap-1 text-[13px] font-bold text-faint hover:text-fg"><Pencil className="h-3.5 w-3.5" /> Edit</Link>}
    >
      <ul className="space-y-2">
        {items.map((t, i) => {
          const overdue = !t.done && t.date < today
          return (
            <li key={t.id} className={cn('grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 rounded-[18px] px-4 py-3 sm:grid-cols-[auto_minmax(0,1.4fr)_minmax(0,0.8fr)_auto]', i === 0 ? 'bg-surface shadow-[0_12px_30px_rgba(76,74,180,0.12)] ring-1 ring-[var(--border)]' : 'hover:bg-s2')}>
              <input
                type="checkbox"
                checked={t.done}
                disabled={!can('tasks.edit') || update.isPending}
                onChange={() => update.mutate({ t, body: { done: !t.done }, msg: t.done ? 'Reopened' : 'Marked done' })}
                className="h-[18px] w-[18px] cursor-pointer accent-[var(--accent)] disabled:cursor-default"
                aria-label={`${t.done ? 'Reopen' : 'Done'}: ${t.title}`}
              />
              <button type="button" onClick={() => d.opener.open(t)} className="min-w-0 text-left">
                <b className={cn('block truncate text-[14px] hover:text-accent', t.done && 'text-faint line-through')}>{t.title}</b>
                <small className={cn('text-[11.5px]', overdue ? 'font-bold text-bad' : 'text-faint')}>{overdue ? `Overdue since ${fmtYmd(t.date)}` : time12(t.time)}</small>
              </button>
              <span className="hidden min-w-0 sm:block">
                <small className="block text-[11px] text-faint">Type</small>
                <b className="block truncate text-[12.5px]">{t.type}{t.related ? ` · ${t.related.label}` : ''}</b>
              </span>
              <Badge tone={PRIORITY_TONE[t.priority]}>{t.priority}</Badge>
            </li>
          )
        })}
        {!items.length && <li className="py-8 text-center text-[13px] text-faint">{isLoading ? 'Loading…' : 'No to-dos for today.'}</li>}
      </ul>
      {all.length > items.length && <Link to="/todo" className="mt-3 block text-center text-[12.5px] font-bold text-accent hover:underline">+{all.length - items.length} more on your to-do list</Link>}
      {d.dialogs}
    </Panel>
  )
}

// ---------- Violet call-to-action card ----------

export function PromoCard() {
  const profile = useAuth((s) => s.profile)
  const navigate = useNavigate()
  const installEvent = usePwa((s) => s.installEvent)
  const [speak, setSpeak] = useState(false)
  const s = profile?.subscription
  const admin = profile?.permissions.includes('settings.manage') && profile.platformRole !== 'superadmin' && profile.plans !== false
  let card: { title: string; body: string; cta: string; icon: typeof Gift; go: () => void } | null = null
  if (admin && s && (s.kind === 'trial' || s.kind === 'free' || (s.daysLeft != null && s.daysLeft <= 14))) {
    card = { title: s.kind === 'paid' ? 'Renew your plan' : 'Choose your plan', body: 'Keep leads, service, GST billing and field sales on for your whole team.', cta: 'See plans', icon: Gift, go: () => navigate('/plan?renew=1') }
  } else if (installEvent) {
    card = { title: 'Get the app', body: 'Install it on this phone or computer: quicker to open, with notifications.', cta: 'Install', icon: Download, go: () => promptInstall() }
  } else if (profile?.permissions.includes('tasks.create')) {
    card = { title: 'Speak a reminder', body: 'Say it in English, Tamil or Hindi — it lands on your to-do list with the time.', cta: 'Try it', icon: Mic, go: () => setSpeak(true) }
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
      {speak && <SpeakReminder open onOpenChange={setSpeak} />}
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

// ---------- Next call or meeting (mine, today) ----------

export function NextMeeting() {
  const can = useCan()
  const openQuick = useUi((s) => s.openQuick)
  const update = useTaskUpdate()
  const today = ymd()
  const { data } = useMyDay(today, can('tasks.view'))
  const d = useTaskDialogs()
  const now = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })
  const meetings = (data?.items || []).filter((t) => !t.done && t.date === today && (t.type === 'Meeting' || t.type === 'Call')).sort(byTime)
  // The next one still ahead; otherwise one whose time has passed without being marked done.
  const next = meetings.find((m) => !m.time || m.time >= now) || meetings[0]
  const missed = !!next?.time && next.time < now
  return (
    <div className="rounded-[26px] border border-card-line bg-surface p-5 shadow-panel md:p-6">
      <div className="flex items-center gap-2">
        {next ? (
          <button type="button" onClick={() => d.opener.open(next)} className="min-w-0 flex-1 text-left text-[19px] font-extrabold tracking-tight hover:text-accent [overflow-wrap:anywhere]">{next.title}</button>
        ) : (
          <h3 className="flex-1 text-[19px] font-extrabold tracking-tight">Calls & meetings today</h3>
        )}
        {next && can('tasks.edit') ? (
          <button type="button" onClick={() => d.edit(next)} className="flex shrink-0 items-center gap-1 text-[13px] font-bold text-faint hover:text-fg"><Pencil className="h-3.5 w-3.5" /> Edit</button>
        ) : (
          <Link to="/todo" className="flex shrink-0 items-center gap-1 text-[13px] font-bold text-faint hover:text-fg"><Pencil className="h-3.5 w-3.5" /> Open to-do</Link>
        )}
      </div>
      <p className={cn('mt-1 flex items-center gap-1.5 text-[12px] font-semibold', missed ? 'text-bad' : 'text-faint')}>
        <span className={cn('h-2.5 w-2.5 rounded-full', missed ? 'bg-bad' : 'bg-accent/70')} />
        {next ? `${missed ? 'Was due today at' : 'Today at'} ${time12(next.time)} · ${next.type}${next.related ? ` · ${next.related.label}` : ''}` : 'Nothing scheduled'}
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 text-[13px] text-dim">
          {meetings.length > 1 ? <Link to={`/todo?date=${today}`} className="hover:text-accent">{meetings.length - 1} more call{meetings.length === 2 ? '' : 's'} or meeting{meetings.length === 2 ? '' : 's'} today.</Link> : next ? 'Your only call or meeting left today.' : 'Plan a call or meeting for today.'}
        </p>
        {next ? (
          can('tasks.edit') && (
            <>
              <Button variant="secondary" onClick={() => d.reschedule(next)}>Reschedule</Button>
              <Button onClick={() => update.mutate({ t: next, body: { done: true }, msg: 'Marked done' })} loading={update.isPending}>Mark done</Button>
            </>
          )
        ) : can('tasks.create') ? (
          <Button onClick={() => openQuick('task')}><Plus className="h-4 w-4" /> Plan one</Button>
        ) : null}
      </div>
      {d.dialogs}
    </div>
  )
}
