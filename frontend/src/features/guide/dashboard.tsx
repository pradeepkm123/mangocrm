import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  BellOff, CalendarClock, Check, CheckSquare, Clock, Compass, Eye, FileText, FolderKanban, Fingerprint, HardHat, MapPin, MoreHorizontal, PackageX, PhoneCall, Settings2, ShieldCheck, Target, Volume2, Wallet, Wrench, X,
} from 'lucide-react'
import { cn, greetName } from '@/lib/utils'
import { Badge, Panel, Skeleton } from '@/components/ui/misc'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/menu'
import { Segmented, Switch } from '@/components/ui/form'
import { Ring } from '../dashboard/widgets'
import { Mascot, type MascotState } from './Mascot'
import {
  PRIORITY_LABEL, PRIORITY_TONE, fmtLongDate, greeting, guideMeta, summarySentence, time12, useDaySummary, useDismiss, useGuide, useRestore, useSavePrefs, useSnooze,
  type GuideItem, type GuideMode, type GuidePrefs, type GuideToday, type Priority,
} from './data'
import { LANG_NAME, canSpeak, effectiveLang, hasVoice, sayBriefing, sayWrapUp, speak, stopSpeaking } from './voice'
import { canGuide, useTour } from './tour/store'

const MODULE_ICON: Record<string, typeof Target> = {
  attendance: Fingerprint, tasks: CheckSquare, leads: Target, calls: PhoneCall, billing: FileText, services: Wrench, jobs: HardHat, issues: PackageX, warranty: ShieldCheck, field: MapPin, projects: FolderKanban, payroll: Wallet,
}
const TONE_BOX: Record<Priority, string> = { critical: 'bg-bad-d text-bad', high: 'bg-warn-d text-warn', normal: 'bg-tint text-accent', upcoming: 'bg-s2 text-dim' }
const SOURCE_NAME: Record<string, string> = { attendance: 'attendance', tasks: 'to-dos', leads: 'leads', calls: 'calls', billing: 'billing', services: 'service tickets', materials: 'parts', warranty: 'warranty', leave: 'leave requests', field: 'field visits', projects: 'projects', payroll: 'payroll' }


/** What Mango looks like for this plan. */
function moodOf(g: GuideToday | undefined, loading: boolean, failed: boolean): MascotState {
  if (loading) return 'loading'
  if (failed || !g) return 'error'
  if (g.firstVisit) return 'welcome'
  if (!g.next || g.next.priority === 'upcoming') return g.progress.done ? 'completion' : 'idle'
  return g.next.priority === 'critical' ? 'warning' : 'guidance'
}

export function useGo() {
  const navigate = useNavigate()
  return {
    open: (i: GuideItem) => navigate(i.action.to),
    guide: (i: GuideItem) => i.guide && useTour.getState().start(i.guide, { to: i.action.to }),
  }
}

// ---------- Start my day ----------

const startedKey = (g: GuideToday) => `mf-guide-started:${g.user.id}:${g.date}`

export function StartDay({ g, variant }: { g: GuideToday; variant?: 'primary' | 'light' }) {
  const [open, setOpen] = useState(false)
  const started = typeof localStorage !== 'undefined' && localStorage.getItem(startedKey(g)) === '1'
  return (
    <>
      <Button variant={variant} onClick={() => setOpen(true)}>
        <Compass className="h-4 w-4" /> {started ? 'My plan for today' : 'Start my day'}
      </Button>
      {open && <StartDayDialog g={g} onClose={() => setOpen(false)} />}
    </>
  )
}

function StartDayDialog({ g, onClose }: { g: GuideToday; onClose: () => void }) {
  const go = useGo()
  const [talking, setTalking] = useState(false)
  const first = greetName(g.user.name)
  const top = g.items.filter((i) => i.priority !== 'upcoming').slice(0, 4)
  const next = g.next && g.next.priority !== 'upcoming' ? g.next : null
  const beginner = g.prefs.mode === 'beginner'
  const lang = effectiveLang(g.prefs.lang)
  useEffect(() => {
    localStorage.setItem(startedKey(g), '1')
    if (g.prefs.voice) speak(sayBriefing(g, lang), lang, setTalking)
    return () => stopSpeaking()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the briefing opens
  }, [])
  const begin = () => {
    onClose()
    if (!next) return
    if (beginner && next.guide && canGuide(next.guide)) go.guide(next)
    else go.open(next)
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`${greeting(g.time)}, ${first}`}
      description={guideMeta(g)}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Not now</Button>
          {next && <Button onClick={begin}>{beginner && next.guide && canGuide(next.guide) ? 'Guide me through it' : `Begin: ${next.action.label}`}</Button>}
        </>
      }
    >
      <div className="flex items-start gap-4">
        {g.prefs.mode !== 'expert' && <Mascot state={talking ? 'speaking' : g.counts.critical ? 'warning' : 'welcome'} size={76} />}
        <div className="min-w-0 flex-1">
          <p className="text-[14.5px] leading-relaxed">{summarySentence(g)}</p>
          {next && (
            <p className="mt-2 text-[13.5px] text-dim">
              Start with <b className="text-fg">{next.title}</b>. {next.reason}
            </p>
          )}
          {canSpeak() && (
            <button type="button" onClick={() => speak(sayBriefing(g, lang), lang, setTalking)} className="mt-2 inline-flex items-center gap-1.5 text-[12.5px] font-bold text-accent hover:underline">
              <Volume2 className="h-3.5 w-3.5" /> Read it out
            </button>
          )}
        </div>
      </div>
      {g.schedule.length > 0 && (
        <div className="mt-5">
          <h4 className="text-[12px] font-extrabold uppercase tracking-wider text-faint">Today’s schedule</h4>
          <ul className="mt-2 space-y-1.5">
            {g.schedule.map((s) => (
              <li key={s.key} className="flex items-center gap-3 text-[13px]">
                <span className="w-[70px] shrink-0 font-bold tabular-nums">{time12(s.time)}</span>
                <span className="min-w-0 truncate">{s.title}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {top.length > 0 && (
        <div className="mt-5">
          <h4 className="text-[12px] font-extrabold uppercase tracking-wider text-faint">In this order</h4>
          <ol className="mt-2 space-y-2">
            {top.map((i, n) => (
              <li key={i.key} className="flex items-start gap-3 text-[13px]">
                <span className="grid h-6 w-6 shrink-0 place-items-center rounded-lg bg-s2 text-[11.5px] font-extrabold">{n + 1}</span>
                <span className="min-w-0 flex-1">
                  <b className="block [overflow-wrap:anywhere]">{i.title}</b>
                  <small className="text-faint">{i.reason}</small>
                </span>
                <Badge tone={PRIORITY_TONE[i.priority]}>{PRIORITY_LABEL[i.priority]}</Badge>
              </li>
            ))}
          </ol>
        </div>
      )}
    </Dialog>
  )
}

// ---------- One recommendation ----------

function ItemRow({ i, first, prefs }: { i: GuideItem; first: boolean; prefs: GuidePrefs }) {
  const go = useGo()
  const snooze = useSnooze()
  const dismiss = useDismiss()
  const I = MODULE_ICON[i.module] || CheckSquare
  const guided = !!i.guide && canGuide(i.guide)
  const guideFirst = guided && prefs.mode === 'beginner'
  return (
    <li className={cn('grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-3 rounded-[18px] px-3 py-3 sm:px-4', first ? 'bg-surface shadow-[0_12px_30px_rgba(76,74,180,0.12)] ring-1 ring-[var(--border)]' : 'hover:bg-s2')}>
      <span className={cn('mt-0.5 grid h-9 w-9 place-items-center rounded-xl', TONE_BOX[i.priority])}><I className="h-4 w-4" /></span>
      <button type="button" onClick={() => go.open(i)} className="min-w-0 text-left">
        <b className="block text-[14px] leading-snug hover:text-accent [overflow-wrap:anywhere]">{i.title}</b>
        {prefs.mode !== 'expert' && <small className="mt-0.5 line-clamp-2 block text-[12px] text-dim">{i.reason}</small>}
        <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <Badge tone={PRIORITY_TONE[i.priority]}>{PRIORITY_LABEL[i.priority]}</Badge>
          {i.overdueDays > 0 && <span className="text-[11.5px] font-bold text-bad">{i.overdueDays === 1 ? '1 day late' : `${i.overdueDays} days late`}</span>}
          {i.time && <span className="flex items-center gap-1 text-[11.5px] font-semibold text-faint"><Clock className="h-3 w-3" /> {i.due && i.priority === 'upcoming' ? `${fmtLongDate(i.due).split(',')[0]} ` : ''}{time12(i.time)}</span>}
          {!i.time && i.due && i.priority === 'upcoming' && <span className="text-[11.5px] font-semibold text-faint">{fmtLongDate(i.due)}</span>}
        </span>
      </button>
      <span className="flex items-center gap-1 max-sm:col-span-3 max-sm:justify-end">
        {guideFirst ? (
          <Button size="sm" variant={first ? 'primary' : 'secondary'} onClick={() => go.guide(i)}><Compass className="h-3.5 w-3.5" /> Guide me</Button>
        ) : (
          <Button size="sm" variant={first ? 'primary' : 'secondary'} onClick={() => go.open(i)}>{i.action.label}</Button>
        )}
        <Menu>
          <MenuTrigger asChild>
            <button type="button" aria-label={`More for “${i.title}”`} className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-faint transition hover:bg-hover hover:text-fg">
              <MoreHorizontal className="h-4 w-4" />
            </button>
          </MenuTrigger>
          <MenuContent>
            {guideFirst ? <MenuItem onSelect={() => go.open(i)}><Eye className="h-4 w-4" /> {i.action.label}</MenuItem> : guided && <MenuItem onSelect={() => go.guide(i)}><Compass className="h-4 w-4" /> Guide me through it</MenuItem>}
            <MenuItem onSelect={() => snooze.mutate({ key: i.key, for: '1h' })}><Clock className="h-4 w-4" /> Remind me in 1 hour</MenuItem>
            <MenuItem onSelect={() => snooze.mutate({ key: i.key, for: '3h' })}><Clock className="h-4 w-4" /> Remind me in 3 hours</MenuItem>
            <MenuItem onSelect={() => snooze.mutate({ key: i.key, for: 'tomorrow' })}><CalendarClock className="h-4 w-4" /> Tomorrow morning</MenuItem>
            <MenuItem onSelect={() => dismiss.mutate(i.key)}><BellOff className="h-4 w-4" /> Don’t suggest this</MenuItem>
          </MenuContent>
        </Menu>
      </span>
    </li>
  )
}

// ---------- Today's plan ----------

const PLAN_MAX = 6
type Filter = 'all' | Priority

export function TodayPlan() {
  const { data: g, isLoading, error, refetch } = useGuide()
  const [filter, setFilter] = useState<Filter>('all')
  const [more, setMore] = useState(false)
  const [dialog, setDialog] = useState<null | 'summary' | 'hidden' | 'settings'>(null)
  if (error) {
    return (
      <Panel title="Today’s plan">
        <div className="flex items-center gap-4">
          <Mascot state="error" size={56} />
          <div className="min-w-0 flex-1 text-[13px]">
            <p className="font-bold">Your plan could not be loaded.</p>
            <p className="text-dim">{(error as Error).message}</p>
          </div>
          <Button size="sm" variant="secondary" onClick={() => refetch()}>Try again</Button>
        </div>
      </Panel>
    )
  }
  const list = (g?.items || []).filter((i) => filter === 'all' || i.priority === filter)
  const shown = more ? list : list.slice(0, PLAN_MAX)
  const filters: { value: Filter; label: string }[] = [
    { value: 'all', label: 'All' },
    ...(['critical', 'high', 'normal', 'upcoming'] as Priority[]).filter((p) => g?.counts[p]).map((p) => ({ value: p, label: `${PRIORITY_LABEL[p]} ${g!.counts[p]}` })),
  ]
  return (
    <Panel
      title={
        <span className="flex items-center gap-3">
          Today’s plan
          {g && g.progress.total > 0 && <span className="text-[12.5px] font-bold text-faint">{g.progress.done}/{g.progress.total} done</span>}
        </span>
      }
      actions={
        <Menu>
          <MenuTrigger asChild>
            <button type="button" aria-label="Plan options" className="grid h-8 w-8 place-items-center rounded-full text-faint transition hover:bg-hover hover:text-fg"><MoreHorizontal className="h-4 w-4" /></button>
          </MenuTrigger>
          <MenuContent>
            <MenuItem onSelect={() => setDialog('summary')}><Check className="h-4 w-4" /> Day summary</MenuItem>
            <MenuItem onSelect={() => setDialog('hidden')} disabled={!g?.hidden.length}><BellOff className="h-4 w-4" /> Hidden ({g?.hidden.length || 0})</MenuItem>
            <MenuItem onSelect={() => setDialog('settings')}><Settings2 className="h-4 w-4" /> Guide settings</MenuItem>
          </MenuContent>
        </Menu>
      }
    >
      {isLoading || !g ? (
        <div className="space-y-2" aria-busy="true" aria-label="Loading your plan">{Array.from({ length: 4 }).map((_, n) => <Skeleton key={n} className="h-16" />)}</div>
      ) : (
        <>
          {filters.length > 2 && (
            <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="Show">
              {filters.map((f) => (
                <button key={f.value} type="button" onClick={() => { setFilter(f.value); setMore(false) }} aria-pressed={filter === f.value} className={cn('rounded-full border px-3 py-1 text-xs font-bold transition', filter === f.value ? 'border-accent bg-tint text-accent' : 'border-line text-dim hover:bg-hover')}>
                  {f.label}
                </button>
              ))}
            </div>
          )}
          {g.partial.length > 0 && (
            <p className="mb-3 rounded-xl bg-warn-d px-3 py-2 text-[12px] font-semibold text-warn" role="status">
              Could not check {g.partial.map((s) => SOURCE_NAME[s] || s).join(', ')} just now; the rest of your plan is up to date.
            </p>
          )}
          <ul className="space-y-2">
            {shown.map((i, n) => <ItemRow key={i.key} i={i} first={n === 0 && filter === 'all'} prefs={g.prefs} />)}
            {!shown.length && (
              <li className="flex items-center gap-4 rounded-[18px] bg-s2 px-4 py-5">
                <Mascot state={g.progress.done ? 'completion' : 'idle'} size={52} label={false} />
                <span className="text-[13px] text-dim">{filter === 'all' ? (g.progress.done ? 'Everything on your plan is done for now.' : 'Nothing is waiting for you right now.') : 'Nothing in this group.'}</span>
              </li>
            )}
          </ul>
          {list.length > shown.length && <button type="button" onClick={() => setMore(true)} className="mt-3 block w-full text-center text-[12.5px] font-bold text-accent hover:underline">Show {list.length - shown.length} more</button>}
          {g.completed.length > 0 && (
            <details className="mt-4 rounded-[18px] bg-s2 px-4 py-3">
              <summary className="cursor-pointer text-[13px] font-bold">Done today · {g.completed.length}</summary>
              <ul className="mt-2 space-y-2">
                {g.completed.map((d) => (
                  <li key={d.key} className="flex items-start gap-2.5 text-[12.5px]">
                    <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-md bg-ok-d text-ok"><Check className="h-3.5 w-3.5" /></span>
                    <span className="min-w-0 flex-1">
                      <b className="block font-semibold [overflow-wrap:anywhere]">{d.title}</b>
                      <small className="text-faint">{[d.how, d.at && new Date(d.at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })].filter(Boolean).join(' · ')}</small>
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
      {dialog === 'summary' && <DaySummaryDialog prefs={g?.prefs} onClose={() => setDialog(null)} />}
      {dialog === 'hidden' && g && <HiddenDialog g={g} onClose={() => setDialog(null)} />}
      {dialog === 'settings' && g && <GuideSettingsDialog prefs={g.prefs} onClose={() => setDialog(null)} />}
    </Panel>
  )
}

// ---------- Next best action ----------

export function NextBest() {
  const { data: g, isLoading, error } = useGuide()
  const go = useGo()
  const [summary, setSummary] = useState(false)
  const mood = moodOf(g, isLoading, !!error)
  const expert = g?.prefs.mode === 'expert'
  const next = g?.next && g.next.priority !== 'upcoming' ? g.next : null
  const pct = g && g.progress.total ? (g.progress.done / g.progress.total) * 100 : 0
  const guided = !!next?.guide && canGuide(next.guide)
  return (
    <div className="flex min-w-0 flex-col rounded-[26px] border border-card-line bg-surface p-5 shadow-panel max-lg:order-first md:p-6 lg:sticky lg:top-24 lg:self-start">
      <div className="flex items-start gap-4">
        {!expert && <Mascot state={mood} size={76} />}
        <div className="min-w-0 flex-1">
          <small className="block text-[10.5px] font-extrabold uppercase tracking-wider text-accent">Next best action</small>
          {isLoading || !g ? (
            <Skeleton className="mt-2 h-14" />
          ) : next ? (
            <>
              <b className="mt-1 block text-[19px] font-extrabold leading-snug tracking-tight [overflow-wrap:anywhere]">{next.title}</b>
              <p className="mt-1 text-[13px] leading-relaxed text-dim">{next.reason}</p>
              <span className="mt-2 inline-flex"><Badge tone={PRIORITY_TONE[next.priority]}>{PRIORITY_LABEL[next.priority]}</Badge></span>
            </>
          ) : (
            <>
              <b className="mt-1 block text-[19px] font-extrabold tracking-tight">{g.progress.done ? 'All clear for now' : 'Nothing waiting'}</b>
              <p className="mt-1 text-[13px] text-dim">{g.counts.upcoming ? `${g.counts.upcoming} coming up in the next few days.` : 'New work will show here as soon as it arrives.'}</p>
            </>
          )}
        </div>
      </div>
      {next && (
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          {guided && <Button variant="secondary" onClick={() => go.guide(next)}><Compass className="h-4 w-4" /> Guide me</Button>}
          <Button onClick={() => go.open(next)}>{next.action.label}</Button>
        </div>
      )}
      {g && (
        <div className="mt-5 flex items-center gap-3 border-t border-line pt-4">
          <Ring value={pct} label="Today’s progress" />
          <div className="min-w-0 flex-1">
            <b className="block text-[14px]">{g.progress.total ? `${g.progress.done} of ${g.progress.total} done today` : 'No work planned yet today'}</b>
            <small className="text-[11.5px] text-faint">Counted only when the record shows it is done.</small>
          </div>
          <Button size="sm" variant="secondary" onClick={() => setSummary(true)}>Day summary</Button>
        </div>
      )}
      {g && g.schedule.length > 0 && (
        <ul className="mt-4 space-y-1.5" aria-label="Today’s schedule">
          {g.schedule.slice(0, 4).map((s) => (
            <li key={s.key} className="flex items-center gap-3 text-[12.5px]">
              <span className="w-[64px] shrink-0 font-bold tabular-nums">{time12(s.time)}</span>
              <span className="h-px w-3 bg-line" />
              <span className="min-w-0 truncate text-dim">{s.title}</span>
            </li>
          ))}
        </ul>
      )}
      {summary && <DaySummaryDialog prefs={g?.prefs} onClose={() => setSummary(false)} />}
    </div>
  )
}

// ---------- End of day ----------

function DaySummaryDialog({ prefs, onClose }: { prefs?: GuidePrefs; onClose: () => void }) {
  const { data: d, isLoading, error } = useDaySummary(true)
  const [talking, setTalking] = useState(false)
  const lang = effectiveLang(prefs?.lang || 'en')
  useEffect(() => {
    if (d && prefs?.voice) speak(sayWrapUp(d.counts.done, d.counts.open, lang), lang, setTalking)
    return () => stopSpeaking()
  }, [d, prefs?.voice, lang])
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Day summary" description={d ? fmtLongDate(d.date) : undefined} footer={<Button onClick={onClose}>Close</Button>}>
      {error ? (
        <p className="text-[13px] text-bad">{(error as Error).message}</p>
      ) : isLoading || !d ? (
        <Skeleton className="h-32" />
      ) : (
        <>
          <div className="flex items-center gap-4">
            {prefs?.mode !== 'expert' && <Mascot state={talking ? 'speaking' : d.counts.open ? 'idle' : 'completion'} size={64} />}
            <p className="text-[14px] leading-relaxed">{sayWrapUp(d.counts.done, d.counts.open, 'en')}{d.counts.criticalOpen ? ` ${d.counts.criticalOpen} of them ${d.counts.criticalOpen === 1 ? 'is' : 'are'} urgent.` : ''}</p>
          </div>
          {d.done.length > 0 && (
            <>
              <h4 className="mt-5 text-[12px] font-extrabold uppercase tracking-wider text-faint">Done</h4>
              <ul className="mt-2 space-y-2">
                {d.done.map((x) => (
                  <li key={x.key} className="flex items-start gap-2.5 text-[13px]">
                    <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-md bg-ok-d text-ok"><Check className="h-3.5 w-3.5" /></span>
                    <span className="min-w-0"><b className="block font-semibold">{x.title}</b>{x.how && <small className="text-faint">{x.how}</small>}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {d.open.length > 0 && (
            <>
              <h4 className="mt-5 text-[12px] font-extrabold uppercase tracking-wider text-faint">Still open</h4>
              <ul className="mt-2 space-y-2">
                {d.open.map((x) => (
                  <li key={x.key} className="flex items-center gap-2.5 text-[13px]">
                    <Badge tone={PRIORITY_TONE[x.priority]}>{PRIORITY_LABEL[x.priority]}</Badge>
                    <span className="min-w-0 truncate">{x.title}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {d.goneWithoutProof > 0 && <p className="mt-4 text-[12px] text-faint">{d.goneWithoutProof} {d.goneWithoutProof === 1 ? 'item' : 'items'} left your list without being done (moved to another day, reassigned or closed); not counted as done.</p>}
        </>
      )}
    </Dialog>
  )
}

function HiddenDialog({ g, onClose }: { g: GuideToday; onClose: () => void }) {
  const restore = useRestore()
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Hidden from your plan" description="Snoozed until later, or ones you asked not to see." footer={<Button onClick={onClose}>Close</Button>}>
      <ul className="space-y-2">
        {g.hidden.map((h) => (
          <li key={h.key} className="flex items-center gap-3 rounded-xl bg-s2 px-3 py-2.5 text-[13px]">
            <span className="min-w-0 flex-1">
              <b className="block truncate">{h.title}</b>
              <small className="text-faint">{h.why === 'snoozed' && h.until ? `Back at ${new Date(h.until).toLocaleString('en-IN', { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })}` : 'Not suggested'}</small>
            </span>
            <Button size="sm" variant="secondary" loading={restore.isPending && restore.variables === h.key} onClick={() => restore.mutate(h.key)}>Show again</Button>
          </li>
        ))}
        {!g.hidden.length && <li className="py-6 text-center text-[13px] text-faint">Nothing hidden.</li>}
      </ul>
    </Dialog>
  )
}

// ---------- Settings: mode, voice, language ----------

const MODES: { value: GuideMode; title: string; body: string }[] = [
  { value: 'beginner', title: 'Beginner', body: 'Mango explains each item and offers to walk you through the screens.' },
  { value: 'smart', title: 'Smart', body: 'Your plan in order, with the next step suggested after each piece of work.' },
  { value: 'expert', title: 'Expert', body: 'A short list only: no mascot, no explanations, no pop-up suggestions.' },
  { value: 'voice', title: 'Voice', body: 'Like Smart, and Mango reads the plan, the next step and each walkthrough step aloud.' },
]

export function GuideSettingsDialog({ prefs, onClose }: { prefs: GuidePrefs; onClose: () => void }) {
  const save = useSavePrefs()
  const [, setVoices] = useState(0)
  useEffect(() => {
    if (!canSpeak()) return
    const h = () => setVoices((n) => n + 1)
    window.speechSynthesis.addEventListener('voiceschanged', h)
    return () => window.speechSynthesis.removeEventListener('voiceschanged', h)
  }, [])
  const set = (p: Partial<GuidePrefs>) => save.mutate(p)
  const missing = prefs.voice && prefs.lang !== 'en' && !hasVoice(prefs.lang)
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="MangoFlo Guide settings" description="Only for you; saved to your account." footer={<Button onClick={onClose}>Done</Button>}>
      <fieldset>
        <legend className="text-[13px] font-bold">How much help</legend>
        <div className="mt-2 grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Guide mode">
          {MODES.map((m) => (
            <button
              key={m.value}
              type="button"
              role="radio"
              aria-checked={prefs.mode === m.value}
              onClick={() => set(m.value === 'voice' ? { mode: 'voice', voice: true } : { mode: m.value })}
              className={cn('rounded-2xl border p-3 text-left transition', prefs.mode === m.value ? 'border-accent bg-tint' : 'border-line hover:bg-hover')}
            >
              <b className="block text-[13.5px]">{m.title}</b>
              <small className="text-[12px] leading-snug text-dim">{m.body}</small>
            </button>
          ))}
        </div>
      </fieldset>
      <div className="mt-5">
        <Switch
          checked={prefs.voice}
          onChange={(v) => set(v ? { voice: true } : { voice: false, ...(prefs.mode === 'voice' ? { mode: 'smart' as const } : {}) })}
          disabled={!canSpeak()}
          label="Speak to me"
          hint={canSpeak() ? 'Off by default. Uses this device’s own voice; nothing is recorded or sent anywhere.' : 'This browser cannot speak.'}
        />
      </div>
      <div className="mt-5">
        <p className="text-[13px] font-bold">Language for Mango’s voice</p>
        <Segmented className="mt-2" label="Voice language" value={prefs.lang} onChange={(lang) => set({ lang })} options={(['en', 'ta', 'hi'] as const).map((l) => ({ value: l, label: LANG_NAME[l] }))} />
        {missing && <p className="mt-2 text-[12px] font-semibold text-warn">This device has no {LANG_NAME[prefs.lang]} voice installed, so Mango speaks English here. Add the voice in your phone or computer’s speech settings.</p>}
        {canSpeak() && (
          <button type="button" onClick={() => speak(prefs.lang === 'ta' ? 'வணக்கம்! நான் மேங்கோ, உங்கள் வழிகாட்டி.' : prefs.lang === 'hi' ? 'नमस्ते! मैं मैंगो हूँ, आपका गाइड।' : 'Hello! I am Mango, your guide.', effectiveLang(prefs.lang))} className="mt-3 inline-flex items-center gap-1.5 text-[12.5px] font-bold text-accent hover:underline">
            <Volume2 className="h-3.5 w-3.5" /> Try the voice
          </button>
        )}
      </div>
      {save.isError && <p className="mt-3 flex items-center gap-1.5 text-[12px] text-bad"><X className="h-3.5 w-3.5" /> Not saved. Try again.</p>}
    </Dialog>
  )
}

// ---------- The dashboard row ----------

/** Today's plan and the next best action, between the greeting and the rest of the dashboard. */
export function GuideRow() {
  return (
    <section className="mb-6 grid gap-4 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]" aria-label="MangoFlo Guide">
      <TodayPlan />
      <NextBest />
    </section>
  )
}

