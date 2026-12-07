import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowLeft, FilePlus2, IndianRupee, MapPin, Phone, Trash2 } from 'lucide-react'
import { del, get, post } from '@/lib/api'
import { SERVICE_COLOR, SERVICE_FLOW, type Service, type ServiceStatus } from '@/lib/types'
import { ago, fmtDateTime, inr } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button, buttonClass } from '@/components/ui/button'
import { Select, Textarea } from '@/components/ui/form'
import { Badge, ErrorState, KV, Panel, SkeletonRows } from '@/components/ui/misc'
import { useConfirm } from '@/components/ui/dialog'
import { errMsg } from '../shared'
import { PaymentDialog } from '../billing/PaymentDialog'
import { RecordCollab } from '../projects/RecordCollab'

type Tech = { id: string; name: string; openJobs: number }
const ACTION: Partial<Record<ServiceStatus, string>> = { 'In Progress': '▶ Start work', 'Work Pending': '⏸ Work pending', 'Awaiting Payment': '💵 Work done — collect payment', Resolved: '✅ Resolve', Cancelled: 'Cancel ticket', New: 'Reopen', Assigned: 'Back to assigned' }

export default function ServiceDetail() {
  const { id = '' } = useParams()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const can = useCan()
  const confirm = useConfirm()
  const [note, setNote] = useState('')
  const [pay, setPay] = useState(false)
  const { data: s, isLoading, error, refetch } = useQuery({ queryKey: ['service', id], queryFn: () => get<Service>(`/services/${id}`) })
  const { data: techs } = useQuery({ queryKey: ['technicians'], queryFn: () => get<Tech[]>('/services/technicians'), enabled: can('services.assign') })
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['service', id] })
    qc.invalidateQueries({ queryKey: ['services'] })
  }
  const status = useMutation({
    mutationFn: (b: { status: ServiceStatus; resolution?: string; cancelReason?: string }) => post(`/services/${id}/status`, b),
    onSuccess: (_d, v) => { toast.success(`Status: ${v.status}`); refresh() },
    onError: errMsg,
  })
  const assign = useMutation({
    mutationFn: (b: { technicianId: string | null; helperId?: string | null }) => post(`/services/${id}/assign`, b),
    onSuccess: () => { toast.success('Assignment updated'); refresh() },
    onError: errMsg,
  })
  const addNote = useMutation({ mutationFn: () => post(`/services/${id}/notes`, { text: note }), onSuccess: () => { setNote(''); refresh() }, onError: errMsg })
  const remove = useMutation({ mutationFn: () => del(`/services/${id}`), onSuccess: () => { toast.success('Ticket deleted'); qc.invalidateQueries({ queryKey: ['services'] }); navigate('/services') }, onError: errMsg })

  if (error) return <ErrorState error={error} onRetry={refetch} />
  if (isLoading || !s) return <SkeletonRows rows={8} />
  const due = s.charges - s.discount - s.paid
  const go = async (to: ServiceStatus) => {
    if (to === 'Cancelled') {
      const r = await confirm({ title: `Cancel ticket #${s.ticketNo}?`, reason: { label: 'Reason for cancelling', required: true }, confirm: 'Cancel ticket', danger: true })
      if (r.ok) status.mutate({ status: to, cancelReason: r.reason })
    } else if (to === 'Resolved') {
      const r = await confirm({ title: 'Resolve this ticket?', body: due > 0 ? `${inr(due)} is still due.` : undefined, reason: { label: 'What was done? (resolution)' }, confirm: 'Resolve' })
      if (r.ok) status.mutate({ status: to, resolution: r.reason })
    } else status.mutate({ status: to })
  }

  return (
    <div className="page-in">
      <Link to="/services" className="mb-3 mt-2 inline-flex items-center gap-1.5 text-[13px] font-bold text-dim hover:text-accent">
        <ArrowLeft className="h-4 w-4" /> Service flow
      </Link>
      <div className="mb-5 flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="kick">{s.kind} #{s.ticketNo}</div>
          <h1 className="text-[28px] font-extrabold leading-tight tracking-tight">{s.issueType || s.kind} · {s.customerId.name}</h1>
          <div className="mt-1.5 flex flex-wrap gap-2">
            <Badge color={SERVICE_COLOR[s.status]}>{s.status}</Badge>
            <Badge tone={s.priority === 'Urgent' ? 'bad' : s.priority === 'High' ? 'warn' : 'neutral'}>{s.priority}</Badge>
            <span className="text-[13px] text-dim">Opened {ago(s.createdAt)}</span>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {s.customerId.phone && <a href={`tel:${s.customerId.phone}`} className={buttonClass({ variant: 'secondary' })}><Phone className="h-4 w-4" /> Call customer</a>}
          {can('payments.create') && due > 0 && <Button variant="secondary" onClick={() => setPay(true)}><IndianRupee className="h-4 w-4" /> Record payment</Button>}
          {can('billing.create') && <Button variant="secondary" onClick={() => navigate(`/billing/new?type=invoice&customer=${s.customerId.id}&service=${s.id}`)}><FilePlus2 className="h-4 w-4" /> Invoice</Button>}
          {can('services.delete') && <Button variant="ghost" aria-label="Delete ticket" onClick={async () => (await confirm({ title: `Delete ticket #${s.ticketNo}?`, body: 'Tickets with payments cannot be deleted — cancel them instead.', confirm: 'Delete', danger: true })).ok && remove.mutate()}><Trash2 className="h-4 w-4" /></Button>}
        </div>
      </div>

      {can('services.edit') && SERVICE_FLOW[s.status].length > 0 && (
        <Panel className="mb-4">
          <p className="mb-2 text-xs font-bold text-dim">Next step</p>
          <div className="flex flex-wrap gap-2">
            {SERVICE_FLOW[s.status].map((to) => (
              <Button key={to} variant={to === 'Cancelled' || to === 'New' || to === 'Assigned' ? 'secondary' : 'primary'} loading={status.isPending && status.variables?.status === to} onClick={() => go(to)} disabled={to === 'Assigned' && !s.technicianId}>
                {ACTION[to] || to}
              </Button>
            ))}
          </div>
        </Panel>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Panel title="Job details">
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
              <KV k="Customer" v={<Link className="text-accent" to={`/customers/${s.customerId.id}`}>{s.customerId.name}</Link>} />
              <KV k="Phone" v={s.customerId.phone} />
              <KV k="Visit" v={s.scheduledAt ? fmtDateTime(s.scheduledAt) : null} />
              <div className="col-span-2 sm:col-span-3"><KV k="Site address" v={<span className="inline-flex items-center gap-1 whitespace-normal"><MapPin className="h-3.5 w-3.5 text-faint" />{s.address || s.customerId.address || '—'}</span>} /></div>
              <div className="col-span-2 sm:col-span-3"><KV k="Description" v={<span className="whitespace-pre-wrap">{s.description}</span>} /></div>
              {s.resolution && <div className="col-span-2 sm:col-span-3"><KV k="Resolution" v={<span className="whitespace-pre-wrap">{s.resolution}</span>} /></div>}
              {s.cancelReason && <div className="col-span-2 sm:col-span-3"><KV k="Cancel reason" v={s.cancelReason} /></div>}
            </dl>
          </Panel>
          <Panel title="Notes">
            {can('services.edit') && (
              <div className="mb-4 flex gap-2">
                <Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Site observations, parts used, customer feedback…" className="min-h-12" />
                <Button className="self-end" disabled={!note.trim()} loading={addNote.isPending} onClick={() => addNote.mutate()}>Add</Button>
              </div>
            )}
            <ul className="space-y-3">
              {[...(s.notes || [])].reverse().map((n) => (
                <li key={n.id} className="rounded-xl bg-s2 p-3 text-[13.5px]"><p className="whitespace-pre-wrap">{n.text}</p><p className="mt-1 text-xs text-faint">{n.byName} · {ago(n.at)}</p></li>
              ))}
              {!s.notes?.length && <li className="text-[13px] text-faint">No notes yet.</li>}
            </ul>
          </Panel>
        </div>
        <div className="space-y-4">
          <Panel title="Crew">
            {can('services.assign') && !['Resolved', 'Cancelled'].includes(s.status) ? (
              <div className="space-y-3">
                <label className="block text-xs font-bold text-dim">Technician
                  <Select className="mt-1.5" value={s.technicianId?.id || ''} onChange={(e) => assign.mutate({ technicianId: e.target.value || null, helperId: s.helperId?.id || null })}>
                    <option value="">Unassigned</option>
                    {techs?.map((t) => <option key={t.id} value={t.id}>{t.name} — {t.openJobs} open</option>)}
                  </Select>
                </label>
                <label className="block text-xs font-bold text-dim">Helper
                  <Select className="mt-1.5" value={s.helperId?.id || ''} onChange={(e) => assign.mutate({ technicianId: s.technicianId?.id || null, helperId: e.target.value || null })} disabled={!s.technicianId}>
                    <option value="">None</option>
                    {techs?.filter((t) => t.id !== s.technicianId?.id).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </Select>
                </label>
              </div>
            ) : (
              <dl className="grid grid-cols-2 gap-4"><KV k="Technician" v={s.technicianId?.name} /><KV k="Helper" v={s.helperId?.name} /></dl>
            )}
          </Panel>
          <Panel title="Charges">
            <dl className="space-y-2 text-[13.5px]">
              <div className="flex justify-between"><dt className="text-dim">Charges</dt><dd className="tabular-nums font-semibold">{inr(s.charges)}</dd></div>
              <div className="flex justify-between"><dt className="text-dim">Discount</dt><dd className="tabular-nums">− {inr(s.discount)}</dd></div>
              <div className="flex justify-between"><dt className="text-dim">Paid</dt><dd className="tabular-nums text-ok">{inr(s.paid)}</dd></div>
              <div className="flex justify-between border-t border-line pt-2 font-extrabold"><dt>Balance due</dt><dd className={due > 0 ? 'tabular-nums text-bad' : 'tabular-nums'}>{inr(due)}</dd></div>
            </dl>
            {!!s.payments?.length && (
              <ul className="mt-3 space-y-1.5 border-t border-line pt-3 text-xs">
                {s.payments.map((p) => <li key={p.id} className="flex justify-between"><span className="text-dim">{p.mode} · {fmtDateTime(p.receivedAt)}</span><b className="tabular-nums">{inr(p.amount)}</b></li>)}
              </ul>
            )}
          </Panel>
          <Panel title="History">
            <ol className="relative space-y-3 border-l-2 border-line pl-4">
              {[...(s.history || [])].reverse().map((h, i) => (
                <li key={i} className="text-[13px]">
                  <span className="absolute -left-[7px] mt-1 h-3 w-3 rounded-full border-2 border-surface" style={{ background: SERVICE_COLOR[h.to as ServiceStatus] || 'var(--accent)' }} />
                  <b>{h.from ? `${h.from} → ${h.to}` : h.to}</b>
                  {h.note && <p className="text-dim">{h.note}</p>}
                  <p className="text-xs text-faint">{h.byName} · {fmtDateTime(h.at)}</p>
                </li>
              ))}
            </ol>
          </Panel>
        </div>
      </div>
      <RecordCollab kind="service" id={s.id} />
      <PaymentDialog open={pay} onOpenChange={setPay} serviceId={s.id} max={due} onDone={refresh} />
    </div>
  )
}
