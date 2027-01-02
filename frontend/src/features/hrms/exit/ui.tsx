import type { ReactNode } from 'react'
import { Check, CircleDashed, ExternalLink, Loader2, Minus, TriangleAlert } from 'lucide-react'
import { cn } from '@/lib/utils'
import { fmtBytes } from '@/lib/files'
import { Button } from '@/components/ui/button'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Badge } from '@/components/ui/misc'
import { fmtWhen } from '../util'
import type { CaseStatus, FileMeta, ItemStatus, NoticeState, Progress, TrackerStep } from './types'
import { CASE_TONE, ITEM_STATUS, NOTICE_TONE, STEP_STATE, noticeWords, plural, progressText, words, type Blocked } from './util'

/** Segmented options are 32px high; on a phone each one is 36px (the reach of a thumb). Pass it as the `className` of every Segmented here. */
export const SEG_TOUCH = '[&_button]:max-md:h-9'

/** A short coloured note: what to know before pressing a button, or what went wrong. */
export function Callout({ tone = 'info', title, children, role, className }: { tone?: 'info' | 'warn' | 'bad' | 'ok'; title?: ReactNode; children?: ReactNode; role?: 'alert' | 'status'; className?: string }) {
  return (
    <div
      role={role}
      className={cn(
        'rounded-2xl border px-4 py-3 text-[13px] wrap-anywhere',
        tone === 'info' && 'border-info/30 bg-info-d',
        tone === 'warn' && 'border-warn/35 bg-warn-d',
        tone === 'bad' && 'border-bad/35 bg-bad-d',
        tone === 'ok' && 'border-ok/35 bg-ok-d',
        className,
      )}
    >
      {title && <b className={cn('block text-[13.5px]', tone === 'bad' && 'text-bad', tone === 'warn' && 'text-warn', tone === 'ok' && 'text-ok', tone === 'info' && 'text-info')}>{title}</b>}
      {children && <div className={cn('text-dim', title && 'mt-0.5')}>{children}</div>}
    </div>
  )
}

/** A labelled group of fields inside a form, with a heading a screen reader announces. */
export function Fieldset({ legend, children, className }: { legend: string; children: ReactNode; className?: string }) {
  return (
    <fieldset className={cn('min-w-0 rounded-2xl border border-line p-3.5', className)}>
      <legend className="px-1 text-xs font-extrabold uppercase tracking-wider text-faint">{legend}</legend>
      {children}
    </fieldset>
  )
}

/** A two-column "label: value" grid of the panels. */
export function Facts({ children, className }: { children: ReactNode; className?: string }) {
  return <dl className={cn('grid gap-x-4 gap-y-2.5 sm:grid-cols-2', className)}>{children}</dl>
}
/** One "label: value" pair of the panels; long words wrap instead of pushing the page sideways. */
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-faint">{label}</dt>
      <dd className="wrap-anywhere text-[13.5px] font-semibold">{children}</dd>
    </div>
  )
}

/** The small heading of a section of a panel. */
export function SectionTitle({ children, id, extra }: { children: ReactNode; id?: string; extra?: ReactNode }) {
  return (
    <div className="mb-1.5 flex flex-wrap items-center gap-2">
      <h3 id={id} className="flex-1 text-xs font-extrabold uppercase tracking-wider text-faint">{children}</h3>
      {extra}
    </div>
  )
}

/** A figure of a count; a tone marks a count that needs a look. */
export function StatusBadge({ status, label }: { status: CaseStatus; label: string }) {
  return <Badge tone={CASE_TONE[status]}>{label}</Badge>
}
export function NoticeBadge({ state, daysLeft }: { state: NoticeState; daysLeft: number | null }) {
  return <Badge tone={NOTICE_TONE[state]}>{noticeWords(state, daysLeft)}</Badge>
}
export function ItemBadge({ status }: { status: ItemStatus }) {
  const s = ITEM_STATUS[status]
  return <Badge tone={s.tone}>{s.label}</Badge>
}

/** The counted progress of a clearance, as a bar and the server's own words ("3 of 10 completed, 30%"). */
export function ProgressBar({ p, compact }: { p: Pick<Progress, 'completed' | 'total' | 'percent'>; compact?: boolean }) {
  const text = progressText(p)
  return (
    <div className={cn('min-w-0', compact ? 'min-w-28' : '')}>
      <div className="h-1.5 overflow-hidden rounded-full bg-s2" role="progressbar" aria-label="Clearance progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={p.percent} aria-valuetext={text}>
        <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${p.percent}%` }} />
      </div>
      <small className="mt-0.5 block whitespace-nowrap text-xs text-dim">{text}</small>
    </div>
  )
}

/**
 * The twelve steps of the exit as the server computed them just now. A step is done, next, waiting or skipped (a withdrawn case); the
 * settlement step says what the server says, "Not set up yet" until that phase exists, and an unreadable one is shown as unknown, never as done.
 */
export function Tracker({ steps }: { steps: TrackerStep[] }) {
  return (
    <ol className="space-y-0" aria-label="The twelve steps of the exit">
      {steps.map((s, i) => {
        const unknown = s.settlementState === 'unknown'
        const st = unknown ? { label: 'Unknown', tone: 'warn' as const } : STEP_STATE[s.state]
        return (
          <li key={s.key} className="relative flex gap-3 pb-3 last:pb-0" aria-current={s.state === 'current' ? 'step' : undefined}>
            {i < steps.length - 1 && <span className="absolute left-[13px] top-7 h-[calc(100%-1.5rem)] w-px bg-line" aria-hidden />}
            <span
              className={cn(
                'relative grid h-7 w-7 shrink-0 place-items-center rounded-full border text-[11px] font-extrabold',
                s.state === 'done' && !unknown && 'border-ok/40 bg-ok-d text-ok',
                s.state === 'current' && 'border-accent bg-tint text-accent',
                (s.state === 'pending' || s.state === 'skipped') && !unknown && 'border-line bg-surface text-faint',
                unknown && 'border-warn/40 bg-warn-d text-warn',
              )}
              aria-hidden
            >
              {unknown ? <TriangleAlert className="h-3.5 w-3.5" /> : s.state === 'done' ? <Check className="h-3.5 w-3.5" /> : s.state === 'skipped' ? <Minus className="h-3.5 w-3.5" /> : s.state === 'current' ? <CircleDashed className="h-3.5 w-3.5" /> : s.n}
            </span>
            <div className="min-w-0 flex-1 pt-0.5">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <b className="text-[13.5px]">{s.label}</b>
                <Badge tone={st.tone}>{st.label}</Badge>
                {s.at && s.state === 'done' && <small className="text-xs text-faint">{fmtWhen(s.at)}</small>}
              </div>
              <p className="wrap-anywhere text-xs text-dim">{words(s.detail)}</p>
            </div>
          </li>
        )
      })}
    </ol>
  )
}

/**
 * A list as a table on a computer and as a stack of cards on a phone (a wide table would scroll sideways inside the page). Both open the
 * same row; the cards name it for a screen reader, with its badges.
 */
export function TableOrCards<T extends { id: string }>({ id, label, rows, columns, card, onOpen, openLabel }: {
  id: string
  label: string
  rows: T[]
  columns: Column<T>[]
  card: (row: T) => ReactNode
  onOpen: (row: T) => void
  openLabel: (row: T) => string
}) {
  return (
    <>
      <div className="hidden md:block">
        <DataTable id={id} rows={rows} columns={columns} onRowClick={onOpen} />
      </div>
      <ul className="space-y-2 md:hidden" aria-label={label}>
        {rows.map((r) => (
          <li key={r.id}>
            <button type="button" onClick={() => onOpen(r)} aria-label={openLabel(r)} className="flex min-h-11 w-full flex-col gap-1.5 rounded-2xl border border-line bg-surface p-3.5 text-left wrap-anywhere hover:bg-hover">
              {card(r)}
            </button>
          </li>
        ))}
      </ul>
    </>
  )
}

/** A button that opens a confidential paper in a new tab, with its busy state. */
export function OpenButton({ busy, onClick, children, label }: { busy: boolean; onClick: () => void; children: ReactNode; label?: string }) {
  return (
    <Button size="sm" variant="secondary" onClick={onClick} disabled={busy} aria-label={label} className="min-h-9">
      {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <ExternalLink className="h-4 w-4" aria-hidden />} {children}
    </Button>
  )
}

/** Shown when the browser would not open a new tab: the same audited link, to open by hand (it works for a few minutes). */
export function BlockedLink({ link, onClose }: { link: Blocked; onClose: () => void }) {
  return (
    <Callout tone="warn" role="status" title="Your browser did not open a new tab">
      <p>
        <a href={link.url} target="_blank" rel="noreferrer" className="inline-flex min-h-9 items-center gap-1 font-bold text-accent underline">
          Open “{link.title}” <ExternalLink className="h-3.5 w-3.5" aria-hidden />
        </a>
        . This link works for {plural(Math.max(1, Math.round(link.seconds / 60)), 'minute')}.
      </p>
      <Button size="sm" variant="ghost" className="mt-1 min-h-9" onClick={onClose}>Dismiss</Button>
    </Callout>
  )
}

/** The papers of a case (or the evidence of an item): name and size, each opened through the audited opener when its button is pressed. */
export function Papers({ label, files, busy, onOpen }: { label: string; files: FileMeta[]; busy: string | null; onOpen: (f: FileMeta) => void }) {
  if (!files.length) return null
  return (
    <ul className="space-y-1" aria-label={label}>
      {files.map((f) => (
        <li key={f.id} className="flex items-center gap-2 rounded-xl border border-line px-3 py-1.5">
          <span className="min-w-0 flex-1">
            <b className="block wrap-anywhere text-[13px]">{f.name}</b>
            <small className="text-xs text-faint">{fmtBytes(f.size)}</small>
          </span>
          <OpenButton busy={busy === f.id} onClick={() => onOpen(f)} label={`Open ${f.name}`}>Open</OpenButton>
        </li>
      ))}
    </ul>
  )
}
