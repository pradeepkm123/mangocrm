import { useState, type ReactNode } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import { Lightbulb, MessageSquare, Paperclip, ShieldAlert, Ticket, ArrowRight } from 'lucide-react'
import { api, qs } from '@/lib/api'
import { ago, cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/form'
import { Badge, Empty, ErrorState, PageHeader, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import type { Listed } from '../types'
import { asId, plural, usePage } from '../util'
import { FeedbackForm } from './FeedbackForm'
import { MyTicketDialog } from './MyTicketDialog'
import type { Kind, MyList, MyRow } from './types'
import { StatusBadge } from './ui'
import { NEEDS_EMPLOYEE } from './util'

/**
 * Feedback & Complaints: every employee's own page (HR and the Super Admin too: they are employees as well). Two ways to start
 * (feedback, a confidential complaint), then the person's own tickets with where each one is. A link from a notification
 * (?ticket=<id>) opens that ticket. Nobody else's tickets are ever here: the server answers only for the person's own.
 */
export default function FeedbackPage() {
  const [params, setParams] = useSearchParams()
  const linked = asId(params.get('ticket'))
  const [status, setStatus] = useState('')
  const [page, setPage] = usePage(status)
  const [starting, setStarting] = useState<Kind | null>(null)
  // The form's options (categories, limits) travel with the list; a one-row request is the cheapest way to have them before the list is filtered.
  const meta = useQuery({ queryKey: ['hrms', 'feedback', 'meta'], queryFn: () => api<Listed<MyList>>(`/hrms/my/feedback${qs({ limit: 1 })}`), select: (r) => r.data })
  const list = useQuery({
    queryKey: ['hrms', 'feedback', 'mine', { status, page }],
    queryFn: () => api<Listed<MyList>>(`/hrms/my/feedback${qs({ status, page })}`),
    placeholderData: keepPreviousData,
  })
  const d = list.data?.data
  const pages = list.data?.meta
  const options = meta.data
  const setLinked = (id: string | null) => setParams(id ? { ticket: id } : {}, { replace: true })
  const needing = d ? d.items.filter((t) => NEEDS_EMPLOYEE.includes(t.status)).length : 0

  return (
    <div className="page-in">
      <PageHeader
        kicker="Human Resources"
        title="Feedback & Complaints"
        subtitle="Tell HR what would make work better, or what is not right. You follow what happens to each ticket here, and you are told in the app when something changes."
      />
      <div className="space-y-5">
        {/* The two start buttons wait for the form's options: when those cannot be read, say so and offer another try (the list below has its own message). */}
        {meta.error && !options && !list.error && <ErrorState error={meta.error} onRetry={meta.refetch} />}
        <div className="grid gap-3 md:grid-cols-2">
          <StartCard
            icon={<Lightbulb className="h-6 w-6" />}
            title="Send feedback"
            text="An idea, a suggestion, a problem with equipment or software. HR reads it and answers."
            action="Send feedback"
            disabled={!options}
            onClick={() => setStarting('feedback')}
          />
          <StartCard
            icon={<ShieldAlert className="h-6 w-6" />}
            title="Send a confidential complaint"
            text="Something at work that is not right: a concern about pay, leave, a manager, or how you are treated. Only the people named on the form read it."
            action="Send a confidential complaint"
            disabled={!options}
            tone="complaint"
            onClick={() => setStarting('complaint')}
          />
        </div>

        <Panel
          title={<span className="flex flex-wrap items-center gap-2">My tickets {d && <Badge tone={d.counts.open ? 'accent' : 'neutral'}>{d.counts.open} open</Badge>}</span>}
          actions={
            options && (
              <Select className="w-auto max-w-[8.75rem] sm:max-w-full" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Show tickets that are">
                <option value="">All tickets</option>
                {options.statuses.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
              </Select>
            )
          }
        >
          <p className="sr-only" role="status">{pages ? `${plural(pages.total, 'ticket')} shown` : ''}</p>
          {list.error && !d ? <ErrorState error={list.error} onRetry={() => { void list.refetch(); if (!options) void meta.refetch() }} /> : !d ? <SkeletonRows rows={3} /> : !d.items.length ? (
            status ? (
              <Empty title="No ticket is like that" icon={<Ticket className="h-6 w-6" />}>None of your tickets is at that step. Choose another, or show all.</Empty>
            ) : (
              <Empty title="You have not sent anything yet" icon={<MessageSquare className="h-6 w-6" />}>
                When you send feedback or a complaint, it is listed here with where it is and what HR has said.
              </Empty>
            )
          ) : (
            <>
              {needing > 0 && !status && <p className="mb-3 rounded-xl bg-warn-d px-3 py-2 text-[13px] font-semibold text-warn" role="status">{plural(needing, 'ticket')} on this page {needing === 1 ? 'is' : 'are'} waiting for you.</p>}
              <ul className="-mx-2 divide-y divide-line" aria-label="My tickets">
                {d.items.map((t) => <Row key={t.id} t={t} onOpen={() => setLinked(t.id)} />)}
              </ul>
              {pages && <Pagination page={pages.page} pages={pages.pages} total={pages.total} onPage={setPage} />}
            </>
          )}
        </Panel>
      </div>
      {starting && options && (
        <FeedbackForm
          kind={starting}
          options={options}
          onClose={() => setStarting(null)}
          onSent={(t) => {
            setStarting(null)
            setLinked(t.id)
          }}
        />
      )}
      {linked && <MyTicketDialog id={linked} onClose={() => setLinked(null)} />}
    </div>
  )
}

function StartCard({ icon, title, text, action, onClick, disabled, tone }: { icon: ReactNode; title: string; text: string; action: string; onClick: () => void; disabled: boolean; tone?: 'complaint' }) {
  return (
    <section className={cn('flex flex-col rounded-panel border bg-surface p-5 shadow-panel', tone === 'complaint' ? 'border-accent/40' : 'border-card-line')} aria-label={title}>
      <div className="flex items-start gap-3">
        <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-tint text-accent" aria-hidden>{icon}</span>
        <div className="min-w-0">
          <h2 className="text-[16px] font-extrabold leading-snug">{title}</h2>
          <p className="mt-1 text-[13px] text-dim">{text}</p>
        </div>
      </div>
      <Button onClick={onClick} disabled={disabled} className="mt-4 self-start max-sm:w-full">
        {action} <ArrowRight className="h-4 w-4" aria-hidden />
      </Button>
    </section>
  )
}

function Row({ t, onOpen }: { t: MyRow; onOpen: () => void }) {
  const attention = NEEDS_EMPLOYEE.includes(t.status)
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        aria-label={`${t.subject}: ${t.statusLabel}${attention ? ', needs you' : ''}. Open ${t.ticketId}`}
        className="flex w-full flex-col gap-1.5 rounded-xl px-2 py-3.5 text-left hover:bg-hover"
      >
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="font-mono text-xs font-bold text-dim">{t.ticketId}</span>
          <Badge>{t.kindLabel}</Badge>
          <StatusBadge status={t.status} label={t.statusLabel} />
          {attention && <Badge tone="warn">{t.status === 'waiting_employee' ? 'Needs your reply' : 'Needs your check'}</Badge>}
        </span>
        <b className="break-words text-[14.5px]">{t.subject}</b>
        <span className="flex flex-wrap items-center gap-x-4 gap-y-0.5 text-xs text-dim">
          <span>{t.categoryLabel}</span>
          <span>Sent {ago(t.createdAt)}</span>
          <span>Last activity {ago(t.lastActivityAt)}</span>
          {t.replies > 0 && <span className="inline-flex items-center gap-1"><MessageSquare className="h-3.5 w-3.5" aria-hidden /> {plural(t.replies, 'reply', 'replies')} from HR</span>}
          {t.attachments > 0 && <span className="inline-flex items-center gap-1"><Paperclip className="h-3.5 w-3.5" aria-hidden /> {plural(t.attachments, 'file')}</span>}
        </span>
      </button>
    </li>
  )
}
