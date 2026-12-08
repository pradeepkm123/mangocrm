import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ChevronDown, ChevronUp, Copy, MessageCircle, PenLine, Plus, ShieldCheck, Star } from 'lucide-react'
import { get, post } from '@/lib/api'
import { uploadFile } from '@/lib/files'
import { SERVICE_COLOR, type ServiceStatus } from '@/lib/types'
import { cn, fmtDate, fmtDateTime, inr } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { Button, buttonClass } from '@/components/ui/button'
import { Field, Input, Textarea } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { Badge, Panel } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { SignaturePad, type SignaturePadHandle } from './SignaturePad'
import { useJobAction, useJobRefresh } from './JobWorkflow'
import { CaseForm } from './WarrantyForm'
import { caseLabel, jobReport, qty, waLink, type Job, type JobDetail } from './ops'

// ---------------- Signature & customer rating ----------------

export function SignOffPanel({ s, job }: { s: Job; job?: JobDetail }) {
  const [signing, setSigning] = useState(false)
  const [rating, setRating] = useState(false)
  if (!job) return null
  const canSign = job.can.work && s.status !== 'Cancelled' && s.status !== 'New'
  const canRate = job.can.work && ['In Progress', 'Awaiting Payment', 'Resolved'].includes(s.status)
  if (!job.signature && !s.review && !canSign && !canRate) return null
  return (
    <Panel title="Customer sign-off">
      {job.signature ? (
        <div>
          <a href={job.signature.url} target="_blank" rel="noreferrer"><img src={job.signature.url} alt={`Signature of ${job.signature.name}`} className="h-24 w-full rounded-xl border border-line bg-white object-contain" /></a>
          <p className="mt-1 text-xs text-dim">Signed by <b>{job.signature.name}</b> · {fmtDateTime(job.signature.at)}</p>
        </div>
      ) : (
        <p className="text-[13px] text-faint">Not signed yet.</p>
      )}
      <div className="mt-3 border-t border-line pt-3">
        {s.review ? (
          <div className="text-[13px]">
            <div className="flex items-center gap-0.5" aria-label={`Rated ${s.review.rating} out of 5`}>
              {[1, 2, 3, 4, 5].map((n) => <Star key={n} className={cn('h-4 w-4', n <= s.review!.rating ? 'fill-[#f5a623] text-[#f5a623]' : 'text-faint')} />)}
            </div>
            {s.review.comment && <p className="mt-1 text-dim">“{s.review.comment}”</p>}
            <p className="text-xs text-faint">Recorded by {s.review.byName} · {fmtDate(s.review.at)}</p>
          </div>
        ) : (
          <p className="text-[13px] text-faint">No customer rating yet.</p>
        )}
      </div>
      {(canSign || canRate) && (
        <div className="mt-3 flex flex-wrap gap-2">
          {canSign && <Button size="sm" variant="secondary" onClick={() => setSigning(true)}><PenLine className="h-4 w-4" /> {job.signature ? 'Sign again' : 'Get signature'}</Button>}
          {canRate && <Button size="sm" variant="secondary" onClick={() => setRating(true)}><Star className="h-4 w-4" /> {s.review ? 'Update rating' : 'Customer rating'}</Button>}
        </div>
      )}
      {signing && <SignDialog s={s} onClose={() => setSigning(false)} />}
      {rating && <RatingDialog s={s} onClose={() => setRating(false)} />}
    </Panel>
  )
}

function SignDialog({ s, onClose }: { s: Job; onClose: () => void }) {
  const pad = useRef<SignaturePadHandle>(null)
  const [name, setName] = useState(s.customerId.name)
  const [empty, setEmpty] = useState(true)
  const [busy, setBusy] = useState(false)
  const refresh = useJobRefresh(s.id)
  const save = async () => {
    setBusy(true)
    try {
      const blob = await pad.current?.toBlob()
      if (!blob) throw new Error('Could not read the signature')
      const f = await uploadFile(blob, 'service.signature', `signature-${s.ticketNo}.png`)
      await post(`/services/${s.id}/signature`, { fileId: f.id, name: name.trim() })
      toast.success('Signature saved')
      refresh()
      onClose()
    } catch (e) {
      errMsg(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Customer signature" description={`${s.kind} #${s.ticketNo} — the customer confirms the work.`} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={empty || !name.trim()} loading={busy} onClick={save}>Save signature</Button></>}>
      <div className="space-y-3">
        <SignaturePad ref={pad} onChange={setEmpty} label="Customer signature" />
        <Field label="Name of the person signing"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} /></Field>
      </div>
    </Dialog>
  )
}

function RatingDialog({ s, onClose }: { s: Job; onClose: () => void }) {
  const [rating, setRating] = useState(s.review?.rating || 0)
  const [comment, setComment] = useState(s.review?.comment || '')
  const m = useJobAction(s.id, () => post(`/services/${s.id}/review`, { rating, comment: comment.trim() || undefined }), 'Rating saved')
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Customer rating" description="How did the customer rate this visit? (internal record)" footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!rating} loading={m.isPending} onClick={() => m.mutate(undefined, { onSuccess: onClose })}>Save</Button></>}>
      <div className="space-y-4">
        <Field label="Rating">
          <div className="flex gap-1" role="radiogroup">
            {[1, 2, 3, 4, 5].map((n) => (
              <button key={n} type="button" role="radio" aria-checked={rating === n} aria-label={`${n} star${n > 1 ? 's' : ''}`} onClick={() => setRating(n)} className="rounded-lg p-1 hover:bg-hover">
                <Star className={cn('h-7 w-7', n <= rating ? 'fill-[#f5a623] text-[#f5a623]' : 'text-faint')} />
              </button>
            ))}
          </div>
        </Field>
        <Field label="Comment"><Textarea value={comment} onChange={(e) => setComment(e.target.value)} maxLength={1000} className="min-h-16" /></Field>
      </div>
    </Dialog>
  )
}

// ---------------- Share the job report ----------------

export function SharePanel({ s }: { s: Job }) {
  const org = useAuth((st) => st.profile?.tenant.name)
  if (!['In Progress', 'Awaiting Payment', 'Resolved'].includes(s.status)) return null
  const text = jobReport(s, org)
  const wa = waLink(s.customerId.whatsapp || s.customerId.phone, text)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      toast.success('Report copied')
    } catch {
      toast.error('Copy is blocked in this browser')
    }
  }
  return (
    <Panel title="Job report">
      <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-xl bg-s2 p-3 font-sans text-xs text-dim">{text}</pre>
      <div className="mt-3 flex flex-wrap gap-2">
        {wa && <a href={wa} target="_blank" rel="noreferrer" className={buttonClass({ size: 'sm' })}><MessageCircle className="h-4 w-4" /> Send on WhatsApp</a>}
        <Button size="sm" variant="secondary" onClick={copy}><Copy className="h-4 w-4" /> Copy</Button>
      </div>
      {!wa && <p className="mt-2 text-xs text-faint">Add the customer’s phone number to share on WhatsApp.</p>}
    </Panel>
  )
}

// ---------------- Previous jobs for the customer ----------------

type Prev = { id: string; ticketNo: number; kind: string; issueType?: string; status: ServiceStatus; technician?: string; helper?: string; createdAt: string; doneAt?: string; resolution?: string; total: number; paid: number; rating?: number; materials: { name: string; used: number; unit: string }[] }

export function PreviousJobs({ s, job }: { s: Job; job?: JobDetail }) {
  const [open, setOpen] = useState(false)
  const { data, isLoading } = useQuery({ queryKey: ['service', s.id, 'previous'], queryFn: () => get<Prev[]>(`/services/${s.id}/previous`), enabled: open })
  if (!job?.previous) return null
  return (
    <Panel
      title={`Customer history · ${job.previous} earlier`}
      actions={<Button size="sm" variant="ghost" onClick={() => setOpen((o) => !o)} aria-expanded={open}>{open ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />} {open ? 'Hide' : 'Show'}</Button>}
    >
      {!open ? (
        <p className="text-[13px] text-faint">Earlier visits for {s.customerId.name}.</p>
      ) : isLoading ? (
        <p className="text-[13px] text-faint">Loading…</p>
      ) : (
        <ul className="space-y-2">
          {data?.map((p) => (
            <li key={p.id}>
              <Link to={`/services/${p.id}`} className="block rounded-xl border border-line p-3 text-[13px] hover:bg-hover">
                <div className="flex flex-wrap items-center gap-2">
                  <b>#{p.ticketNo}</b>
                  <Badge color={SERVICE_COLOR[p.status]}>{p.status}</Badge>
                  <span className="text-xs text-dim">{p.issueType || p.kind} · {fmtDate(p.createdAt)}</span>
                  {p.rating && <span className="ml-auto inline-flex items-center gap-0.5 text-xs font-bold text-[#c98a12]"><Star className="h-3 w-3 fill-current" /> {p.rating}</span>}
                </div>
                {p.resolution && <p className="mt-1 line-clamp-2 text-dim">{p.resolution}</p>}
                <p className="mt-1 text-xs text-faint">
                  {[p.technician && `By ${p.technician}${p.helper ? ` + ${p.helper}` : ''}`, `${inr(p.total)} · paid ${inr(p.paid)}`, p.materials.length ? p.materials.map((m) => `${m.name} × ${qty(m.used)}`).join(', ') : ''].filter(Boolean).join(' · ')}
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}

// ---------------- Warranty cases linked to the ticket ----------------

export function LinkedCases({ s, job }: { s: Job; job?: JobDetail }) {
  const [creating, setCreating] = useState(false)
  if (!job || (!job.cases.length && !job.can.warranty)) return null
  return (
    <Panel title="Warranty & service" actions={job.can.warranty && <Button size="sm" variant="secondary" onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> New case</Button>}>
      {job.cases.length ? (
        <ul className="space-y-1.5 text-[13px]">
          {job.cases.map((c) => (
            <li key={c.id}>
              <Link to={`/warranty/${c.id}`} className="flex items-center justify-between gap-2 rounded-xl bg-s2 px-3 py-2 hover:bg-hover">
                <span className="min-w-0 truncate"><ShieldCheck className="mr-1 inline h-3.5 w-3.5 text-accent" /><b>W&amp;S #{c.caseNo}</b> {c.item}{c.partnerId ? ` · ${c.partnerId.name}` : ''}</span>
                <Badge>{caseLabel(c.status)}</Badge>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[13px] text-faint">Taking the customer’s product for warranty or repair? Open a case to track it.</p>
      )}
      <CaseForm open={creating} onOpenChange={setCreating} customer={{ id: s.customerId.id, name: s.customerId.name, phone: s.customerId.phone }} serviceId={s.id} />
    </Panel>
  )
}
