import { ArrowRight } from 'lucide-react'
import { fmtDateTime } from '@/lib/utils'
import { Badge } from '@/components/ui/misc'
import { Detail } from '../ui'
import type { Assignment, Inspection } from './types'
import { Facts } from './ui'
import { fmtDay, who } from './util'

/** The handover condition beside what was found at return: condition, accessories, serial number, damaged parts, the proposed outcome. */
export function InspectionView({ a, r }: { a: Assignment; r: Inspection }) {
  const c = r.comparison
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-[1fr_auto_1fr] sm:items-center">
        <div className="rounded-xl bg-s2 px-3 py-2">
          <small className="block text-xs text-faint">At handover ({fmtDay(a.assignedOn)})</small>
          <b className="text-[14px]">{a.conditionOutLabel}</b>
        </div>
        <ArrowRight className="mx-auto hidden h-4 w-4 text-faint sm:block" aria-hidden />
        <div className="rounded-xl bg-s2 px-3 py-2">
          <small className="block text-xs text-faint">At return</small>
          <b className="text-[14px]">{r.conditionInLabel || 'Not inspected (reported missing)'}</b>
          {c.change === 'worse' && <Badge tone="bad" className="ml-2">Worse than at handover</Badge>}
          {c.change === 'better' && <Badge tone="ok" className="ml-2">Better than at handover</Badge>}
          {c.change === 'same' && <Badge tone="ok" className="ml-2">Same as at handover</Badge>}
        </div>
      </div>
      <Facts>
        <Detail label="Accessories given back">{r.accessoriesReturned.length ? r.accessoriesReturned.join(', ') : a.accessoriesOut.length ? 'None' : 'None were handed over'}</Detail>
        <Detail label="Not given back">{r.missing.length ? <span className="text-bad">{r.missing.join(', ')}</span> : 'Nothing missing'}</Detail>
        <Detail label="Damaged parts">{r.damaged.length ? <span className="text-bad">{r.damaged.join(', ')}</span> : 'None recorded'}</Detail>
        <Detail label="Serial number">
          {r.serialVerified === null ? 'Not checked' : r.serialVerified ? `Checked: it matches${r.serialSeen ? ` (${r.serialSeen})` : ''}` : <span className="text-bad">Does not match{r.serialSeen ? ` (seen: ${r.serialSeen})` : ''}</span>}
        </Detail>
        <Detail label="Proposed outcome">{r.outcomeLabel}</Detail>
        <Detail label="Photographs at return">{r.photosInCount}</Detail>
        <Detail label="Recorded by">{who(r.recordedBy, '—')}{r.recordedAt ? `, ${fmtDateTime(r.recordedAt)}` : ''}</Detail>
        {r.approvedAt && <Detail label="Approved by">{who(r.approvedBy, '—')}, {fmtDateTime(r.approvedAt)}</Detail>}
      </Facts>
      {r.note && <p className="whitespace-pre-line wrap-anywhere rounded-xl bg-s2 px-3 py-2 text-[13px]"><b className="block text-xs text-faint">Inspection note</b>{r.note}</p>}
      {r.approvalNote && <p className="whitespace-pre-line wrap-anywhere rounded-xl bg-s2 px-3 py-2 text-[13px]"><b className="block text-xs text-faint">Approval note</b>{r.approvalNote}</p>}
    </div>
  )
}
