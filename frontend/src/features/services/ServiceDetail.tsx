import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowLeft, MapPin } from 'lucide-react'
import { del, get, post } from '@/lib/api'
import { ago, fmtDateTime } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Textarea } from '@/components/ui/form'
import { ErrorState, KV, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { RecordChat } from '../chat/RecordChat'
import { MaterialsPanel, PhotosPanel, WorkPanel } from './JobWorkflow'
import { MoneyPanel } from './JobMoney'
import { BillPanel } from './JobBill'
import { LinkedCases, SharePanel, SignOffPanel } from './JobExtras'
import { AllocationsPanel, CrewPanel, CustomerCard, CustomerHistory, JobActions, JobChips, LocationPanel, TimelinePanel, VoicePanel, WhatsAppSection } from './JobSections'
import { withCustomer, type Job, type JobDetail } from './ops'

export default function ServiceDetail() {
  const { id = '' } = useParams()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const can = useCan()
  const [note, setNote] = useState('')
  const { data: s, isLoading, error, refetch } = useQuery({ queryKey: ['service', id], queryFn: () => get<Job>(`/services/${id}`), select: withCustomer })
  const { data: job } = useQuery({ queryKey: ['service', id, 'job'], queryFn: () => get<JobDetail>(`/services/${id}/job`), enabled: !!s })
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['service', id] })
    qc.invalidateQueries({ queryKey: ['services'] })
  }
  const addNote = useMutation({ mutationFn: () => post(`/services/${id}/notes`, { text: note }), onSuccess: () => { setNote(''); refresh() }, onError: errMsg })
  const remove = useMutation({ mutationFn: () => del(`/services/${id}`), onSuccess: () => { toast.success('Ticket deleted'); qc.invalidateQueries({ queryKey: ['services'] }); navigate('/services') }, onError: errMsg })

  if (error) return <ErrorState error={error} onRetry={refetch} />
  if (isLoading || !s) return <SkeletonRows rows={8} />
  const site = s.address || s.customerId.address
  return (
    <div className="page-in">
      <Link to="/services" className="mb-3 mt-2 inline-flex items-center gap-1.5 text-[13px] font-bold text-dim hover:text-accent">
        <ArrowLeft className="h-4 w-4" /> Service flow
      </Link>
      <div className="mb-5 flex flex-wrap items-start gap-3">
        <div className="min-w-[16rem] flex-1">
          <div className="kick">{s.kind} #{s.ticketNo}</div>
          <h1 className="text-[28px] font-extrabold leading-tight tracking-tight">{s.issueType || s.kind} · {s.customerId.name}</h1>
          <JobChips s={s} />
        </div>
        <div className="flex flex-wrap gap-2">
          <JobActions s={s} job={job} onDelete={() => remove.mutate()} />
        </div>
      </div>

      <WorkPanel s={s} job={job} />

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="min-w-0 space-y-4 lg:col-span-2">
          <CustomerCard s={s} job={job} />
          <Panel title="Job details">
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
              <div className="col-span-2 sm:col-span-3"><KV k="Site address" v={<span className="inline-flex items-center gap-1 whitespace-normal"><MapPin className="h-3.5 w-3.5 text-faint" />{site || '—'}{s.siteLocation?.lat != null && <span className="text-xs font-normal text-ok">· location pinned</span>}</span>} /></div>
              <KV k="Work started" v={s.startedAt ? fmtDateTime(s.startedAt) : null} />
              <KV k="Work done" v={s.doneAt ? fmtDateTime(s.doneAt) : null} />
              {s.startLocation?.lat != null && <KV k="Started at" v={<a className="text-accent" href={`https://www.google.com/maps?q=${s.startLocation.lat},${s.startLocation.lng}`} target="_blank" rel="noreferrer">{s.startLocation.lat.toFixed(4)}, {s.startLocation.lng.toFixed(4)}</a>} />}
              <div className="col-span-2 sm:col-span-3"><KV k="Problem" v={<span className="whitespace-pre-wrap">{s.description}</span>} /></div>
              {s.resolution && <div className="col-span-2 sm:col-span-3"><KV k="Work done" v={<span className="whitespace-pre-wrap">{s.resolution}</span>} /></div>}
              {s.cancelReason && <div className="col-span-2 sm:col-span-3"><KV k="Cancel reason" v={s.cancelReason} /></div>}
            </dl>
          </Panel>
          <PhotosPanel s={s} job={job} />
          <MaterialsPanel s={s} job={job} />
          <RecordChat kind="service" id={s.id} title="Ticket chat" />
          <WhatsAppSection s={s} job={job} />
          <VoicePanel s={s} job={job} />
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
          <AllocationsPanel job={job} />
          <CustomerHistory s={s} job={job} />
        </div>
        <div className="min-w-0 space-y-4">
          <CrewPanel s={s} job={job} />
          <LocationPanel s={s} job={job} />
          <MoneyPanel s={s} job={job} />
          {job && <BillPanel s={s} job={job} />}
          <SignOffPanel s={s} job={job} />
          <SharePanel s={s} job={job} />
          <LinkedCases s={s} job={job} />
          <TimelinePanel s={s} job={job} />
        </div>
      </div>
    </div>
  )
}
