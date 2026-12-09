import { lazy, Suspense, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowLeft, CalendarPlus, Check, FileText, MapPin, MapPinned, MessageCircle, Pencil, Phone, Trash2, UserCheck } from 'lucide-react'
import { del, get } from '@/lib/api'
import { LEAD_STAGES, STAGE_COLOR, type Lead } from '@/lib/types'
import { cn, fmtDateTime, fmtYmd, inr } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { allowed } from '@/components/layout/nav'
import { Button } from '@/components/ui/button'
import { Badge, ErrorState, KV, Panel, Skeleton, SkeletonRows } from '@/components/ui/misc'
import { useConfirm } from '@/components/ui/dialog'
import { errMsg } from '../shared'
import { LeadForm } from './LeadForm'
import { TaskForm } from '../tasks/TaskForm'
import { RecordCollab } from '../projects/RecordCollab'
import { EmailButton } from '../mail/Compose'
import { BranchChip } from '../settings/Branches'
import { ConvertDialog, FollowUpCard, LeadBilling, LeadFieldVisits, LeadHistory, LeadNotes, PRIORITY_TONE, leadName, useLeadRefresh, useStageMove } from './LeadParts'

const PlanFromLead = lazy(() => import('../field/PlanFromLead'))
const LeadWhatsApp = lazy(() => import('./LeadWhatsApp'))

export default function LeadDetail() {
  const { id = '' } = useParams()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const can = useCan()
  const confirm = useConfirm()
  const profile = useAuth((s) => s.profile)
  const [edit, setEdit] = useState(false)
  const [convert, setConvert] = useState(false)
  const [todo, setTodo] = useState(false)
  const [visit, setVisit] = useState(false)
  // Planning a field visit uses the field plan API: field.view_team and the plan's field feature.
  const canPlanVisit = allowed(profile, { perm: 'field.view_team', feature: 'field' })
  const seeField = allowed(profile, { perm: ['field.use', 'field.view_team'], feature: 'field' })
  const seeBilling = allowed(profile, { perm: 'billing.view', feature: 'billing' })
  const seeWa = allowed(profile, { perm: 'whatsapp.view', feature: 'whatsapp' })
  const { data: lead, isLoading, error, refetch } = useQuery({ queryKey: ['lead', id], queryFn: () => get<Lead>(`/leads/${id}`) })
  const refresh = useLeadRefresh(id)

  const remove = useMutation({
    mutationFn: () => del(`/leads/${id}`),
    onSuccess: () => {
      toast.success('Lead archived')
      qc.invalidateQueries({ queryKey: ['leads'] })
      navigate('/leads')
    },
    onError: errMsg,
  })

  if (error) return <ErrorState error={error} onRetry={refetch} />
  if (isLoading || !lead) return <SkeletonRows rows={8} />

  const name = leadName(lead)
  const wa = (lead.whatsapp || lead.phone || '').replace(/\D/g, '')

  return (
    <div className="page-in">
      <Link to="/leads" className="mb-3 mt-2 inline-flex items-center gap-1.5 text-[13px] font-bold text-dim hover:text-accent">
        <ArrowLeft className="h-4 w-4" /> Leads
      </Link>
      <div className="mb-5 flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="kick">Lead #{lead.leadNo}</div>
          <h1 className="text-[28px] font-extrabold leading-tight tracking-tight">{name}</h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <Badge color={STAGE_COLOR[lead.stage]}>{lead.stage}</Badge>
            <BranchChip id={lead.branchId} />
            <Badge tone={PRIORITY_TONE[lead.priority]}>{lead.priority}</Badge>
            {lead.company && <span className="text-[13px] text-dim">{lead.company}</span>}
            {lead.convertedAt && <Badge tone="ok">Converted {fmtYmd(lead.convertedAt.slice(0, 10))}</Badge>}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {lead.phone && (
            <a href={`tel:${lead.phone}`}>
              <Button variant="secondary"><Phone className="h-4 w-4" /> Call</Button>
            </a>
          )}
          {wa && (
            <a href={`https://wa.me/${wa.length === 10 ? '91' + wa : wa}`} target="_blank" rel="noreferrer">
              <Button variant="secondary"><MessageCircle className="h-4 w-4" /> WhatsApp</Button>
            </a>
          )}
          {lead.email && <EmailButton email={lead.email} related={{ kind: 'lead', id: lead.id }} />}
          {can('tasks.create') && (
            <Button variant="secondary" onClick={() => setTodo(true)}>
              <CalendarPlus className="h-4 w-4" /> Follow-up
            </Button>
          )}
          {canPlanVisit && (
            <Button variant="secondary" onClick={() => setVisit(true)}>
              <MapPinned className="h-4 w-4" /> Plan a visit
            </Button>
          )}
          {can('leads.edit') && (
            <Button variant="secondary" onClick={() => setEdit(true)}>
              <Pencil className="h-4 w-4" /> Edit
            </Button>
          )}
          {can('leads.edit') && can('customers.create') && !lead.convertedAt && (
            <Button onClick={() => setConvert(true)}>
              <UserCheck className="h-4 w-4" /> Convert
            </Button>
          )}
          {can('leads.delete') && (
            <Button variant="ghost" aria-label="Archive lead" onClick={async () => (await confirm({ title: 'Archive this lead?', confirm: 'Archive', danger: true })).ok && remove.mutate()}>
              <Trash2 className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>

      <StageStepper lead={lead} />

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="min-w-0 space-y-4 lg:col-span-2">
          <FollowUpCard lead={lead} />
          <Panel title="Details">
            <dl className="grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-3">
              <KV k="Phone" v={lead.phone} />
              <KV k="WhatsApp" v={lead.whatsapp} />
              <KV k="Email" v={lead.email} />
              <KV k="Location" v={lead.location} />
              <KV k="Source" v={lead.source} />
              <KV k="Interested in" v={lead.interest} />
              <KV k="Expected value" v={inr(lead.value)} />
              <KV k="Follow-up" v={lead.followUp ? fmtYmd(lead.followUp) : null} />
              <KV k="Score" v={`${lead.score}/100`} />
              <KV k="Assigned to" v={lead.assigneeId?.name} />
              <KV k="Created" v={fmtDateTime(lead.createdAt)} />
              {lead.lostReason && <KV k="Lost reason" v={lead.lostReason} />}
              {lead.customerId && <KV k="Customer" v={<Link className="text-accent" to={`/customers/${lead.customerId.id}`}>{lead.customerId.name}</Link>} />}
            </dl>
          </Panel>
          <Panel title="Notes">
            <LeadNotes lead={lead} />
          </Panel>
          {seeWa && (
            <Panel title={<span className="flex items-center gap-2"><MessageCircle className="h-4 w-4 text-accent" /> WhatsApp</span>}>
              <Suspense fallback={<Skeleton className="h-24" />}>
                <LeadWhatsApp lead={lead} height="h-[34rem]" />
              </Suspense>
            </Panel>
          )}
        </div>
        <div className="min-w-0 space-y-4">
          <Panel title="History">
            <LeadHistory lead={lead} />
          </Panel>
          {seeField && (
            <Panel title={<span className="flex items-center gap-2"><MapPin className="h-4 w-4 text-accent" /> Field visits</span>}>
              <LeadFieldVisits lead={lead} bare />
            </Panel>
          )}
          {seeBilling && (
            <Panel title={<span className="flex items-center gap-2"><FileText className="h-4 w-4 text-accent" /> Quotations &amp; invoices</span>}>
              <LeadBilling lead={lead} bare />
            </Panel>
          )}
        </div>
      </div>
      <RecordCollab kind="lead" id={lead.id} />
      <LeadForm open={edit} onOpenChange={setEdit} lead={lead} />
      <ConvertDialog open={convert} onOpenChange={setConvert} lead={lead} onDone={refresh} />
      <TaskForm open={todo} onOpenChange={setTodo} related={{ kind: 'lead', id: lead.id, label: `lead #${lead.leadNo} ${name}` }} date={lead.followUp || undefined} />
      {canPlanVisit && visit && (
        <Suspense fallback={null}>
          <PlanFromLead
            open={visit}
            onOpenChange={setVisit}
            target={{ kind: 'lead', id: lead.id, label: `#${lead.leadNo} ${name}${lead.company ? ` · ${lead.company}` : ''}`, phone: lead.phone || undefined, address: lead.location || undefined }}
          />
        </Suspense>
      )}
    </div>
  )
}

/** The page's stage stepper (the panel uses chips). */
function StageStepper({ lead }: { lead: Lead }) {
  const { moveTo, pending, canMove } = useStageMove(lead)
  return (
    <div className="scrollbar-thin mb-4 flex gap-1.5 overflow-x-auto pb-1" role="list" aria-label="Pipeline stage">
      {LEAD_STAGES.map((s) => {
        const idx = LEAD_STAGES.indexOf(lead.stage)
        const i = LEAD_STAGES.indexOf(s)
        const done = lead.stage !== 'Closed Lost' && i < idx && s !== 'Closed Lost'
        const on = s === lead.stage
        return (
          <button
            key={s}
            role="listitem"
            disabled={!canMove || pending}
            onClick={() => moveTo(s)}
            className={cn('flex h-9 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-xs font-bold transition', on ? 'text-white' : done ? 'border-line bg-surface text-fg' : 'border-line bg-surface text-faint hover:text-fg')}
            style={on ? { background: STAGE_COLOR[s], borderColor: STAGE_COLOR[s] } : undefined}
            aria-current={on ? 'step' : undefined}
          >
            {done && <Check className="h-3.5 w-3.5 text-ok" />}
            {s}
          </button>
        )
      })}
    </div>
  )
}
