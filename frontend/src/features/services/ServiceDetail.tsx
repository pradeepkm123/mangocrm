import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowLeft, MapPin, MessageCircle, Navigation, Phone, Trash2 } from 'lucide-react'
import { del, get, post } from '@/lib/api'
import { SERVICE_COLOR, type ServiceStatus } from '@/lib/types'
import { ago, fmtDateTime } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button, buttonClass } from '@/components/ui/button'
import { Field, Select, Textarea } from '@/components/ui/form'
import { Badge, ErrorState, KV, Panel, SkeletonRows } from '@/components/ui/misc'
import { useConfirm } from '@/components/ui/dialog'
import { errMsg } from '../shared'
import { RecordCollab } from '../projects/RecordCollab'
import { MaterialsPanel, PhotosPanel, WorkPanel } from './JobWorkflow'
import { MoneyPanel } from './JobMoney'
import { LinkedCases, PreviousJobs, SharePanel, SignOffPanel } from './JobExtras'
import { mapsFor, waLink, type Job, type JobDetail } from './ops'
import { BranchChip } from '../settings/Branches'

type Tech = { id: string; name: string; openJobs: number }

export default function ServiceDetail() {
  const { id = '' } = useParams()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const can = useCan()
  const confirm = useConfirm()
  const [note, setNote] = useState('')
  const { data: s, isLoading, error, refetch } = useQuery({ queryKey: ['service', id], queryFn: () => get<Job>(`/services/${id}`) })
  const { data: job } = useQuery({ queryKey: ['service', id, 'job'], queryFn: () => get<JobDetail>(`/services/${id}/job`), enabled: !!s })
  const { data: techs } = useQuery({ queryKey: ['technicians'], queryFn: () => get<Tech[]>('/services/technicians'), enabled: can('services.assign') })
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['service', id] })
    qc.invalidateQueries({ queryKey: ['services'] })
  }
  const assign = useMutation({
    mutationFn: (b: { technicianId: string | null; helperId?: string | null }) => post(`/services/${id}/assign`, b),
    onSuccess: () => { toast.success('Assignment updated'); refresh() },
    onError: errMsg,
  })
  const addNote = useMutation({ mutationFn: () => post(`/services/${id}/notes`, { text: note }), onSuccess: () => { setNote(''); refresh() }, onError: errMsg })
  const remove = useMutation({ mutationFn: () => del(`/services/${id}`), onSuccess: () => { toast.success('Ticket deleted'); qc.invalidateQueries({ queryKey: ['services'] }); navigate('/services') }, onError: errMsg })

  if (error) return <ErrorState error={error} onRetry={refetch} />
  if (isLoading || !s) return <SkeletonRows rows={8} />
  const site = s.address || s.customerId.address
  const maps = mapsFor(s.siteLocation, site)
  const wa = waLink(s.customerId.whatsapp || s.customerId.phone, `Hello ${s.customerId.name}, this is regarding your ${s.kind.toLowerCase()} #${s.ticketNo}.`)
  return (
    <div className="page-in">
      <Link to="/services" className="mb-3 mt-2 inline-flex items-center gap-1.5 text-[13px] font-bold text-dim hover:text-accent">
        <ArrowLeft className="h-4 w-4" /> Service flow
      </Link>
      <div className="mb-5 flex flex-wrap items-start gap-3">
        <div className="min-w-[16rem] flex-1">
          <div className="kick">{s.kind} #{s.ticketNo}</div>
          <h1 className="text-[28px] font-extrabold leading-tight tracking-tight">{s.issueType || s.kind} · {s.customerId.name}</h1>
          <div className="mt-1.5 flex flex-wrap gap-2">
            <Badge color={SERVICE_COLOR[s.status]}>{s.status}</Badge>
            <BranchChip id={s.branchId} />
            <Badge tone={s.priority === 'Urgent' ? 'bad' : s.priority === 'High' ? 'warn' : 'neutral'}>{s.priority}</Badge>
            <span className="text-[13px] text-dim">Opened {ago(s.createdAt)}</span>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {s.customerId.phone && <a href={`tel:${s.customerId.phone}`} className={buttonClass({ variant: 'secondary' })}><Phone className="h-4 w-4" /> Call</a>}
          {wa && <a href={wa} target="_blank" rel="noreferrer" className={buttonClass({ variant: 'secondary' })}><MessageCircle className="h-4 w-4" /> WhatsApp</a>}
          {maps && <a href={maps} target="_blank" rel="noreferrer" className={buttonClass({ variant: 'secondary' })}><Navigation className="h-4 w-4" /> Maps</a>}
          {can('services.delete') && <Button variant="ghost" aria-label="Delete ticket" onClick={async () => (await confirm({ title: `Delete ticket #${s.ticketNo}?`, body: 'Tickets with payments cannot be deleted — cancel them instead.', confirm: 'Delete', danger: true })).ok && remove.mutate()}><Trash2 className="h-4 w-4" /></Button>}
        </div>
      </div>

      <WorkPanel s={s} job={job} />

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Panel title="Job details">
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
              <KV k="Customer" v={<Link className="text-accent" to={`/customers/${s.customerId.id}`}>{s.customerId.name}</Link>} />
              <KV k="Phone" v={s.customerId.phone} />
              <KV k="Visit" v={s.scheduledAt ? fmtDateTime(s.scheduledAt) : null} />
              <div className="col-span-2 sm:col-span-3"><KV k="Site address" v={<span className="inline-flex items-center gap-1 whitespace-normal"><MapPin className="h-3.5 w-3.5 text-faint" />{site || '—'}{s.siteLocation?.lat != null && <span className="text-xs font-normal text-ok">· location pinned</span>}</span>} /></div>
              <KV k="Work started" v={s.startedAt ? fmtDateTime(s.startedAt) : null} />
              <KV k="Work done" v={s.doneAt ? fmtDateTime(s.doneAt) : null} />
              {s.startLocation?.lat != null && <KV k="Started at" v={<a className="text-accent" href={`https://www.google.com/maps?q=${s.startLocation.lat},${s.startLocation.lng}`} target="_blank" rel="noreferrer">{s.startLocation.lat.toFixed(4)}, {s.startLocation.lng.toFixed(4)}</a>} />}
              <div className="col-span-2 sm:col-span-3"><KV k="Description" v={<span className="whitespace-pre-wrap">{s.description}</span>} /></div>
              {s.resolution && <div className="col-span-2 sm:col-span-3"><KV k="Resolution" v={<span className="whitespace-pre-wrap">{s.resolution}</span>} /></div>}
              {s.cancelReason && <div className="col-span-2 sm:col-span-3"><KV k="Cancel reason" v={s.cancelReason} /></div>}
            </dl>
          </Panel>
          <PhotosPanel s={s} job={job} />
          <MaterialsPanel s={s} job={job} />
          <Panel title="Notes">
            {can('services.edit') && (
              <div className="mb-4 flex gap-2">
                <Field className="flex-1"><Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Site observations, parts used, customer feedback…" className="min-h-12" aria-label="Note" /></Field>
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
                <Field label="Technician">
                  <Select value={s.technicianId?.id || ''} onChange={(e) => assign.mutate({ technicianId: e.target.value || null, helperId: s.helperId?.id || null })}>
                    <option value="">Unassigned</option>
                    {techs?.map((t) => <option key={t.id} value={t.id}>{t.name} — {t.openJobs} open</option>)}
                  </Select>
                </Field>
                <Field label="Helper">
                  <Select value={s.helperId?.id || ''} onChange={(e) => assign.mutate({ technicianId: s.technicianId?.id || null, helperId: e.target.value || null })} disabled={!s.technicianId}>
                    <option value="">None</option>
                    {techs?.filter((t) => t.id !== s.technicianId?.id).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </Select>
                </Field>
              </div>
            ) : (
              <dl className="grid grid-cols-2 gap-4"><KV k="Technician" v={s.technicianId?.name} /><KV k="Helper" v={s.helperId?.name} /></dl>
            )}
          </Panel>
          <MoneyPanel s={s} job={job} />
          <SignOffPanel s={s} job={job} />
          <SharePanel s={s} />
          <LinkedCases s={s} job={job} />
          <PreviousJobs s={s} job={job} />
          <Panel title="History">
            <ol className="relative space-y-3 border-l-2 border-line pl-4">
              {[...(s.history || [])].reverse().map((h, i) => (
                <li key={i} className="text-[13px]">
                  <span className="absolute -left-[7px] mt-1 h-3 w-3 rounded-full border-2 border-surface" style={{ background: h.from === h.to ? 'var(--border)' : SERVICE_COLOR[h.to as ServiceStatus] || 'var(--accent)' }} />
                  {h.from !== h.to && <b>{h.from ? `${h.from} → ${h.to}` : h.to}</b>}
                  {h.note && <p className={h.from === h.to ? '' : 'text-dim'}>{h.note}</p>}
                  <p className="text-xs text-faint">{h.byName} · {fmtDateTime(h.at)}</p>
                </li>
              ))}
            </ol>
          </Panel>
        </div>
      </div>
      <RecordCollab kind="service" id={s.id} />
    </div>
  )
}
