import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ChevronDown, ChevronUp, FileText, Star } from 'lucide-react'
import { get } from '@/lib/api'
import { SERVICE_COLOR } from '@/lib/types'
import { fmtDateTime, inr } from '@/lib/utils'
import { buttonClass, Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Badge, ErrorState, KV, SkeletonRows } from '@/components/ui/misc'
import { PhotoGrid, TimeTiles } from './JobBits'
import { qty, timeTiles, VISIT_MODE, type PastVisit } from './ops'

/** An earlier visit of the customer, opened from Customer history on a ticket. */
export function PastVisitDialog({ serviceId, visitId, onClose }: { serviceId: string; visitId: string; onClose: () => void }) {
  const [timeline, setTimeline] = useState(false)
  const q = useQuery({ queryKey: ['service', serviceId, 'visit', visitId], queryFn: () => get<PastVisit>(`/services/${serviceId}/visits/${visitId}`) })
  const v = q.data
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={v ? `Past visit #${v.ticketNo}` : 'Past visit'}
      description={v ? [v.customer.name, v.branch].filter(Boolean).join(' · ') : undefined}
      className="max-w-2xl"
      footer={
        <>
          {v?.report && <Link to={v.report.path} target="_blank" className={buttonClass({ variant: 'secondary' })}><FileText className="h-4 w-4" /> Open the full service report</Link>}
          <Link to={`/services/${visitId}`} className={buttonClass({ variant: 'ghost' })}>Open ticket</Link>
          <Button onClick={onClose}>Close</Button>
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
            <Badge tone="accent">#{v.ticketNo}</Badge>
            {v.issueType && <Badge>{v.issueType}</Badge>}
            <Badge color={SERVICE_COLOR[v.status]}>{v.status}</Badge>
            <Badge>{VISIT_MODE[v.visitMode]}</Badge>
            {v.rating && <span className="inline-flex items-center gap-0.5 text-xs font-bold text-[#c98a12]"><Star className="h-3.5 w-3.5 fill-current" /> {v.rating}/5</span>}
          </div>
          <TimeTiles tiles={timeTiles(v.times)} />
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            <KV k="Engineer" v={v.engineer} />
            <KV k="Helper" v={v.helper} />
            <KV k="Created by" v={v.createdBy} />
            <KV k="Total" v={inr(v.total)} />
            <KV k="Paid" v={inr(v.paid)} />
            <KV k="Area" v={v.customer.area} />
          </dl>
          <Section title="Problem">{v.problem || <span className="text-faint">Not written</span>}</Section>
          <Section title="Work done">{v.workDone || <span className="text-faint">Not written</span>}</Section>
          {!!v.materials.length && <Section title="Material used">{v.materials.map((m) => `${m.name} × ${qty(m.qty)} ${m.unit}`).join(', ')}</Section>}
          {!!v.photos.length && (
            <div>
              <p className="mb-2 text-xs font-bold uppercase tracking-wider text-faint">Photos · {v.photos.length}</p>
              <PhotoGrid photos={v.photos} />
            </div>
          )}
          <div>
            <button type="button" className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-faint hover:text-fg" onClick={() => setTimeline((o) => !o)} aria-expanded={timeline}>
              Timeline ({v.timeline.length}) {timeline ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>
            {timeline && (
              <ol className="mt-2 space-y-2 border-l-2 border-line pl-4">
                {v.timeline.map((h, i) => (
                  <li key={i} className="text-[13px]">
                    {h.from !== h.to && <b>{h.from ? `${h.from} → ${h.to}` : h.to}</b>}
                    {h.note && <p className={h.from === h.to ? '' : 'text-dim'}>{h.note}</p>}
                    <p className="text-xs text-faint">{h.byName} · {fmtDateTime(h.at)}</p>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
      )}
    </Dialog>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="mb-1 text-xs font-bold uppercase tracking-wider text-faint">{title}</p>
      <p className="whitespace-pre-wrap text-[13.5px]">{children}</p>
    </div>
  )
}
