import type { ReactNode } from 'react'
import { ExternalLink } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Badge } from '@/components/ui/misc'
import type { Status } from './types'
import { STATUS_TONE, plural, type Blocked } from './util'

/** Segmented options are 32px high; on a phone each one is 36px (the reach of a thumb). Pass it as the `className` of every Segmented here. */
export const SEG_TOUCH = '[&_button]:max-md:h-9'

/** A short coloured note: what to know before pressing a button, or what went wrong. */
export function Callout({ tone = 'info', title, children, role, className, id }: { tone?: 'info' | 'warn' | 'bad' | 'ok'; title?: ReactNode; children?: ReactNode; role?: 'alert' | 'status'; className?: string; id?: string }) {
  return (
    <div
      id={id}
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
      {title && <b className="block text-[13.5px]">{title}</b>}
      {children && <div className={cn('text-dim', title && 'mt-0.5')}>{children}</div>}
    </div>
  )
}

/** A labelled group of fields inside a form, with a heading a screen reader announces. */
export function Fieldset({ legend, children, className }: { legend: string; children: ReactNode; className?: string }) {
  return (
    <fieldset className={cn('min-w-0 rounded-2xl border border-line p-3.5', className)}>
      <legend className="px-1 text-xs font-extrabold uppercase tracking-wider text-dim">{legend}</legend>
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
      <dt className="text-xs text-dim">{label}</dt>
      <dd className="wrap-anywhere text-[13.5px] font-semibold">{children}</dd>
    </div>
  )
}

/** The small heading of a section of a panel. */
export function SectionTitle({ children, id, extra }: { children: ReactNode; id?: string; extra?: ReactNode }) {
  return (
    <div className="mb-1.5 flex flex-wrap items-center gap-2">
      <h3 id={id} className="flex-1 text-xs font-extrabold uppercase tracking-wider text-dim">{children}</h3>
      {extra}
    </div>
  )
}

/** A titled block of the panel (the title names the region for a screen reader). */
export function Block({ title, id, extra, children }: { title: string; id: string; extra?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={id}>
      <SectionTitle id={id} extra={extra}>{title}</SectionTitle>
      {children}
    </section>
  )
}

export function StatusBadge({ status, label }: { status: Status; label: string }) {
  return <Badge tone={STATUS_TONE[status]}>{label}</Badge>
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

/** Shown when the browser would not open a new tab: the same audited link, to open by hand (it works for a few minutes). */
export function BlockedLink({ link, onClose }: { link: Blocked; onClose: () => void }) {
  return (
    <Callout tone="warn" role="status" title="Your browser did not open a new tab">
      <p>
        <a href={link.url} target="_blank" rel="noreferrer" className="inline-flex min-h-9 items-center gap-1 font-bold text-accent underline">
          Open the statement <ExternalLink className="h-3.5 w-3.5" aria-hidden />
        </a>
        . This link works for {plural(Math.max(1, Math.round(link.seconds / 60)), 'minute')}.
      </p>
      <Button size="sm" variant="ghost" className="mt-1 min-h-9" onClick={onClose}>Dismiss</Button>
    </Callout>
  )
}
