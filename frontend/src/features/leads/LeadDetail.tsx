import { lazy, Suspense, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowLeft, CalendarPlus, Check, MapPinned, MessageCircle, Pencil, Phone, Trash2, UserCheck } from 'lucide-react'
import { del, get, post } from '@/lib/api'
import { LEAD_STAGES, STAGE_COLOR, type Lead, type LeadStage } from '@/lib/types'
import { cn, fmtDateTime, fmtYmd, inr, ago } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { allowed } from '@/components/layout/nav'
import { Button } from '@/components/ui/button'
import { Checkbox, Textarea, Input, Field } from '@/components/ui/form'
import { Badge, ErrorState, KV, Panel, SkeletonRows } from '@/components/ui/misc'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { errMsg, useOrgSettings } from '../shared'
import { LeadForm } from './LeadForm'
import { TaskForm } from '../tasks/TaskForm'
import { RecordCollab } from '../projects/RecordCollab'
import { EmailButton } from '../mail/Compose'
import { BranchChip } from '../settings/Branches'

const PlanFromLead = lazy(() => import('../field/PlanFromLead'))

export default function LeadDetail() {
  const { id = '' } = useParams()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const can = useCan()
  const confirm = useConfirm()
  const [edit, setEdit] = useState(false)
  const [convert, setConvert] = useState(false)
  const [todo, setTodo] = useState(false)
  const [visit, setVisit] = useState(false)
  // Planning a field visit uses the field plan API: field.view_team and the plan's field feature.
  const canPlanVisit = useAuth((s) => allowed(s.profile, { perm: 'field.view_team', feature: 'field' }))
  const [note, setNote] = useState('')
  const { data: lead, isLoading, error, refetch } = useQuery({ queryKey: ['lead', id], queryFn: () => get<Lead>(`/leads/${id}`) })
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['lead', id] })
    qc.invalidateQueries({ queryKey: ['leads'] })
  }

  const stage = useMutation({
    mutationFn: (b: { stage: LeadStage; lostReason?: string }) => post(`/leads/${id}/stage`, b),
    onSuccess: (_d, v) => {
      toast.success(`Moved to ${v.stage}`)
      refresh()
    },
    onError: errMsg,
  })
  const addNote = useMutation({
    mutationFn: () => post(`/leads/${id}/notes`, { text: note }),
    onSuccess: () => {
      setNote('')
      refresh()
    },
    onError: errMsg,
  })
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

  const name = [lead.title, lead.firstName, lead.lastName].filter(Boolean).join(' ')
  const moveTo = async (s: LeadStage) => {
    if (!can('leads.edit') || s === lead.stage) return
    if (s === 'Closed Lost') {
      const r = await confirm({ title: 'Mark this lead as lost?', reason: { label: 'Why was it lost?', required: true }, confirm: 'Mark lost', danger: true })
      if (r.ok) stage.mutate({ stage: s, lostReason: r.reason })
    } else stage.mutate({ stage: s })
  }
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
            <Badge tone={lead.priority === 'Hot' ? 'bad' : lead.priority === 'Warm' ? 'warn' : 'info'}>{lead.priority}</Badge>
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

      {/* Stage stepper */}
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
              disabled={!can('leads.edit') || stage.isPending}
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

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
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
            {can('leads.edit') && (
              <div className="mb-4 flex gap-2">
                <Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note about a call, visit or requirement…" className="min-h-12" />
                <Button disabled={!note.trim()} loading={addNote.isPending} onClick={() => addNote.mutate()} className="self-end">
                  Add
                </Button>
              </div>
            )}
            <ul className="space-y-3">
              {[...(lead.notes || [])].reverse().map((n) => (
                <li key={n.id} className="rounded-xl bg-s2 p-3 text-[13.5px]">
                  <p className="whitespace-pre-wrap">{n.text}</p>
                  <p className="mt-1 text-xs text-faint">
                    {n.byName} · {ago(n.at)}
                  </p>
                </li>
              ))}
              {!lead.notes?.length && <li className="text-[13px] text-faint">No notes yet.</li>}
            </ul>
          </Panel>
        </div>
        <Panel title="History">
          <ol className="relative space-y-4 border-l-2 border-line pl-4">
            {[...(lead.history || [])].reverse().map((h, i) => (
              <li key={i} className="text-[13px]">
                <span className="absolute -left-[7px] mt-1 h-3 w-3 rounded-full border-2 border-surface" style={{ background: STAGE_COLOR[h.to as LeadStage] || 'var(--accent)' }} />
                <b>{h.from ? `${h.from} → ${h.to}` : h.to}</b>
                {h.note && <p className="text-dim">{h.note}</p>}
                <p className="text-xs text-faint">
                  {h.byName} · {fmtDateTime(h.at)}
                </p>
              </li>
            ))}
          </ol>
        </Panel>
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

function ConvertDialog({ open, onOpenChange, lead, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; lead: Lead; onDone: () => void }) {
  const navigate = useNavigate()
  const can = useCan()
  const settings = useOrgSettings()
  const [svc, setSvc] = useState(false)
  const [issue, setIssue] = useState('')
  const m = useMutation({
    mutationFn: () => post<{ customer: { id: string; name: string }; service?: { id: string; ticketNo: number } }>(`/leads/${lead.id}/convert`, { createService: svc, issueType: issue || undefined }),
    onSuccess: (r) => {
      toast.success(`Converted to customer ${r.customer.name}${r.service ? ` · job #${r.service.ticketNo} created` : ''}`)
      onDone()
      onOpenChange(false)
      navigate(r.service ? `/services/${r.service.id}` : `/customers/${r.customer.id}`)
    },
    onError: errMsg,
  })
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Convert to customer"
      description="Creates the customer (or links an existing one with the same phone/email) and marks the lead as won. The lead’s history is kept."
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button loading={m.isPending} onClick={() => m.mutate()}>Convert</Button>
        </>
      }
    >
      {can('services.create') && (
        <div className="space-y-3">
          <Checkbox checked={svc} onChange={setSvc} label="Also open a job for this customer" />
          {svc && (
            <Field label="Job type">
              <Input list="issue-types" value={issue} onChange={(e) => setIssue(e.target.value)} placeholder={lead.interest || 'Installation'} />
              <datalist id="issue-types">{(settings?.issueTypes || []).map((t) => <option key={t} value={t} />)}</datalist>
            </Field>
          )}
        </div>
      )}
    </Dialog>
  )
}
