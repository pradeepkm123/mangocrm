import { useCallback, useEffect, useRef, useState, type ComponentType, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import * as Pop from '@radix-ui/react-popover'
import { motion, LayoutGroup } from 'motion/react'
import { toast } from 'sonner'
import { AlertTriangle, CalendarCheck, CalendarDays, CheckSquare, ChevronLeft, ChevronRight, Clock, Construction, GraduationCap, ListPlus, Mic, MoreHorizontal, Pencil, Phone, Plus, Repeat, SquarePen, Target, Trash2, UserCheck, Users } from 'lucide-react'
import { del, get, patch, qs } from '@/lib/api'
import { STAGE_COLOR, type Lead, type Task } from '@/lib/types'
import { addDays, cn, fmtYmd, greet, greetName, isRealDay, ymd } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { useBranch } from '@/store/branch'
import { useBranches } from '../settings/Branches'
import { allowed } from '@/components/layout/nav'
import { Button, buttonClass } from '@/components/ui/button'
import { useConfirm } from '@/components/ui/dialog'
import { Field, Input, Select } from '@/components/ui/form'
import { Menu, MenuContent, MenuItem, MenuSep, MenuTrigger } from '@/components/ui/menu'
import { Avatar, Badge, ErrorState, SkeletonRows, type Tone } from '@/components/ui/misc'
import { errMsg, usePeople } from '../shared'
import { TaskForm } from './TaskForm'
import { useLeadSheet } from '../leads/sheet-store'
import { DayNotes, type DayNotesHandle } from './Notes'
import { SpeakReminder } from './SpeakReminder'
import { VoiceMessage } from './VoiceMessage'
import { ChampionsChip, ChampionsDialog, useChampionsOnceADay } from './Champions'
import { EmptyRow, TodoSection } from './todo-ui'
import { MonthCalendar, NextUp, ProgressCard, TodoCheck } from './todo-glass'
import { springTab } from '@/lib/motion'
import { BlockerDialog, CheckDialog, MySkillsDialog, ProofDialog, TeamSkillsDialog, WorkChips, mayCheck, type Work } from './work'

type Day = { date: string; today: string; items: Task[]; leads: Lead[]; work?: Work }

const PRIORITY_TONE: Record<Lead['priority'], Tone> = { Hot: 'bad', Warm: 'warn', Cold: 'info' }
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
/** "17:00" → "5:00 PM" */
const time12 = (t: string) => {
  const [h, m] = t.split(':').map(Number)
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}
const longDate = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })
const refName = (v: Task['assigneeId'] | Task['createdBy']) => (typeof v === 'object' && v ? v : null)

/** One to-do: tick box, title (opens the editor), date / time and details, voice player, and a "…" menu. */
function TaskRow({ t, today, showDate, meId, work, onToggle, onEdit, onMoveToday, onDelete, onSubtask, onBlocker, onCheck }: {
  t: Task
  today: string
  showDate?: boolean
  meId?: string
  work?: Work
  onToggle?: () => void
  onEdit?: () => void
  onMoveToday?: () => void
  onDelete?: () => void
  onSubtask?: () => void
  onBlocker?: () => void
  onCheck?: () => void
}) {
  const assignee = refName(t.assigneeId)
  const from = refName(t.createdBy)
  const menu = onEdit || onDelete || (onMoveToday && t.date !== today) || onSubtask || onBlocker || onCheck
  return (
    <motion.li
      layout="position"
      layoutId={`task-${t.id}`}
      transition={springTab}
      className={cn('flex items-start gap-3 rounded-[18px] px-2.5 py-2.5 transition-colors duration-150 hover:bg-hover sm:px-3', t.done && 'text-dim')}
    >
      <TodoCheck checked={t.done} onChange={onToggle} disabled={!onToggle} label={`Mark "${t.title}" ${t.done ? 'not done' : 'done'}`} />
      <div className="min-w-0 flex-1">
        <button type="button" className="block max-w-full text-left disabled:cursor-default" onClick={onEdit} disabled={!onEdit}>
          <span className={cn('block text-[14px] font-bold leading-snug [overflow-wrap:anywhere]', t.done && 'line-through')}>{t.title}</span>
        </button>
        <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] font-semibold text-dim">
          {showDate && <span className={cn(!t.done && t.date < today && 'text-bad')}>{fmtYmd(t.date)}</span>}
          {t.time && <span className="inline-flex items-center gap-1"><Clock className="h-3 w-3" aria-hidden />{time12(t.time)}</span>}
          {t.type !== 'Task' && <span>{t.type}</span>}
          {t.priority === 'High' && <Badge tone="warn">High</Badge>}
          {t.recurrence !== 'none' && <span className="inline-flex items-center gap-0.5"><Repeat className="h-3 w-3" aria-hidden />{t.recurrence}</span>}
          {t.related && (t.related.open === false
            ? <span title="Your login cannot open this record">{t.related.label}</span>
            : <Link className="text-accent hover:underline" to={`/${t.related.kind === 'service' ? 'services' : t.related.kind + 's'}/${t.related.id}`}>{t.related.label}</Link>)}
          {assignee && assignee.id !== meId && <span className="inline-flex items-center gap-0.5"><Users className="h-3 w-3" aria-hidden />{assignee.name}</span>}
          {t.voiceUrl && from && from.id !== meId && <span>from {from.name}</span>}
          <WorkChips t={t} work={work} />
        </span>
        {onCheck && <Button size="sm" variant="soft" className="mt-2" onClick={onCheck}><UserCheck className="h-4 w-4" /> Check the proof</Button>}
        {t.voiceUrl && <audio controls preload="none" src={t.voiceUrl} className="mt-2 h-9 w-full max-w-md" aria-label={`Voice message: ${t.title}`} />}
      </div>
      {menu && (
        <Menu>
          <MenuTrigger asChild>
            <button type="button" className="press grid h-8 w-8 shrink-0 place-items-center rounded-full text-faint hover:bg-[color-mix(in_srgb,var(--text)_8%,transparent)] hover:text-fg" aria-label={`More for "${t.title}"`}>
              <MoreHorizontal className="h-4 w-4" />
            </button>
          </MenuTrigger>
          <MenuContent>
            {onEdit && <MenuItem onSelect={onEdit}><Pencil className="h-4 w-4" /> Edit</MenuItem>}
            {onMoveToday && t.date !== today && <MenuItem onSelect={onMoveToday}><CalendarCheck className="h-4 w-4" /> Move to today</MenuItem>}
            {onSubtask && <MenuItem onSelect={onSubtask}><ListPlus className="h-4 w-4" /> Add a sub-task</MenuItem>}
            {onBlocker && <MenuItem onSelect={onBlocker}><Construction className="h-4 w-4" /> {t.blocker ? 'Blocked…' : 'Report a blocker'}</MenuItem>}
            {onCheck && <MenuItem onSelect={onCheck}><UserCheck className="h-4 w-4" /> Check the proof</MenuItem>}
            {onDelete && (
              <>
                {(onEdit || onMoveToday) && <MenuSep />}
                <MenuItem danger onSelect={onDelete}><Trash2 className="h-4 w-4" /> Delete</MenuItem>
              </>
            )}
          </MenuContent>
        </Menu>
      )}
    </motion.li>
  )
}

/** A lead due for a follow-up: initials, name, stage / priority / due badges, interest · agent, and a call button. */
function LeadCard({ l, today, onOpen }: { l: Lead; today: string; onOpen: () => void }) {
  const name = [l.title, l.firstName, l.lastName].filter(Boolean).join(' ')
  const overdue = !!l.followUp && l.followUp < today
  const agent = typeof l.assigneeId === 'object' && l.assigneeId ? l.assigneeId.name : ''
  const line = [l.interest, agent].filter(Boolean).join(' · ')
  return (
    <li className="lift flex items-center gap-2 rounded-[20px] border border-card-line bg-[color-mix(in_srgb,var(--surface-opaque)_55%,transparent)] py-2.5 pl-3 pr-2.5 sm:pl-3.5">
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 text-left">
        <Avatar name={name} />
        <span className="min-w-0 flex-1">
          <b className="block truncate text-[14px]">{name}</b>
          <span className="mt-1 flex flex-wrap gap-1.5">
            <Badge color={STAGE_COLOR[l.stage]}>{l.stage}</Badge>
            <Badge tone={PRIORITY_TONE[l.priority]}>{l.priority}</Badge>
            {l.followUp && <Badge tone={overdue ? 'bad' : 'accent'}>{l.followUp === today ? 'Due today' : `Due ${fmtYmd(l.followUp)}`}</Badge>}
          </span>
          {line && <span className="mt-1 block truncate text-xs text-dim">{line}</span>}
        </span>
      </button>
      {l.phone && (
        <a href={`tel:${l.phone}`} className="press grid h-10 w-10 shrink-0 place-items-center rounded-full bg-ok-d text-ok hover:brightness-95" aria-label={`Call ${name}`}>
          <Phone className="h-4 w-4" />
        </a>
      )}
    </li>
  )
}

/** Calendar button at the end of the date strip: jump to any day. */
function DatePicker({ date, today, onGo }: { date: string; today: string; onGo: (d: string) => void }) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(date)
  useEffect(() => {
    if (open) setDraft(date)
  }, [open, date])
  const go = (d: string) => {
    onGo(d)
    setOpen(false)
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (/^\d{4}-\d{2}-\d{2}$/.test(draft)) go(draft)
  }
  return (
    <Pop.Root open={open} onOpenChange={setOpen}>
      <Pop.Trigger asChild>
        <button type="button" aria-label="Pick a date" className="press grid h-11 w-11 shrink-0 place-items-center rounded-full text-dim hover:bg-hover hover:text-accent">
          <CalendarDays className="h-[18px] w-[18px]" />
        </button>
      </Pop.Trigger>
      <Pop.Portal>
        <Pop.Content align="end" sideOffset={8} className="glass-frosted z-50 w-[min(18rem,calc(100vw-24px))] rounded-[20px] p-3" aria-label="Go to a day">
          <form onSubmit={submit} className="grid gap-2.5">
            <Field label="Go to date">
              <Input type="date" value={draft} onChange={(e) => setDraft(e.target.value)} autoFocus />
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" size="sm" disabled={!/^\d{4}-\d{2}-\d{2}$/.test(draft)}>Show this day</Button>
              <Button size="sm" variant="secondary" onClick={() => go(today)}>Today</Button>
              <Button size="sm" variant="secondary" onClick={() => go(addDays(today, 1))}>Tomorrow</Button>
            </div>
          </form>
        </Pop.Content>
      </Pop.Portal>
    </Pop.Root>
  )
}

export default function TodoPage() {
  const [sp, setSp] = useSearchParams()
  const today = ymd()
  // A day typed into the address bar that is not a real day (2027-02-30) falls back to today.
  const date = isRealDay(sp.get('date')) ? sp.get('date')! : today
  const say = sp.get('say') === '1'
  const can = useCan()
  const profile = useAuth((s) => s.profile)
  const me = profile?.user
  const qc = useQueryClient()
  const confirm = useConfirm()
  const { data: people } = usePeople()
  // A branch picked in the topbar switcher (the Super Admin's) makes this that branch's page: it opens
  // on the list of the person who runs it (its Admin staff), greets them, and offers its people only.
  const viewed = useBranch((s) => s.branchId)
  const { data: branches } = useBranches()
  const branch = viewed ? branches?.find((b) => b.id === viewed) : undefined
  const homeHere = Boolean(branch && me?.branchId === branch.id)
  const listDefault = branch ? branch.admin?.id || (homeHere ? 'me' : '') : 'me'
  // Whose list: 'me', '' = everyone the role's scope shows (the branch's people under a branch), or a
  // person's id (tasks.assign). A pick holds until the switcher changes.
  const [pick, setPick] = useState<{ under: string | null; value: string } | null>(null)
  const userId = pick && pick.under === viewed ? pick.value : listDefault
  const setUserId = (value: string) => setPick({ under: viewed, value })
  const listPeople = branch ? (people || []).filter((p) => p.branchId === branch.id) : people || []
  const owner = userId === 'me' ? me : userId ? listPeople.find((p) => p.id === userId) || people?.find((p) => p.id === userId) : undefined
  const greetAs = owner ? owner.name : branch && userId === '' ? branch.name : me?.name
  const [form, setForm] = useState<{ open: boolean; task?: Task; parent?: { id: string; title: string } }>({ open: false })
  const [proofFor, setProofFor] = useState<Task | null>(null)
  const [checkFor, setCheckFor] = useState<Task | null>(null)
  const [blockFor, setBlockFor] = useState<Task | null>(null)
  // "?tab=me" / "?tab=people" (from a notification): the person's own skills, or HR's team view.
  const tab = sp.get('tab')
  const seeTeamSkills = can('attendance.manage') || can('users.manage')
  const setTab = (t: string | null) => setSp((p) => { const n = new URLSearchParams(p); if (t) n.set('tab', t); else n.delete('tab'); return n }, { replace: true })
  const [speak, setSpeak] = useState(false)
  const [voice, setVoice] = useState(false)
  const [champions, setChampions] = useState(false)
  const notesRef = useRef<DayNotesHandle>(null)
  const seeLeads = allowed(profile, { perm: 'leads.view', feature: 'leads' })
  // Champions: the Super Admin and Admin staff by default (Roles & features can give it to others).
  const seeChampions = can('champions.view')

  /** Opens a lead from a follow-up card. Today it goes to the lead's page; the lead side panel will hook in here. */
  // Follow-ups open in the lead side panel (mounted once in App.tsx); the panel links to the full page.
  const openLead = (id: string) => useLeadSheet.getState().open(id)

  // "/?say=1" and the app icon's "Say a reminder" shortcut land here (see App.tsx and the PWA manifest).
  useEffect(() => {
    if (!say) return
    if (can('tasks.create')) setSpeak(true)
    setSp((p) => { const n = new URLSearchParams(p); n.delete('say'); return n }, { replace: true })
  }, [say]) // eslint-disable-line react-hooks/exhaustive-deps
  // Yesterday's champions open by themselves once a day (not on top of another dialog).
  useChampionsOnceADay(() => setChampions(true), seeChampions && !say && !speak && !voice && !form.open)

  // The strip shows 31 days from 3 days ago; a date picked further away moves the strip to it.
  const defaultFrom = addDays(today, -3)
  const from = date >= defaultFrom && date <= addDays(defaultFrom, 30) ? defaultFrom : addDays(date, -3)
  const to = addDays(from, 30)
  const day = useQuery({ queryKey: ['tasks', 'day', date, userId], queryFn: () => get<Day>(`/tasks${qs({ date, userId })}`) })
  const strip = useQuery({ queryKey: ['tasks', 'days', from, to, userId], queryFn: () => get<Record<string, { n: number; open: number }>>(`/tasks/days${qs({ from, to, userId })}`) })
  const toggle = useMutation({
    mutationFn: (t: Task) => patch<Task>(`/tasks/${t.id}`, { done: !t.done }),
    onMutate: async (t) => {
      const key = ['tasks', 'day', date, userId]
      const prev = qc.getQueryData<Day>(key)
      qc.setQueryData<Day>(key, (d) => d && { ...d, items: d.items.map((i) => (i.id === t.id ? { ...i, done: !t.done } : i)) })
      return { prev, key }
    },
    onError: (e, _t, c) => { if (c?.prev) qc.setQueryData(c.key, c.prev); errMsg(e) },
    onSuccess: (r, t) => { if (!t.done && r.done && t.recurrence !== 'none') toast.success('Done — next occurrence scheduled') },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['tasks'] })
      qc.invalidateQueries({ queryKey: ['guide'] }) // the next recommended activity follows the tick
    },
  })
  const moveToday = useMutation({
    mutationFn: (t: Task) => patch(`/tasks/${t.id}`, { date: today }),
    onSuccess: (_r, t) => { toast.success('Moved to today', { description: t.title }); qc.invalidateQueries({ queryKey: ['tasks'] }) },
    onError: errMsg,
  })
  const remove = useMutation({ mutationFn: (id: string) => del(`/tasks/${id}`), onSuccess: () => { toast.success('To-do deleted'); qc.invalidateQueries({ queryKey: ['tasks'] }) }, onError: errMsg })
  const askDelete = async (t: Task) => {
    if ((await confirm({ title: 'Delete this to-do?', body: t.title, danger: true, confirm: 'Delete' })).ok) remove.mutate(t.id)
  }

  const days = Array.from({ length: 31 }, (_, i) => addDays(from, i))
  const stripRef = useRef<HTMLDivElement>(null)
  const [canLeft, setCanLeft] = useState(false)
  const [canRight, setCanRight] = useState(true)
  const syncArrows = useCallback(() => {
    const el = stripRef.current
    if (!el) return
    setCanLeft(el.scrollLeft > 4)
    setCanRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4)
  }, [])
  useEffect(() => {
    syncArrows()
    window.addEventListener('resize', syncArrows)
    return () => window.removeEventListener('resize', syncArrows)
  }, [syncArrows, days.length])
  // Keep the picked day in view (e.g. after jumping to it from the calendar button). When it is
  // off-screen, centre it so the days after it show too (on a phone only three or four fit).
  useEffect(() => {
    const strip = stripRef.current
    const el = strip?.querySelector<HTMLElement>('[aria-selected="true"]')
    if (strip && el) {
      const s = strip.getBoundingClientRect()
      const r = el.getBoundingClientRect()
      if (r.left < s.left || r.right > s.right) strip.scrollLeft += r.left - s.left - (s.width - r.width) / 2
    }
    syncArrows()
  }, [date, from, syncArrows])
  const scrollStrip = (dir: -1 | 1) => stripRef.current?.scrollBy({ left: dir * 240, behavior: 'smooth' })
  const goTo = (d: string) => setSp(d === today ? {} : { date: d }, { replace: true })

  const items = day.data?.items ?? []
  const overdue = date === today ? items.filter((t) => !t.done && t.date < date) : []
  const ofDay = items.filter((t) => t.date === date)
  const voiceItems = ofDay.filter((t) => t.voiceUrl)
  const taskItems = ofDay.filter((t) => !t.voiceUrl)
  const leads = day.data?.leads ?? []
  const openCount = ofDay.filter((t) => !t.done).length
  const mine = userId === 'me'

  const row = (t: Task, showDate = false) => (
    <TaskRow
      key={t.id}
      t={t}
      today={today}
      showDate={showDate}
      meId={me?.id}
      work={day.data?.work}
      // A to-do that needs proof is finished through the proof dialog.
      onToggle={can('tasks.edit') ? () => (!t.done && t.proof?.need ? setProofFor(t) : toggle.mutate(t)) : undefined}
      onEdit={can('tasks.edit') ? () => setForm({ open: true, task: t }) : undefined}
      onMoveToday={can('tasks.edit') ? () => moveToday.mutate(t) : undefined}
      onDelete={can('tasks.delete') ? () => askDelete(t) : undefined}
      onSubtask={can('tasks.create') && !t.done && !t.parentId ? () => setForm({ open: true, parent: { id: t.id, title: t.title } }) : undefined}
      onBlocker={can('tasks.edit') && !t.done ? () => setBlockFor(t) : undefined}
      onCheck={mayCheck(t, me?.id, can('tasks.assign')) ? () => setCheckFor(t) : undefined}
    />
  )

  const actions: { key: string; icon: ComponentType<{ className?: string }>; title: string; hint: string; primary?: boolean; onClick: () => void }[] = [
    ...(can('tasks.create')
      ? [
          { key: 'voice', icon: Mic, title: 'Record voice', hint: 'Schedule a voice message', primary: true, onClick: () => setVoice(true) },
          { key: 'task', icon: Plus, title: 'Add task', hint: 'Write a to-do', onClick: () => setForm({ open: true }) },
        ]
      : []),
    ...(mine ? [{ key: 'note', icon: SquarePen, title: 'New note', hint: 'Jot it down for this day', onClick: () => notesRef.current?.newNote() }] : []),
  ]
  const tiles = [
    { key: 'voice', label: 'Voice', n: voiceItems.length, target: 'todo-voice' },
    { key: 'tasks', label: 'Tasks', n: taskItems.length, target: 'todo-tasks' },
    ...(seeLeads ? [{ key: 'leads', label: 'Leads', n: leads.length, target: 'todo-leads' }] : []),
    ...(date === today ? [{ key: 'overdue', label: 'Overdue', n: overdue.length, target: 'todo-overdue', bad: true }] : []),
  ]
  const jump = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })

  const pendingTasks = taskItems.filter((t) => !t.done)
  const doneTasks = taskItems.filter((t) => t.done)
  const dayDone = ofDay.filter((t) => t.done).length
  const TILE_ICON = { voice: Mic, tasks: CheckSquare, leads: Target, overdue: AlertTriangle } as const

  return (
    <div className="page-in">
      <div className="mb-5 mt-1">
        {seeChampions && <ChampionsChip onOpen={() => setChampions(true)} />}
        <div className={`flex flex-wrap items-end justify-between gap-3 ${seeChampions ? 'mt-3' : ''}`}>
          <div className="min-w-0">
            <div className="kick">To-do list{branch ? ` · ${branch.name}` : ''}</div>
            <h1 className="page-title mt-0.5 text-[28px] font-extrabold leading-[1.12] tracking-tight md:text-[34px]">
              {greet()}, {greetName(greetAs)}.<br />
              <em className="bg-[linear-gradient(90deg,var(--accent),#b46cf0)] bg-clip-text not-italic text-transparent">{date === today ? 'Here’s your day.' : date < today ? 'Looking back.' : 'Plan ahead.'}</em>
            </h1>
            <p className="mt-1.5 text-[13.5px] text-dim">
              {[date !== today && longDate(date), day.data && plural(openCount, 'open item', 'open items'), overdue.length > 0 && `${overdue.length} overdue`, day.data && seeLeads && plural(leads.length, 'lead follow-up', 'lead follow-ups')].filter(Boolean).join(' · ')}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {can('tasks.assign') && people && people.length > 1 && (
              <Select className="w-auto rounded-full" value={userId} onChange={(e) => setUserId(e.target.value)} aria-label="Whose list">
                {(!branch || homeHere) && <option value="me">My list</option>}
                {profile?.role.scope !== 'own' && <option value="">{branch ? `Everyone in ${branch.name}` : profile?.role.scope === 'team' ? 'My team' : 'Everyone'}</option>}
                {listPeople.filter((p) => p.id !== me?.id).map((p) => <option key={p.id} value={p.id}>{p.name}{p.id === branch?.admin?.id ? ' (Admin)' : ''}</option>)}
              </Select>
            )}
            {can('tasks.create') && <Button variant="soft" onClick={() => setSpeak(true)}><Mic className="h-4 w-4" /> Say a reminder</Button>}
            <Button variant="secondary" onClick={() => setTab(seeTeamSkills ? 'people' : 'me')}><GraduationCap className="h-4 w-4" /> {seeTeamSkills ? 'Team skills' : 'My skills'}</Button>
          </div>
        </div>
      </div>

      {/* The date capsule: the picked day's pill slides to the new day. */}
      <div className="glass-clear mb-5 flex items-center gap-1 rounded-[26px] p-1.5">
        <button
          type="button"
          onClick={() => scrollStrip(-1)}
          disabled={!canLeft}
          aria-label="Scroll dates left"
          className="press grid h-11 w-9 shrink-0 place-items-center rounded-full text-dim hover:bg-hover hover:text-fg disabled:pointer-events-none disabled:opacity-30"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
        <LayoutGroup id="todo-days">
          <div
            ref={stripRef}
            onScroll={syncArrows}
            className="flex min-w-0 flex-1 gap-1 overflow-x-auto scroll-smooth [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            role="tablist"
            aria-label="Pick a day"
          >
            {days.map((d) => {
              const c = strip.data?.[d]
              const dt = new Date(`${d}T12:00:00Z`)
              const on = d === date
              return (
                <button
                  key={d}
                  role="tab"
                  aria-selected={on}
                  onClick={() => goTo(d)}
                  className={cn('press relative isolate flex w-[52px] shrink-0 flex-col items-center rounded-[20px] py-1.5', on ? 'text-accent-fg' : d < today ? 'text-faint hover:bg-hover' : 'hover:bg-hover')}
                >
                  {on && (
                    <motion.span
                      layoutId="todo-day-pill"
                      transition={springTab}
                      aria-hidden
                      className="absolute inset-0 -z-10 rounded-[inherit] bg-accent bg-[image:var(--accent-grad)] shadow-[inset_0_1px_0_rgba(255,255,255,0.3),0_8px_18px_color-mix(in_srgb,var(--accent)_32%,transparent)]"
                    />
                  )}
                  <small className={cn('text-[10.5px] font-bold', on ? 'text-white/85' : d === today ? 'text-accent' : 'text-faint')}>{d === today ? 'Today' : dt.toLocaleDateString('en-IN', { weekday: 'short', timeZone: 'UTC' })}</small>
                  <b className="text-[17px] leading-tight tabular-nums">{dt.getUTCDate()}</b>
                  <span className="flex h-1.5 gap-0.5">{c?.open ? <i className={cn('h-1.5 w-1.5 rounded-full', on ? 'bg-white' : 'bg-accent')} /> : null}</span>
                </button>
              )
            })}
          </div>
        </LayoutGroup>
        <button
          type="button"
          onClick={() => scrollStrip(1)}
          disabled={!canRight}
          aria-label="Scroll dates right"
          className="press grid h-11 w-9 shrink-0 place-items-center rounded-full text-dim hover:bg-hover hover:text-fg disabled:pointer-events-none disabled:opacity-30"
        >
          <ChevronRight className="h-4 w-4" />
        </button>
        <DatePicker date={date} today={today} onGo={goTo} />
      </div>

      {date !== today && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-[20px] bg-tint px-4 py-2.5">
          <b className="min-w-0 truncate text-[14px]">{longDate(date)}</b>
          <Button size="sm" variant="secondary" onClick={() => goTo(today)}>Back to today</Button>
        </div>
      )}

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_320px] xl:grid-cols-[minmax(0,1fr)_350px]">
        <div className="min-w-0">
          {actions.length > 0 && (
            <div className={cn('mb-4 grid gap-2 sm:gap-3', actions.length === 3 ? 'grid-cols-3' : actions.length === 2 ? 'grid-cols-2' : 'grid-cols-1')}>
              {actions.map((a) => {
                const Icon = a.icon
                return (
                  <button
                    key={a.key}
                    type="button"
                    onClick={a.onClick}
                    className={cn(
                      'press lift flex min-w-0 flex-col items-start gap-2 rounded-[22px] p-3 text-left sm:flex-row sm:items-center sm:gap-3 sm:p-4',
                      a.primary
                        ? 'sheen bg-accent bg-[image:var(--accent-grad)] text-accent-fg shadow-[inset_0_1px_0_rgba(255,255,255,0.3),0_12px_28px_color-mix(in_srgb,var(--accent)_32%,transparent)]'
                        : 'border border-card-line bg-surface shadow-panel',
                    )}
                  >
                    <span className={cn('grid h-11 w-11 shrink-0 place-items-center rounded-[16px]', a.primary ? 'bg-white/20 ring-1 ring-white/30' : 'bg-tint text-accent')}>
                      <Icon className="h-5 w-5" />
                    </span>
                    <span className="min-w-0">
                      <b className="block text-[13.5px] leading-tight sm:text-[14.5px]">{a.title}</b>
                      <span className={cn('mt-0.5 hidden truncate text-xs sm:block', a.primary ? 'opacity-85' : 'text-dim')}>{a.hint}</span>
                    </span>
                  </button>
                )
              })}
            </div>
          )}

          {day.error ? (
            <ErrorState error={day.error} onRetry={day.refetch} />
          ) : !day.data ? (
            <SkeletonRows />
          ) : (
            <>
              <div className={cn('mb-5 grid gap-2 sm:gap-3', tiles.length === 4 ? 'grid-cols-2 md:grid-cols-4' : tiles.length === 3 ? 'grid-cols-3' : 'grid-cols-2')}>
                {tiles.map((t) => {
                  const Icon = TILE_ICON[t.key as keyof typeof TILE_ICON]
                  const hot = t.bad && t.n > 0
                  return (
                    <button
                      key={t.key}
                      type="button"
                      onClick={() => jump(t.target)}
                      disabled={t.key === 'overdue' && t.n === 0}
                      className={cn(
                        'press flex items-center gap-3 rounded-[20px] px-3.5 py-3 text-left disabled:cursor-default',
                        hot ? 'bg-bad-d text-bad ring-1 ring-inset ring-[color-mix(in_srgb,var(--bad)_25%,transparent)]' : 'border border-card-line bg-surface shadow-panel enabled:hover:shadow-pop',
                      )}
                    >
                      <span className={cn('grid h-9 w-9 shrink-0 place-items-center rounded-[13px]', hot ? 'bg-[color-mix(in_srgb,var(--bad)_14%,transparent)]' : 'bg-tint text-accent')}>
                        <Icon className="h-[18px] w-[18px]" />
                      </span>
                      <span className="min-w-0">
                        <b className="block text-[21px] font-extrabold leading-none tabular-nums">{t.n}</b>
                        <small className={cn('mt-1 block text-[10.5px] font-bold uppercase tracking-[0.12em]', hot ? 'opacity-80' : 'text-faint')}>{t.label}</small>
                      </span>
                    </button>
                  )
                })}
              </div>

              <LayoutGroup id="todo-rows">
                <div className="grid gap-5">
                  {overdue.length > 0 && (
                    <TodoSection id="todo-overdue" title="Overdue" tone="bad" count={overdue.length} aside="Not finished on their day">
                      <ul className="space-y-0.5">{overdue.map((t) => row(t, true))}</ul>
                    </TodoSection>
                  )}

                  <TodoSection id="todo-voice" title="Voice reminders" count={voiceItems.length}>
                    {voiceItems.length ? (
                      <ul className="space-y-0.5">{voiceItems.map((t) => row(t))}</ul>
                    ) : (
                      <EmptyRow
                        icon={<Mic className="h-5 w-5" />}
                        title="No voice messages for this day"
                        hint="Record one and pick the date & time — it will remind you then."
                        action={can('tasks.create') ? <Button size="sm" variant="secondary" onClick={() => setVoice(true)}>Record voice</Button> : undefined}
                      />
                    )}
                  </TodoSection>

                  <TodoSection id="todo-tasks" title="Tasks" count={taskItems.length} aside={taskItems.length ? `${doneTasks.length}/${taskItems.length} done` : undefined}>
                    {taskItems.length ? (
                      <>
                        {pendingTasks.length > 0 && (
                          <>
                            <h3 className="mb-1 px-2.5 text-[11px] font-bold uppercase tracking-wider text-faint">Pending · {pendingTasks.length}</h3>
                            <ul className="space-y-0.5">{pendingTasks.map((t) => row(t))}</ul>
                          </>
                        )}
                        {doneTasks.length > 0 && (
                          <>
                            <h3 className={cn('mb-1 px-2.5 text-[11px] font-bold uppercase tracking-wider text-faint', pendingTasks.length > 0 && 'mt-4')}>Completed · {doneTasks.length}</h3>
                            <ul className="space-y-0.5">{doneTasks.map((t) => row(t))}</ul>
                          </>
                        )}
                      </>
                    ) : (
                      <EmptyRow
                        icon={<CheckSquare className="h-5 w-5" />}
                        title="No tasks for this day"
                        hint="Add what needs to get done."
                        action={can('tasks.create') ? <Button size="sm" variant="secondary" onClick={() => setForm({ open: true })}>Add task</Button> : undefined}
                      />
                    )}
                  </TodoSection>

                  {mine && <DayNotes ref={notesRef} date={date} />}

                  {seeLeads && (
                    <TodoSection id="todo-leads" title="Lead follow-ups" count={leads.length} aside={date === today ? 'Due today & overdue' : 'Due this day'}>
                      {leads.length ? (
                        <ul className="grid gap-2 xl:grid-cols-2">
                          {leads.map((l) => <LeadCard key={l.id} l={l} today={today} onOpen={() => openLead(l.id)} />)}
                        </ul>
                      ) : (
                        <EmptyRow
                          icon={<Target className="h-5 w-5" />}
                          title="No follow-ups due"
                          hint="Set a follow-up date on a lead and it shows up here."
                          action={<Link to="/leads" className={buttonClass({ variant: 'secondary', size: 'sm' })}>Open leads</Link>}
                        />
                      )}
                    </TodoSection>
                  )}
                </div>
              </LayoutGroup>
            </>
          )}
        </div>

        {/* Side column: progress, the month and what to do next. Floats beside the list on wide screens. */}
        <aside className="grid gap-4 lg:sticky lg:top-24" aria-label="Day overview">
          <ProgressCard
            done={dayDone}
            total={ofDay.length}
            rows={[
              { label: 'Voice reminders', n: voiceItems.filter((t) => !t.done).length },
              { label: 'Pending tasks', n: pendingTasks.length },
              ...(seeLeads ? [{ label: 'Lead follow-ups', n: leads.length }] : []),
              ...(date === today ? [{ label: 'Overdue', n: overdue.length, tone: 'bad' as const }] : []),
            ]}
          />
          <MonthCalendar date={date} today={today} userId={userId} onGo={goTo} />
          {mine && date === today && <NextUp />}
        </aside>
      </div>
      <SpeakReminder open={speak} onOpenChange={setSpeak} />
      <VoiceMessage open={voice} onOpenChange={setVoice} date={date} assignee={owner && owner.id !== me?.id ? owner.id : undefined} />
      <TaskForm open={form.open} onOpenChange={(o) => setForm({ open: o })} task={form.task} parent={form.parent} openTasks={items} date={date} assignee={owner && owner.id !== me?.id ? owner.id : undefined} />
      <ProofDialog task={proofFor} onClose={() => setProofFor(null)} />
      <CheckDialog task={checkFor} onClose={() => setCheckFor(null)} />
      <BlockerDialog task={blockFor} onClose={() => setBlockFor(null)} />
      <MySkillsDialog open={tab === 'me'} onOpenChange={(o) => setTab(o ? 'me' : null)} />
      {seeTeamSkills && <TeamSkillsDialog open={tab === 'people'} onOpenChange={(o) => setTab(o ? 'people' : null)} />}
      {seeChampions && <ChampionsDialog open={champions} onOpenChange={setChampions} />}
    </div>
  )
}
