import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { BookOpen, Camera, Check, CheckCircle2, Circle, Crosshair, Hammer, ListChecks, Package, PackageCheck, PackagePlus, PauseCircle, Pencil, Play, RotateCcw, Search, Undo2, X } from 'lucide-react'
import { del, get, patch, post, qs } from '@/lib/api'
import { getPosition } from '@/lib/geo'
import { SERVICE_FLOW, type FileRef, type ServiceStatus } from '@/lib/types'
import { cn, inr, toRupees } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Textarea } from '@/components/ui/form'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { Badge, Panel } from '@/components/ui/misc'
import { FileList, PhotoPicker } from '@/components/media'
import { errMsg } from '../shared'
import { JobFrame } from './JobBits'
import { ISSUE_STATUS, outstanding, qty, STAGE_LABEL, type Job, type JobDetail, type JobMaterial, type PhotoStage, type PickProduct } from './ops'

/** Invalidate the ticket, its workflow block and the lists after a workflow action. */
export function useJobRefresh(id: string) {
  const qc = useQueryClient()
  return () => {
    qc.invalidateQueries({ queryKey: ['service', id] })
    qc.invalidateQueries({ queryKey: ['services'] })
  }
}

/** A mutation that posts to the ticket and refreshes it. */
export function useJobAction<B = unknown, R = unknown>(id: string, fn: (b: B) => Promise<R>, success?: string | ((r: R) => string | undefined)) {
  const refresh = useJobRefresh(id)
  return useMutation({
    mutationFn: fn,
    onSuccess: (r) => {
      const msg = typeof success === 'function' ? success(r) : success
      if (msg) toast.success(msg)
      refresh()
    },
    onError: errMsg,
  })
}

const rupees = (v: string) => Number(v.replace(/[^0-9.]/g, '') || 0)
const amountOk = (v: string) => /^\d+(\.\d{1,2})?$/.test(v.trim())

// ---------------- Product picker (job materials) ----------------

export function ProductPicker({ value, onChange }: { value: PickProduct | null; onChange: (p: PickProduct | null) => void }) {
  const [q, setQ] = useState('')
  const [dq, setDq] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setDq(q.trim()), 250)
    return () => clearTimeout(t)
  }, [q])
  const { data, isFetching } = useQuery({ queryKey: ['service-products', dq], queryFn: () => get<PickProduct[]>(`/svc-products${qs({ q: dq, all: dq ? undefined : 'false' })}`), enabled: !value })
  if (value)
    return (
      <div className="flex items-center gap-3 rounded-xl border border-line bg-s2 px-3 py-2">
        <div className="min-w-0 flex-1">
          <b className="block truncate text-[13.5px]">{value.name}</b>
          <span className="block truncate text-xs text-dim">{inr(value.rate)} / {value.unit || 'Nos'} incl. GST{value.trackStock ? ` · ${qty(value.stock)} in stock` : ''}</span>
        </div>
        <button type="button" onClick={() => onChange(null)} className="rounded-lg p-1 text-faint hover:bg-hover" aria-label="Change product">
          <X className="h-4 w-4" />
        </button>
      </div>
    )
  return (
    <div>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search products by name or SKU…" className="pl-9" aria-label="Search products" />
      </div>
      <div className="mt-1 max-h-56 overflow-y-auto rounded-xl border border-line p-1">
        {isFetching && !data && <p className="px-3 py-2 text-xs text-faint">Searching…</p>}
        {data?.length === 0 && <p className="px-3 py-2 text-xs text-faint">{dq ? 'No products found' : 'Type to search the catalogue'}</p>}
        {data?.map((p) => (
          <button key={p.id} type="button" onClick={() => onChange(p)} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left hover:bg-hover">
            <span className="min-w-0 flex-1">
              <b className="block truncate text-[13px]">{p.name}{p.shortlisted && <span className="ml-1.5 text-[10.5px] font-bold text-accent">★ Shortlist</span>}</b>
              <span className="block truncate text-xs text-dim">{[p.sku, p.category].filter(Boolean).join(' · ') || 'Product'}</span>
            </span>
            <span className="shrink-0 text-right text-xs">
              <b className="block tabular-nums">{inr(p.rate)}</b>
              {p.trackStock && <span className={cn('tabular-nums', p.stock > 0 ? 'text-dim' : 'text-bad')}>{qty(p.stock)} {p.unit}</span>}
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}

// ---------------- Status actions ----------------

const SECONDARY: Partial<Record<ServiceStatus, string>> = { Cancelled: 'Cancel ticket', New: 'Reopen as new', Assigned: 'Back to assigned', 'In Progress': 'Reopen work', Resolved: 'Resolve' }

function Steps({ s, job }: { s: Job; job?: JobDetail }) {
  const done = !!s.doneAt || ['Awaiting Payment', 'Resolved'].includes(s.status)
  const steps = [
    { label: 'Assigned', on: !!s.technicianId },
    { label: 'Started', on: !!s.startedAt },
    { label: 'Photos', on: (job?.photos.length || 0) > 0 },
    { label: 'Work done', on: done },
    { label: 'Paid', on: done && s.charges - s.discount - s.paid <= 0 },
  ]
  return (
    <ol className="mb-3 flex items-center gap-1 overflow-x-auto text-[11.5px] font-bold" aria-label="Job progress">
      {steps.map((x, i) => (
        <li key={x.label} className="flex shrink-0 items-center gap-1">
          {x.on ? <CheckCircle2 className="h-4 w-4 text-ok" /> : <Circle className="h-4 w-4 text-faint" />}
          <span className={x.on ? 'text-fg' : 'text-faint'}>{x.label}</span>
          {i < steps.length - 1 && <span className="mx-1 h-px w-5 bg-line" aria-hidden />}
        </li>
      ))}
    </ol>
  )
}

/** "Next step" for the ticket: start / resume with GPS, pin the site, put on hold, work done, plus office transitions. `bare`: inside the ticket panel. */
export function WorkPanel({ s, job, bare }: { s: Job; job?: JobDetail; bare?: boolean }) {
  const can = useCan()
  const confirm = useConfirm()
  const [doneOpen, setDoneOpen] = useState(false)
  const [locating, setLocating] = useState(false)
  const start = useJobAction(s.id, (b: Record<string, unknown>) => post(`/services/${s.id}/start`, b), s.status === 'Work Pending' ? 'Work resumed' : 'Work started')
  const pin = useJobAction(s.id, (b: Record<string, unknown>) => post(`/services/${s.id}/location`, b), 'Customer location saved')
  const pending = useJobAction(s.id, (reason: string) => post(`/services/${s.id}/pending`, { reason }), 'Marked as pending')
  const status = useJobAction(s.id, (b: { status: ServiceStatus; cancelReason?: string; resolution?: string }) => post(`/services/${s.id}/status`, b), (r) => `Status: ${(r as Job).status}`)
  const work = !!job?.can.work
  const due = s.charges - s.discount - s.paid

  const startWork = async () => {
    setLocating(true)
    try {
      const p = await getPosition()
      start.mutate({ lat: p.lat, lng: p.lng, accuracy: p.accuracy })
    } catch (e) {
      const r = await confirm({ title: 'Start without your location?', body: `${(e as Error).message} The start time is still recorded.`, confirm: 'Start without location' })
      if (r.ok) start.mutate({})
    } finally {
      setLocating(false)
    }
  }
  const pinSite = async () => {
    setLocating(true)
    try {
      const p = await getPosition()
      pin.mutate({ lat: p.lat, lng: p.lng, accuracy: p.accuracy })
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setLocating(false)
    }
  }
  const hold = async () => {
    const r = await confirm({ title: 'Put this job on hold?', reason: { label: 'Why is the work pending?', required: true }, confirm: 'Mark pending' })
    if (r.ok && r.reason) pending.mutate(r.reason)
  }
  const handled: ServiceStatus[] = ['Assigned', 'Work Pending'].includes(s.status) && work ? ['In Progress'] : s.status === 'In Progress' && work ? ['Work Pending', 'Awaiting Payment', 'Resolved'] : []
  const others = can('services.edit') ? SERVICE_FLOW[s.status].filter((to) => !handled.includes(to) && (to !== 'Resolved' || due <= 0 || can('payments.create'))) : []
  const go = async (to: ServiceStatus) => {
    if (to === 'Cancelled') {
      const r = await confirm({ title: `Cancel ticket #${s.ticketNo}?`, reason: { label: 'Reason for cancelling', required: true }, confirm: 'Cancel ticket', danger: true })
      if (r.ok) status.mutate({ status: to, cancelReason: r.reason })
    } else if (to === 'Resolved') {
      const r = await confirm({ title: 'Resolve this ticket?', body: due > 0 ? `${inr(due)} is still due.` : undefined, reason: { label: 'Resolution (optional)' }, confirm: 'Resolve' })
      if (r.ok) status.mutate({ status: to, resolution: r.reason })
    } else status.mutate({ status: to })
  }
  if (!work && !others.length && !['Assigned', 'In Progress', 'Work Pending'].includes(s.status)) return null

  return (
    <JobFrame bare={bare} className="mb-4" label="Status" icon={ListChecks}>
      <Steps s={s} job={job} />
      {s.status === 'Work Pending' && s.pendingReason && <p className="mb-3 rounded-xl bg-warn-d px-3 py-2 text-[13px] font-semibold text-warn">On hold: {s.pendingReason}</p>}
      {s.status === 'Awaiting Payment' && (job?.issues.some((i) => i.status !== 'closed') ?? false) && (
        <p className="mb-3 rounded-xl bg-bad-d px-3 py-2 text-[13px] font-semibold text-bad">
          This ticket resolves only after its material issue is closed. <Link to="/issues" className="underline">Open Issues</Link>
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {handled.includes('In Progress') && (
          <Button loading={start.isPending || locating} onClick={startWork}>
            {s.status === 'Work Pending' ? <RotateCcw className="h-4 w-4" /> : <Play className="h-4 w-4" />} {s.status === 'Work Pending' ? 'Resume work' : 'Start work'}
          </Button>
        )}
        {s.status === 'In Progress' && work && (
          <>
            <Button onClick={() => setDoneOpen(true)}><Check className="h-4 w-4" /> Work done</Button>
            <Button variant="secondary" loading={pending.isPending} onClick={hold}><PauseCircle className="h-4 w-4" /> Mark pending</Button>
          </>
        )}
        {work && ['Assigned', 'In Progress', 'Work Pending'].includes(s.status) && (
          <Button variant="secondary" loading={pin.isPending || (locating && !start.isPending)} onClick={pinSite}>
            <Crosshair className="h-4 w-4" /> {s.siteLocation?.lat != null ? 'Re-pin site location' : 'Pin site location'}
          </Button>
        )}
        {others.map((to) => (
          <Button key={to} variant="secondary" loading={status.isPending && status.variables?.status === to} onClick={() => go(to)} disabled={to === 'Assigned' && !s.technicianId}>
            {SECONDARY[to] || to}
          </Button>
        ))}
      </div>
      {!work && ['Assigned', 'In Progress', 'Work Pending'].includes(s.status) && <p className="mt-2 text-xs text-faint">The technician on this job updates the work from their phone.</p>}
      <DoneDialog open={doneOpen} onOpenChange={setDoneOpen} s={s} job={job} />
    </JobFrame>
  )
}

function DoneDialog({ open, onOpenChange, s, job }: { open: boolean; onOpenChange: (o: boolean) => void; s: Job; job?: JobDetail }) {
  const [text, setText] = useState('')
  const [billing, setBilling] = useState<'site' | 'office'>(s.billing || 'site')
  useEffect(() => {
    if (open) { setText(s.resolution || ''); setBilling(s.billing || 'site') }
  }, [open, s.resolution, s.billing])
  const done = useJobAction(s.id, () => post<{ status: string; issues: number }>(`/services/${s.id}/done`, { resolution: text.trim(), billing }), (r) =>
    r.status === 'Resolved' ? 'Work done — ticket resolved'
      : r.issues ? `Work done — ${r.issues} material item(s) recorded as not returned`
        : billing === 'office' ? 'Work done — sent to the office for billing' : 'Work done — waiting for payment',
  )
  const waiting = s.materials.some((m) => m.status === 'requested')
  const discount = s.discountRequest?.status === 'pending'
  const after = job?.photos.some((p) => p.stage === 'after')
  const valid = text.trim().length >= 3 && !waiting && !discount
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Mark work done"
      description={`${s.kind} #${s.ticketNo} · ${s.customerId.name}`}
      footer={<><Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button><Button disabled={!valid} loading={done.isPending} onClick={() => done.mutate(undefined, { onSuccess: () => onOpenChange(false) })}>Work done</Button></>}
    >
      <Field label="What was done?" hint="This goes on the job report.">
        <Textarea value={text} onChange={(e) => setText(e.target.value)} maxLength={4000} autoFocus />
      </Field>
      {!s.bill?.no && (
        <Field label="Billing" className="mt-4" hint={billing === 'office' ? 'The office prices the work and makes the bill; the ticket waits in Billing until then.' : 'Collect the balance here, or the office records it later.'}>
          <Segmented<'site' | 'office'> value={billing} onChange={setBilling} options={[{ value: 'site', label: 'Bill at site' }, { value: 'office', label: 'Office billing' }]} />
        </Field>
      )}
      <ul className="mt-4 space-y-2 text-[13px]">
        {waiting && <li className="rounded-xl bg-bad-d px-3 py-2 font-semibold text-bad">A material request is still waiting. Wait for the store or withdraw it.</li>}
        {discount && <li className="rounded-xl bg-bad-d px-3 py-2 font-semibold text-bad">A discount request is waiting for a decision.</li>}
        {!!job?.custody.length && (
          <li className="rounded-xl bg-warn-d px-3 py-2 text-warn">
            <b>Not used and not returned:</b> {job.custody.map((c) => `${c.name} × ${qty(c.qty)} ${c.unit}`).join(', ')}. These become material issues until you return them or explain.
          </li>
        )}
        {!after && <li className="text-dim">Tip: add an “after” photo before finishing.</li>}
        {!job?.signature && <li className="text-dim">Tip: take the customer’s signature for the report.</li>}
      </ul>
    </Dialog>
  )
}

// ---------------- Photos ----------------

/**
 * The current crew's photos: before and after the work, and the Report book (photos of the signed
 * service report page). Earlier crews' photos stay with their allocation. `bare` lays them out as
 * two sections of the ticket panel.
 */
export function PhotosPanel({ s, job, bare }: { s: Job; job?: JobDetail; bare?: boolean }) {
  const me = useAuth((st) => st.profile?.user.id)
  const add = useJobAction(s.id, (b: { fileIds: string[]; stage: PhotoStage }) => post(`/services/${s.id}/photos`, b), 'Photos added')
  const remove = useJobAction(s.id, (fileId: string) => del(`/services/${s.id}/photos/${fileId}`), 'Photo removed')
  if (!job) return null
  const canAdd = job.can.work && s.status !== 'Cancelled'
  if (!canAdd && !job.photos.length) return null
  const title = (stage: PhotoStage) => (stage === 'report' ? 'Report book' : `${STAGE_LABEL[stage]} work`)
  const group = (stage: PhotoStage, heading = true) => {
    const list = job.photos.filter((p) => p.stage === stage)
    return (
      <div key={stage}>
        {heading && <p className="mb-2 text-xs font-bold uppercase tracking-wider text-faint">{title(stage)} · {list.length}</p>}
        {!list.length && !canAdd ? <p className="text-[13px] text-faint">No photos.</p> : <FileList files={list} onRemove={(f: FileRef) => (list.find((p) => p.id === f.id)?.by === me || job.can.decide) && remove.mutate(f.id)} />}
        {canAdd && <PhotoPicker className="mt-2" value={[]} onChange={(files) => files.length && add.mutate({ fileIds: files.map((f) => f.id), stage })} purpose="service.photo" max={10} label={stage === 'report' ? 'Report page' : STAGE_LABEL[stage]} />}
      </div>
    )
  }
  if (bare) {
    const work = job.photos.filter((p) => p.stage !== 'report').length
    const report = job.photos.filter((p) => p.stage === 'report').length
    return (
      <>
        {(canAdd || work > 0) && (
          <JobFrame bare label="Photos" icon={Camera}>
            <div className="grid gap-4 sm:grid-cols-2">{(['before', 'after'] as const).map((st) => group(st))}</div>
          </JobFrame>
        )}
        {(canAdd || report > 0) && (
          <JobFrame bare label={`Report book · ${report}`} icon={BookOpen}>
            <p className="mb-2.5 text-[13px] text-dim">Photos of the service report page, signed at the site.</p>
            {group('report', false)}
          </JobFrame>
        )}
      </>
    )
  }
  return (
    <Panel title="Photos">
      <div className="grid gap-4 sm:grid-cols-3">{(['before', 'after', 'report'] as const).map((st) => group(st))}</div>
    </Panel>
  )
}

// ---------------- Materials ----------------

const LINE_STATUS: Record<JobMaterial['status'], [string, 'warn' | 'ok' | 'bad']> = { requested: ['Requested', 'warn'], issued: ['Issued', 'ok'], rejected: ['Declined', 'bad'] }

export function MaterialsPanel({ s, job, bare }: { s: Job; job?: JobDetail; bare?: boolean }) {
  const me = useAuth((st) => st.profile?.user.id)
  const confirm = useConfirm()
  const [dialog, setDialog] = useState<null | { kind: 'request' | 'issue' | 'return' } | { kind: 'approve' | 'price'; line: JobMaterial }>(null)
  const issued = s.materials.filter((m) => m.status === 'issued' && !m.bought)
  const [used, setUsed] = useState<Record<string, string>>({})
  useEffect(() => setUsed(Object.fromEntries(issued.map((m) => [m.id, String(m.used)]))), [s.materials]) // eslint-disable-line react-hooks/exhaustive-deps
  const saveUsage = useJobAction(s.id, () => post(`/services/${s.id}/materials/usage`, { items: issued.filter((m) => Number(used[m.id]) !== m.used).map((m) => ({ id: m.id, used: Number(used[m.id] || 0) })) }), 'Usage saved')
  const withdraw = useJobAction(s.id, (mid: string) => del(`/services/${s.id}/materials/${mid}`), 'Request withdrawn')
  const reject = useJobAction(s.id, (b: { mid: string; note?: string }) => post(`/services/${s.id}/materials/${b.mid}/reject`, { note: b.note }), 'Request declined')
  if (!job) return null
  const editable = ['Assigned', 'In Progress', 'Work Pending'].includes(s.status)
  const canUse = job.can.work && ['In Progress', 'Work Pending'].includes(s.status)
  const changedUsage = issued.some((m) => Number(used[m.id]) !== m.used)
  const badUsage = issued.some((m) => !(Number(used[m.id]) >= 0) || Number(used[m.id]) > m.issued - m.returned)
  const anyOut = s.materials.some((m) => outstanding(m) > 0)
  // The work form: what was given to the crew (a table), then requests still waiting or declined.
  const given = s.materials.filter((m) => m.status === 'issued')
  const asked = s.materials.filter((m) => m.status !== 'issued')
  const value = given.reduce((a, m) => a + (m.chargeable ? m.charged : 0), 0)
  if (!s.materials.length && !(editable && (job.can.request || job.can.issue))) return null

  return (
    <JobFrame
      bare={bare}
      title="Materials · work form"
      label="Materials · work form"
      icon={Package}
      actions={
        <div className="flex flex-wrap gap-2">
          {editable && job.can.request && <Button size="sm" variant="secondary" onClick={() => setDialog({ kind: 'request' })}><PackagePlus className="h-4 w-4" /> Request</Button>}
          {editable && job.can.issue && <Button size="sm" variant="secondary" onClick={() => setDialog({ kind: 'issue' })} disabled={!s.technicianId}><PackageCheck className="h-4 w-4" /> Issue from stock</Button>}
          {job.can.issue && anyOut && <Button size="sm" variant="secondary" onClick={() => setDialog({ kind: 'return' })}><Undo2 className="h-4 w-4" /> Receive return</Button>}
        </div>
      }
    >
      {!s.materials.length ? (
        <p className="text-[13px] text-faint">No material on this job yet.{job.can.request ? ' Request what you need from the store.' : ''}</p>
      ) : (
        <>
          {given.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-line">
              <table className="w-full min-w-[19rem] text-[13px]">
                <caption className="sr-only">Work form: material given, used and brought back, with its price</caption>
                <thead className="bg-s2 text-[10.5px] font-extrabold uppercase tracking-wider text-faint">
                  <tr>
                    <th scope="col" className="px-3 py-2 text-left">Material</th>
                    <th scope="col" className="px-1.5 py-2 text-right">Given</th>
                    <th scope="col" className="px-1.5 py-2 text-right">Used</th>
                    <th scope="col" className="px-1.5 py-2 text-right">Back</th>
                    <th scope="col" className="px-3 py-2 text-right">Price</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {given.map((m) => {
                    const left = outstanding(m)
                    const edit = canUse && !m.bought
                    return (
                      <tr key={m.id} className="align-top">
                        <td className="px-3 py-2">
                          <b className="text-[13px]">{m.name}</b>
                          <p className="text-[11.5px] text-dim">
                            {m.bought ? 'Bought on site' : m.unit}
                            {!m.bought && m.productId && job.stock?.[m.productId] != null ? ` · stock ${qty(job.stock[m.productId])}` : null}
                            {left ? <span className="font-semibold text-warn"> · {qty(left)} with technician</span> : null}
                          </p>
                          {m.note && <p className="text-[11.5px] text-faint">Note: {m.note}</p>}
                          {m.decisionNote && <p className="text-[11.5px] text-faint">Store: {m.decisionNote}</p>}
                        </td>
                        <td className="px-1.5 py-2 text-right tabular-nums">{qty(m.issued)}</td>
                        <td className="px-1.5 py-1.5 text-right tabular-nums">
                          {edit ? (
                            <Input
                              aria-label={`Used ${m.name} (${m.unit}, up to ${qty(m.issued - m.returned)})`}
                              inputMode="decimal"
                              className="ml-auto h-8 w-14 px-1 text-center tabular-nums"
                              value={used[m.id] ?? ''}
                              onChange={(e) => setUsed((u) => ({ ...u, [m.id]: e.target.value.replace(/[^0-9.]/g, '') }))}
                            />
                          ) : qty(m.used)}
                        </td>
                        <td className="px-1.5 py-2 text-right tabular-nums">{qty(m.returned)}</td>
                        <td className="px-3 py-2 text-right">
                          <div className="flex items-start justify-end gap-1">
                            <div>
                              <p className="font-bold tabular-nums">{!m.chargeable ? 'Free' : m.rate ? inr(m.charged) : <span className="text-warn">not set</span>}</p>
                              {m.chargeable && !!m.rate && <p className="text-[11px] text-faint tabular-nums">{inr(m.rate)}/{m.unit} · GST {m.gstRate}% incl.</p>}
                            </div>
                            {job.can.price && !['Resolved', 'Cancelled'].includes(s.status) && (
                              <Button size="icon" variant="ghost" className="-my-1 h-8 w-8" aria-label={`Change price of ${m.name}`} onClick={() => setDialog({ kind: 'price', line: m })}><Pencil className="h-3.5 w-3.5" /></Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
                <tfoot>
                  <tr className="border-t border-line bg-s2">
                    <th scope="row" colSpan={4} className="px-3 py-2 text-left text-xs font-bold">Value of material used <span className="font-semibold text-faint">(with GST)</span></th>
                    <td className="px-3 py-2 text-right font-extrabold tabular-nums">{inr(value)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
          {canUse && issued.length > 0 && (
            <div className="mt-2 flex items-center justify-end gap-2">
              {badUsage && <span className="text-xs font-semibold text-bad">Used cannot be more than what you have.</span>}
              <Button size="sm" disabled={!changedUsage || badUsage} loading={saveUsage.isPending} onClick={() => saveUsage.mutate(undefined)}><Hammer className="h-4 w-4" /> Save usage</Button>
            </div>
          )}
          {asked.length > 0 && (
            <ul className={cn('divide-y divide-line', given.length > 0 && 'mt-3 border-t border-line pt-1')}>
              {asked.map((m) => {
                const [label, tone] = LINE_STATUS[m.status]
                return (
                  <li key={m.id} className="flex flex-wrap items-start gap-2 py-3 last:pb-0">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <b className="text-[13.5px]">{m.name}</b>
                        <Badge tone={tone}>{label}</Badge>
                        {m.bought && <Badge>Bought on site</Badge>}
                      </div>
                      <p className="mt-0.5 text-xs text-dim">{m.status === 'requested' ? `Asked ${qty(m.requested)} ${m.unit} by ${m.requestedByName || '—'}` : `Asked ${qty(m.requested)} ${m.unit}`}</p>
                      {m.note && <p className="text-xs text-faint">Note: {m.note}</p>}
                      {m.decisionNote && <p className="text-xs text-faint">Store: {m.decisionNote}</p>}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {m.status === 'requested' && job.can.issue && (
                        <>
                          <Button size="sm" onClick={() => setDialog({ kind: 'approve', line: m })}>{m.bought ? 'Accept' : 'Issue'}</Button>
                          <Button size="sm" variant="secondary" loading={reject.isPending} onClick={async () => { const r = await confirm({ title: `Decline ${m.name}?`, reason: { label: 'Reason (sent to the technician)' }, confirm: 'Decline', danger: true }); if (r.ok) reject.mutate({ mid: m.id, note: r.reason }) }}>Decline</Button>
                        </>
                      )}
                      {m.status === 'requested' && m.requestedBy === me && !job.can.issue && <Button size="sm" variant="ghost" loading={withdraw.isPending} onClick={() => withdraw.mutate(m.id)}>Withdraw</Button>}
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </>
      )}
      {job.issues.length > 0 && (
        <div className="mt-3 space-y-1.5 border-t border-line pt-3">
          {job.issues.map((i) => (
            <Link key={i.id} to="/issues" className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-s2 px-3 py-2 text-xs">
              <span><b>{i.name}</b> × {qty(i.qty - i.receivedQty)} {i.unit} not returned</span>
              <Badge color={ISSUE_STATUS[i.status].color}>{ISSUE_STATUS[i.status].label}</Badge>
            </Link>
          ))}
        </div>
      )}
      {dialog?.kind === 'request' && <RequestDialog s={s} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'issue' && <IssueDialog s={s} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'return' && <ReturnDialog s={s} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'approve' && <ApproveDialog s={s} line={dialog.line} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'price' && <PriceDialog s={s} line={dialog.line} onClose={() => setDialog(null)} />}
    </JobFrame>
  )
}

function RequestDialog({ s, onClose }: { s: Job; onClose: () => void }) {
  const [product, setProduct] = useState<PickProduct | null>(null)
  const [name, setName] = useState('')
  const [n, setN] = useState('1')
  const [bought, setBought] = useState(false)
  const [note, setNote] = useState('')
  const m = useJobAction(s.id, () => post(`/services/${s.id}/materials/request`, { items: [{ productId: product?.id, name: product ? undefined : name.trim(), qty: Number(n), bought, note: note.trim() || undefined }] }), 'Request sent to the store')
  const valid = (product || name.trim()) && Number(n) > 0
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Request material" description="The store issues it from stock into your custody." footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!valid} loading={m.isPending} onClick={() => m.mutate(undefined, { onSuccess: onClose })}>Send request</Button></>}>
      <div className="space-y-4">
        <Field label="Product"><ProductPicker value={product} onChange={setProduct} /></Field>
        {!product && <Field label="Or describe the item" hint="When it is not in the catalogue"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={160} /></Field>}
        <div className="grid grid-cols-2 gap-4">
          <Field label={`Quantity${product?.unit ? ` (${product.unit})` : ''}`}><Input inputMode="decimal" value={n} onChange={(e) => setN(e.target.value.replace(/[^0-9.]/g, ''))} /></Field>
          <Field label="Source"><Checkbox checked={bought} onChange={setBought} label="I bought it on site" className="h-10" /></Field>
        </div>
        <Field label="Note"><Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} className="min-h-14" /></Field>
      </div>
    </Dialog>
  )
}

function IssueDialog({ s, onClose }: { s: Job; onClose: () => void }) {
  const [product, setProduct] = useState<PickProduct | null>(null)
  const [n, setN] = useState('1')
  const [chargeable, setChargeable] = useState(true)
  const m = useJobAction(s.id, () => post(`/services/${s.id}/materials`, { items: [{ productId: product!.id, qty: Number(n), chargeable }] }), 'Material issued')
  const over = !!product?.trackStock && Number(n) > product.stock
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Issue from stock" description={`Goes into ${s.technicianId?.name || 'the technician'}’s custody for #${s.ticketNo}.`} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!product || !(Number(n) > 0) || over} loading={m.isPending} onClick={() => m.mutate(undefined, { onSuccess: onClose })}>Issue</Button></>}>
      <div className="space-y-4">
        <Field label="Product"><ProductPicker value={product} onChange={setProduct} /></Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Quantity" error={over ? `Only ${qty(product!.stock)} in stock` : undefined}><Input inputMode="decimal" value={n} onChange={(e) => setN(e.target.value.replace(/[^0-9.]/g, ''))} /></Field>
          <Field label="Billing"><Checkbox checked={chargeable} onChange={setChargeable} label="Charge the customer" className="h-10" /></Field>
        </div>
      </div>
    </Dialog>
  )
}

function ApproveDialog({ s, line, onClose }: { s: Job; line: JobMaterial; onClose: () => void }) {
  const [product, setProduct] = useState<PickProduct | null>(null)
  const [n, setN] = useState(String(line.requested))
  const [rate, setRate] = useState(line.rate ? toRupees(line.rate) : '')
  const [chargeable, setChargeable] = useState(true)
  const [note, setNote] = useState('')
  useEffect(() => {
    if (product) setRate(toRupees(product.rate))
  }, [product])
  const needProduct = !line.bought && !line.productId && !product
  const m = useJobAction(s.id, () => post(`/services/${s.id}/materials/${line.id}/approve`, { productId: product?.id, qty: Number(n), rate: rate ? rupees(rate) : undefined, chargeable, note: note.trim() || undefined }), line.bought ? 'Purchase accepted' : 'Material issued')
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={line.bought ? `Accept on-site purchase: ${line.name}` : `Issue ${line.name}`} description={`Requested ${qty(line.requested)} ${line.unit} by ${line.requestedByName || 'the technician'}`} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={needProduct || !(Number(n) > 0) || (!!rate && !amountOk(rate))} loading={m.isPending} onClick={() => m.mutate(undefined, { onSuccess: onClose })}>{line.bought ? 'Accept' : 'Issue from stock'}</Button></>}>
      <div className="space-y-4">
        {!line.bought && !line.productId && <Field label="Catalogue product to issue" hint="The request was typed in; pick the matching product."><ProductPicker value={product} onChange={setProduct} /></Field>}
        <div className="grid grid-cols-2 gap-4">
          <Field label="Quantity"><Input inputMode="decimal" value={n} onChange={(e) => setN(e.target.value.replace(/[^0-9.]/g, ''))} /></Field>
          <Field label="Customer price per unit (₹, incl. GST)"><Input inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value.replace(/[^0-9.]/g, ''))} /></Field>
        </div>
        <Checkbox checked={chargeable} onChange={setChargeable} label="Charge the customer for what is used" />
        <Field label="Note to the technician"><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} /></Field>
      </div>
    </Dialog>
  )
}

function PriceDialog({ s, line, onClose }: { s: Job; line: JobMaterial; onClose: () => void }) {
  const [rate, setRate] = useState(toRupees(line.rate))
  const [chargeable, setChargeable] = useState(line.chargeable)
  const m = useJobAction(s.id, () => patch(`/services/${s.id}/materials/${line.id}`, { rate: rupees(rate), chargeable }), 'Price updated')
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`Price of ${line.name}`} description={`Used ${qty(line.used)} ${line.unit}`} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!amountOk(rate)} loading={m.isPending} onClick={() => m.mutate(undefined, { onSuccess: onClose })}>Save</Button></>}>
      <div className="space-y-4">
        <Field label={`Customer price per ${line.unit} (₹, incl. GST)`}><Input inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value.replace(/[^0-9.]/g, ''))} autoFocus /></Field>
        <Checkbox checked={chargeable} onChange={setChargeable} label="Charge the customer" />
        <p className="text-xs text-dim">Line total: {inr(chargeable ? Math.round(line.used * rupees(rate) * 100) : 0)}</p>
      </div>
    </Dialog>
  )
}

function ReturnDialog({ s, onClose }: { s: Job; onClose: () => void }) {
  const lines = useMemo(() => s.materials.filter((m) => outstanding(m) > 0), [s.materials])
  const [n, setN] = useState<Record<string, string>>(() => Object.fromEntries(lines.map((m) => [m.id, String(outstanding(m))])))
  const [note, setNote] = useState('')
  const items = lines.filter((m) => Number(n[m.id]) > 0).map((m) => ({ id: m.id, qty: Number(n[m.id]) }))
  const bad = lines.some((m) => Number(n[m.id] || 0) > outstanding(m))
  const m = useJobAction(s.id, () => post(`/services/${s.id}/materials/return`, { items, note: note.trim() || undefined }), 'Return recorded; stock updated')
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Receive material back" description="Returned quantity goes back into stock." footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!items.length || bad} loading={m.isPending} onClick={() => m.mutate(undefined, { onSuccess: onClose })}>Record return</Button></>}>
      <div className="space-y-3">
        {lines.map((l) => (
          <Field key={l.id} label={`${l.name} (with technician: ${qty(outstanding(l))} ${l.unit})`} error={Number(n[l.id] || 0) > outstanding(l) ? 'More than is outstanding' : undefined}>
            <Input inputMode="decimal" value={n[l.id] ?? ''} onChange={(e) => setN((x) => ({ ...x, [l.id]: e.target.value.replace(/[^0-9.]/g, '') }))} />
          </Field>
        ))}
        <Field label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} /></Field>
      </div>
    </Dialog>
  )
}
