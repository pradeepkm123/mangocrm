import { Check, FileText, Loader2, Lock, StickyNote } from 'lucide-react'
import type { FileRef } from '@/lib/types'
import { fmtBytes } from '@/lib/files'
import { cn, fmtDateTime } from '@/lib/utils'
import { Badge } from '@/components/ui/misc'
import { Button } from '@/components/ui/button'
import { fmtWhen } from '../util'
import type { Status, Step, TicketPriority } from './types'
import { STATUS_TONE, TICKET_PRIORITY } from './util'

export function StatusBadge({ status, label }: { status: Status; label: string }) {
  return <Badge tone={STATUS_TONE[status]}>{label}</Badge>
}

export function TicketPriorityBadge({ priority }: { priority: TicketPriority }) {
  return <Badge tone={TICKET_PRIORITY[priority].tone}>{TICKET_PRIORITY[priority].label} priority</Badge>
}

/** The mark of a confidential ticket: a lock, in words. */
export function ConfidentialBadge({ children = 'Confidential' }: { children?: string }) {
  return (
    <Badge tone="bad">
      <Lock className="h-3 w-3" aria-hidden /> {children}
    </Badge>
  )
}

/**
 * Where a ticket is: the steps, in order, each with the day and time the ticket last entered it. A step the ticket has not
 * reached shows no time. The steps come from the ticket's own timeline (the server works them out); nothing is guessed here.
 */
export function Steps({ steps, label = 'Where the ticket is' }: { steps: Step[]; label?: string }) {
  return (
    <ol aria-label={label} className="relative ml-3 border-l-2 border-line">
      {steps.map((s) => {
        const reached = Boolean(s.at)
        return (
          <li key={s.key} className="relative pb-2.5 pl-6 last:pb-0" aria-current={s.current ? 'step' : undefined}>
            <span
              aria-hidden
              className={cn(
                'absolute -left-[13px] top-0 grid h-6 w-6 place-items-center rounded-full border-2',
                s.current ? 'border-accent bg-accent text-accent-fg ring-4 ring-[var(--ring)]' : reached ? 'border-ok bg-ok text-white' : 'border-line bg-surface',
              )}
            >
              {s.current ? <span className="h-2 w-2 rounded-full bg-accent-fg" /> : reached ? <Check className="h-3.5 w-3.5" strokeWidth={3} /> : null}
            </span>
            <span className="flex flex-wrap items-baseline justify-between gap-x-3">
              <b className={cn('text-[13px]', !reached && !s.current && 'font-semibold text-faint')}>{s.label}</b>
              <small className="text-xs text-faint">{s.at ? fmtWhen(s.at) : ''}</small>
            </span>
            <span className="sr-only">{s.current ? 'This is where it is now' : reached ? 'Done' : 'Not reached'}</span>
          </li>
        )
      })}
    </ol>
  )
}

/** One message of a ticket, as the person who reads the conversation sees it. */
export type Bubble = {
  id: string
  /** Who wrote it, by side: the sender of the ticket, an officer, or an internal note (officers only). */
  side: 'employee' | 'officer' | 'note'
  who: string
  /** The officer's signature (HR, Super Admin, Escalation contact). */
  label?: string | null
  text: string
  at: string
  isResolution?: boolean
}

/**
 * The conversation. `viewer` decides which side is "mine": the employee's own messages sit on the right on their page, an
 * officer's on theirs. An internal note is drawn quite differently from any reply (dashed amber, a lock and "Only HR sees this
 * note"): it must never be mistaken for something the employee reads.
 */
export function Thread({ items, viewer }: { items: Bubble[]; viewer: 'employee' | 'officer' }) {
  if (!items.length) return <p className="rounded-xl bg-s2 px-3 py-4 text-center text-[13px] text-dim">No messages yet.</p>
  return (
    <ul className="space-y-3" aria-label="The conversation">
      {items.map((m) => {
        if (m.side === 'note') {
          return (
            <li key={m.id} className="rounded-2xl border-2 border-dashed border-warn/60 bg-warn-d px-3.5 py-2.5" aria-label={`Internal note by ${m.who}. Only HR sees this note.`}>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px]">
                <StickyNote className="h-4 w-4 text-warn" aria-hidden />
                <b className="text-warn">Internal note</b>
                <span className="font-semibold text-warn">Only HR sees this note</span>
                <span className="ml-auto min-w-0 max-w-full text-faint [overflow-wrap:anywhere]">{m.who} · {fmtDateTime(m.at)}</span>
              </div>
              <p className="mt-1.5 whitespace-pre-line break-words text-[13.5px]">{m.text}</p>
            </li>
          )
        }
        const mine = m.side === viewer
        return (
          <li key={m.id} className={cn('flex', mine ? 'justify-end' : 'justify-start')}>
            <div className={cn('max-w-[92%] rounded-2xl px-3.5 py-2.5 sm:max-w-[85%]', mine ? 'bg-tint' : 'bg-s2', m.isResolution && 'ring-2 ring-ok/50')}>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px]">
                <b className="min-w-0 max-w-full [overflow-wrap:anywhere]">{m.who}</b>
                {m.label && <Badge>{m.label}</Badge>}
                {m.isResolution && <Badge tone="ok">The answer</Badge>}
                <span className="ml-auto text-faint">{fmtDateTime(m.at)}</span>
              </div>
              <p className="mt-1 whitespace-pre-line break-words text-[13.5px]">{m.text}</p>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

/**
 * The attachments of a ticket. A confidential file has no link of its own: each is opened through the ticket, which records
 * the look and gives a link that works for five minutes (see useOpenFile).
 */
export function AttachmentList({ files, onOpen, busy, label = 'Attachments' }: { files: FileRef[]; onOpen: (id: string) => void; busy: string | null; label?: string }) {
  if (!files.length) return null
  return (
    <div className="space-y-1.5">
      <ul className="space-y-1.5" aria-label={label}>
      {files.map((f) => (
        <li key={f.id} className="flex items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-tint text-accent" aria-hidden><FileText className="h-[18px] w-[18px]" /></span>
          <span className="min-w-0 flex-1">
            <b className="block truncate text-[13px]">{f.name}</b>
            <small className="text-xs text-faint">{f.mime === 'application/pdf' ? 'PDF' : f.mime.split('/')[1] || 'File'} · {fmtBytes(f.size)}</small>
          </span>
          <Button size="sm" variant="secondary" className="max-sm:h-9" onClick={() => onOpen(f.id)} disabled={busy !== null} aria-label={`Open ${f.name}`}>
            {busy === f.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null} Open
          </Button>
        </li>
      ))}
      </ul>
      <p className="px-1 text-xs text-faint">Opens in a new tab through a link that works for five minutes. Each opening is recorded.</p>
    </div>
  )
}

/** "n of max" under a text box, red when it is close to the end. */
export function Counter({ n, max, min }: { n: number; max: number; min?: number }) {
  return (
    <span className={cn('text-xs', n > max * 0.95 ? 'font-bold text-warn' : 'text-faint')} aria-hidden>
      {n}/{max}
      {min && n < min ? ` · at least ${min}` : ''}
    </span>
  )
}
