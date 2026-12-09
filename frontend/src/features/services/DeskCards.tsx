import type { ReactNode } from 'react'
import { CalendarClock, ChevronRight, Hourglass, ReceiptText, UserPlus } from 'lucide-react'
import { cn, fmtDateTime, inr } from '@/lib/utils'
import { Avatar, Badge, Skeleton } from '@/components/ui/misc'
import { useTicketSheet } from './sheet-store'
import { STAGE, type DeskTicket, type Stage } from './ops'

const PRI_TONE = { Urgent: 'bad', High: 'warn' } as const

export function StageChip({ stage, className }: { stage: Stage; className?: string }) {
  const st = STAGE[stage]
  return (
    <span
      className={cn('inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-0.5 text-[11.5px] font-bold', className)}
      style={{ color: st.color, background: `color-mix(in srgb, ${st.color} 12%, var(--surface))` }}
    >
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: st.color }} />
      {st.label}
    </span>
  )
}

/**
 * One ticket on the desk: customer, ticket number and who raised it, the problem, its chips (issue,
 * job, priority, why it is pending, billing) and the crew. The whole card opens the ticket's quick
 * view; "tap to assign" opens it on the assign section.
 */
export function TicketCard({ s, canAssign, compact }: { s: DeskTicket; canAssign: boolean; compact?: boolean }) {
  const open = (focus?: 'assign') => useTicketSheet.getState().open(s.id, focus)
  const name = s.customerId?.name || 'Customer'
  const sub = [s.customerId?.company, s.customerId?.phone].filter(Boolean).join(' · ')
  return (
    <article
      data-testid="ticket-card"
      data-stage={s.stage}
      className={cn(
        'group relative flex min-w-0 flex-col rounded-[22px] border border-card-line bg-surface shadow-panel transition hover:-translate-y-0.5 focus-within:ring-2 focus-within:ring-accent/40',
        compact ? 'gap-2 p-3' : 'gap-3 p-4',
      )}
    >
      <div className="flex items-start gap-3">
        <Avatar name={name} size={compact ? 'sm' : 'md'} />
        <div className="min-w-0 flex-1">
          <button
            type="button"
            onClick={() => open()}
            className="block max-w-full truncate text-left text-[14.5px] font-extrabold tracking-tight outline-none after:absolute after:inset-0 after:rounded-[22px] after:content-['']"
            aria-label={`Ticket #${s.ticketNo} · ${name} · ${STAGE[s.stage].label}`}
          >
            {name}
          </button>
          {sub && <p className="truncate text-xs text-dim">{sub}</p>}
        </div>
        <StageChip stage={s.stage} />
      </div>

      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11.5px] text-faint">
        <b className="text-dim">#{s.ticketNo}</b>
        <span>· {fmtDateTime(s.createdAt)}</span>
        {s.createdByRole && <Badge tone="accent" className="px-2 py-0 text-[10.5px]">From {s.createdByRole}</Badge>}
      </div>

      {!compact && s.description && <p className="line-clamp-2 text-[13px] leading-snug text-dim">{s.description}</p>}

      <div className="flex flex-wrap gap-1.5">
        {s.issueType && <Badge>{s.issueType}</Badge>}
        {s.kind === 'Job' && <Badge tone="info">Job</Badge>}
        {(s.priority === 'Urgent' || s.priority === 'High') && <Badge tone={PRI_TONE[s.priority]}>{s.priority}</Badge>}
        {s.stage === 'pending' && s.pendingReason && (
          <Badge tone="warn" className="max-w-full"><Hourglass className="h-3 w-3 shrink-0" /><span className="truncate">{s.pendingReason}</span></Badge>
        )}
        {s.stage === 'assigned' && s.scheduledAt && <Badge><CalendarClock className="h-3 w-3" />{fmtDateTime(s.scheduledAt)}</Badge>}
        {s.bill?.no ? <Badge tone="info"><ReceiptText className="h-3 w-3" />Bill #{s.bill.no}</Badge> : s.stage === 'billing' ? <Badge tone="info"><ReceiptText className="h-3 w-3" />Office billing</Badge> : null}
        {s.due > 0 && (s.stage === 'payment' || s.stage === 'billing') && <Badge tone="bad">Due {inr(s.due)}</Badge>}
        {s.stage === 'cancelled' && s.cancelReason && !compact && <Badge className="max-w-full"><span className="truncate">{s.cancelReason}</span></Badge>}
      </div>

      <div className={cn('mt-auto flex items-center gap-2 border-t border-line text-[12.5px]', compact ? 'pt-2' : 'pt-3')}>
        {s.technicianId ? (
          <span className="flex min-w-0 items-center gap-1.5">
            <Avatar name={s.technicianId.name} size="sm" />
            <span className="truncate font-bold">{s.technicianId.name}</span>
            {s.helperId && <span className="truncate text-dim">· {s.helperId.name}</span>}
          </span>
        ) : canAssign && !['resolved', 'cancelled'].includes(s.stage) ? (
          <button type="button" onClick={() => open('assign')} className="relative z-10 inline-flex items-center gap-1.5 rounded-lg font-bold text-bad hover:underline">
            <UserPlus className="h-4 w-4" /> Unassigned · tap to assign
          </button>
        ) : (
          <span className="font-bold text-bad">Unassigned</span>
        )}
        <span className="ml-auto inline-flex shrink-0 items-center text-xs font-bold text-accent">Details <ChevronRight className="h-3.5 w-3.5" /></span>
      </div>
    </article>
  )
}

export function TicketGrid({ rows, loading, canAssign, empty }: { rows?: DeskTicket[]; loading: boolean; canAssign: boolean; empty: ReactNode }) {
  if (loading && !rows) {
    return (
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-48 rounded-[22px]" />)}
      </div>
    )
  }
  if (!rows?.length) return <>{empty}</>
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {rows.map((s) => <TicketCard key={s.id} s={s} canAssign={canAssign} />)}
    </div>
  )
}

export type PipelineStage = { key: Stage; label: string; count: number; items: DeskTicket[] }

/** Pipeline board: one column per stage, in work order, with its count and newest tickets. */
export function Pipeline({ stages, loading, canAssign, onShowAll }: { stages?: PipelineStage[]; loading: boolean; canAssign: boolean; onShowAll: (k: Stage) => void }) {
  if (loading && !stages) {
    return (
      <div className="flex gap-3 overflow-hidden">
        {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-80 w-[290px] shrink-0 rounded-[22px]" />)}
      </div>
    )
  }
  return (
    <div className="scrollbar-thin -mx-1 flex gap-3 overflow-x-auto px-1 pb-2" data-testid="pipeline">
      {(stages || []).map((st) => (
        <section key={st.key} aria-label={`${STAGE[st.key].label}: ${st.count}`} data-stage={st.key} className="flex max-h-[75vh] w-[290px] shrink-0 flex-col rounded-[22px] border border-line bg-s2 p-2.5">
          <header className="flex items-center gap-2 px-1.5 pb-2.5 pt-1">
            <span className="h-2.5 w-2.5 rounded-full" style={{ background: STAGE[st.key].color }} />
            <b className="text-[13px]">{STAGE[st.key].label}</b>
            <span className="ml-auto rounded-full bg-surface px-2 py-0.5 text-xs font-extrabold tabular-nums shadow-panel">{st.count}</span>
          </header>
          <div className="scrollbar-thin -mx-0.5 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-0.5 pb-0.5">
            {st.items.map((s) => <TicketCard key={s.id} s={s} canAssign={canAssign} compact />)}
            {!st.items.length && <p className="px-2 py-8 text-center text-xs text-faint">Nothing here</p>}
          </div>
          {st.count > st.items.length && (
            <button type="button" onClick={() => onShowAll(st.key)} className="mt-2 rounded-xl px-2 py-1.5 text-xs font-bold text-accent hover:bg-hover">
              View all {st.count}
            </button>
          )}
        </section>
      ))}
    </div>
  )
}
