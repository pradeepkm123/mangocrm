import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ChevronDown, ChevronRight, FileText, Mic, Paperclip, Star } from 'lucide-react'
import { get } from '@/lib/api'
import { SERVICE_COLOR } from '@/lib/types'
import { cn, fmtDateTime, inr } from '@/lib/utils'
import { buttonClass } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Badge, ErrorState, SkeletonRows } from '@/components/ui/misc'
import { PhotoGrid, TimeTiles } from './JobBits'
import { issueList, qty, timeTiles, VISIT_MODE, type PastVisit, type VisitSignature } from './ops'

const kick = 'mb-2 text-[11px] font-bold uppercase tracking-wider text-faint'

/**
 * An earlier visit of the customer, opened from Customer history on a ticket: when each step happened,
 * who did it, the customer's ratings, material, photos, signatures, the team's chat on that ticket and
 * its timeline, with the full service report.
 */
export function PastVisitDialog({ serviceId, visitId, onClose }: { serviceId: string; visitId: string; onClose: () => void }) {
  const [chat, setChat] = useState(false)
  const [timeline, setTimeline] = useState(true)
  const q = useQuery({ queryKey: ['service', serviceId, 'visit', visitId], queryFn: () => get<PastVisit>(`/services/${serviceId}/visits/${visitId}`) })
  const v = q.data
  const signs = v ? ([['Engineer signature', v.signatures.engineer], ['Customer signature', v.signatures.customer]] as [string, VisitSignature | null][]).filter((x): x is [string, VisitSignature] => !!x[1]) : []
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Past visit"
      description={v ? [v.customer.name, v.branch].filter(Boolean).join(' · ') : 'Loading the visit…'}
      className="max-w-2xl"
      footer={
        <>
          {v?.canOpen && <Link to={`/services/${visitId}`} className={buttonClass({ variant: 'ghost' })}>Open ticket</Link>}
          {v?.report && (
            <Link to={v.report.path} target="_blank" className={buttonClass({ className: 'flex-1 sm:flex-none' })}>
              <FileText className="h-4 w-4" /> Open the full service report
            </Link>
          )}
        </>
      }
    >
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !v ? (
        <SkeletonRows rows={6} />
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <b className="text-[16px] font-extrabold tabular-nums">#{v.ticketNo}</b>
            {issueList(v.issueType).length > 0 && <Badge tone="info" className="max-w-full whitespace-normal">{issueList(v.issueType).join(', ')}</Badge>}
            <Badge color={SERVICE_COLOR[v.status]}>{v.status}</Badge>
            <Badge>{VISIT_MODE[v.visitMode]}</Badge>
          </div>

          <TimeTiles tiles={timeTiles(v.times)} />

          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            <Fact k="Engineer" v={[v.engineer, v.helper && `helper ${v.helper}`].filter(Boolean).join(' · ') || null} />
            <Fact k="Created by" v={v.createdBy} />
            <div className="col-span-2 min-w-0 sm:col-span-1">
              <dt className="text-xs font-bold uppercase tracking-wider text-faint">Customer rating</dt>
              <dd className="mt-1 text-[13px]">
                {v.review ? (
                  <span className="flex flex-col gap-0.5">
                    <Stars n={v.review.rating} label="company" />
                    {v.review.engineerRating && <Stars n={v.review.engineerRating} label="engineer" />}
                    {v.review.comment && <span className="mt-0.5 font-semibold">“{v.review.comment}”</span>}
                  </span>
                ) : (
                  <span className="font-semibold text-faint">Not rated</span>
                )}
              </dd>
            </div>
            {v.product && <Fact k="Product" v={v.product} />}
            <Fact k="Charges" v={`${inr(v.total)} · paid ${inr(v.paid)}`} />
            {v.customer.area && <Fact k="Area" v={v.customer.area} />}
          </dl>

          {(v.problem || v.workDone) && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Text title="Problem" body={v.problem} />
              <Text title="Work done" body={v.workDone} />
            </div>
          )}

          {!!v.materials.length && (
            <section>
              <p className={kick}>Material used</p>
              <ul className="divide-y divide-line border-y border-line">
                {v.materials.map((m, i) => (
                  <li key={i} className="flex items-center justify-between gap-3 py-2.5 text-[14px]">
                    <span className="min-w-0 break-words">{m.name}</span>
                    <b className="shrink-0 font-extrabold tabular-nums">{qty(m.qty)} {m.unit}</b>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {!!v.photos.length && (
            <section>
              <p className={kick}>Photos · {v.photos.length}</p>
              <PhotoGrid photos={v.photos} />
            </section>
          )}

          {!!signs.length && (
            <section>
              <p className={kick}>Signatures</p>
              <div className="flex flex-wrap gap-4">
                {signs.map(([label, sig]) => (
                  <figure key={label} className="w-36">
                    <a href={sig.url} target="_blank" rel="noreferrer" className="grid h-20 place-items-center rounded-xl border border-line bg-white p-1.5">
                      <img src={sig.url} alt={`${label}${sig.name ? ` of ${sig.name}` : ''}`} className="max-h-full max-w-full object-contain" />
                    </a>
                    <figcaption className="mt-1 text-xs text-dim">{label}{sig.name ? ` · ${sig.name}` : ''}</figcaption>
                  </figure>
                ))}
              </div>
            </section>
          )}

          {v.chat && (
            <Fold open={chat} onToggle={() => setChat((o) => !o)} title="Ticket chat" extra={`${v.chat.count} message${v.chat.count === 1 ? '' : 's'}`}>
              <ol className="space-y-2.5 border-l-2 border-line pl-4">
                {v.chat.messages.map((m) => (
                  <li key={m.id} className="text-[13px]">
                    <p className="text-xs text-faint"><b className="font-bold text-fg">{m.by}</b> · {fmtDateTime(m.at)}</p>
                    {m.text && <p className="whitespace-pre-wrap break-words">{m.text}</p>}
                    {m.kind === 'voice' && <p className="inline-flex items-center gap-1 text-dim"><Mic className="h-3.5 w-3.5" aria-hidden /> Voice message</p>}
                    {m.kind === 'attachment' && <p className="inline-flex items-center gap-1 text-dim"><Paperclip className="h-3.5 w-3.5" aria-hidden /> {m.files > 1 ? `${m.files} attachments` : 'Attachment'}</p>}
                  </li>
                ))}
              </ol>
            </Fold>
          )}

          <Fold open={timeline} onToggle={() => setTimeline((o) => !o)} title="Timeline" extra={String(v.timeline.length)}>
            <ol className="space-y-2.5 border-l-2 border-line pl-4">
              {v.timeline.map((h, i) => (
                <li key={i} className="text-[13px]">
                  <p className="text-xs text-faint"><b className="font-bold text-fg">{fmtDateTime(h.at)}</b>{h.byName ? ` · ${h.byName}` : ''}</p>
                  {h.from !== h.to && <p className="font-semibold">{h.from ? `${h.from} → ${h.to}` : h.to}</p>}
                  {h.note && <p className={h.from === h.to ? '' : 'text-dim'}>{h.note}</p>}
                </li>
              ))}
            </ol>
          </Fold>
        </div>
      )}
    </Dialog>
  )
}

/** A labelled value that wraps (long product names, two engineers). */
function Fact({ k, v }: { k: string; v?: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-bold uppercase tracking-wider text-faint">{k}</dt>
      <dd className="mt-1 break-words text-[14px] font-semibold">{v || <span className="text-faint">—</span>}</dd>
    </div>
  )
}

/** "★★★★☆ engineer" */
function Stars({ n, label }: { n: number; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5" aria-label={`${label} rated ${n} out of 5`}>
      <span className="inline-flex" aria-hidden>
        {[1, 2, 3, 4, 5].map((i) => <Star key={i} className={cn('h-3.5 w-3.5', i <= n ? 'fill-[#f5a623] text-[#f5a623]' : 'text-faint')} />)}
      </span>
      <b className="font-bold">{label}</b>
    </span>
  )
}

function Text({ title, body }: { title: string; body: string }) {
  return (
    <div>
      <p className={kick}>{title}</p>
      <p className="whitespace-pre-wrap text-[13.5px]">{body || <span className="text-faint">Not written</span>}</p>
    </div>
  )
}

function Fold({ open, onToggle, title, extra, children }: { open: boolean; onToggle: () => void; title: string; extra: string; children: React.ReactNode }) {
  return (
    <section>
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex min-h-9 items-center gap-1.5 text-[14px] font-extrabold hover:text-accent">
        {open ? <ChevronDown className="h-4 w-4" aria-hidden /> : <ChevronRight className="h-4 w-4" aria-hidden />}
        {title} <span className="font-semibold text-dim">· {extra}</span>
      </button>
      {open && <div className="mt-2">{children}</div>}
    </section>
  )
}
