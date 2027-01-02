import { lazy, Suspense, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import * as D from '@radix-ui/react-dialog'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ChevronDown, ExternalLink, History, MessageCircle, MessageSquare, NotebookPen, Pencil, Trash2, Trophy, UserCheck, X } from 'lucide-react'
import { del, get } from '@/lib/api'
import { STAGE_COLOR, type Lead } from '@/lib/types'
import { cn } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { allowed } from '@/components/layout/nav'
import { Button, buttonClass } from '@/components/ui/button'
import { Badge, ErrorState, Skeleton, SkeletonRows } from '@/components/ui/misc'
import { useConfirm } from '@/components/ui/dialog'
import { errMsg } from '../shared'
import { RecordChat } from '../chat/RecordChat'
import { ConvertToProject } from '../projects/RecordCollab'
import { BranchChip } from '../settings/Branches'
import { LeadForm } from './LeadForm'
import { ContactBar, ConvertDialog, FollowUpCard, LeadBilling, LeadFacts, LeadFieldVisits, LeadHistory, LeadNotes, PRIORITY_TONE, SectionTitle, StageChips, leadName, useLeadRefresh } from './LeadParts'

const LeadWhatsApp = lazy(() => import('./LeadWhatsApp'))

const Section = ({ children, className, label }: { children: ReactNode; className?: string; label?: string }) => (
  <section aria-label={label} className={cn('border-t border-line pt-5', className)}>
    {children}
  </section>
)

/**
 * Lead quick view: a right-hand panel (full screen on phones) with everything needed to work a lead
 * without leaving the page: contact, stage, next follow-up, notes, the team discussion, the lead's
 * WhatsApp chat, activity, field visits, quotations and the main actions. Opened through
 * `useLeadSheet.getState().open(id)` and rendered by LeadSheetHost.
 */
export default function LeadSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const content = useRef<HTMLDivElement>(null)
  const q = useQuery({ queryKey: ['lead', id], queryFn: () => get<Lead>(`/leads/${id}`) })
  const lead = q.data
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
          {lead ? (
            <LeadPanel lead={lead} onClose={onClose} />
          ) : (
            <>
              <div className="flex items-start gap-3 border-b border-line bg-surface px-5 py-4 md:px-6">
                <D.Title className="flex-1 text-lg font-extrabold tracking-tight">{q.error ? 'Lead' : 'Loading lead…'}</D.Title>
                <CloseButton />
              </div>
              <D.Description className="sr-only">Lead details</D.Description>
              <div className="p-5 md:p-6">{q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : <SkeletonRows rows={8} />}</div>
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

function LeadPanel({ lead, onClose }: { lead: Lead; onClose: () => void }) {
  const can = useCan()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const profile = useAuth((s) => s.profile)
  const refresh = useLeadRefresh(lead.id)
  const wa = useRef<HTMLElement>(null)
  const [edit, setEdit] = useState(false)
  const [won, setWon] = useState(false)
  const [activity, setActivity] = useState(true)
  const name = leadName(lead)
  const chatOk = can('chat.use')
  const waOk = allowed(profile, { perm: 'whatsapp.view', feature: 'whatsapp' })
  const canWin = !lead.convertedAt && can('leads.edit') && can('customers.create')
  const canJob = can('services.create')

  const remove = useMutation({
    mutationFn: () => del(`/leads/${lead.id}`),
    onSuccess: () => {
      toast.success('Lead archived')
      qc.invalidateQueries({ queryKey: ['leads'] })
      onClose()
    },
    onError: errMsg,
  })

  return (
    <>
      <header className="flex items-start gap-2 border-b border-line bg-surface px-5 py-4 md:px-6">
        <div className="min-w-0 flex-1">
          <p className="kick truncate">
            Lead #{lead.leadNo}
            {lead.company ? ` · ${lead.company}` : ''}
          </p>
          <D.Title className="truncate text-[22px] font-extrabold leading-tight tracking-tight">{name}</D.Title>
          <D.Description className="sr-only">Lead quick view: contact, stage, follow-up, notes, discussion, WhatsApp, activity, field visits and quotations.</D.Description>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <Badge tone={PRIORITY_TONE[lead.priority]}>{lead.priority}</Badge>
            <Badge color={STAGE_COLOR[lead.stage]}>{lead.stage}</Badge>
            <BranchChip id={lead.branchId} />
            {lead.convertedAt && <Badge tone="ok">Converted</Badge>}
          </div>
        </div>
        <Link to={`/leads/${lead.id}`} className={buttonClass({ variant: 'ghost', size: 'sm', className: 'h-10' })} aria-label="Open full page">
          <ExternalLink className="h-4 w-4" />
          <span className="hidden sm:inline">Full page</span>
        </Link>
        <CloseButton />
      </header>

      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain">
        <div className="space-y-5 px-5 py-5 md:px-6">
          <ContactBar lead={lead} onWhatsApp={waOk ? () => wa.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }) : undefined} />

          <Section label="Move to stage">
            <p className="mb-2.5 text-[11.5px] font-extrabold uppercase tracking-wider text-faint">Move to stage</p>
            <StageChips lead={lead} />
          </Section>

          <FollowUpCard lead={lead} />
          <LeadFacts lead={lead} />

          <Section label="Notes and call log">
            <SectionTitle icon={NotebookPen}>Notes &amp; call log</SectionTitle>
            <LeadNotes lead={lead} compact />
          </Section>

          {chatOk && (
            <Section label="Discussion">
              <SectionTitle icon={MessageSquare}>Discussion · team</SectionTitle>
              <p className="mb-2.5 text-[13px] text-dim">Talk about this lead with your team — messages, voice notes and photos. Everyone who can see the lead can read and reply.</p>
              <RecordChat kind="lead" id={lead.id} bare details height="h-[24rem]" className="overflow-hidden rounded-2xl border border-line bg-surface" />
            </Section>
          )}

          {waOk && (
            <section ref={wa} aria-label="WhatsApp" className="scroll-mt-4 border-t border-line pt-5">
              <SectionTitle icon={MessageCircle}>WhatsApp</SectionTitle>
              <Suspense fallback={<Skeleton className="h-24" />}>
                <LeadWhatsApp lead={lead} />
              </Suspense>
            </section>
          )}

          <Section label="Activity">
            <button type="button" onClick={() => setActivity((a) => !a)} aria-expanded={activity} className="mb-2.5 flex w-full items-center gap-2 text-left text-[11.5px] font-extrabold uppercase tracking-wider text-faint hover:text-fg">
              <History className="h-4 w-4 text-accent" aria-hidden /> Activity
              <ChevronDown className={cn('ml-auto h-4 w-4 transition-transform', !activity && '-rotate-90')} aria-hidden />
            </button>
            {activity && <LeadHistory lead={lead} />}
          </Section>

          <FieldSection lead={lead} />
          <BillingSection lead={lead} />
        </div>
      </div>

      <footer className="flex flex-wrap items-center gap-2 border-t border-line bg-surface px-5 py-3 md:px-6">
        {can('leads.edit') && (
          <Button variant="secondary" onClick={() => setEdit(true)}>
            <Pencil className="h-4 w-4" /> Edit
          </Button>
        )}
        <ConvertToProject kind="lead" id={lead.id} />
        {canWin && (
          <Button onClick={() => setWon(true)}>
            <Trophy className="h-4 w-4" /> Won · {canJob ? 'create new job' : 'convert to customer'}
          </Button>
        )}
        {lead.convertedAt && lead.customerId && can('customers.view') && (
          <Link to={`/customers/${lead.customerId.id}`} className={buttonClass({ variant: 'secondary' })}>
            <UserCheck className="h-4 w-4" /> {lead.customerId.name}
          </Link>
        )}
        <span className="flex-1" />
        {can('leads.delete') && (
          <Button variant="ghost" aria-label="Archive lead" loading={remove.isPending} onClick={async () => (await confirm({ title: 'Archive this lead?', body: 'Archived leads are hidden from lists and reports.', confirm: 'Archive', danger: true })).ok && remove.mutate()}>
            <Trash2 className="h-4 w-4" /> <span className="hidden sm:inline">Archive</span>
          </Button>
        )}
      </footer>

      <LeadForm open={edit} onOpenChange={setEdit} lead={lead} />
      <ConvertDialog open={won} onOpenChange={setWon} lead={lead} onDone={refresh} job={canJob} />
    </>
  )
}

/** The field and billing sections render nothing without access; the divider goes with them. */
function FieldSection({ lead }: { lead: Lead }) {
  const see = useAuth((s) => allowed(s.profile, { perm: ['field.use', 'field.view_team'], feature: 'field' }))
  if (!see) return null
  return (
    <Section>
      <LeadFieldVisits lead={lead} />
    </Section>
  )
}

function BillingSection({ lead }: { lead: Lead }) {
  const see = useAuth((s) => allowed(s.profile, { perm: 'billing.view', feature: 'billing' }))
  if (!see) return null
  return (
    <Section>
      <LeadBilling lead={lead} />
    </Section>
  )
}
