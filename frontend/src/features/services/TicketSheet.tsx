import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import * as D from '@radix-ui/react-dialog'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ExternalLink, MessageSquare, SearchX, UserCog, UserRound, Wrench, X } from 'lucide-react'
import { ApiError, del, get } from '@/lib/api'
import { SERVICE_COLOR } from '@/lib/types'
import { ago, fmtDateTime, inr } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button, buttonClass } from '@/components/ui/button'
import { Badge, Empty, ErrorState, Skeleton } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { RecordChat } from '../chat/RecordChat'
import { BranchChip } from '../settings/Branches'
import { MaterialsPanel, PhotosPanel, WorkPanel } from './JobWorkflow'
import { MoneyPanel } from './JobMoney'
import { BillPanel } from './JobBill'
import { AllocationsPanel, AssignForm, CustomerCard, CustomerHistory, JobActions, LocationPanel, TimelinePanel, VoicePanel, WhatsAppSection } from './JobSections'
import { JobFrame } from './JobBits'
import { ReportSection } from './JobExtras'
import { canReallocate, due, VISIT_MODE, withCustomer, type Job, type JobDetail } from './ops'

const PRIORITY_TONE = { Urgent: 'bad', High: 'warn', Low: 'neutral', Normal: 'neutral' } as const

/**
 * Service ticket quick view: a right-hand panel (full screen on phones) to work a ticket without
 * leaving the page: customer, status and next step, the ticket chat, WhatsApp, assigning a crew with
 * a work form, materials, charges, location, voice messages, the timeline and the main actions. It
 * reuses the ticket page's sections (in their `bare` form), so it follows the same permissions.
 * Opened with `useTicketSheet.getState().open(id)` (or `open(id, 'assign')`) and rendered by
 * TicketSheetHost.
 */
export default function TicketSheet({ id, focus, onClose }: { id: string; focus: 'assign' | null; onClose: () => void }) {
  const content = useRef<HTMLDivElement>(null)
  const q = useQuery({ queryKey: ['service', id], queryFn: () => get<Job>(`/services/${id}`), select: withCustomer })
  const s = q.data
  // The API answers 404 both for a deleted ticket and for one outside the viewer's scope. That wins
  // over a cached copy, e.g. after the ticket was deleted or re-allocated away from the viewer.
  const gone = q.error instanceof ApiError && [403, 404].includes(q.error.status)
  return (
    <D.Root open onOpenChange={(o) => !o && onClose()}>
      <D.Portal>
        <D.Overlay className="scrim fixed inset-0 z-50 bg-[var(--scrim)] backdrop-blur-[2px]" />
        <D.Content
          ref={content}
          tabIndex={-1}
          onOpenAutoFocus={(e) => {
            // Focus the panel itself (not its first link), so screen readers start at the heading.
            e.preventDefault()
            content.current?.focus()
          }}
          className="sheet app-frame fixed inset-y-0 right-0 z-50 flex w-full max-w-2xl flex-col overflow-hidden shadow-pop outline-none md:inset-y-3 md:right-3 md:rounded-[30px] md:border md:border-edge"
        >
          {s && !gone ? (
            <TicketPanel s={s} focus={focus} onClose={onClose} />
          ) : (
            <>
              <div className="flex items-start gap-3 border-b border-line bg-surface px-5 py-4 md:px-6">
                <div className="min-w-0 flex-1">
                  <D.Title className="text-lg font-extrabold tracking-tight">{q.error ? (s ? `Ticket #${s.ticketNo}` : 'Ticket') : 'Loading ticket…'}</D.Title>
                  {!q.error && <Skeleton className="mt-2 h-5 w-48" />}
                </div>
                <CloseButton />
              </div>
              <D.Description className="sr-only">Service ticket details</D.Description>
              <div className="p-5 md:p-6">
                {gone ? (
                  <Empty icon={<SearchX className="h-6 w-6" />} title="This ticket isn’t available" action={<Button variant="secondary" onClick={onClose}>Close</Button>}>
                    It may have been deleted, or it is not one you can see.
                  </Empty>
                ) : q.error ? (
                  <ErrorState error={q.error} onRetry={q.refetch} />
                ) : (
                  <Loading />
                )}
              </div>
            </>
          )}
        </D.Content>
      </D.Portal>
    </D.Root>
  )
}

const CloseButton = () => (
  <D.Close className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-line text-dim hover:bg-hover hover:text-fg" aria-label="Close">
    <X className="h-5 w-5" />
  </D.Close>
)

/** Placeholder shaped like the panel: customer card, facts, then sections. */
const Loading = () => (
  <div className="space-y-5" aria-busy="true" aria-label="Loading">
    <Skeleton className="h-28 rounded-2xl" />
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
      <Skeleton className="h-11" />
      <Skeleton className="h-11" />
      <Skeleton className="h-11" />
    </div>
    <Skeleton className="h-16" />
    <Skeleton className="h-64 rounded-2xl" />
  </div>
)

function TicketPanel({ s, focus, onClose }: { s: Job; focus: 'assign' | null; onClose: () => void }) {
  const can = useCan()
  const qc = useQueryClient()
  const jq = useQuery({ queryKey: ['service', s.id, 'job'], queryFn: () => get<JobDetail>(`/services/${s.id}/job`) })
  const job = jq.data
  const assignRef = useRef<HTMLElement>(null)
  const waRef = useRef<HTMLElement>(null)
  const historyRef = useRef<HTMLElement>(null)
  // Customer history shows open, as in the ticket's flow: location, the customer's earlier visits, voice.
  const [history, setHistory] = useState(true)
  // Starts the inline assign form afresh after each update.
  const [round, setRound] = useState(0)
  const scrollTo = (el: HTMLElement | null) => el?.scrollIntoView({ behavior: 'smooth', block: 'start' })

  // Opened from "Unassigned · tap to assign": bring the Assign section into view once it is there.
  const focused = useRef(false)
  useEffect(() => {
    if (focus !== 'assign' || !job || focused.current) return
    const t = window.setTimeout(() => {
      focused.current = true
      scrollTo(assignRef.current)
    }, 60)
    return () => window.clearTimeout(t)
  }, [focus, job])

  const remove = useMutation({
    mutationFn: () => del(`/services/${s.id}`),
    onSuccess: () => {
      toast.success('Ticket deleted')
      onClose()
      qc.removeQueries({ queryKey: ['service', s.id] })
      qc.invalidateQueries({ queryKey: ['services'] })
    },
    onError: errMsg,
  })

  // Open tickets, and finished work still waiting for the office bill (it goes back to Assigned).
  const canAssign = canReallocate(s, job)
  const waNumber = job?.wa.available ? job.wa.number : null
  const waReady = !!waNumber?.ready && !!(s.customerId.whatsapp || s.customerId.phone)
  const tech = s.technicianId

  return (
    <>
      <header className="flex items-start gap-2 border-b border-line bg-surface px-5 py-4 md:px-6">
        <div className="min-w-0 flex-1">
          <p className="kick truncate">Opened {ago(s.createdAt)}</p>
          <D.Title className="truncate text-[22px] font-extrabold leading-tight tracking-tight">Ticket #{s.ticketNo}</D.Title>
          <D.Description className="sr-only">Ticket quick view: customer, status, ticket chat, WhatsApp, assignment, materials, photos and report book, earlier allocations, charges, location, voice messages and timeline.</D.Description>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <Badge color={SERVICE_COLOR[s.status]}>{s.status}</Badge>
            {s.issueType && <Badge className="max-w-full truncate">{s.issueType}</Badge>}
            <BranchChip id={s.branchId} />
            {s.kind === 'Job' && <Badge tone="accent">Job</Badge>}
            {s.priority !== 'Normal' && <Badge tone={PRIORITY_TONE[s.priority]}>{s.priority}</Badge>}
          </div>
          <div className="mt-1.5 flex">
            {tech ? (
              <Badge tone="info" className="max-w-full whitespace-normal">
                <Wrench className="h-3.5 w-3.5 shrink-0" aria-hidden />
                <span>
                  Technician <b className="font-extrabold">{tech.name}</b>
                  {s.helperId ? ` · helper ${s.helperId.name}` : ''}
                </span>
              </Badge>
            ) : canAssign ? (
              <button type="button" onClick={() => scrollTo(assignRef.current)} className="inline-flex items-center gap-1 rounded-lg bg-warn-d px-2.5 py-0.5 text-[11.5px] font-bold text-warn hover:underline">
                <UserRound className="h-3.5 w-3.5" aria-hidden /> Unassigned · assign
              </button>
            ) : (
              <Badge tone="warn">
                <UserRound className="h-3.5 w-3.5" aria-hidden /> Unassigned
              </Badge>
            )}
          </div>
        </div>
        <Link to={`/services/${s.id}`} className={buttonClass({ variant: 'ghost', size: 'sm', className: 'h-10' })} aria-label="Open full page">
          <ExternalLink className="h-4 w-4" />
          <span className="hidden sm:inline">Full page</span>
        </Link>
        <CloseButton />
      </header>

      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain">
        <div className="space-y-5 px-5 py-5 md:px-6">
          <CustomerCard
            s={s}
            job={job}
            compact
            onHistory={() => {
              setHistory(true)
              requestAnimationFrame(() => scrollTo(historyRef.current))
            }}
            onChat={waReady ? () => scrollTo(waRef.current) : undefined}
          />
          <TicketFacts s={s} />

          {job ? (
            <>
              <WorkPanel s={s} job={job} bare />

              {can('chat.use') && (
                <JobFrame bare label="Ticket chat" icon={MessageSquare}>
                  <p className="mb-2.5 text-[13px] text-dim">The company’s admins, everyone in this branch who can assign tickets, and the people on this ticket — messages, voice notes and photos. Anyone else who can see the ticket joins when they open it.</p>
                  <RecordChat kind="service" id={s.id} bare details height="h-[24rem]" className="overflow-hidden rounded-2xl border border-line bg-surface" />
                </JobFrame>
              )}

              <WhatsAppSection s={s} job={job} bare sectionRef={waRef} />

              <JobFrame bare label="Assign" icon={UserCog} sectionRef={assignRef}>
                {canAssign ? (
                  <AssignForm key={`${tech?.id || ''}:${s.helperId?.id || ''}:${s.status}:${round}`} s={s} job={job} onDone={() => setRound((r) => r + 1)} />
                ) : (
                  <Crew s={s} job={job} />
                )}
              </JobFrame>

              <MaterialsPanel s={s} job={job} bare />
              <PhotosPanel s={s} job={job} bare />
              <ReportSection s={s} job={job} bare />
              <AllocationsPanel job={job} bare />
              <MoneyPanel s={s} job={job} bare />
              <BillPanel s={s} job={job} bare />
              <LocationPanel s={s} job={job} bare />
              <CustomerHistory s={s} job={job} bare open={history} onToggle={() => setHistory((h) => !h)} sectionRef={historyRef} />
              <VoicePanel s={s} job={job} bare />
              <TimelinePanel s={s} job={job} bare />
            </>
          ) : jq.error ? (
            <ErrorState error={jq.error} onRetry={jq.refetch} />
          ) : (
            <div className="space-y-5" aria-busy="true" aria-label="Loading">
              <Skeleton className="h-16" />
              <Skeleton className="h-64 rounded-2xl" />
            </div>
          )}
        </div>

        {/* The main actions: pinned to the bottom on larger screens, after the last section on phones. */}
        <footer className="flex flex-wrap items-center gap-2 border-t border-line bg-surface px-5 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 md:sticky md:bottom-0 md:px-6 md:pb-3">
          <JobActions s={s} job={job} compact onDelete={() => remove.mutate()} />
        </footer>
      </div>
    </>
  )
}

const dt = 'text-[11px] font-bold uppercase tracking-wider text-faint'
const dd = 'mt-0.5 break-words text-[14px] font-bold'
const none = <span className="font-semibold text-faint">—</span>

/**
 * Where the money stands, once the work is done (or anything was paid): office billing waiting for
 * the bill, free, paid (with the modes), part paid or due.
 */
function paymentFact(s: Job): ReactNode {
  const done = ['Awaiting Payment', 'Resolved'].includes(s.status)
  if (!done) return s.paid > 0 ? <span className="text-ok">{inr(s.paid)} paid so far</span> : null
  if (s.status === 'Awaiting Payment' && s.billing === 'office' && !s.bill?.no) return <span className="text-info">Office billing · bill not made</span>
  if (s.charges - s.discount <= 0 && !s.paid) return 'Free service'
  const left = due(s)
  if (left <= 0) {
    const modes = [...new Set((s.payments || []).map((p) => p.mode))].join(', ')
    return <span className="text-ok">Paid{modes ? ` · ${modes}` : ''}</span>
  }
  if (s.paid > 0) return <span className="text-warn">Part paid · {inr(left)} due</span>
  return <span className="text-bad">{inr(left)} due</span>
}

/** Visit mode, phone, visit time, payment and the problem (plus the work done or why it was cancelled). */
function TicketFacts({ s }: { s: Job }) {
  const phone = s.customerId.phone
  const pay = paymentFact(s)
  const items: [string, ReactNode][] = [
    ['Visit', VISIT_MODE[s.visitMode || 'onsite']],
    ['Phone', phone && <a href={`tel:${phone}`} className="tabular-nums hover:text-accent">{phone}</a>],
    ['Scheduled', s.scheduledAt ? fmtDateTime(s.scheduledAt) : <span className="font-semibold text-faint">Not scheduled</span>],
    ...(s.product ? ([['Product', s.product]] as [string, ReactNode][]) : []),
    ...(pay ? ([['Payment', pay]] as [string, ReactNode][]) : []),
  ]
  const long: [string, string | undefined][] = [
    ['Problem', s.description],
    ...(s.resolution ? ([['Work done', s.resolution]] as [string, string][]) : []),
    ...(s.cancelReason ? ([['Cancel reason', s.cancelReason]] as [string, string][]) : []),
  ]
  return (
    <dl data-testid="ticket-facts" className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
      {items.map(([k, v]) => (
        <div key={k} className="min-w-0">
          <dt className={dt}>{k}</dt>
          <dd className={dd}>{v || none}</dd>
        </div>
      ))}
      {long.map(([k, v]) => (
        <div key={k} className="col-span-2 min-w-0 sm:col-span-3">
          <dt className={dt}>{k}</dt>
          <dd className="mt-0.5 whitespace-pre-wrap break-words text-[14px] font-semibold">{v || none}</dd>
        </div>
      ))}
    </dl>
  )
}

/** Who is on the ticket, read-only (closed tickets, or people who may not re-allocate). */
function Crew({ s, job }: { s: Job; job: JobDetail }) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
      <div className="min-w-0">
        <dt className={dt}>Technician</dt>
        <dd className={dd}>{s.technicianId?.name || <span className="font-semibold text-faint">Unassigned</span>}</dd>
      </div>
      <div className="min-w-0">
        <dt className={dt}>Helper</dt>
        <dd className={dd}>{s.helperId?.name || none}</dd>
      </div>
      <div className="min-w-0">
        <dt className={dt}>Assigned</dt>
        <dd className={dd}>{job.assignedAt ? fmtDateTime(job.assignedAt) : none}</dd>
      </div>
    </dl>
  )
}
