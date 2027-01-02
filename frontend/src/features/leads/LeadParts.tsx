import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { CalendarClock, Check, FileText, MapPin, MapPinned, MessageCircle, Phone, Plus, UserRound } from 'lucide-react'
import { ApiError, api, get, patch, post, qs } from '@/lib/api'
import { DOC_LABEL, LEAD_STAGES, STAGE_COLOR, type BillingDoc, type Lead, type LeadStage, type Page } from '@/lib/types'
import { addDays, cn, ago, fmtDate, fmtDateTime, fmtYmd, inr, ymd } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { allowed } from '@/components/layout/nav'
import { Button, buttonClass } from '@/components/ui/button'
import { Checkbox, Field, Input, Textarea } from '@/components/ui/form'
import { Badge, ErrorState, Skeleton } from '@/components/ui/misc'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { errMsg, useOrgSettings } from '../shared'
import { EmailButton } from '../mail/Compose'
import type { Plan, Visit } from '../field/types'

const PlanFromLead = lazy(() => import('../field/PlanFromLead'))

/**
 * Sections of a lead shared by the full lead page (LeadDetail) and the quick-view panel
 * (LeadSheet). Each one shows only what the viewer may use; the API enforces the same rules.
 */

export const PRIORITY_TONE = { Hot: 'bad', Warm: 'warn', Cold: 'info' } as const
export const leadName = (l: Pick<Lead, 'title' | 'firstName' | 'lastName'>) => [l.title, l.firstName, l.lastName].filter(Boolean).join(' ')
export const isOpenLead = (l: Pick<Lead, 'stage'>) => !l.stage.startsWith('Closed')

/** Refreshes one lead and every lead list. */
export function useLeadRefresh(id: string) {
  const qc = useQueryClient()
  return () => {
    qc.invalidateQueries({ queryKey: ['lead', id] })
    qc.invalidateQueries({ queryKey: ['leads'] })
  }
}

/** Section heading inside the panel: a small uppercase label with an icon. */
export function SectionTitle({ icon: Icon, children, actions }: { icon: typeof Phone; children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-2.5 flex flex-wrap items-center gap-2">
      <h3 className="flex flex-1 items-center gap-2 text-[11.5px] font-extrabold uppercase tracking-wider text-faint">
        <Icon className="h-4 w-4 text-accent" aria-hidden /> {children}
      </h3>
      {actions}
    </div>
  )
}

// ---------- Stage ----------

/** Move a lead to a stage (Closed Lost asks why). */
export function useStageMove(lead: Lead) {
  const can = useCan()
  const confirm = useConfirm()
  const refresh = useLeadRefresh(lead.id)
  const m = useMutation({
    mutationFn: (b: { stage: LeadStage; lostReason?: string }) => post(`/leads/${lead.id}/stage`, b),
    onSuccess: (_d, v) => {
      toast.success(`Moved to ${v.stage}`)
      refresh()
    },
    onError: errMsg,
  })
  const moveTo = async (s: LeadStage) => {
    if (!can('leads.edit') || s === lead.stage) return
    if (s === 'Closed Lost') {
      const r = await confirm({ title: 'Mark this lead as lost?', reason: { label: 'Why was it lost?', required: true }, confirm: 'Mark lost', danger: true })
      if (r.ok) m.mutate({ stage: s, lostReason: r.reason })
    } else m.mutate({ stage: s })
  }
  return { moveTo, pending: m.isPending, canMove: can('leads.edit') }
}

/** "Move to stage" chips (the panel's version of the page's stage stepper). */
export function StageChips({ lead }: { lead: Lead }) {
  const { moveTo, pending, canMove } = useStageMove(lead)
  return (
    <div className="flex flex-wrap gap-1.5" role="list" aria-label="Move to stage">
      {LEAD_STAGES.map((s) => {
        const on = s === lead.stage
        return (
          <button
            key={s}
            type="button"
            role="listitem"
            disabled={!canMove || pending || on}
            onClick={() => moveTo(s)}
            aria-current={on ? 'step' : undefined}
            className={cn(
              'flex h-9 items-center gap-1.5 rounded-xl border px-3 text-xs font-bold transition disabled:cursor-default',
              on ? 'text-white' : 'border-line bg-surface text-dim hover:border-accent/40 hover:text-fg disabled:hover:border-line disabled:hover:text-dim',
            )}
            style={on ? { background: STAGE_COLOR[s], borderColor: STAGE_COLOR[s] } : undefined}
          >
            {on && <Check className="h-3.5 w-3.5" />}
            {s}
          </button>
        )
      })}
    </div>
  )
}

// ---------- Contact ----------

const waLink = (lead: Lead) => {
  const wa = (lead.whatsapp || lead.phone || '').replace(/\D/g, '')
  return wa ? `https://wa.me/${wa.length === 10 ? '91' + wa : wa}` : null
}

/**
 * Phone with Call / WhatsApp / Email. `onWhatsApp` jumps to the CRM's WhatsApp chat when the
 * panel shows one; otherwise WhatsApp opens the person's own WhatsApp app (wa.me).
 */
export function ContactBar({ lead, onWhatsApp }: { lead: Lead; onWhatsApp?: () => void }) {
  const phone = lead.phone || lead.whatsapp
  const wa = waLink(lead)
  if (!phone && !lead.email) return <p className="rounded-2xl bg-s2 px-4 py-3 text-[13px] text-dim">No phone number or email on this lead yet.</p>
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-2xl bg-s2 px-4 py-3">
      {/* The number keeps its width; on narrow screens the buttons wrap below it. */}
      <span className="min-w-36 flex-1">
        <b className="block truncate text-[15px] tabular-nums tracking-wide">{phone || lead.email}</b>
        {phone && lead.whatsapp && lead.whatsapp !== lead.phone && <span className="block truncate text-xs text-dim">WhatsApp {lead.whatsapp}</span>}
      </span>
      <div className="flex flex-wrap gap-1.5">
        {lead.phone && (
          <a href={`tel:${lead.phone}`} className={buttonClass({ variant: 'secondary', size: 'sm' })}>
            <Phone className="h-3.5 w-3.5" /> Call
          </a>
        )}
        {wa &&
          (onWhatsApp ? (
            <Button variant="secondary" size="sm" onClick={onWhatsApp}>
              <MessageCircle className="h-3.5 w-3.5" /> WhatsApp
            </Button>
          ) : (
            <a href={wa} target="_blank" rel="noreferrer" className={buttonClass({ variant: 'secondary', size: 'sm' })}>
              <MessageCircle className="h-3.5 w-3.5" /> WhatsApp
            </a>
          ))}
        {lead.email && <EmailButton email={lead.email} related={{ kind: 'lead', id: lead.id }} className="h-8 rounded-[10px] px-3 text-xs" />}
      </div>
    </div>
  )
}

/** Source / Agent / Address. */
export function LeadFacts({ lead }: { lead: Lead }) {
  const me = useAuth((s) => s.profile?.user.id)
  const can = useCan()
  const agent = lead.assigneeId ? (lead.assigneeId.id === me ? `${lead.assigneeId.name} (you)` : lead.assigneeId.name) : null
  const items: [string, ReactNode][] = [
    ['Source', lead.source],
    ['Agent', agent],
    ['Address', lead.location],
    ...(lead.company ? ([['Company', lead.company]] as [string, ReactNode][]) : []),
    ...(lead.value ? ([['Expected value', inr(lead.value)]] as [string, ReactNode][]) : []),
    ...(lead.customerId ? ([['Customer', can('customers.view') ? <Link key="c" className="text-accent hover:underline" to={`/customers/${lead.customerId.id}`}>{lead.customerId.name}</Link> : lead.customerId.name]] as [string, ReactNode][]) : []),
  ]
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
      {items.map(([k, v]) => (
        <div key={k} className="min-w-0">
          <dt className="text-[11px] font-bold uppercase tracking-wider text-faint">{k}</dt>
          <dd className="mt-0.5 break-words text-[14px] font-bold">{v || <span className="font-semibold text-faint">—</span>}</dd>
        </div>
      ))}
    </dl>
  )
}

// ---------- Follow-up ----------

type FollowState = 'none' | 'overdue' | 'today' | 'upcoming' | 'closed'
const followState = (lead: Lead, today = ymd()): FollowState =>
  !lead.followUp ? 'none' : !isOpenLead(lead) ? 'closed' : lead.followUp < today ? 'overdue' : lead.followUp === today ? 'today' : 'upcoming'
const FOLLOW_STYLE: Record<FollowState, { box: string; icon: string; label: (d: string) => string }> = {
  overdue: { box: 'border-bad/35 bg-bad-d', icon: 'text-bad', label: () => 'overdue' },
  today: { box: 'border-warn/40 bg-warn-d', icon: 'text-warn', label: () => 'today' },
  upcoming: { box: 'border-accent/25 bg-tint', icon: 'text-accent', label: (d) => upcomingLabel(d) },
  closed: { box: 'border-line bg-s2', icon: 'text-faint', label: () => 'lead closed' },
  none: { box: 'border-dashed border-line bg-surface', icon: 'text-faint', label: () => '' },
}
function upcomingLabel(d: string) {
  const days = Math.round((Date.parse(`${d}T12:00:00Z`) - Date.parse(`${ymd()}T12:00:00Z`)) / 864e5)
  return days === 1 ? 'tomorrow' : `in ${days} days`
}

/** "Next follow-up": date with overdue / today / upcoming styling, whose it is, and Change. */
export function FollowUpCard({ lead }: { lead: Lead }) {
  const can = useCan()
  const me = useAuth((s) => s.profile?.user.id)
  const [open, setOpen] = useState(false)
  const st = followState(lead)
  const s = FOLLOW_STYLE[st]
  const who = lead.assigneeId ? (lead.assigneeId.id === me ? 'You' : lead.assigneeId.name) : 'Nobody assigned'
  return (
    <div className={cn('flex flex-wrap items-center gap-3 rounded-2xl border px-4 py-3', s.box)}>
      <CalendarClock className={cn('h-6 w-6 shrink-0', s.icon)} aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-xs font-semibold text-dim">Next follow-up</p>
        {lead.followUp ? (
          <p className="text-[16px] font-extrabold leading-snug">
            {fmtYmd(lead.followUp)}
            <span className={cn('ml-1.5 text-[13px] font-bold', s.icon)}>· {s.label(lead.followUp)}</span>
          </p>
        ) : (
          <p className="text-[14px] font-bold text-dim">Not set</p>
        )}
        <p className="mt-0.5 flex items-center gap-1 text-xs text-dim">
          <UserRound className="h-3.5 w-3.5" aria-hidden /> {who}
        </p>
      </div>
      {can('leads.edit') && (
        <Button size="sm" variant={st === 'overdue' || st === 'today' ? 'primary' : 'secondary'} onClick={() => setOpen(true)}>
          {lead.followUp ? 'Change' : 'Set follow-up'}
        </Button>
      )}
      {open && <FollowUpDialog lead={lead} onClose={() => setOpen(false)} />}
    </div>
  )
}

function FollowUpDialog({ lead, onClose }: { lead: Lead; onClose: () => void }) {
  const refresh = useLeadRefresh(lead.id)
  const today = ymd()
  const [date, setDate] = useState(lead.followUp && lead.followUp >= today ? lead.followUp : addDays(today, 1))
  const [note, setNote] = useState('')
  const picks: [string, string][] = [
    ['Today', today],
    ['Tomorrow', addDays(today, 1)],
    ['In 3 days', addDays(today, 3)],
    ['Next week', addDays(today, 7)],
  ]
  // Saved with the lead update API; the optional note goes to the lead's notes.
  const save = useMutation({
    mutationFn: async (d: string | null) => {
      await patch(`/leads/${lead.id}`, { followUp: d })
      if (d && note.trim()) await post(`/leads/${lead.id}/notes`, { text: `Follow-up on ${fmtYmd(d)}: ${note.trim()}` })
      return d
    },
    onSuccess: (d) => {
      toast.success(d ? `Follow-up set for ${fmtYmd(d)}` : 'Follow-up cleared')
      refresh()
      onClose()
    },
    onError: errMsg,
  })
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Next follow-up"
      description={`When to get back to ${leadName(lead)}.`}
      footer={
        <>
          {lead.followUp && (
            <Button variant="ghost" className="mr-auto" disabled={save.isPending} onClick={() => save.mutate(null)}>
              Clear
            </Button>
          )}
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} disabled={!/^\d{4}-\d{2}-\d{2}$/.test(date)} onClick={() => save.mutate(date)}>
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Date">
          <Input type="date" value={date} min={today} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Quick picks">
          {picks.map(([label, d]) => (
            <button
              key={label}
              type="button"
              onClick={() => setDate(d)}
              aria-pressed={date === d}
              className={cn('h-8 rounded-[10px] border px-3 text-xs font-bold transition', date === d ? 'border-accent bg-tint text-accent' : 'border-line bg-surface text-dim hover:text-fg')}
            >
              {label}
            </button>
          ))}
        </div>
        <Field label="Note (optional)" hint="Added to the lead’s notes.">
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="e.g. Call after 4 pm about the revised quotation" className="min-h-16" />
        </Field>
      </div>
    </Dialog>
  )
}

// ---------- Notes ----------

/** "Notes & call log": add a note (leads.edit) and the lead's notes, newest first. */
export function LeadNotes({ lead, compact }: { lead: Lead; compact?: boolean }) {
  const can = useCan()
  const refresh = useLeadRefresh(lead.id)
  const [note, setNote] = useState('')
  const add = useMutation({
    mutationFn: () => post(`/leads/${lead.id}/notes`, { text: note.trim() }),
    onSuccess: () => {
      setNote('')
      refresh()
    },
    onError: errMsg,
  })
  const notes = [...(lead.notes || [])].reverse()
  return (
    <div>
      {can('leads.edit') && (
        <form
          className="mb-3 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (note.trim()) add.mutate()
          }}
        >
          {compact ? (
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Called, wants a quotation" aria-label="New note" maxLength={5000} />
          ) : (
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note about a call, visit or requirement…" className="min-h-12" aria-label="New note" maxLength={5000} />
          )}
          <Button type="submit" disabled={!note.trim()} loading={add.isPending} className={compact ? undefined : 'self-end'}>
            Add
          </Button>
        </form>
      )}
      {compact && lead.interest && (
        <div className="mb-2 rounded-xl border-l-[3px] border-info bg-info-d px-3 py-2">
          <p className="text-[11px] font-bold text-dim">Interested in</p>
          <p className="text-[13.5px] font-semibold">{lead.interest}</p>
        </div>
      )}
      <ul className="space-y-2">
        {notes.map((n) => (
          <li key={n.id} className="rounded-xl bg-s2 px-3 py-2 text-[13.5px]">
            <p className="whitespace-pre-wrap break-words">{n.text}</p>
            <p className="mt-0.5 text-xs text-faint">
              {n.byName} · {ago(n.at)}
            </p>
          </li>
        ))}
        {!notes.length && <li className="text-[13px] text-faint">No notes yet.</li>}
      </ul>
    </div>
  )
}

// ---------- Activity ----------

/** Stage changes and other history, newest first. */
export function LeadHistory({ lead }: { lead: Lead }) {
  const items = [...(lead.history || [])].reverse()
  if (!items.length) return <p className="text-[13px] text-faint">No activity yet.</p>
  return (
    <ol className="relative space-y-4 border-l-2 border-line pl-4">
      {items.map((h, i) => (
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
  )
}

// ---------- Convert / won ----------

/**
 * Convert to customer (marks the lead won); "also open a job" is offered with services.create and
 * pre-ticked for "Won · create new job".
 */
export function ConvertDialog({ open, onOpenChange, lead, onDone, job = false }: { open: boolean; onOpenChange: (o: boolean) => void; lead: Lead; onDone: () => void; job?: boolean }) {
  const navigate = useNavigate()
  const settings = useOrgSettings()
  const [svc, setSvc] = useState(false)
  const [issue, setIssue] = useState('')
  const canJob = useAuth((s) => allowed(s.profile, { perm: 'services.create', feature: 'service' }))
  useEffect(() => {
    if (open) {
      setSvc(job && canJob)
      setIssue('')
    }
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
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
      title={job ? 'Won · create new job' : 'Convert to customer'}
      description={`${lead.customerId ? `Uses the linked customer ${lead.customerId.name}` : 'Creates the customer (or links an existing one with the same phone/email)'} and marks the lead as won. The lead’s history is kept.`}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button loading={m.isPending} onClick={() => m.mutate()}>
            {svc ? 'Convert and open job' : 'Convert'}
          </Button>
        </>
      }
    >
      {canJob ? (
        <div className="space-y-3">
          <Checkbox checked={svc} onChange={setSvc} label="Also open a job for this customer" />
          {svc && (
            <Field label="Job type">
              <Input list="issue-types" value={issue} onChange={(e) => setIssue(e.target.value)} placeholder={lead.interest || 'Installation'} />
              <datalist id="issue-types">{(settings?.issueTypes || []).map((t) => <option key={t} value={t} />)}</datalist>
            </Field>
          )}
        </div>
      ) : (
        <p className="text-[13px] text-dim">Opening a job needs the “Create service tickets” permission; the lead is converted to a customer.</p>
      )}
    </Dialog>
  )
}

// ---------- Field visits ----------

type ForLead = { plans: Plan[]; visits: (Visit & { user: { id: string; name?: string } })[] }

/** Planned and done field visits at the lead, and "Assign field visit" (field.view_team). */
export function LeadFieldVisits({ lead, bare }: { lead: Lead; bare?: boolean }) {
  const profile = useAuth((s) => s.profile)
  const see = allowed(profile, { perm: ['field.use', 'field.view_team'], feature: 'field' })
  const canPlan = allowed(profile, { perm: 'field.view_team', feature: 'field' })
  const [open, setOpen] = useState(false)
  const q = useQuery({ queryKey: ['field', 'for', 'lead', lead.id], queryFn: () => get<ForLead>(`/field/for/lead/${lead.id}`), enabled: see, retry: false })
  if (!see || (q.error instanceof ApiError && [403, 404].includes(q.error.status))) return null
  const today = ymd()
  const plans = (q.data?.plans || []).filter((p) => p.status !== 'visited')
  const visits = q.data?.visits || []
  const name = leadName(lead)
  const body = (
    <>
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !q.data ? (
        <Skeleton className="h-14" />
      ) : !plans.length && !visits.length ? (
        <p className="text-[13px] text-faint">No field visits yet.</p>
      ) : (
        <ul className="space-y-2">
          {plans.map((p) => (
            <li key={p.id} className={cn('rounded-xl border border-line px-3 py-2 text-[13px]', p.status === 'cancelled' && 'opacity-70')}>
              <div className="flex flex-wrap items-center gap-2">
                <b>{fmtYmd(p.date)}</b>
                <span className="text-dim">· {p.user.name || 'Field person'}</span>
                <span className="flex-1" />
                {p.status === 'cancelled' ? <Badge>Cancelled</Badge> : p.date < today ? <Badge tone="bad">Overdue</Badge> : <Badge tone="info">Planned</Badge>}
              </div>
              {p.note && <p className="mt-0.5 text-dim">{p.note}</p>}
              {p.cancelReason && <p className="mt-0.5 text-xs text-faint">Cancelled: {p.cancelReason}</p>}
            </li>
          ))}
          {visits.map((v) => (
            <li key={v.id} className="rounded-xl bg-s2 px-3 py-2 text-[13px]">
              <div className="flex flex-wrap items-center gap-2">
                <b>{fmtYmd(v.date)}</b>
                <span className="text-dim">· {v.user.name || 'Field person'}</span>
                <span className="flex-1" />
                {v.open ? <Badge tone="warn">At the site</Badge> : <Badge tone="ok">{v.outcome || 'Visited'}</Badge>}
              </div>
              {v.notes && <p className="mt-0.5 whitespace-pre-wrap text-dim">{v.notes}</p>}
              <p className="mt-0.5 text-xs text-faint">
                {[v.purpose, v.minutes ? `${v.minutes} min on site` : null, v.photos.length ? `${v.photos.length} photo${v.photos.length === 1 ? '' : 's'}` : null].filter(Boolean).join(' · ')}
              </p>
            </li>
          ))}
        </ul>
      )}
      {canPlan && (
        <Button variant="secondary" size="sm" className="mt-3" onClick={() => setOpen(true)}>
          <MapPinned className="h-4 w-4" /> Assign field visit
        </Button>
      )}
      {canPlan && open && (
        <Suspense fallback={null}>
          <PlanFromLead open={open} onOpenChange={setOpen} target={{ kind: 'lead', id: lead.id, label: `#${lead.leadNo} ${name}${lead.company ? ` · ${lead.company}` : ''}`, phone: lead.phone || undefined, address: lead.location || undefined }} />
        </Suspense>
      )}
    </>
  )
  return (
    <section aria-label="Field visits">
      {!bare && <SectionTitle icon={MapPin}>Field visits</SectionTitle>}
      {body}
    </section>
  )
}

// ---------- Quotations & invoices ----------

/**
 * Billing documents made for this lead (billing.view) and "New quotation" (billing.create). A
 * quotation needs a customer: the lead's linked one, else one found or created from the lead
 * (by phone / email) without changing its stage.
 */
export function LeadBilling({ lead, bare }: { lead: Lead; bare?: boolean }) {
  const profile = useAuth((s) => s.profile)
  const can = useCan()
  const navigate = useNavigate()
  const refresh = useLeadRefresh(lead.id)
  const see = allowed(profile, { perm: 'billing.view', feature: 'billing' })
  const q = useQuery({ queryKey: ['billing', 'docs', 'lead', lead.id], queryFn: () => api<Page<BillingDoc>>(`/billing/docs${qs({ leadId: lead.id, limit: 20 })}`), enabled: see, retry: false })
  const editor = (customerId: string) => navigate(`/billing/new${qs({ type: 'quotation', customer: customerId, lead: lead.id })}`)
  const customer = useMutation({
    mutationFn: () => post<{ id: string; name: string }>(`/leads/${lead.id}/customer`),
    onSuccess: (c) => {
      refresh()
      editor(c.id)
    },
    onError: errMsg,
  })
  if (!see) return null
  const canQuote = can('billing.create') && (!!lead.customerId || (can('leads.edit') && can('customers.create')))
  const docs = q.data?.data || []
  return (
    <section aria-label="Quotations and invoices">
      {!bare && <SectionTitle icon={FileText}>Quotations &amp; invoices</SectionTitle>}
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !q.data ? (
        <Skeleton className="h-14" />
      ) : !docs.length ? (
        <p className="text-[13px] text-faint">No quotations or invoices for this lead yet.</p>
      ) : (
        <ul className="space-y-1.5">
          {docs.map((d) => (
            <li key={d.id}>
              <Link to={`/billing/${d.id}`} className="flex items-center gap-3 rounded-xl border border-line px-3 py-2 hover:border-accent/50">
                <FileText className="h-4 w-4 shrink-0 text-faint" aria-hidden />
                <span className="min-w-0 flex-1">
                  <b className="block truncate text-[13.5px]">{d.number}</b>
                  <span className="block truncate text-xs text-dim">
                    {DOC_LABEL[d.type]} · {fmtDate(d.date)}
                  </span>
                </span>
                <span className="shrink-0 text-right">
                  <b className="block text-[13px] tabular-nums">{inr(d.totals.grandTotal)}</b>
                  <Badge tone={d.status === 'Paid' || d.status === 'Approved' ? 'ok' : d.status === 'Unpaid' || d.status.includes('Partially') ? 'warn' : d.status === 'Cancelled' ? 'bad' : 'neutral'}>{d.status}</Badge>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {canQuote && (
        <Button variant="secondary" size="sm" className="mt-3" loading={customer.isPending} onClick={() => (lead.customerId ? editor(lead.customerId.id) : customer.mutate())}>
          <Plus className="h-4 w-4" /> New quotation
        </Button>
      )}
      {can('billing.create') && !canQuote && <p className="mt-2 text-xs text-faint">A quotation needs a customer. Ask someone who can add customers to link one to this lead.</p>}
    </section>
  )
}

