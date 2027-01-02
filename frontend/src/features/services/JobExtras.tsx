import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { BadgeCheck, Copy, ExternalLink, FileText, Link2, MessageCircle, PenLine, Plus, RefreshCw, ShieldCheck, Star } from 'lucide-react'
import { post } from '@/lib/api'
import { uploadFile } from '@/lib/files'
import { cn, fmtDate, fmtDateTime } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { Button, buttonClass } from '@/components/ui/button'
import { Field, Input, Textarea } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { Badge, Panel } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { SignaturePad, type SignaturePadHandle } from './SignaturePad'
import { useJobAction, useJobRefresh } from './JobWorkflow'
import { JobFrame } from './JobBits'
import { CaseForm } from './WarrantyForm'
import { caseLabel, jobReport, waLink, type Job, type JobDetail } from './ops'

// ---------------- Signature & customer rating ----------------

function SignatureView({ sig, who }: { sig: NonNullable<JobDetail['signature']>; who: string }) {
  return (
    <div>
      <a href={sig.url} target="_blank" rel="noreferrer"><img src={sig.url} alt={`${who} signature of ${sig.name}`} className="h-24 w-full rounded-xl border border-line bg-white object-contain" /></a>
      <p className="mt-1 text-xs text-dim">{who}: <b>{sig.name}</b> · {fmtDateTime(sig.at)}</p>
    </div>
  )
}

export function SignOffPanel({ s, job }: { s: Job; job?: JobDetail }) {
  const [signing, setSigning] = useState<null | 'customer' | 'engineer'>(null)
  const [rating, setRating] = useState(false)
  const approve = useJobAction(s.id, (ok: boolean) => post(`/services/${s.id}/review/approve`, { approve: ok }), (r) => ((r as Job).review?.approvedAt ? 'Rating approved for the report' : 'Approval removed'))
  if (!job) return null
  const canSign = job.can.work && s.status !== 'Cancelled' && s.status !== 'New'
  const canEngineer = job.can.crew && s.status !== 'Cancelled' && s.status !== 'New'
  const canRate = job.can.work && ['In Progress', 'Awaiting Payment', 'Resolved'].includes(s.status)
  if (!job.signature && !job.engineerSignature && !s.review && !canSign && !canRate) return null
  return (
    <Panel title="Sign-off & rating">
      <div className="space-y-3">
        {job.signature ? <SignatureView sig={job.signature} who="Customer" /> : <p className="text-[13px] text-faint">Customer: not signed yet.</p>}
        {job.engineerSignature ? <SignatureView sig={job.engineerSignature} who="Engineer" /> : <p className="text-[13px] text-faint">Engineer: not signed yet.</p>}
      </div>
      <div className="mt-3 border-t border-line pt-3">
        {s.review ? (
          <div className="text-[13px]">
            {([['company', s.review.rating], ['engineer', s.review.engineerRating]] as [string, number | undefined][]).filter(([, r]) => r).map(([who, r]) => (
              <div key={who} className="flex items-center gap-1.5" aria-label={`${who === 'company' ? 'Company' : 'Engineer'} rated ${r} out of 5`}>
                <span className="flex gap-0.5" aria-hidden>{[1, 2, 3, 4, 5].map((n) => <Star key={n} className={cn('h-4 w-4', n <= r! ? 'fill-[#f5a623] text-[#f5a623]' : 'text-faint')} />)}</span>
                <span className="text-xs font-bold text-dim">{who}</span>
              </div>
            ))}
            {s.review.comment && <p className="mt-1 text-dim">“{s.review.comment}”</p>}
            <p className="text-xs text-faint">Recorded by {s.review.byName} · {fmtDate(s.review.at)}</p>
            {s.review.approvedAt ? (
              <p className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
                <Badge tone="ok"><BadgeCheck className="mr-1 h-3.5 w-3.5" /> Approved by {s.review.approvedByName}</Badge>
                <span className="text-faint">The report offers the Google review link.</span>
                {job.can.approveReview && <Button size="sm" variant="ghost" loading={approve.isPending} onClick={() => approve.mutate(false)}>Remove approval</Button>}
              </p>
            ) : job.can.approveReview ? (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Button size="sm" variant="secondary" loading={approve.isPending} onClick={() => approve.mutate(true)}><BadgeCheck className="h-4 w-4" /> Approve rating</Button>
                <span className="text-xs text-faint">Only approved ratings show “Review us on Google” on the customer’s report.</span>
              </div>
            ) : (
              <p className="mt-1 text-xs text-faint">Waiting for a manager to approve it for the report.</p>
            )}
          </div>
        ) : (
          <p className="text-[13px] text-faint">No customer rating yet.</p>
        )}
      </div>
      {(canSign || canRate || canEngineer) && (
        <div className="mt-3 flex flex-wrap gap-2">
          {canSign && <Button size="sm" variant="secondary" onClick={() => setSigning('customer')}><PenLine className="h-4 w-4" /> {job.signature ? 'Customer signs again' : 'Customer signature'}</Button>}
          {canEngineer && <Button size="sm" variant="secondary" onClick={() => setSigning('engineer')}><PenLine className="h-4 w-4" /> {job.engineerSignature ? 'Engineer signs again' : 'Engineer signature'}</Button>}
          {canRate && <Button size="sm" variant="secondary" onClick={() => setRating(true)}><Star className="h-4 w-4" /> {s.review ? 'Update rating' : 'Customer rating'}</Button>}
        </div>
      )}
      {signing && <SignDialog s={s} who={signing} onClose={() => setSigning(null)} />}
      {rating && <RatingDialog s={s} onClose={() => setRating(false)} />}
    </Panel>
  )
}

function SignDialog({ s, who, onClose }: { s: Job; who: 'customer' | 'engineer'; onClose: () => void }) {
  const me = useAuth((st) => st.profile?.user.name)
  const pad = useRef<SignaturePadHandle>(null)
  const [name, setName] = useState(who === 'engineer' ? me || '' : s.customerId.hidden ? '' : s.customerId.name)
  const [empty, setEmpty] = useState(true)
  const [busy, setBusy] = useState(false)
  const refresh = useJobRefresh(s.id)
  const save = async () => {
    setBusy(true)
    try {
      const blob = await pad.current?.toBlob()
      if (!blob) throw new Error('Could not read the signature')
      const f = await uploadFile(blob, 'service.signature', `${who}-signature-${s.ticketNo}.png`)
      await post(`/services/${s.id}/signature`, { fileId: f.id, name: name.trim(), who })
      toast.success('Signature saved')
      refresh()
      onClose()
    } catch (e) {
      errMsg(e)
    } finally {
      setBusy(false)
    }
  }
  const title = who === 'engineer' ? 'Engineer signature' : 'Customer signature'
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={title} description={who === 'engineer' ? `${s.kind} #${s.ticketNo} — signed by the engineer for the service report.` : `${s.kind} #${s.ticketNo} — the customer confirms the work.`} footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={empty || !name.trim()} loading={busy} onClick={save}>Save signature</Button></>}>
      <div className="space-y-3">
        <SignaturePad ref={pad} onChange={setEmpty} label={title} />
        <Field label="Name of the person signing"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} /></Field>
      </div>
    </Dialog>
  )
}

function RatingDialog({ s, onClose }: { s: Job; onClose: () => void }) {
  const [rating, setRating] = useState(s.review?.rating || 0)
  const [engineer, setEngineer] = useState(s.review?.engineerRating || 0)
  const [comment, setComment] = useState(s.review?.comment || '')
  const m = useJobAction(s.id, () => post(`/services/${s.id}/review`, { rating, engineerRating: engineer || undefined, comment: comment.trim() || undefined }), 'Rating saved')
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Customer rating" description="How did the customer rate this visit? (internal record)" footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!rating} loading={m.isPending} onClick={() => m.mutate(undefined, { onSuccess: onClose })}>Save</Button></>}>
      <div className="space-y-4">
        <StarPick label="Company / service" value={rating} onChange={setRating} />
        <StarPick label="Engineer (optional)" value={engineer} onChange={(n) => setEngineer(n === engineer ? 0 : n)} />
        <Field label="Comment"><Textarea value={comment} onChange={(e) => setComment(e.target.value)} maxLength={1000} className="min-h-16" /></Field>
      </div>
    </Dialog>
  )
}

/** Five stars as a radio group. */
function StarPick({ label, value, onChange }: { label: string; value: number; onChange: (n: number) => void }) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-[13px] font-bold">{label}</legend>
      <div className="flex gap-1" role="radiogroup" aria-label={label}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} type="button" role="radio" aria-checked={value === n} aria-label={`${n} star${n > 1 ? 's' : ''}`} onClick={() => onChange(n)} className="rounded-lg p-1 hover:bg-hover">
            <Star className={cn('h-7 w-7', n <= value ? 'fill-[#f5a623] text-[#f5a623]' : 'text-faint')} />
          </button>
        ))}
      </div>
    </fieldset>
  )
}

/**
 * The service report in the ticket panel: its link (signed or not) with WhatsApp and copy, both
 * signatures, the customer's ratings with the manager's approval, and the sign-off actions.
 */
export function ReportSection({ s, job, bare }: { s: Job; job: JobDetail; bare?: boolean }) {
  const org = useAuth((st) => st.profile?.tenant.name)
  const [signing, setSigning] = useState<null | 'customer' | 'engineer'>(null)
  const [rating, setRating] = useState(false)
  const approve = useJobAction(s.id, (ok: boolean) => post(`/services/${s.id}/review/approve`, { approve: ok }), (r) => ((r as Job).review?.approvedAt ? 'Rating approved for the report' : 'Approval removed'))
  const started = !['New', 'Cancelled'].includes(s.status)
  const canSign = job.can.work && started
  const canEngineer = job.can.crew && started
  const canRate = job.can.work && ['In Progress', 'Awaiting Payment', 'Resolved'].includes(s.status)
  const r = job.report
  if (!r && !job.signature && !job.engineerSignature && !s.review && !canSign && !canRate) return null
  const url = r ? `${window.location.origin}${r.path}` : ''
  const wa = r ? waLink(s.customerId.whatsapp || s.customerId.phone, jobReport(s, org, url)) : ''
  const rv = s.review
  return (
    <JobFrame bare={bare} title="Service report" label="Service report" icon={FileText}>
      {r ? (
        <div className="flex flex-wrap items-center gap-2">
          <a href={r.path} target="_blank" rel="noreferrer" className={buttonClass({ size: 'sm' })}>
            <FileText className="h-4 w-4" /> Service report #{r.no} {job.signature ? '(signed)' : '(not signed)'}
          </a>
          {wa && <a href={wa} target="_blank" rel="noreferrer" className={buttonClass({ size: 'sm', variant: 'secondary' })}><MessageCircle className="h-4 w-4" /> WhatsApp</a>}
          <Button size="sm" variant="ghost" onClick={() => copyText(url, 'Report link')}><Link2 className="h-4 w-4" /> Copy link</Button>
        </div>
      ) : (
        <p className="text-[13px] text-faint">The report is made when the work is done. The customer opens it without logging in.</p>
      )}
      {(job.signature || job.engineerSignature) && (
        <div className="mt-3 grid grid-cols-2 gap-3">
          {job.signature ? <SignatureView sig={job.signature} who="Customer" /> : <p className="text-[13px] text-faint">Customer: not signed yet.</p>}
          {job.engineerSignature ? <SignatureView sig={job.engineerSignature} who="Engineer" /> : <p className="text-[13px] text-faint">Engineer: not signed yet.</p>}
        </div>
      )}
      {rv ? (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl bg-s2 px-3 py-2 text-[13px]" data-testid="report-rating">
          <Star className="h-4 w-4 shrink-0 fill-[#f5a623] text-[#f5a623]" aria-hidden />
          <span className="min-w-0 flex-1">
            <b>Company {rv.rating}/5</b>{rv.engineerRating ? <> · <b>Engineer {rv.engineerRating}/5</b></> : null}{rv.comment ? <span className="text-dim"> · {rv.comment}</span> : null}
          </span>
          {rv.approvedAt ? <Badge tone="ok"><BadgeCheck className="mr-1 h-3.5 w-3.5" /> Approved</Badge> : !job.can.approveReview && <Badge>Not approved yet</Badge>}
          {job.can.approveReview && (rv.approvedAt
            ? <Button size="sm" variant="ghost" loading={approve.isPending} onClick={() => approve.mutate(false)}>Remove approval</Button>
            : <Button size="sm" variant="secondary" loading={approve.isPending} onClick={() => approve.mutate(true)}><BadgeCheck className="h-4 w-4" /> Approve rating</Button>)}
        </div>
      ) : (
        r && <p className="mt-3 text-[13px] text-faint">No customer rating yet.</p>
      )}
      {(canSign || canEngineer || canRate) && (
        <div className="mt-3 flex flex-wrap gap-2">
          {canSign && <Button size="sm" variant="secondary" onClick={() => setSigning('customer')}><PenLine className="h-4 w-4" /> {job.signature ? 'Customer signs again' : 'Customer signature'}</Button>}
          {canEngineer && <Button size="sm" variant="secondary" onClick={() => setSigning('engineer')}><PenLine className="h-4 w-4" /> {job.engineerSignature ? 'Engineer signs again' : 'Engineer signature'}</Button>}
          {canRate && <Button size="sm" variant="secondary" onClick={() => setRating(true)}><Star className="h-4 w-4" /> {rv ? 'Update rating' : 'Customer rating'}</Button>}
        </div>
      )}
      {signing && <SignDialog s={s} who={signing} onClose={() => setSigning(null)} />}
      {rating && <RatingDialog s={s} onClose={() => setRating(false)} />}
    </JobFrame>
  )
}

async function copyText(value: string, what: string) {
  try {
    await navigator.clipboard.writeText(value)
    toast.success(`${what} copied`)
  } catch {
    toast.error('Copy is blocked in this browser')
  }
}

// ---------------- Share the job report ----------------

export function SharePanel({ s, job }: { s: Job; job?: JobDetail }) {
  const org = useAuth((st) => st.profile?.tenant.name)
  const rotate = useJobAction(s.id, () => post(`/services/${s.id}/report-link`), 'New report link made; the old one no longer works')
  if (!['In Progress', 'Awaiting Payment', 'Resolved'].includes(s.status)) return null
  const reportUrl = job?.report ? `${window.location.origin}${job.report.path}` : undefined
  const text = jobReport(s, org, reportUrl)
  const wa = waLink(s.customerId.whatsapp || s.customerId.phone, text)
  const copy = copyText
  return (
    <Panel title="Job report">
      {job?.report && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-line px-3 py-2 text-[13px]">
          <FileText className="h-4 w-4 text-accent" />
          <span className="min-w-0 flex-1">Service report <b>#{job.report.no}</b> · the customer opens it without logging in</span>
          <a href={job.report.path} target="_blank" rel="noreferrer" className={buttonClass({ size: 'sm', variant: 'ghost' })}><ExternalLink className="h-4 w-4" /> Open</a>
          <Button size="sm" variant="ghost" onClick={() => copy(reportUrl!, 'Report link')}><Link2 className="h-4 w-4" /> Copy link</Button>
          {job.can.decide && <Button size="sm" variant="ghost" loading={rotate.isPending} onClick={() => rotate.mutate(undefined)}><RefreshCw className="h-4 w-4" /> New link</Button>}
        </div>
      )}
      <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-xl bg-s2 p-3 font-sans text-xs text-dim">{text}</pre>
      <div className="mt-3 flex flex-wrap gap-2">
        {wa && <a href={wa} target="_blank" rel="noreferrer" className={buttonClass({ size: 'sm' })}><MessageCircle className="h-4 w-4" /> Send on WhatsApp</a>}
        <Button size="sm" variant="secondary" onClick={() => copy(text, 'Report')}><Copy className="h-4 w-4" /> Copy</Button>
      </div>
      {!wa && !s.customerId.hidden && <p className="mt-2 text-xs text-faint">Add the customer’s phone number to share on WhatsApp.</p>}
      {wa && <p className="mt-2 text-xs text-faint">Opens WhatsApp on this device with the message ready to send.</p>}
    </Panel>
  )
}

// ---------------- Warranty cases linked to the ticket ----------------

export function LinkedCases({ s, job }: { s: Job; job?: JobDetail }) {
  const [creating, setCreating] = useState(false)
  // A new case needs the customer, so it is not offered for a ticket that came without one.
  const canOpen = !!job?.can.warranty && !s.customerId.hidden
  if (!job || (!job.cases.length && !canOpen)) return null
  return (
    <Panel title="Warranty & service" actions={canOpen && <Button size="sm" variant="secondary" onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> New case</Button>}>
      {job.cases.length ? (
        <ul className="space-y-1.5 text-[13px]">
          {job.cases.map((c) => {
            const row = (
              <>
                <span className="min-w-0 truncate"><ShieldCheck className="mr-1 inline h-3.5 w-3.5 text-accent" /><b>W&amp;S #{c.caseNo}</b> {c.item}{c.partnerId ? ` · ${c.partnerId.name}` : ''}</span>
                <Badge>{caseLabel(c.status)}</Badge>
              </>
            )
            const box = 'flex items-center justify-between gap-2 rounded-xl bg-s2 px-3 py-2'
            return (
              <li key={c.id}>
                {c.open === false
                  ? <div className={box} title="Your login cannot open this case">{row}</div>
                  : <Link to={`/warranty/${c.id}`} className={`${box} hover:bg-hover`}>{row}</Link>}
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="text-[13px] text-faint">Taking the customer’s product for warranty or repair? Open a case to track it.</p>
      )}
      {canOpen && <CaseForm open={creating} onOpenChange={setCreating} customer={{ id: s.customerId.id, name: s.customerId.name, phone: s.customerId.phone }} serviceId={s.id} />}
    </Panel>
  )
}
