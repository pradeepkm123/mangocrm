import { useRef, type KeyboardEvent, type ReactNode } from 'react'
import { ExternalLink, File as FileGeneric, FileSpreadsheet, FileText, Image as ImageIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/misc'
import { STATUS_TONE, extOf, groupOf } from './util'
import type { Blocked } from './util'
import type { Meta, StatusKey } from './types'

/** A name, a party or a note can be one long word with no spaces: it wraps anywhere, so it stays inside its row. */
export const WRAP = '[overflow-wrap:anywhere]'

export function Callout({ tone = 'info', title, children, role, className }: { tone?: 'info' | 'warn' | 'bad' | 'ok'; title?: ReactNode; children?: ReactNode; role?: 'alert' | 'status'; className?: string }) {
  return (
    <div
      role={role}
      className={cn(
        'rounded-2xl border px-4 py-3 text-[13px]',
        WRAP,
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

/** The picture of a file by what it is: a paper, a spreadsheet, a photograph. */
export function FileIcon({ meta, name, className }: { meta?: Meta; name: string; className?: string }) {
  const group = groupOf(meta, extOf(name))
  const Icon = group === 'Picture' ? ImageIcon : group === 'Excel' || group === 'CSV' || group === 'ODS' ? FileSpreadsheet : group === 'PDF' || group === 'Word' || group === 'Text' ? FileText : FileGeneric
  return <Icon className={cn('h-5 w-5 shrink-0 text-accent', className)} aria-hidden />
}

export function StatusBadge({ status, label }: { status: StatusKey; label: string }) {
  return <Badge tone={STATUS_TONE[status]}>{label}</Badge>
}

/** Shown when the browser would not open a new tab: the same audited link, to open by hand (it works for a few minutes). */
export function BlockedLink({ link, onClose }: { link: Blocked; onClose: () => void }) {
  return (
    <Callout tone="warn" role="status" title="Your browser did not open a new tab">
      <p>
        <a href={link.url} target="_blank" rel="noreferrer" className={cn('inline-flex items-center gap-1 font-bold text-accent underline', WRAP)}>
          Open “{link.title}” <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden />
        </a>
        . This link works for {Math.max(1, Math.round(link.seconds / 60))} minutes.
      </p>
      <Button size="sm" variant="ghost" className="mt-1" onClick={onClose}>
        Dismiss
      </Button>
    </Callout>
  )
}

/** A labelled value of a detail list. */
export function Fact({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-bold uppercase tracking-wider text-dim">{label}</dt>
      <dd className={cn('mt-0.5 text-[13.5px] font-semibold', WRAP)}>{children || '—'}</dd>
    </div>
  )
}

/** One control of a row of filters with its name written above it (a date box alone does not say which end of the range it is). */
export function FilterField({ label, error, className, children }: { label: string; error?: string; className?: string; children: ReactNode }) {
  return (
    <div className={cn('min-w-0', className)}>
      <label className="block">
        <span className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-dim">{label}</span>
        {children}
      </label>
      {error && <p role="alert" className={cn('mt-1 text-xs font-semibold text-bad', WRAP)}>{error}</p>}
    </div>
  )
}

/**
 * A choice of one of a few, drawn as chips that wrap onto the next line (a phone shows every option without sliding a strip sideways).
 * A radio group: one tab stop, the arrow keys, Home and End move the choice. Nothing is chosen until the person chooses.
 */
export function ChoiceChips<T extends string>({ label, value, onChange, options }: { label: string; value: T | ''; onChange: (v: T) => void; options: { value: T; label: string }[] }) {
  const group = useRef<HTMLDivElement>(null)
  const picked = options.findIndex((o) => o.value === value)
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    const at = picked < 0 ? 0 : picked
    const next = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? (at + 1) % options.length : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? (at - 1 + options.length) % options.length : e.key === 'Home' ? 0 : e.key === 'End' ? options.length - 1 : -1
    if (next < 0) return
    e.preventDefault()
    onChange(options[next].value)
    group.current?.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus()
  }
  return (
    <div ref={group} role="radiogroup" aria-label={label} onKeyDown={onKeyDown} className="flex flex-wrap gap-2">
      {options.map((o, i) => {
        const on = o.value === value
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on || (picked < 0 && i === 0) ? 0 : -1}
            onClick={() => onChange(o.value)}
            className={cn(
              'min-h-10 rounded-xl border px-3.5 text-[13px] font-bold outline-none transition focus-visible:ring-4 focus-visible:ring-[var(--ring)]',
              on ? 'border-accent bg-accent text-accent-fg' : 'border-line bg-s2 text-dim hover:bg-hover hover:text-fg',
            )}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}
