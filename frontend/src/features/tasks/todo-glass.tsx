import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { motion } from 'motion/react'
import { ArrowRight, ChevronLeft, ChevronRight, Compass, Sparkles } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { addDays, cn } from '@/lib/utils'
import { DUR, EASE_OUT } from '@/lib/motion'
import { Button } from '@/components/ui/button'
import { useGuide } from '../guide/data'
import { useGo } from '../guide/dashboard'
import { canGuide } from '../guide/tour/store'

/**
 * Round tick box for a to-do. A real checkbox (keyboard, screen readers, tests) drawn as a circle;
 * when it is ticked the mark draws itself in 350 ms.
 */
export function TodoCheck({ checked, onChange, disabled, label }: { checked: boolean; onChange?: () => void; disabled?: boolean; label: string }) {
  return (
    <span className="relative mt-0.5 grid h-[22px] w-[22px] shrink-0 place-items-center">
      <input
        type="checkbox"
        checked={checked}
        onChange={onChange}
        disabled={disabled}
        aria-label={label}
        className={cn(
          'peer absolute inset-0 cursor-pointer appearance-none rounded-full border-2 transition-[background-color,border-color,transform] duration-200 active:scale-90 disabled:cursor-default',
          'border-[color-mix(in_srgb,var(--text)_28%,transparent)] hover:border-accent checked:border-ok checked:bg-ok',
          'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        )}
      />
      {checked && (
        <svg viewBox="0 0 16 16" className="check-draw check-pop pointer-events-none relative h-3.5 w-3.5 text-white" aria-hidden>
          <path d="M3.2 8.6l3 3L12.8 4.8" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
    </span>
  )
}

/** A glass card for the to-do side column. */
function RailCard({ title, aside, children, className }: { title: ReactNode; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn('rounded-[26px] border border-card-line bg-surface p-4 shadow-panel md:p-5', className)}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-[15px] font-extrabold tracking-tight">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  )
}

/** Today's progress: a ring that eases to the share of the day's to-dos done (550 ms), and what is left. */
export function ProgressCard({ done, total, rows }: { done: number; total: number; rows: { label: string; n: number; tone?: 'bad' }[] }) {
  const pct = total ? Math.round((done / total) * 100) : 0
  const R = 42
  const C = 2 * Math.PI * R
  return (
    <RailCard title="Daily progress" aside={<span className="text-[12px] font-bold text-faint">{total ? `${done} of ${total} done` : 'Nothing planned'}</span>}>
      <div className="flex items-center gap-4">
        <div className="relative grid h-[104px] w-[104px] shrink-0 place-items-center" role="img" aria-label={`${pct}% of this day's to-dos done`}>
          <svg viewBox="0 0 100 100" className="absolute inset-0 -rotate-90">
            <circle cx="50" cy="50" r={R} fill="none" stroke="color-mix(in srgb, var(--accent) 14%, transparent)" strokeWidth="10" />
            <motion.circle
              cx="50"
              cy="50"
              r={R}
              fill="none"
              stroke="url(#todo-ring)"
              strokeWidth="10"
              strokeLinecap="round"
              strokeDasharray={C}
              initial={{ strokeDashoffset: C }}
              animate={{ strokeDashoffset: C * (1 - pct / 100) }}
              transition={{ duration: DUR.progress, ease: EASE_OUT }}
            />
            <defs>
              <linearGradient id="todo-ring" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stopColor="#a5a3ff" />
                <stop offset="1" stopColor="var(--accent)" />
              </linearGradient>
            </defs>
          </svg>
          <b className="relative text-[22px] font-extrabold tabular-nums tracking-tight">{pct}%</b>
        </div>
        <ul className="min-w-0 flex-1 space-y-1.5">
          {rows.map((r) => (
            <li key={r.label} className="flex items-center justify-between gap-2 text-[13px]">
              <span className="truncate font-semibold text-dim">{r.label}</span>
              <b className={cn('tabular-nums', r.tone === 'bad' && r.n > 0 && 'text-bad')}>{r.n}</b>
            </li>
          ))}
        </ul>
      </div>
    </RailCard>
  )
}

const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']
const monthStart = (d: string) => `${d.slice(0, 7)}-01`
const shiftMonth = (m: string, by: number) => {
  const [y, mo] = m.split('-').map(Number)
  const t = new Date(Date.UTC(y, mo - 1 + by, 1))
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-01`
}

/**
 * Month calendar for the to-do list: the picked day's week is banded, today is ringed, and a dot marks
 * days that still have open to-dos (counts from the same /tasks/days the date strip uses).
 */
export function MonthCalendar({ date, today, userId, onGo }: { date: string; today: string; userId: string; onGo: (d: string) => void }) {
  const [month, setMonth] = useState(monthStart(date))
  const [seen, setSeen] = useState(date)
  // Picking a day in another month (from the strip) brings the calendar along.
  if (seen !== date) {
    setSeen(date)
    if (monthStart(date) !== month) setMonth(monthStart(date))
  }
  const first = new Date(`${month}T12:00:00Z`)
  const lead = (first.getUTCDay() + 6) % 7 // Monday first
  const start = addDays(month, -lead)
  const cells = Array.from({ length: 42 }, (_, i) => addDays(start, i))
  const end = cells[41]
  const counts = useQuery({
    queryKey: ['tasks', 'days', start, end, userId],
    queryFn: () => get<Record<string, { n: number; open: number }>>(`/tasks/days${qs({ from: start, to: end, userId })}`),
  })
  const week = cells.findIndex((c) => c === date)
  const weekRow = week >= 0 ? Math.floor(week / 7) : -1
  const title = first.toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
  return (
    <RailCard
      title={title}
      aside={
        <span className="flex gap-1">
          <button type="button" onClick={() => setMonth(shiftMonth(month, -1))} aria-label="Previous month" className="press grid h-8 w-8 place-items-center rounded-full bg-[color-mix(in_srgb,var(--text)_6%,transparent)] text-dim hover:text-fg">
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button type="button" onClick={() => setMonth(shiftMonth(month, 1))} aria-label="Next month" className="press grid h-8 w-8 place-items-center rounded-full bg-[color-mix(in_srgb,var(--text)_6%,transparent)] text-dim hover:text-fg">
            <ChevronRight className="h-4 w-4" />
          </button>
        </span>
      }
    >
      <div className="grid grid-cols-7 text-center text-[11px] font-bold text-faint" aria-hidden>
        {WEEKDAYS.map((w) => (
          <span key={w} className="pb-1.5">
            {w}
          </span>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-y-1" role="grid" aria-label={`${title}: pick a day`}>
        {cells.map((d, i) => {
          const inMonth = d.slice(0, 7) === month.slice(0, 7)
          const open = counts.data?.[d]?.open || 0
          const selected = d === date
          const row = Math.floor(i / 7)
          const col = i % 7
          return (
            <span
              key={d}
              role="gridcell"
              className={cn(
                'relative grid place-items-center py-0.5',
                row === weekRow && 'bg-[color-mix(in_srgb,var(--accent)_10%,transparent)]',
                row === weekRow && col === 0 && 'rounded-l-full',
                row === weekRow && col === 6 && 'rounded-r-full',
              )}
            >
              <button
                type="button"
                onClick={() => onGo(d)}
                aria-current={selected ? 'date' : undefined}
                aria-label={`${new Date(`${d}T12:00:00Z`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })}${open ? `, ${open} open` : ''}`}
                className={cn(
                  'press relative grid h-9 w-9 place-items-center rounded-full text-[13px] font-bold tabular-nums',
                  selected ? 'bg-accent bg-[image:var(--accent-grad)] text-accent-fg shadow-[0_6px_16px_color-mix(in_srgb,var(--accent)_35%,transparent)]' : 'hover:bg-hover',
                  !selected && !inMonth && 'text-faint opacity-60',
                  !selected && d === today && 'ring-2 ring-inset ring-accent',
                )}
              >
                {Number(d.slice(8))}
                {open > 0 && <i className={cn('absolute bottom-1 h-1 w-1 rounded-full', selected ? 'bg-white' : 'bg-accent')} aria-hidden />}
              </button>
            </span>
          )
        })}
      </div>
    </RailCard>
  )
}

/** What MangoFlo Guide recommends next, with Guide me where a walkthrough exists. Refreshes as to-dos are ticked. */
export function NextUp() {
  const { data: g } = useGuide()
  const go = useGo()
  const next = g?.next && g.next.priority !== 'upcoming' ? g.next : null
  return (
    <RailCard title={<span className="inline-flex items-center gap-1.5"><Sparkles className="h-4 w-4 text-accent" /> Next up</span>}>
      {!g ? (
        <div className="h-16 animate-pulse rounded-2xl bg-s2" />
      ) : !next ? (
        <p className="text-[13px] text-dim">Nothing urgent is waiting. Plan tomorrow or pick something from your list.</p>
      ) : (
        <motion.div key={next.key} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: DUR.page, ease: EASE_OUT }}>
          <b className="block text-[14.5px] font-extrabold leading-snug tracking-tight">{next.title}</b>
          <p className="mt-1 text-[12.5px] leading-relaxed text-dim">{next.reason}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {next.guide && canGuide(next.guide) && (
              <Button size="sm" variant="secondary" onClick={() => go.guide(next)}>
                <Compass className="h-3.5 w-3.5" /> Guide me
              </Button>
            )}
            <Button size="sm" onClick={() => go.open(next)}>
              {next.action.label} <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        </motion.div>
      )}
    </RailCard>
  )
}
