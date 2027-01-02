import { useState, type ReactNode } from 'react'
import { ExternalLink, Loader2, Plus, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Input } from '@/components/ui/form'
import { Badge, ErrorState } from '@/components/ui/misc'
import { ApiError } from '@/lib/api'
import { plural } from '../util'
import type { Assignment, Repair, Status, Warranty } from './types'
import { ASSIGNMENT_STATUS, CONDITION_TONE, REPAIR_STATUS, STATUS_TONE, warrantyText, type Blocked } from './util'

export function StatusBadge({ status, label }: { status: Status; label: string }) {
  return <Badge tone={STATUS_TONE[status] || 'neutral'}>{label}</Badge>
}

export function ConditionBadge({ condition, label }: { condition: string; label: string }) {
  return <Badge tone={CONDITION_TONE[condition] || 'neutral'}>{label}</Badge>
}

/** The state of a warranty: shown only when it matters (ending soon or ended); a valid or missing one is plain text elsewhere. */
export function WarrantyBadge({ warranty }: { warranty: Warranty }) {
  if (warranty.state === 'expired') return <Badge tone="bad">Warranty ended</Badge>
  if (warranty.state === 'expiring') return <Badge tone="warn">{warrantyText(warranty)}</Badge>
  return null
}

export function AssignmentBadge({ a }: { a: Pick<Assignment, 'status'> }) {
  const s = ASSIGNMENT_STATUS[a.status]
  return <Badge tone={s.tone}>{s.label}</Badge>
}

/** The handover in one badge: acknowledged (with a signed copy, or without one), or not yet. */
export function AckBadge({ a }: { a: Pick<Assignment, 'acknowledgement'> }) {
  const k = a.acknowledgement
  if (!k.acknowledged) return <Badge tone="warn">Handover not acknowledged</Badge>
  return <Badge tone={k.mode === 'signed_copy' ? 'ok' : 'neutral'}>{k.mode === 'signed_copy' ? 'Signed copy recorded' : 'Acknowledged without a scan'}</Badge>
}

export function RepairBadge({ r }: { r: Pick<Repair, 'status'> }) {
  const s = REPAIR_STATUS[r.status]
  return <Badge tone={s.tone}>{s.label}</Badge>
}

/** The label that says a figure is a planning estimate, never an amount posted to any account. */
export function EstimateBadge() {
  return <Badge tone="warn">Estimate</Badge>
}

/** Why "Record the return" is not offered for an asset that is under repair (the server refuses it until the repair is finished or cancelled). */
export const RETURN_UNDER_REPAIR = 'This asset is under repair. Complete or cancel the repair (Repair & Maintenance) first; then its return can be recorded.'

/** Segmented options are 32px high; on a phone each one is 36px (the reach of a thumb). Pass it as the `className` of every Segmented here. */
export const SEG_TOUCH = '[&_button]:max-md:h-9'

/** Shown on a list page whose address carries `?open=` with something that is not the id of a record (an old or mistyped link). */
export function MissingLink({ what, onDismiss }: { what: string; onDismiss: () => void }) {
  return (
    <Callout role="status" title={`That link does not point to ${what}`}>
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span>It may be old or mistyped. Pick the one you want from the list below.</span>
        <Button size="sm" variant="ghost" className="min-h-9" onClick={onDismiss}>Dismiss</Button>
      </span>
    </Callout>
  )
}

/**
 * What a sheet shows when its record could not be read. A record that is not there (an old link, a record that was removed) gets a plain
 * sentence, with nothing to retry; any other failure keeps the error with its retry button.
 */
export function SheetProblem({ error, what, onRetry }: { error: unknown; what: string; onRetry: () => void }) {
  if (error instanceof ApiError && (error.status === 404 || error.status === 400)) {
    return <Callout role="status" title={`We could not find ${what}`}>It may have been removed, or the link is old. Close this and pick the one you want from the list.</Callout>
  }
  return <ErrorState error={error} onRetry={onRetry} />
}

/** A short coloured note: what to know before pressing a button, or what went wrong. */
export function Callout({ tone = 'info', title, children, role, className }: { tone?: 'info' | 'warn' | 'bad' | 'ok'; title?: ReactNode; children?: ReactNode; role?: 'alert' | 'status'; className?: string }) {
  return (
    <div
      role={role}
      className={cn(
        'rounded-2xl border px-4 py-3 text-[13px]',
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

/** Shown wherever a purchase value is next to a person: it is for information, never an amount to take from anyone. */
export function RecoveryNote({ className }: { className?: string }) {
  return (
    <p className={cn('text-xs text-faint', className)}>
      The purchase value is for information only. It is never an amount to recover from anyone: any recovery is decided by people, under the company’s policy and the law.
    </p>
  )
}

/**
 * A list as a table on a computer and as a stack of cards on a phone (a wide table would scroll sideways inside the page).
 * Both open the same row; the cards name it for a screen reader.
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

/** A button that opens a confidential file or form in a new tab, with its busy state. */
export function OpenButton({ busy, onClick, children, variant = 'secondary', label }: { busy: boolean; onClick: () => void; children: ReactNode; variant?: 'secondary' | 'primary' | 'ghost'; label?: string }) {
  return (
    <Button size="sm" variant={variant} onClick={onClick} disabled={busy} aria-label={label} className="min-h-9">
      {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <ExternalLink className="h-4 w-4" aria-hidden />} {children}
    </Button>
  )
}

/** Shown when the browser would not open a new tab: the same audited link, to open by hand (it works for a few minutes). */
export function BlockedLink({ link, onClose }: { link: Blocked; onClose: () => void }) {
  return (
    <Callout tone="warn" role="status" title="Your browser did not open a new tab">
      <p>
        <a href={link.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-bold text-accent underline">
          Open “{link.title}” <ExternalLink className="h-3.5 w-3.5" aria-hidden />
        </a>
        . This link works for {plural(Math.max(1, Math.round(link.seconds / 60)), 'minute')}.
      </p>
      <Button size="sm" variant="ghost" className="mt-1" onClick={onClose}>Dismiss</Button>
    </Callout>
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

/**
 * A short list of names typed one by one (accessories handed over, damaged parts): each is added with Enter or the Add button and
 * shown as a chip with a button to take it off. A name is kept once (ignoring case); the list stops at `max`.
 */
export function NameList({ label, value, onChange, max, maxLength, placeholder, noun }: {
  label: string
  value: string[]
  onChange: (v: string[]) => void
  max: number
  maxLength: number
  placeholder: string
  noun: string
}) {
  const [text, setText] = useState('')
  const room = value.length < max
  const add = () => {
    const t = text.replace(/\s+/g, ' ').trim()
    if (!t || !room) return
    if (!value.some((x) => x.toLowerCase() === t.toLowerCase())) onChange([...value, t])
    setText('')
  }
  return (
    <div>
      <div className="flex gap-2">
        <Input
          value={text}
          maxLength={maxLength}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add() } }}
          placeholder={room ? placeholder : `Up to ${max} ${noun}`}
          disabled={!room}
          aria-label={label}
        />
        <Button type="button" variant="secondary" className="shrink-0" onClick={add} disabled={!text.trim() || !room}><Plus className="h-4 w-4" aria-hidden /> Add</Button>
      </div>
      {value.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-1.5" aria-label={`${label}: added`}>
          {value.map((n) => (
            <li key={n} className="inline-flex max-w-full items-center gap-1 rounded-full bg-s2 py-0.5 pl-3 pr-1 text-[13px] font-semibold">
              <span className="min-w-0 wrap-anywhere">{n}</span>
              <button type="button" onClick={() => onChange(value.filter((x) => x !== n))} className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-faint hover:bg-hover hover:text-fg" aria-label={`Take off ${n}`}>
                <X className="h-3.5 w-3.5" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
