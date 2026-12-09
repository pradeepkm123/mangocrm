import { useEffect, useState, type Ref } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  AlertTriangle, Ban, ChevronDown, ChevronUp, ExternalLink, FolderKanban, FolderPlus, History as HistoryIcon, MapPin, MessageCircle, Mic,
  Navigation, PackagePlus, Pencil, Phone, Plus, Trash2, UserCog, X,
} from 'lucide-react'
import { api, ApiError, del, get, patch, post, qs } from '@/lib/api'
import { SERVICE_COLOR, SERVICE_FLOW, type ServiceStatus } from '@/lib/types'
import { ago, fmtDate, fmtDateTime, inr } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { allowed } from '@/components/layout/nav'
import { Button, buttonClass } from '@/components/ui/button'
import { Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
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
  mapsFor, qty, timeTiles, VISIT_MODE, waLink,
  type Allocation, type Job, type JobDetail, type PickProduct, type PrevVisit, type VisitMode,
} from './ops'

const OPEN_WORK: ServiceStatus[] = ['Assigned', 'In Progress', 'Work Pending']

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

/** Cancel job, edit / add extra work, make a project, delete — each only for those allowed. `compact`: square delete button (ticket panel footer). */
export function JobActions({ s, job, onDelete, compact }: { s: Job; job?: JobDetail; onDelete: () => void; compact?: boolean }) {
  const can = useCan()
  const confirm = useConfirm()
  const [editing, setEditing] = useState(false)
  const cancel = useJobAction(s.id, (reason: string) => post(`/services/${s.id}/status`, { status: 'Cancelled', cancelReason: reason }), 'Job cancelled')
  const canCancel = !!job?.can.cancel && SERVICE_FLOW[s.status].includes('Cancelled')
  const canEdit = can('services.edit') && !['Resolved', 'Cancelled'].includes(s.status)
  return (
    <>
      {canEdit && <Button variant="secondary" onClick={() => setEditing(true)}><Pencil className="h-4 w-4" /> Edit / add extra work</Button>}
      <ProjectAction s={s} />
      {canCancel && (
        <Button
          variant="secondary"
          loading={cancel.isPending}
          onClick={async () => {
            const r = await confirm({ title: `Cancel job #${s.ticketNo}?`, reason: { label: 'Reason for cancelling', required: true }, confirm: 'Cancel job', danger: true })
            if (r.ok && r.reason) cancel.mutate(r.reason)
          }}
        >
          <Ban className="h-4 w-4" /> Cancel job
        </Button>
      )}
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

function EditJobDialog({ s, job, onClose }: { s: Job; job?: JobDetail; onClose: () => void }) {
  const settings = useOrgSettings()
  const [tab, setTab] = useState<'details' | 'extra'>('details')
  const { data: config } = useQuery({ queryKey: ['service-config'], queryFn: () => get<{ jobTypes: string[] }>('/service-config'), staleTime: 5 * 60_000 })
  const types = [...new Set([...(s.kind === 'Job' && config?.jobTypes.length ? config.jobTypes : settings?.issueTypes || []), ...(s.issueType ? [s.issueType] : [])])]
  const [f, setF] = useState({ issueType: s.issueType || '', priority: s.priority, visitMode: (s.visitMode || 'onsite') as VisitMode, scheduledAt: local(s.scheduledAt), address: s.address || '', description: s.description || '' })
  const [label, setLabel] = useState('')
  const [amount, setAmount] = useState('')
  const save = useJobAction(s.id, () => patch(`/services/${s.id}`, {
    issueType: f.issueType || undefined, priority: f.priority, visitMode: f.visitMode, scheduledAt: f.scheduledAt ? new Date(f.scheduledAt).toISOString() : null,
    address: f.address.trim() || undefined, description: f.description.trim() || undefined,
  }), 'Ticket updated')
  const extra = useJobAction(s.id, () => post(`/services/${s.id}/extras`, { label: label.trim(), amount: Number(amount) }), 'Extra work added')
  const canExtra = !!job?.can.work
  const amountOk = /^\d+(\.\d{1,2})?$/.test(amount.trim()) && Number(amount) > 0
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value })
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Edit ${s.kind.toLowerCase()} #${s.ticketNo}`}
      description="Change the ticket details, or add extra work done at the site (it is added to the charges)."
      className="max-w-xl"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          {tab === 'details' ? (
            <Button loading={save.isPending} onClick={() => save.mutate(undefined, { onSuccess: onClose })}>Save changes</Button>
          ) : (
            <Button disabled={!label.trim() || !amountOk} loading={extra.isPending} onClick={() => extra.mutate(undefined, { onSuccess: onClose })}><Plus className="h-4 w-4" /> Add extra work</Button>
          )}
        </>
      }
    >
      {canExtra && <Segmented className="mb-4" value={tab} onChange={setTab} options={[{ value: 'details', label: 'Ticket details' }, { value: 'extra', label: 'Extra work' }]} />}
      {tab === 'details' ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={s.kind === 'Job' ? 'Job type' : 'Issue type'}>
            <Select value={f.issueType} onChange={set('issueType')}><option value="">—</option>{types.map((t) => <option key={t}>{t}</option>)}</Select>
          </Field>
          <Field label="Priority"><Select value={f.priority} onChange={set('priority')}>{['Low', 'Normal', 'High', 'Urgent'].map((p) => <option key={p}>{p}</option>)}</Select></Field>
          <Field label="Visit mode"><Select value={f.visitMode} onChange={set('visitMode')}>{(Object.keys(VISIT_MODE) as VisitMode[]).map((m) => <option key={m} value={m}>{VISIT_MODE[m]}</option>)}</Select></Field>
          <Field label="Visit date & time"><Input type="datetime-local" value={f.scheduledAt} onChange={set('scheduledAt')} /></Field>
          <Field label="Site address" className="sm:col-span-2"><Input value={f.address} onChange={set('address')} maxLength={500} /></Field>
          <Field label="Problem / description" className="sm:col-span-2"><Textarea value={f.description} onChange={set('description')} maxLength={4000} /></Field>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Extra work" className="sm:col-span-2"><Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={160} placeholder="e.g. Shifted the camera to the gate" autoFocus /></Field>
          <Field label="Amount (₹)"><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))} /></Field>
        </div>
      )}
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
  const c = s.customerId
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
            <Link to={`/customers/${c.id}`} className="block truncate text-[16px] font-extrabold leading-snug hover:text-accent">{c.name}</Link>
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
        {(job?.can.editCustomer || (!!job?.previous && onHistory)) && (
          <div className="mt-1.5 flex flex-wrap gap-x-4 sm:pl-[52px]">
            {job?.can.editCustomer && <button type="button" className={link} onClick={() => setEditing(true)}><Pencil className="h-3.5 w-3.5" aria-hidden /> Edit name / phone</button>}
            {!!job?.previous && onHistory && (
              <button type="button" className={link} onClick={onHistory}>
                <HistoryIcon className="h-3.5 w-3.5" aria-hidden /> Customer history · {job.previous}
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
          <Link to={`/customers/${c.id}`} className="text-[15px] font-extrabold hover:text-accent">{c.name}</Link>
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
 * The ticket's WhatsApp chat from the branch's service number, or why there is none (never a pretend
 * chat when WhatsApp is not connected). `bare`: inside the ticket panel, with `sectionRef` to scroll to.
 */
export function WhatsAppSection({ s, job, bare, sectionRef }: { s: Job; job?: JobDetail; bare?: boolean; sectionRef?: Ref<HTMLElement> }) {
  const can = useCan()
  const status = useWaStatus()
  const [threadId, setThreadId] = useState<string | null>(null)
  const phone = s.customerId.whatsapp || s.customerId.phone || ''
  const open = useMutation({
    mutationFn: async (numberId: string) => {
      if (can('whatsapp.send')) return (await post<{ id: string }>('/whatsapp/threads', { numberId, phone, name: s.customerId.name })).id
      const digits = phone.replace(/\D/g, '').slice(-10)
      const list = await api<{ data: { id: string }[] }>(`/whatsapp/threads${qs({ numberId, tab: 'all', q: digits })}`)
      if (!list.data.length) throw new Error('There is no WhatsApp chat with this customer yet.')
      return list.data[0].id
    },
    onSuccess: setThreadId,
    onError: (e) => (e instanceof ApiError ? errMsg(e) : toast.error((e as Error).message)),
  })
  if (!job || !job.wa.available) return null
  const n = job.wa.number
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
      ) : !n.ready ? (
        <p className={note}>WhatsApp isn’t connected for <b>{numberName(n)}</b>, so messages cannot be sent or received from here.{can('whatsapp.manage') && <> <Link to="/whatsapp" className="font-bold text-accent">Connect it</Link></>}</p>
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
        <div className={bare ? 'flex flex-wrap items-center gap-3 rounded-2xl border border-dashed border-line px-4 py-3' : 'flex flex-wrap items-center gap-3'}>
          <p className="min-w-0 flex-1 text-[13px] text-dim">Chat with {s.customerId.name} from <b>{numberName(n)}</b>.</p>
          <Button size={bare ? 'md' : 'sm'} loading={open.isPending} onClick={() => open.mutate(n.id)}><MessageCircle className="h-4 w-4" /> {can('whatsapp.send') ? 'Open or start chat' : 'Open chat'}</Button>
        </div>
      )}
    </JobFrame>
  )
}

// ---------------- Earlier allocations ----------------

export function AllocationsPanel({ job }: { job?: JobDetail }) {
  const [open, setOpen] = useState(true)
  if (!job?.allocations.length) return null
  const list = [...job.allocations].reverse()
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
  return (
    <li className="rounded-xl border border-line p-3 text-[13px]">
      <div className="flex flex-wrap items-center gap-2">
        <b>{a.technicianName || 'Technician'}{a.helperName ? ` · ${a.helperName}` : ''}</b>
        <Badge color={SERVICE_COLOR[a.status]}>{a.status}</Badge>
      </div>
      <p className="mt-0.5 text-xs text-faint">Re-allocated by {a.byName || '—'} · {fmtDateTime(a.at)}</p>
      <dl className="mt-2 grid grid-cols-2 gap-3">
        <KV k="Assigned" v={a.assignedAt ? fmtDateTime(a.assignedAt) : null} />
        <KV k="Work started" v={a.startedAt ? fmtDateTime(a.startedAt) : 'Not started'} />
      </dl>
      {a.pendingReason && <p className="mt-2 rounded-xl bg-warn-d px-3 py-1.5 text-xs font-semibold text-warn">Pending: {a.pendingReason}</p>}
      {!!a.photos.length && <div className="mt-2"><PhotoGrid photos={a.photos} /></div>}
    </li>
  )
}

// ---------------- Re-allocate ----------------

type CrewOpt = { id: string; name: string; phone?: string; role?: string; openJobs: number; elsewhere: { serviceId: string; ticketNo: number; status: string; branch: string }[] }
type CrewOptions = { branchId: string | null; technicianId: string | null; helperId: string | null; people: CrewOpt[] }
type WorkItem = { product: PickProduct; qty: string }

const busyText = (p?: CrewOpt) => (p?.elsewhere.length ? p.elsewhere.map((j) => `#${j.ticketNo} · ${j.branch}`).join(', ') : '')

/** Crew on the ticket, with Re-allocate for the desk. */
export function CrewPanel({ s, job }: { s: Job; job?: JobDetail }) {
  const [open, setOpen] = useState(false)
  const canRe = !!job?.can.reallocate && ['New', ...OPEN_WORK].includes(s.status)
  return (
    <Panel title="Crew" actions={canRe && <Button size="sm" variant="secondary" onClick={() => setOpen(true)}><UserCog className="h-4 w-4" /> {s.technicianId ? 'Re-allocate' : 'Allocate'}</Button>}>
      <dl className="grid grid-cols-2 gap-4">
        <KV k="Technician" v={s.technicianId?.name} />
        <KV k="Helper" v={s.helperId?.name} />
        <KV k="Assigned" v={job?.assignedAt ? fmtDateTime(job.assignedAt) : null} />
        <KV k="Created by" v={job?.createdByName} />
      </dl>
      {open && <ReallocateDialog s={s} onClose={() => setOpen(false)} />}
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
  const submit = async () => {
    const warn = [byId(tech), byId(helper)].filter((p): p is CrewOpt => !!p && p.elsewhere.length > 0)
    if (warn.length) {
      const r = await confirm({ title: 'Allocate someone from another branch’s job?', body: warn.map((p) => `${p.name} is on an open job of another branch (${busyText(p)}).`).join(' '), confirm: 'Allocate anyway' })
      if (!r.ok) return
      return m.mutate(true)
    }
    m.mutate(false)
  }
  const qtyBad = items.some((i) => !(Number(i.qty) > 0))
  // Inline, the form is always on screen: sending the same crew without a work form would only reset the job.
  const unchanged = !!s.technicianId && tech === s.technicianId.id && helper === (s.helperId?.id || '') && !items.length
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
  return { body, submit, unchanged, disabled: !tech || qtyBad || (inline && unchanged), loading: m.isPending }
}

/**
 * Assign inline, in the ticket panel: the Re-allocate dialog's form with an "Update ticket" button.
 * Show it only to people who may re-allocate (job.can.reallocate) while the ticket is open.
 */
export function AssignForm({ s, onDone }: { s: Job; onDone?: () => void }) {
  const f = useAssignForm(s, { inline: true, onDone: onDone || (() => undefined) })
  return (
    <div>
      {['In Progress', 'Work Pending'].includes(s.status) && (
        <p className="mb-3 rounded-xl bg-s2 px-3 py-2 text-xs text-dim">Work has started. Re-allocating moves the current work — status, start time, pending reason and photos — to Earlier allocations, and the ticket goes back to Assigned.</p>
      )}
      {f.body}
      <Button className="mt-4 w-full" size="lg" disabled={f.disabled} loading={f.loading} onClick={f.submit}>
        <UserCog className="h-4 w-4" /> Update ticket
      </Button>
      {f.unchanged && <p className="mt-2 text-center text-xs text-faint">Choose another technician or helper, or add a work form, to update the ticket.</p>}
    </div>
  )
}

function ReallocateDialog({ s, onClose }: { s: Job; onClose: () => void }) {
  const f = useAssignForm(s, { onDone: onClose })
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={s.technicianId ? `Re-allocate #${s.ticketNo}` : `Allocate #${s.ticketNo}`}
      description="Give this ticket to another technician, or to the same one again. The current work — status, start time, pending reason and photos — moves to Earlier allocations, and the ticket goes back to Assigned."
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
  const maps = mapsFor(loc, site)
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
            {loc.source === 'work_start' ? ' · from the technician’s GPS at work start' : ''}
            {loc.fromTicketNo ? ` · pinned on ticket #${loc.fromTicketNo}` : ''}
          </p>
        </>
      ) : (
        <p className="text-[13px] text-dim">{site ? <>{site}<br /></> : null}<span className="text-xs text-faint">No map pin yet. It is saved from the technician’s GPS when work starts on site.</span></p>
      )}
      {site && loc && <p className="mt-1 text-xs text-faint">{site}</p>}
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
    <ol className="relative space-y-3 border-l-2 border-line pl-4">
      {q.data?.map((p) => (
        <li key={p.id}>
          <span className="absolute -left-[7px] mt-3 h-3 w-3 rounded-full border-2 border-surface" style={{ background: SERVICE_COLOR[p.status] }} />
          <button type="button" onClick={() => setVisit(p.id)} className="block w-full rounded-xl border border-line p-3 text-left text-[13px] hover:bg-hover">
            <div className="flex flex-wrap items-center gap-2">
              <b>#{p.ticketNo}</b>
              <span className="text-dim">{p.issueType || p.kind}</span>
              <Badge color={SERVICE_COLOR[p.status]}>{p.status}</Badge>
              <span className="ml-auto text-xs text-faint">{fmtDate(p.createdAt)}</span>
            </div>
            {(p.resolution || p.description) && <p className="mt-1 line-clamp-2 text-dim">{p.resolution || p.description}</p>}
            <p className="mt-1 text-xs text-faint">
              {[p.technician && `${p.technician}${p.helper ? ` · ${p.helper}` : ''}`, p.branch, VISIT_MODE[p.visitMode], p.photos ? `${p.photos} photo${p.photos > 1 ? 's' : ''}` : '', `${inr(p.total)} · paid ${inr(p.paid)}`, p.rating ? `★ ${p.rating}` : ''].filter(Boolean).join(' · ')}
            </p>
          </button>
        </li>
      ))}
    </ol>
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
      actions={canAdd && <VoiceRecorder purpose="service.voice" maxSeconds={300} label="Record (up to 5 min)" onRecorded={(f, { seconds }) => add.mutate({ fileId: f.id, seconds })} />}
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
        <p className="text-[13px] text-faint">No voice messages yet. Record one for the crew or the desk.</p>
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
