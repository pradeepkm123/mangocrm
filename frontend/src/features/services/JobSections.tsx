import { useEffect, useState, type Ref } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  AlertTriangle, Ban, Camera, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, ExternalLink, FolderKanban, FolderPlus, History as HistoryIcon, Loader2, MapPin, MessageCircle, Mic,
  Navigation, Package, PackagePlus, Pencil, Phone, Plus, Trash2, UserCog, UserRound, X,
} from 'lucide-react'
import { api, ApiError, del, get, patch, post, qs } from '@/lib/api'
import { SERVICE_COLOR, SERVICE_FLOW, type ServiceStatus } from '@/lib/types'
import { ago, fmtDate, fmtDateTime, inr } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { useCustomerSheet } from '../customers/customer-sheet-store'
import { allowed } from '@/components/layout/nav'
import { Button, buttonClass } from '@/components/ui/button'
import { Field, Input, Select, Textarea } from '@/components/ui/form'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { Avatar, Badge, KV, Panel } from '@/components/ui/misc'
import { VoiceRecorder } from '@/components/media'
import { errMsg, useOrgSettings } from '../shared'
import { BranchChip } from '../settings/Branches'
import { projectKeys, type ForRecord } from '../projects/api'
import { useWaStatus, numberName } from '../whatsapp/api'
import { Conversation } from '../whatsapp/Conversation'
import { ProductPicker, useJobAction, useJobRefresh } from './JobWorkflow'
import { PastVisitDialog } from './PastVisitDialog'
import { JobFrame, PhotoGrid, TimeTiles } from './JobBits'
import {
  canReallocate, issueList, mapsFor, qty, STAGE, timeTiles, VISIT_MODE, waLink,
  type Allocation, type Job, type JobDetail, type PickProduct, type PrevVisit, type VisitMode,
} from './ops'

// ---------------- Header chips and actions ----------------

/** Status, kind, job type, branch, technician and visit mode under the ticket title. */
export function JobChips({ s }: { s: Job }) {
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-2">
      <Badge color={SERVICE_COLOR[s.status]}>{s.status}</Badge>
      <Badge tone="accent">{s.kind}</Badge>
      {s.issueType && <Badge>{s.issueType}</Badge>}
      <BranchChip id={s.branchId} />
      {s.technicianId && <Badge tone="info">{s.technicianId.name}{s.helperId ? ` · ${s.helperId.name}` : ''}</Badge>}
      <Badge>{VISIT_MODE[s.visitMode || 'onsite']}</Badge>
      {s.priority !== 'Normal' && <Badge tone={s.priority === 'Urgent' ? 'bad' : s.priority === 'High' ? 'warn' : 'neutral'}>{s.priority}</Badge>}
      <span className="text-[13px] text-dim">Opened {ago(s.createdAt)}</span>
    </div>
  )
}

/** Cancel the ticket (or job), edit / add extra work, make a project, delete — each only for those allowed. `compact`: square delete button (ticket panel footer). */
export function JobActions({ s, job, onDelete, compact }: { s: Job; job?: JobDetail; onDelete: () => void; compact?: boolean }) {
  const can = useCan()
  const confirm = useConfirm()
  const [editing, setEditing] = useState(false)
  const noun = s.kind === 'Job' ? 'job' : 'ticket'
  const cancel = useJobAction(s.id, (reason: string) => post(`/services/${s.id}/status`, { status: 'Cancelled', cancelReason: reason }), s.kind === 'Job' ? 'Job cancelled' : 'Ticket cancelled')
  const canCancel = !!job?.can.cancel && SERVICE_FLOW[s.status].includes('Cancelled')
  const canEdit = can('services.edit') && !['Resolved', 'Cancelled'].includes(s.status)
  return (
    <>
      {canCancel && (
        <Button
          variant="secondary"
          className="text-bad"
          loading={cancel.isPending}
          onClick={async () => {
            const r = await confirm({ title: `Cancel ${noun} #${s.ticketNo}?`, reason: { label: 'Reason for cancelling', required: true }, confirm: `Cancel ${noun}`, danger: true })
            if (r.ok && r.reason) cancel.mutate(r.reason)
          }}
        >
          <Ban className="h-4 w-4" /> Cancel {noun}
        </Button>
      )}
      {canEdit && <Button variant="secondary" onClick={() => setEditing(true)}><Pencil className="h-4 w-4" /> Edit / add extra work</Button>}
      <ProjectAction s={s} />
      {job?.can.remove && (
        <Button variant="ghost" size={compact ? 'icon' : undefined} aria-label="Delete ticket" onClick={async () => (await confirm({ title: `Delete ticket #${s.ticketNo}?`, body: 'Tickets with payments or issued material cannot be deleted — cancel them instead.', confirm: 'Delete', danger: true })).ok && onDelete()}>
          <Trash2 className="h-4 w-4" />
        </Button>
      )}
      {editing && <EditJobDialog s={s} job={job} onClose={() => setEditing(false)} />}
    </>
  )
}

/** "Make a project from this ticket", or a link to the project that already exists. */
function ProjectAction({ s }: { s: Job }) {
  const profile = useAuth((st) => st.profile)
  const can = useCan()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const confirm = useConfirm()
  const enabled = allowed(profile, { perm: 'projects.view', feature: 'leads' })
  const q = useQuery({ queryKey: projectKeys.forRecord('service', s.id), queryFn: () => get<ForRecord>(`/projects/for/service/${s.id}`), enabled, retry: false })
  const create = useMutation({
    mutationFn: () => post<{ project: { id: string; projectNo: number }; existed: boolean }>(`/projects/for/service/${s.id}`, {}),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: projectKeys.all })
      toast.success(r.existed ? 'Opening the existing project' : `Project #${r.project.projectNo} created`)
      navigate(`/projects/${r.project.id}`)
    },
    onError: errMsg,
  })
  if (!enabled || !q.data) return null
  if (q.data.project) return <Link to={`/projects/${q.data.project.id}`} className={buttonClass({ variant: 'secondary' })}><FolderKanban className="h-4 w-4" /> Project #{q.data.project.projectNo}</Link>
  if (q.data.hidden || !can('projects.create')) return null
  return (
    <Button
      variant="secondary"
      loading={create.isPending}
      onClick={async () => (await confirm({ title: 'Make a project from this ticket?', body: 'The customer, contact and site details are copied and the ticket is linked to the project. You can edit everything afterwards.', confirm: 'Create project' })).ok && create.mutate()}
    >
      <FolderPlus className="h-4 w-4" /> Make a project from this ticket
    </Button>
  )
}

const local = (d?: string) => {
  if (!d) return ''
  const x = new Date(d)
  return new Date(x.getTime() - x.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

/**
 * "Edit / add extra work": one form. Extra work (with an optional charge) is added to the ticket and
 * the crew is notified; the details below are saved only where they changed.
 */
function EditJobDialog({ s, job, onClose }: { s: Job; job?: JobDetail; onClose: () => void }) {
  const settings = useOrgSettings()
  const refresh = useJobRefresh(s.id)
  const { data: config } = useQuery({ queryKey: ['service-config'], queryFn: () => get<{ jobTypes: string[] }>('/service-config'), staleTime: 5 * 60_000 })
  const current = issueList(s.issueType)
  const types = [...new Set([...(s.kind === 'Job' && config?.jobTypes.length ? config.jobTypes : settings?.issueTypes || []), ...current])]
  const base = job?.parts.base ?? s.charges
  const initial = {
    issues: current, product: s.product || '', priority: s.priority, visitMode: (s.visitMode || 'onsite') as VisitMode,
    scheduledAt: local(s.scheduledAt), address: s.address || '', description: s.description || '', charges: String(base / 100),
  }
  const [f, setF] = useState(initial)
  const [label, setLabel] = useState('')
  const [amount, setAmount] = useState('')
  const canExtra = !!job?.can.work
  const billed = !!s.bill?.no
  const issueType = f.issues.join(', ')
  const amountOk = !amount.trim() || /^\d+(\.\d{1,2})?$/.test(amount.trim())
  const chargesOk = /^\d+(\.\d{1,2})?$/.test(f.charges.trim())
  const tooMany = issueType.length > 300
  const extraCharge = Number(amount || 0)
  const set = (k: 'product' | 'priority' | 'visitMode' | 'scheduledAt' | 'address' | 'description' | 'charges') =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value })
  const toggle = (t: string) => setF({ ...f, issues: f.issues.includes(t) ? f.issues.filter((x) => x !== t) : [...f.issues, t] })

  // Only what changed is sent, so an untouched charge never trips the "bill already made" lock.
  const changes = () => {
    const body: Record<string, unknown> = {}
    if (issueType !== current.join(', ')) body.issueType = issueType
    if (f.product.trim() !== initial.product) body.product = f.product.trim()
    if (f.priority !== initial.priority) body.priority = f.priority
    if (f.visitMode !== initial.visitMode) body.visitMode = f.visitMode
    if (f.scheduledAt !== initial.scheduledAt) body.scheduledAt = f.scheduledAt ? new Date(f.scheduledAt).toISOString() : null
    if (f.address.trim() !== initial.address.trim() && f.address.trim()) body.address = f.address.trim()
    if (f.description.trim() !== initial.description.trim() && f.description.trim()) body.description = f.description.trim()
    if (!billed && Math.round(Number(f.charges) * 100) !== base) body.charges = Number(f.charges)
    return body
  }
  const save = useMutation({
    mutationFn: async () => {
      const done: string[] = []
      if (label.trim()) {
        await post(`/services/${s.id}/extras`, { label: label.trim(), ...(extraCharge > 0 ? { amount: extraCharge } : {}) })
        done.push(extraCharge > 0 ? `Extra work added (${inr(Math.round(extraCharge * 100))})` : 'Extra work added')
      }
      const body = changes()
      if (Object.keys(body).length) {
        await patch(`/services/${s.id}`, body)
        done.push('Details saved')
      }
      return done
    },
    onSuccess: (done) => {
      refresh()
      toast.success(done.length ? done.join(' · ') : 'Nothing to change')
      onClose()
    },
    // An extra may have been saved before the details failed: refresh either way.
    onError: (e) => { refresh(); errMsg(e) },
  })
  const kick = 'mb-2 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-faint'
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Edit / add extra work"
      description={`${s.kind === 'Job' ? 'Job' : 'Ticket'} #${s.ticketNo}`}
      className="max-w-xl"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}><ChevronLeft className="h-4 w-4" /> Back</Button>
          <Button className="ml-auto" disabled={!amountOk || !chargesOk || tooMany || (!!amount.trim() && !label.trim())} loading={save.isPending} onClick={() => save.mutate()}>Save</Button>
        </>
      }
    >
      <div className="space-y-5">
        {canExtra && (
          <section aria-label="Add extra work">
            <p className={kick}><Plus className="h-3.5 w-3.5 text-accent" aria-hidden /> Add extra work</p>
            <Textarea aria-label="Extra work" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={160} rows={2} className="min-h-12" placeholder="e.g. Customer wants 2 more cameras at the gate" />
            <Field label="Extra charge (₹, optional)" className="mt-3" error={amountOk ? (amount.trim() && !label.trim() ? 'Describe the extra work for this charge' : undefined) : 'Enter an amount like 500 or 499.50'}>
              <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))} placeholder="0" disabled={billed} />
            </Field>
            <p className="mt-1.5 text-xs text-dim">
              {s.technicianId ? 'The technician and helper get a notification.' : 'Whoever is assigned sees it on the ticket.'} To explain by voice, record a voice message on the ticket after saving.
              {billed && ' The bill is already made, so this can only be work with no charge.'}
            </p>
          </section>
        )}
        <section aria-label="Edit details" className={canExtra ? 'border-t border-line pt-4' : ''}>
          <p className={kick}>Edit details</p>
          <fieldset>
            <legend className="mb-2 text-[13px] font-bold">{s.kind === 'Job' ? 'Job type' : 'Issue type'} <span className="font-semibold text-faint">(one or more)</span></legend>
            <div className="flex flex-wrap gap-1.5">
              {types.map((t) => {
                const on = f.issues.includes(t)
                return (
                  <button
                    key={t}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggle(t)}
                    className={on ? 'rounded-full bg-accent px-3 py-1.5 text-[12.5px] font-bold text-white shadow-sm' : 'rounded-full bg-s2 px-3 py-1.5 text-[12.5px] font-semibold text-fg hover:bg-hover'}
                  >
                    {t}
                  </button>
                )
              })}
              {!types.length && <p className="text-[13px] text-faint">No issue types yet — add them in Settings.</p>}
            </div>
            {tooMany && <p className="mt-1.5 text-xs font-semibold text-bad">Too many issue types for one ticket — pick fewer.</p>}
          </fieldset>
          <div className="mt-4 grid gap-4 sm:grid-cols-3">
            <Field label="Visit"><Select value={f.visitMode} onChange={set('visitMode')}>{(Object.keys(VISIT_MODE) as VisitMode[]).map((m) => <option key={m} value={m}>{VISIT_MODE[m]}</option>)}</Select></Field>
            <Field label="Product"><Input value={f.product} onChange={set('product')} maxLength={200} placeholder="e.g. 8-channel DVR" /></Field>
            <Field label="Charges (₹)" hint={billed ? `Bill #${s.bill?.no} is made` : base !== s.charges ? 'Service charge; extras and material are added on top' : undefined} error={chargesOk ? undefined : 'Enter an amount'}>
              <Input inputMode="decimal" value={f.charges} onChange={(e) => setF({ ...f, charges: e.target.value.replace(/[^0-9.]/g, '') })} disabled={billed} />
            </Field>
            <Field label="Priority"><Select value={f.priority} onChange={set('priority')}>{['Low', 'Normal', 'High', 'Urgent'].map((p) => <option key={p}>{p}</option>)}</Select></Field>
            <Field label="Visit date & time" className="sm:col-span-2"><Input type="datetime-local" value={f.scheduledAt} onChange={set('scheduledAt')} /></Field>
            <Field label="Site address" className="sm:col-span-3"><Input value={f.address} onChange={set('address')} maxLength={500} /></Field>
            <Field label="Request details" className="sm:col-span-3"><Textarea value={f.description} onChange={set('description')} maxLength={4000} /></Field>
          </div>
        </section>
      </div>
    </Dialog>
  )
}

// ---------------- Customer ----------------

/**
 * The ticket's customer: name, who created the ticket, area, Call and Chat, "Edit name / phone" and the
 * customer history. `compact` is the ticket panel's version: a tinted card without the phone / visit
 * facts (the panel lists those itself). There `onHistory` opens the panel's customer history, and
 * `onChat` (given when the ticket's WhatsApp number is ready) goes to the in-app WhatsApp chat
 * instead of the click-to-chat link.
 */
export function CustomerCard({ s, job, compact, onHistory, onChat }: { s: Job; job?: JobDetail; compact?: boolean; onHistory?: () => void; onChat?: () => void }) {
  const [editing, setEditing] = useState(false)
  const can = useCan()
  const c = s.customerId
  if (c.hidden) {
    const note = (
      <>
        <p className="text-[15px] font-extrabold">{c.name}</p>
        <p className="mt-0.5 text-[13px] text-dim">Your login cannot see this customer (they may belong to another branch), or the record was removed. Ask your administrator for the details.</p>
        {s.address && <p className="mt-1 flex items-start gap-1 text-[13px] text-dim"><MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-faint" aria-hidden /><span className="min-w-0 break-words">{s.address}</span></p>}
      </>
    )
    return compact ? <section aria-label="Customer" className="rounded-2xl bg-s2 p-4">{note}</section> : <Panel title="Customer">{note}</Panel>
  }
  // The customer's quick view (contact, totals, bills, payments, ledger, every ticket) opens on top.
  const seeCustomer = can('customers.view')
  const openCustomer = () => useCustomerSheet.getState().open(c.id)
  const history = seeCustomer ? openCustomer : job?.previous ? onHistory : undefined
  const area = c.city || c.address || s.address
  const wa = waLink(c.whatsapp || c.phone, `Hello ${c.name}, this is regarding your ${s.kind.toLowerCase()} #${s.ticketNo}.`)
  if (compact) {
    const round = 'grid h-10 w-10 shrink-0 place-items-center rounded-full border border-line bg-surface text-accent transition-colors hover:bg-hover'
    const link = 'inline-flex min-h-9 items-center gap-1.5 text-[13px] font-bold text-accent hover:underline'
    return (
      <section aria-label="Customer" className="rounded-2xl bg-s2 p-4">
        <div className="flex items-start gap-3">
          <Avatar name={c.name} />
          <div className="min-w-0 flex-1">
            {seeCustomer ? (
              <button type="button" onClick={openCustomer} className="block max-w-full truncate text-left text-[16px] font-extrabold leading-snug hover:text-accent hover:underline">{c.name}</button>
            ) : (
              <p className="truncate text-[16px] font-extrabold leading-snug">{c.name}</p>
            )}
            {c.company && <p className="truncate text-[13px] text-dim">{c.company}</p>}
            {job?.createdByName && (
              <p className="mt-0.5 text-xs text-dim">
                Created by <b className="font-bold text-fg">{job.createdByName}</b>{job.createdByRole ? ` · ${job.createdByRole}` : ''}
              </p>
            )}
            {area && (
              <p className="mt-0.5 flex items-start gap-1 text-[13px] text-dim">
                <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-faint" aria-hidden />
                <span className="min-w-0 break-words">{area}</span>
              </p>
            )}
          </div>
          <div className="flex shrink-0 gap-1.5">
            {c.phone && <a href={`tel:${c.phone}`} className={round} aria-label={`Call ${c.name}`} title="Call"><Phone className="h-4 w-4" /></a>}
            {onChat ? (
              <button type="button" onClick={onChat} className={round} aria-label={`Chat with ${c.name} on WhatsApp`} title="Chat on WhatsApp"><MessageCircle className="h-4 w-4" /></button>
            ) : (
              wa && <a href={wa} target="_blank" rel="noreferrer" className={round} aria-label={`Chat with ${c.name} on WhatsApp`} title="Chat on WhatsApp"><MessageCircle className="h-4 w-4" /></a>
            )}
          </div>
        </div>
        {(job?.can.editCustomer || history) && (
          <div className="mt-1.5 flex flex-wrap gap-x-4 sm:pl-[52px]">
            {job?.can.editCustomer && <button type="button" className={link} onClick={() => setEditing(true)}><Pencil className="h-3.5 w-3.5" aria-hidden /> Edit name / phone</button>}
            {history && (
              <button type="button" className={link} onClick={history}>
                <HistoryIcon className="h-3.5 w-3.5" aria-hidden /> Customer history{job?.previous ? ` · ${job.previous}` : ''}
              </button>
            )}
          </div>
        )}
        {editing && <EditCustomerDialog s={s} onClose={() => setEditing(false)} />}
      </section>
    )
  }
  return (
    <Panel
      title="Customer"
      actions={job?.can.editCustomer && <Button size="sm" variant="ghost" onClick={() => setEditing(true)}><Pencil className="h-4 w-4" /> Edit name / phone</Button>}
    >
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          {seeCustomer
            ? <Link to={`/customers/${c.id}`} className="text-[15px] font-extrabold hover:text-accent">{c.name}</Link>
            : <b className="block text-[15px] font-extrabold">{c.name}</b>}
          {c.company && <p className="text-[13px] text-dim">{c.company}</p>}
          <p className="mt-0.5 text-xs text-faint">{[job?.createdByName && `Created by ${job.createdByName}`, area].filter(Boolean).join(' · ')}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {c.phone && <a href={`tel:${c.phone}`} className={buttonClass({ variant: 'secondary', size: 'sm' })}><Phone className="h-4 w-4" /> Call</a>}
          {wa && <a href={wa} target="_blank" rel="noreferrer" className={buttonClass({ variant: 'secondary', size: 'sm' })}><MessageCircle className="h-4 w-4" /> Chat</a>}
        </div>
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3">
        <KV k="Phone" v={c.phone} />
        <KV k="Visit mode" v={VISIT_MODE[s.visitMode || 'onsite']} />
        <KV k="Visit" v={s.scheduledAt ? fmtDateTime(s.scheduledAt) : null} />
      </dl>
      {!!job?.previous && (
        <a href="#customer-history" className="mt-3 inline-flex items-center gap-1.5 text-xs font-bold text-accent hover:underline">
          <HistoryIcon className="h-3.5 w-3.5" /> Customer history · {job.previous} earlier service{job.previous > 1 ? 's' : ''}
        </a>
      )}
      {editing && <EditCustomerDialog s={s} onClose={() => setEditing(false)} />}
    </Panel>
  )
}

function EditCustomerDialog({ s, onClose }: { s: Job; onClose: () => void }) {
  const qc = useQueryClient()
  const [name, setName] = useState(s.customerId.name)
  const [phone, setPhone] = useState(s.customerId.phone || '')
  const m = useJobAction(s.id, () => patch(`/services/${s.id}/customer`, { name: name.trim(), phone: phone.trim() || undefined }), 'Customer updated')
  const phoneOk = !phone.trim() || /^\+?[0-9\s-]{6,20}$/.test(phone.trim())
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Edit customer"
      description="Fixes the customer record everywhere. The change is noted on this ticket."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!name.trim() || !phoneOk} loading={m.isPending} onClick={() => m.mutate(undefined, { onSuccess: () => { qc.invalidateQueries({ queryKey: ['customer'] }); onClose() } })}>Save</Button></>}
    >
      <div className="space-y-4">
        <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={140} autoFocus /></Field>
        <Field label="Phone" error={phoneOk ? undefined : 'Enter a valid phone number'}><Input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" maxLength={20} /></Field>
      </div>
    </Dialog>
  )
}

// ---------------- WhatsApp ----------------

/**
 * The ticket's WhatsApp chat from the branch's service number. "Open WhatsApp chat" opens (or, on a
 * connected number, starts) the chat with this customer inside the ticket. On a number that is not
 * connected (or a sample number) it can only open a chat that is already there, read as it is: never
 * a pretend chat. `bare`: inside the ticket panel, with `sectionRef` to scroll to.
 */
export function WhatsAppSection({ s, job, bare, sectionRef }: { s: Job; job?: JobDetail; bare?: boolean; sectionRef?: Ref<HTMLElement> }) {
  const can = useCan()
  const status = useWaStatus(!!job?.wa.available) // false when this login has no WhatsApp
  const [threadId, setThreadId] = useState<string | null>(null)
  const [missing, setMissing] = useState('')
  const phone = s.customerId.whatsapp || s.customerId.phone || ''
  const n = job?.wa.available ? job.wa.number : null
  const open = useMutation({
    mutationFn: async (numberId: string) => {
      if (n?.ready && can('whatsapp.send')) return (await post<{ id: string }>('/whatsapp/threads', { numberId, phone, name: s.customerId.name })).id
      const digits = phone.replace(/\D/g, '').slice(-10)
      const list = await api<{ data: { id: string }[] }>(`/whatsapp/threads${qs({ numberId, tab: 'all', q: digits })}`)
      return list.data[0]?.id || null
    },
    onSuccess: (id) => {
      setThreadId(id)
      setMissing(id ? '' : n?.ready
        ? `There is no WhatsApp chat with ${s.customerId.name} on ${n ? numberName(n) : 'this number'} yet.`
        : `There is no chat with ${s.customerId.name} on ${n ? numberName(n) : 'this number'}, and a new one can’t be started until WhatsApp is connected.`)
    },
    onError: (e) => (e instanceof ApiError ? errMsg(e) : toast.error((e as Error).message)),
  })
  if (!job || !job.wa.available || s.customerId.hidden) return null
  const note = bare ? 'rounded-2xl border border-dashed border-line px-4 py-4 text-[13px] text-dim' : 'text-[13px] text-dim'
  return (
    <JobFrame
      bare={bare}
      sectionRef={sectionRef}
      title={<span className="flex items-center gap-2"><MessageCircle className="h-4 w-4 text-ok" /> WhatsApp</span>}
      label="WhatsApp"
      icon={MessageCircle}
      iconClass="text-ok"
      actions={threadId && <Link to={`/whatsapp?t=${threadId}`} className={buttonClass({ variant: 'ghost', size: 'sm' })}><ExternalLink className="h-4 w-4" /> Open in inbox</Link>}
    >
      {!n ? (
        <p className={note}>WhatsApp isn’t connected: there is no WhatsApp number for service yet.{can('whatsapp.manage') && <> <Link to="/whatsapp" className="font-bold text-accent">Set it up</Link></>}</p>
      ) : !phone ? (
        <p className={note}>Add the customer’s phone number to chat on WhatsApp.</p>
      ) : threadId && status.data ? (
        bare ? (
          <div className="flex h-[30rem] flex-col overflow-hidden rounded-2xl border border-line bg-surface">
            <Conversation id={threadId} status={status.data} embedded onBack={() => setThreadId(null)} />
          </div>
        ) : (
          <div className="-mx-5 -mb-5 flex h-[30rem] flex-col border-t border-line md:-mx-6 md:-mb-6">
            <Conversation id={threadId} status={status.data} onBack={() => setThreadId(null)} />
          </div>
        )
      ) : (
        <div className="space-y-2">
          <button
            type="button"
            onClick={() => open.mutate(n.id)}
            disabled={open.isPending}
            className="flex w-full flex-col items-center gap-1 rounded-2xl border border-ok/25 bg-ok-d px-4 py-4 text-center transition hover:border-ok/50 disabled:opacity-70"
          >
            {open.isPending ? <Loader2 className="h-5 w-5 animate-spin text-ok" aria-hidden /> : <MessageCircle className="h-5 w-5 text-ok" aria-hidden />}
            <b className="text-[14px]">Open WhatsApp chat</b>
            <span className="text-xs text-dim">
              {n.ready
                ? <>Message {s.customerId.name} from <b>{numberName(n)}</b> — everyone with access to the number sees it.</>
                : <><b>{numberName(n)}</b> isn’t connected, so nothing can be sent from here: this opens the chat already on it, if there is one.</>}
            </span>
          </button>
          {missing && <p className="text-[13px] text-dim" role="status">{missing}</p>}
          {!n.ready && can('whatsapp.manage') && <p className="text-xs text-dim"><Link to="/whatsapp" className="font-bold text-accent">Connect WhatsApp</Link> to message customers from tickets.</p>}
        </div>
      )}
    </JobFrame>
  )
}

// ---------------- Earlier allocations ----------------

/** Earlier crews of the ticket, newest first: how far their work got, amounts, billing and photos. */
export function AllocationsPanel({ job, bare }: { job?: JobDetail; bare?: boolean }) {
  const [open, setOpen] = useState(true)
  if (!job?.allocations.length) return null
  const list = [...job.allocations].reverse()
  if (bare)
    return (
      <JobFrame bare label={`Earlier allocations (${list.length})`} icon={HistoryIcon} toggle={{ open, onToggle: () => setOpen((o) => !o) }}>
        {open && (
          <ol className="space-y-3">
            {list.map((a) => <AllocationItem key={a.id} a={a} />)}
          </ol>
        )}
      </JobFrame>
    )
  return (
    <Panel
      title={`Earlier allocations (${list.length})`}
      actions={<Button size="sm" variant="ghost" onClick={() => setOpen((o) => !o)} aria-expanded={open}>{open ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />} {open ? 'Hide' : 'Show'}</Button>}
    >
      {open && (
        <ol className="space-y-3">
          {list.map((a) => <AllocationItem key={a.id} a={a} />)}
        </ol>
      )}
    </Panel>
  )
}

function AllocationItem({ a }: { a: Allocation }) {
  const stage = a.stage ? STAGE[a.stage] : null
  const finished = !!a.doneAt
  return (
    <li className="rounded-xl border border-line p-3 text-[13px]">
      <div className="flex flex-wrap items-center gap-2">
        <b>{a.technicianName || 'Technician'}{a.helperName ? ` · ${a.helperName}` : ''}</b>
        <Badge color={stage?.color || SERVICE_COLOR[a.status]}>{stage?.label || a.status}</Badge>
      </div>
      <p className="mt-0.5 text-xs text-faint">Re-allocated by {a.byName || '—'} · {fmtDateTime(a.at)}</p>
      <dl className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-3">
        <KV k="Assigned" v={a.assignedAt ? fmtDateTime(a.assignedAt) : null} />
        <KV k="Work started" v={a.startedAt ? fmtDateTime(a.startedAt) : 'Not started'} />
        {finished && <KV k="Work done" v={`${fmtDateTime(a.doneAt!)}${a.doneByName ? ` · ${a.doneByName}` : ''}`} />}
        {finished && <KV k="Payment" v={a.billing === 'office' ? 'Office billing' : 'Bill at site'} />}
        {finished && a.billing === 'office' && <KV k="Bill" v={a.quoteTotal != null ? `Quotation · ${inr(a.quoteTotal)}` : 'Not priced yet'} />}
        {(!!a.charges || !!a.paid) && <KV k="Amounts then" v={`${inr(a.charges)} charged · ${inr(a.paid)} paid`} />}
      </dl>
      {a.resolution && (
        <div className="mt-2 rounded-xl bg-s2 px-3 py-2 text-xs">
          <p className="font-bold uppercase tracking-wider text-faint">Work done</p>
          <p className="mt-0.5 whitespace-pre-wrap break-words text-[13px]">{a.resolution}</p>
        </div>
      )}
      {a.pendingReason && <p className="mt-2 rounded-xl bg-warn-d px-3 py-1.5 text-xs font-semibold text-warn">Pending: {a.pendingReason}</p>}
      {!!a.photos.length && <div className="mt-2"><PhotoGrid photos={a.photos} /></div>}
    </li>
  )
}

/** Shown wherever a ticket can be sent back to Assigned. */
const REALLOCATE_TEXT = 'Update ticket moves this ticket back to Assigned, for a new technician or the same one. The current work, amounts and photos are kept under Earlier allocations.'
/** Work has started or is done but not billed: re-allocating keeps it as an earlier allocation. */
const workUnderway = (s: Job) => ['In Progress', 'Work Pending'].includes(s.status) || (s.status === 'Awaiting Payment' && !s.bill?.no)
/** Where finished work stands, before the re-allocate text. */
const doneText = (s: Job, job?: JobDetail) =>
  s.status === 'Awaiting Payment' ? (job?.awaitingBill ? 'Work is done and waiting for the office bill. ' : 'Work is done and waiting for payment. ') : ''

// ---------------- Re-allocate ----------------

type CrewOpt = { id: string; name: string; phone?: string; role?: string; openJobs: number; elsewhere: { serviceId: string; ticketNo: number; status: string; branch: string }[] }
type CrewOptions = { branchId: string | null; technicianId: string | null; helperId: string | null; people: CrewOpt[] }
type WorkItem = { product: PickProduct; qty: string }

const busyText = (p?: CrewOpt) => (p?.elsewhere.length ? p.elsewhere.map((j) => `#${j.ticketNo} · ${j.branch}`).join(', ') : '')

/** Crew on the ticket, with Re-allocate for the desk. */
export function CrewPanel({ s, job }: { s: Job; job?: JobDetail }) {
  const [open, setOpen] = useState(false)
  const canRe = canReallocate(s, job)
  return (
    <Panel title="Crew" actions={canRe && <Button size="sm" variant="secondary" onClick={() => setOpen(true)}><UserCog className="h-4 w-4" /> {s.technicianId ? 'Re-allocate' : 'Allocate'}</Button>}>
      <dl className="grid grid-cols-2 gap-4">
        <KV k="Technician" v={s.technicianId?.name} />
        <KV k="Helper" v={s.helperId?.name} />
        <KV k="Assigned" v={job?.assignedAt ? fmtDateTime(job.assignedAt) : null} />
        <KV k="Created by" v={job?.createdByName} />
      </dl>
      {open && <ReallocateDialog s={s} job={job} onClose={() => setOpen(false)} />}
    </Panel>
  )
}

/**
 * The allocate / re-allocate form, shared by the Re-allocate dialog of the ticket page and the inline
 * Assign section of the ticket panel (AssignForm): technician and helper (people on an open job of
 * another branch are marked ⚠ and need a confirmation), an optional note, and the work form (material
 * for the engineer). Returns the form `body` and `submit`, so each place lays out its own button.
 */
function useAssignForm(s: Job, { inline = false, onDone }: { inline?: boolean; onDone: () => void }) {
  const can = useCan()
  const confirm = useConfirm()
  const refresh = useJobRefresh(s.id)
  const opts = useQuery({ queryKey: ['service', s.id, 'crew-options'], queryFn: () => get<CrewOptions>(`/services/${s.id}/crew-options`) })
  const [tech, setTech] = useState(s.technicianId?.id || '')
  const [helper, setHelper] = useState(s.helperId?.id || '')
  const [note, setNote] = useState('')
  const [formOpen, setFormOpen] = useState(false)
  const [items, setItems] = useState<WorkItem[]>([])
  const [picking, setPicking] = useState<PickProduct | null>(null)
  const [newProduct, setNewProduct] = useState(false)
  const people = opts.data?.people || []
  const byId = (id: string) => people.find((p) => p.id === id)
  useEffect(() => {
    if (picking) {
      setItems((list) => (list.some((i) => i.product.id === picking.id) ? list : [...list, { product: picking, qty: '1' }]))
      setPicking(null)
    }
  }, [picking])
  const m = useMutation({
    mutationFn: (confirmBusy: boolean) => post<{ materials: { added: number; issued: number } }>(`/services/${s.id}/reallocate`, {
      technicianId: tech, helperId: helper || undefined, note: note.trim() || undefined, confirmBusy,
      items: items.length ? items.map((i) => ({ productId: i.product.id, qty: Number(i.qty) })) : undefined,
    }),
    onSuccess: (r) => {
      const { added, issued } = r.materials
      toast.success(added ? `Ticket moved to Assigned · ${issued} item(s) issued${added > issued ? `, ${added - issued} waiting for the store` : ''}` : 'Ticket moved to Assigned')
      refresh()
      onDone()
    },
    onError: async (e) => {
      const busy = e instanceof ApiError && e.status === 409 ? (e.details?.busy as { name: string; jobs: { ticketNo: number; branch: string }[] }[] | undefined) : undefined
      if (busy?.length) {
        const r = await confirm({ title: 'Busy in another branch', body: busy.map((b) => `${b.name}: ${b.jobs.map((j) => `#${j.ticketNo} · ${j.branch}`).join(', ')}`).join('\n'), confirm: 'Allocate anyway' })
        if (r.ok) m.mutate(true)
      } else errMsg(e)
    },
  })
  const underway = workUnderway(s)
  const sameCrew = !!s.technicianId && tech === s.technicianId.id && helper === (s.helperId?.id || '')
  const submit = async () => {
    if (underway && sameCrew) {
      const r = await confirm({
        title: `Move #${s.ticketNo} back to Assigned?`,
        body: `${s.technicianId?.name} gets the ticket again as new work. Their current work, amounts and photos are kept under Earlier allocations.`,
        confirm: 'Move to Assigned',
      })
      if (!r.ok) return
    }
    const warn = [byId(tech), byId(helper)].filter((p): p is CrewOpt => !!p && p.elsewhere.length > 0)
    if (warn.length) {
      const r = await confirm({ title: 'Allocate someone from another branch’s job?', body: warn.map((p) => `${p.name} is on an open job of another branch (${busyText(p)}).`).join(' '), confirm: 'Allocate anyway' })
      if (!r.ok) return
      return m.mutate(true)
    }
    m.mutate(false)
  }
  const qtyBad = items.some((i) => !(Number(i.qty) > 0))
  // Inline, the form is always on screen: sending the same crew of a job not started, without a work form, changes nothing.
  // Once work is under way, the same crew is a real choice (the work goes back to Assigned for them).
  const unchanged = sameCrew && !items.length && !underway
  const label = (p: CrewOpt) => `${p.elsewhere.length ? '⚠ ' : ''}${p.name} — ${p.openJobs} open${p.elsewhere.length ? ` (busy: ${busyText(p)})` : ''}`
  const body = (
    <>
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Technician" hint={busyText(byId(tech)) ? <span className="inline-flex items-center gap-1 text-warn"><AlertTriangle className="h-3.5 w-3.5" /> On {busyText(byId(tech))}</span> : 'Sorted by open jobs'}>
            <Select value={tech} onChange={(e) => { setTech(e.target.value); if (e.target.value === helper) setHelper('') }} disabled={opts.isLoading}>
              <option value="">Choose…</option>
              {people.map((p) => <option key={p.id} value={p.id}>{label(p)}</option>)}
            </Select>
          </Field>
          <Field label={inline ? 'Helper (optional)' : 'Helper'} hint={busyText(byId(helper)) ? <span className="inline-flex items-center gap-1 text-warn"><AlertTriangle className="h-3.5 w-3.5" /> On {busyText(byId(helper))}</span> : undefined}>
            <Select value={helper} onChange={(e) => setHelper(e.target.value)} disabled={!tech}>
              <option value="">None</option>
              {people.filter((p) => p.id !== tech).map((p) => <option key={p.id} value={p.id}>{label(p)}</option>)}
            </Select>
          </Field>
        </div>
        {inline && people.some((p) => p.elsewhere.length > 0) && (
          <p className="-mt-1 text-xs text-dim">⚠ = already on another branch’s open job. You can still allocate them — you’ll be asked to confirm.</p>
        )}
        <Field label="Note (optional)"><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder={inline && !s.technicianId ? 'Anything the technician should know' : 'Why it is being re-allocated'} /></Field>
        <div className="rounded-2xl border border-line">
          <button type="button" className={`flex w-full items-center gap-2 px-4 py-3 text-left text-[13.5px] font-bold${inline ? ' min-h-12' : ''}`} onClick={() => setFormOpen((o) => !o)} aria-expanded={formOpen}>
            <PackagePlus className="h-4 w-4 shrink-0 text-accent" />
            <span className="flex-1">Work form — materials for the engineer (optional){items.length ? ` · ${items.length}` : ''}</span>
            {formOpen ? <ChevronUp className="h-4 w-4 shrink-0" /> : <ChevronDown className="h-4 w-4 shrink-0" />}
          </button>
          {formOpen && (
            <div className="space-y-3 border-t border-line p-4">
              <ProductPicker value={null} onChange={setPicking} />
              {can('products.create') && <Button size="sm" variant="ghost" onClick={() => setNewProduct(true)}><Plus className="h-4 w-4" /> New product</Button>}
              {items.length > 0 && (
                <ul className="divide-y divide-line rounded-xl border border-line">
                  {items.map((i, k) => (
                    <li key={i.product.id} className="flex items-center gap-2 px-3 py-2 text-[13px]">
                      <span className="min-w-0 flex-1 truncate"><b>{i.product.name}</b> <span className="text-xs text-dim">{i.product.trackStock ? `${qty(i.product.stock)} in stock` : ''}</span></span>
                      <Input aria-label={`Quantity of ${i.product.name}`} className="w-20 text-center tabular-nums" inputMode="decimal" value={i.qty} onChange={(e) => setItems((l) => l.map((x, j) => (j === k ? { ...x, qty: e.target.value.replace(/[^0-9.]/g, '') } : x)))} />
                      <span className="w-10 text-xs text-dim">{i.product.unit || 'Nos'}</span>
                      <Button size="icon" variant="ghost" aria-label={`Remove ${i.product.name}`} onClick={() => setItems((l) => l.filter((_, j) => j !== k))}><X className="h-4 w-4" /></Button>
                    </li>
                  ))}
                </ul>
              )}
              <p className="text-xs text-dim">{can('materials.approve') ? 'You run the store: the items are issued into the engineer’s custody straight away.' : 'The store gets a request and issues the items to the engineer.'}</p>
            </div>
          )}
        </div>
      </div>
      {newProduct && <NewProductDialog onClose={() => setNewProduct(false)} onCreated={(p) => setPicking(p)} />}
    </>
  )
  return { body, submit, unchanged, underway, disabled: !tech || qtyBad || (inline && unchanged), loading: m.isPending }
}

/**
 * Assign inline, in the ticket panel: the Re-allocate dialog's form with an "Update ticket" button.
 * Show it only to people who may re-allocate (job.can.reallocate) while the ticket is open.
 */
export function AssignForm({ s, job, onDone }: { s: Job; job?: JobDetail; onDone?: () => void }) {
  const f = useAssignForm(s, { inline: true, onDone: onDone || (() => undefined) })
  return (
    <div>
      {f.underway && (
        <div className="mb-3 rounded-xl bg-s2 px-3 py-2 text-xs text-dim">
          <p className="font-extrabold uppercase tracking-wider text-faint">Re-allocate</p>
          <p className="mt-0.5">{doneText(s, job)}{REALLOCATE_TEXT}</p>
        </div>
      )}
      {f.body}
      <Button className="mt-4 w-full" size="lg" disabled={f.disabled} loading={f.loading} onClick={f.submit}>
        <UserCog className="h-4 w-4" /> {f.underway ? 'Update ticket · move to Assigned' : 'Update ticket'}
      </Button>
      {f.unchanged && <p className="mt-2 text-center text-xs text-faint">Choose another technician or helper, or add a work form, to update the ticket.</p>}
    </div>
  )
}

function ReallocateDialog({ s, job, onClose }: { s: Job; job?: JobDetail; onClose: () => void }) {
  const f = useAssignForm(s, { onDone: onClose })
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={s.technicianId ? `Re-allocate #${s.ticketNo}` : `Allocate #${s.ticketNo}`}
      description={`${doneText(s, job)}${REALLOCATE_TEXT}`}
      className="max-w-xl"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={f.disabled} loading={f.loading} onClick={f.submit}>Update ticket · move to Assigned</Button></>}
    >
      {f.body}
    </Dialog>
  )
}

function NewProductDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (p: PickProduct) => void }) {
  const [name, setName] = useState('')
  const [price, setPrice] = useState('')
  const [unit, setUnit] = useState('Nos')
  const [gst, setGst] = useState('18')
  const m = useMutation({
    mutationFn: () => post<{ id: string; name: string; unit?: string; price: number; gstRate: number; stock?: number; trackStock?: boolean }>('/products', { name: name.trim(), price: Number(price || 0), unit: unit.trim() || 'Nos', gstRate: Number(gst) }),
    onSuccess: (p) => {
      toast.success(`${p.name} added to the catalogue`)
      onCreated({ id: p.id, name: p.name, unit: p.unit, price: p.price, gstRate: p.gstRate, rate: Math.round(p.price * (1 + p.gstRate / 100)), stock: p.stock || 0, trackStock: !!p.trackStock, shortlisted: false })
      onClose()
    },
    onError: errMsg,
  })
  const ok = name.trim() && /^\d+(\.\d{1,2})?$/.test(price.trim())
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="New product" description="Adds it to the catalogue and to this work form." footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!ok} loading={m.isPending} onClick={() => m.mutate()}>Add product</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" className="sm:col-span-2"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={160} autoFocus /></Field>
        <Field label="Price (₹, before GST)"><Input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value.replace(/[^0-9.]/g, ''))} /></Field>
        <Field label="GST %"><Select value={gst} onChange={(e) => setGst(e.target.value)}>{['0', '5', '12', '18', '28'].map((g) => <option key={g}>{g}</option>)}</Select></Field>
        <Field label="Unit"><Input value={unit} onChange={(e) => setUnit(e.target.value)} maxLength={12} /></Field>
      </div>
    </Dialog>
  )
}

// ---------------- Location ----------------

export function LocationPanel({ s, job, bare }: { s: Job; job?: JobDetail; bare?: boolean }) {
  const loc = job?.location
  const site = s.address || s.customerId.address
  const maps = mapsFor(loc, site, s.mapUrl)
  return (
    <JobFrame
      bare={bare}
      title={<span className="flex items-center gap-2"><MapPin className="h-4 w-4 text-accent" /> Location</span>}
      label="Location"
      icon={MapPin}
      actions={maps && <a href={maps} target="_blank" rel="noreferrer" className={buttonClass({ variant: 'secondary', size: 'sm' })}><Navigation className="h-4 w-4" /> Open in Maps</a>}
    >
      {loc ? (
        <>
          <iframe
            title={`Map of ${s.customerId.name}`}
            src={`https://maps.google.com/maps?q=${loc.lat},${loc.lng}&z=16&output=embed`}
            className="h-56 w-full rounded-xl border border-line"
            loading="lazy"
            referrerPolicy="no-referrer-when-downgrade"
          />
          <p className="mt-2 text-xs text-dim">
            Updated {loc.at ? fmtDateTime(loc.at) : '—'}{loc.byName ? ` by ${loc.byName}` : ''}
            {loc.source === 'work_start' ? ' · from the technician’s GPS at work start' : loc.source === 'link' ? ' · from the Google Maps link given at booking' : ''}
            {loc.fromTicketNo ? ` · pinned on ticket #${loc.fromTicketNo}` : ''}
          </p>
        </>
      ) : s.mapUrl ? (
        <p className="text-[13px] text-dim">
          The customer’s Google Maps link was given at booking:{' '}
          <a href={s.mapUrl} target="_blank" rel="noreferrer" className="break-all font-bold text-accent hover:underline">{s.mapUrl}</a>
          . The map pin is saved from the technician’s GPS when work starts.
        </p>
      ) : site ? (
        <>
          {/* No pin yet: the map of the address as written, until the technician's GPS pins the site. */}
          <iframe
            title={`Map of ${s.customerId.name}’s address`}
            src={`https://maps.google.com/maps?q=${encodeURIComponent(site)}&z=15&output=embed`}
            className="h-56 w-full rounded-xl border border-line"
            loading="lazy"
            referrerPolicy="no-referrer-when-downgrade"
          />
          <p className="mt-2 text-xs text-dim">
            {s.address ? `Site address${job?.createdByName ? ` entered by ${job.createdByName}` : ''}` : 'The customer’s address'} · no map pin yet: it is saved from the technician’s GPS when work starts.
          </p>
        </>
      ) : (
        <p className="text-[13px] text-dim">No address or map pin yet. The pin is saved from the technician’s GPS when work starts on site.</p>
      )}
      {site && <p className="mt-1 text-xs text-faint">{site}</p>}
    </JobFrame>
  )
}

// ---------------- Customer history ----------------

/**
 * The customer's earlier tickets; each opens its visit. `bare`: inside the ticket panel, where it is
 * closed until `open` (the panel opens it from the customer card) and `sectionRef` is the scroll target.
 */
export function CustomerHistory({ s, job, bare, open = true, onToggle, sectionRef }: { s: Job; job?: JobDetail; bare?: boolean; open?: boolean; onToggle?: () => void; sectionRef?: Ref<HTMLElement> }) {
  const [visit, setVisit] = useState<string | null>(null)
  const n = job?.previous || 0
  const q = useQuery({ queryKey: ['service', s.id, 'previous'], queryFn: () => get<PrevVisit[]>(`/services/${s.id}/previous`), enabled: n > 0 && (!bare || open) })
  if (!n) return null
  const list = q.isLoading ? (
    <p className="text-[13px] text-faint">Loading…</p>
  ) : (
    <>
      {bare && <p className="mb-3 text-[13px] text-dim">Tap a visit to see everything — photos, signatures, material, the team’s chat and the full report.</p>}
      <ol className="relative space-y-3 border-l-2 border-line pl-4">
        {q.data?.map((p) => {
          const used = p.materials.length
          return (
            <li key={p.id}>
              <span className="absolute -left-[7px] mt-4 h-3 w-3 rounded-full border-2 border-surface" style={{ background: SERVICE_COLOR[p.status] }} />
              <button type="button" disabled={p.readable === false} title={p.readable === false ? 'Done by another branch: your login sees this summary only' : undefined} onClick={() => setVisit(p.id)} className="flex w-full items-center gap-2 rounded-2xl border border-line bg-surface p-3 text-left text-[13px] transition-colors enabled:hover:bg-hover disabled:cursor-default" aria-label={p.readable === false ? `Visit #${p.ticketNo} of ${fmtDate(p.createdAt)}` : `Open visit #${p.ticketNo} of ${fmtDate(p.createdAt)}`}>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <b className="mr-0.5 text-[14px] font-extrabold">{fmtDate(p.createdAt)}</b>
                    {issueList(p.issueType).length ? <Badge tone="info" className="max-w-full whitespace-normal">{issueList(p.issueType).join(', ')}</Badge> : <Badge>{p.kind}</Badge>}
                    <Badge color={SERVICE_COLOR[p.status]}>{p.status}</Badge>
                  </span>
                  <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-dim">
                    <span className="font-bold tabular-nums">#{p.ticketNo}</span>
                    {p.technician && <span className="inline-flex items-center gap-1"><UserRound className="h-3.5 w-3.5 text-faint" aria-hidden />{p.technician}{p.helper ? ` · ${p.helper}` : ''}</span>}
                    {p.photos > 0 && <span className="inline-flex items-center gap-1" title="Photos"><Camera className="h-3.5 w-3.5 text-faint" aria-hidden />{p.photos}<span className="sr-only"> photo{p.photos > 1 ? 's' : ''}</span></span>}
                    {used > 0 && <span className="inline-flex items-center gap-1" title="Material used"><Package className="h-3.5 w-3.5 text-faint" aria-hidden />{used}<span className="sr-only"> material item{used > 1 ? 's' : ''}</span></span>}
                    {p.branch && <span className="text-faint">{p.branch}</span>}
                  </span>
                </span>
                {p.readable !== false && <ChevronRight className="h-4 w-4 shrink-0 text-faint" aria-hidden />}
              </button>
            </li>
          )
        })}
      </ol>
    </>
  )
  if (bare)
    return (
      <JobFrame bare label="Customer history" icon={HistoryIcon} sectionRef={sectionRef} toggle={{ open, onToggle: onToggle || (() => undefined), extra: `· ${n} earlier service${n > 1 ? 's' : ''}` }}>
        {open && list}
        {visit && <PastVisitDialog serviceId={s.id} visitId={visit} onClose={() => setVisit(null)} />}
      </JobFrame>
    )
  return (
    <section id="customer-history" className="scroll-mt-4">
      <Panel title={`Customer history · ${n} earlier service${n > 1 ? 's' : ''}`}>
        {list}
      </Panel>
      {visit && <PastVisitDialog serviceId={s.id} visitId={visit} onClose={() => setVisit(null)} />}
    </section>
  )
}

// ---------------- Voice messages ----------------

const mmss = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}`

export function VoicePanel({ s, job, bare }: { s: Job; job?: JobDetail; bare?: boolean }) {
  const me = useAuth((st) => st.profile?.user.id)
  const add = useJobAction(s.id, (b: { fileId: string; seconds: number }) => post(`/services/${s.id}/voice`, b), 'Voice message added')
  const remove = useJobAction(s.id, (fileId: string) => del(`/services/${s.id}/voice/${fileId}`), 'Voice message removed')
  if (!job) return null
  const canAdd = job.can.voice && s.status !== 'Cancelled'
  if (!canAdd && !job.voice.length) return null
  return (
    <JobFrame
      bare={bare}
      title={<span className="flex items-center gap-2"><Mic className="h-4 w-4 text-accent" /> Voice messages</span>}
      label="Voice messages"
      icon={Mic}
      actions={canAdd && !bare && <VoiceRecorder purpose="service.voice" maxSeconds={300} label="Record (up to 5 min)" onRecorded={(f, { seconds }) => add.mutate({ fileId: f.id, seconds })} />}
    >
      {job.voice.length ? (
        <ul className="space-y-2">
          {[...job.voice].reverse().map((v) => (
            <li key={v.id} className="flex flex-wrap items-center gap-2 rounded-xl bg-s2 px-3 py-2">
              <audio controls preload="none" src={v.url} className="h-9 min-w-0 flex-1" aria-label={`Voice message from ${v.byName || 'staff'}`} />
              <span className="text-xs text-dim">{v.byName} · {mmss(v.seconds)} · {ago(v.at)}</span>
              {(v.by === me || job.can.decide) && (
                <Button size="icon" variant="ghost" aria-label="Remove voice message" loading={remove.isPending && remove.variables === v.id} onClick={() => remove.mutate(v.id)}>
                  {!(remove.isPending && remove.variables === v.id) && <Trash2 className="h-4 w-4" />}
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[13px] text-faint">No voice messages yet. Record an instruction for the technician and helper.</p>
      )}
      {canAdd && bare && (
        <div className="mt-3">
          <VoiceRecorder purpose="service.voice" maxSeconds={300} hero={{ title: 'Tap to record', hint: 'Speak your message — up to 5 minutes' }} onRecorded={(f, { seconds }) => add.mutate({ fileId: f.id, seconds })} />
        </div>
      )}
    </JobFrame>
  )
}

// ---------------- Timeline & history ----------------

/** Time tiles and every status change and note. `bare`: inside the ticket panel, one section closed until opened. */
export function TimelinePanel({ s, job, bare }: { s: Job; job?: JobDetail; bare?: boolean }) {
  const [open, setOpen] = useState(false)
  const tiles = timeTiles({ created: s.createdAt, assigned: job?.assignedAt || null, started: s.startedAt || null, finished: s.doneAt || null, resolved: s.status === 'Resolved' ? s.completedAt || null : null })
  const events = [...(s.history || [])].reverse()
  const list = (
    <ol className="relative mt-4 space-y-3 border-l-2 border-line pl-4">
      {events.map((h, i) => (
        <li key={i} className="text-[13px]">
          <span className="absolute -left-[7px] mt-1 h-3 w-3 rounded-full border-2 border-surface" style={{ background: h.from === h.to ? 'var(--border)' : SERVICE_COLOR[h.to as ServiceStatus] || 'var(--accent)' }} />
          {h.from !== h.to && <b>{h.from ? `${h.from} → ${h.to}` : h.to}</b>}
          {h.note && <p className={h.from === h.to ? '' : 'text-dim'}>{h.note}</p>}
          <p className="text-xs text-faint">{h.byName} · {fmtDateTime(h.at)}</p>
        </li>
      ))}
    </ol>
  )
  if (bare)
    return (
      <JobFrame bare label="Timeline & history" icon={HistoryIcon} toggle={{ open, onToggle: () => setOpen((o) => !o), extra: `· ${events.length} event${events.length === 1 ? '' : 's'}` }}>
        {open && (
          <>
            <TimeTiles tiles={tiles} />
            {list}
          </>
        )}
      </JobFrame>
    )
  return (
    <Panel
      title="Timeline & history"
      actions={<Button size="sm" variant="ghost" onClick={() => setOpen((o) => !o)} aria-expanded={open}>{open ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />} {open ? 'Hide events' : `All events (${events.length})`}</Button>}
    >
      <TimeTiles tiles={tiles} />
      {open && list}
    </Panel>
  )
}
