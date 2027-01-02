import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { Ban, CheckCircle2, PlayCircle, Repeat2 } from 'lucide-react'
import { get } from '@/lib/api'
import { fmtDateTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Sheet } from '@/components/ui/dialog'
import { Badge, Skeleton } from '@/components/ui/misc'
import { Detail } from '../ui'
import { useReturnFocus } from '../util'
import { CancelRepairDialog, CompleteRepairDialog, ReplacementDialog, StartRepairDialog } from './RepairDialogs'
import type { Repair } from './types'
import { Callout, Facts, RepairBadge, SheetProblem } from './ui'
import { fmtDay, rupees, who } from './util'

type Dlg = 'start' | 'replacement' | 'complete' | 'cancel' | null

/** One repair, for HR: what is wrong, who is repairing it, the warranty and the cost, and what can be done next (start, replacement, complete, cancel). */
export function RepairSheet({ id, onClose }: { id: string; onClose: () => void }) {
  useReturnFocus()
  const [dialog, setDialog] = useState<Dlg>(null)
  const q = useQuery({ queryKey: ['hrms', 'assets', 'repair', id], queryFn: () => get<Repair>(`/hrms/assets/repairs/${id}`), retry: false })
  const r = q.data
  const canReplace = Boolean(r?.open && r.previousStatus === 'assigned' && r.heldBy && !r.temporaryReplacementAssetId)
  return (
    <>
      <Sheet
        open
        className="wrap-anywhere"
        onOpenChange={(o) => !o && !dialog && onClose()}
        title={r ? `Repair of ${r.asset.tag}` : 'Repair'}
        description={r ? `${r.asset.name || ''} · raised ${fmtDateTime(r.raisedAt)}` : q.error ? undefined : 'Loading the repair'}
      >
        {q.error ? (
          <SheetProblem error={q.error} what="that repair" onRetry={q.refetch} />
        ) : !r ? (
          <div className="space-y-3" aria-busy="true" aria-label="Loading the repair"><Skeleton className="h-8" /><Skeleton className="h-40" /></div>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-1.5">
              <RepairBadge r={r} />
              {r.warrantyService ? <Badge tone="info">Warranty service</Badge> : r.underWarranty ? <Badge tone="neutral">Was under warranty when raised</Badge> : null}
            </div>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Actions">
              {r.status === 'requested' && <Button size="sm" className="min-h-9" onClick={() => setDialog('start')}><PlayCircle className="h-4 w-4" aria-hidden /> Start the repair</Button>}
              {r.status === 'in_repair' && <Button size="sm" className="min-h-9" onClick={() => setDialog('complete')}><CheckCircle2 className="h-4 w-4" aria-hidden /> Complete the repair</Button>}
              {canReplace && <Button size="sm" variant="secondary" className="min-h-9" onClick={() => setDialog('replacement')}><Repeat2 className="h-4 w-4" aria-hidden /> Give a temporary replacement</Button>}
              {r.open && <Button size="sm" variant="ghost" className="min-h-9" onClick={() => setDialog('cancel')}><Ban className="h-4 w-4" aria-hidden /> Cancel the repair</Button>}
              <Link to={`/hrms/assets/inventory?asset=${r.asset.id}`} className="inline-flex min-h-9 items-center rounded-full px-3 text-xs font-bold text-accent hover:bg-hover">Open the asset</Link>
            </div>
            {r.status === 'requested' && <p className="text-xs text-dim">The asset is under repair. Start the repair once a service provider has taken it.</p>}
            <section aria-label="What is wrong">
              <h3 className="mb-1.5 text-xs font-extrabold uppercase tracking-wider text-faint">The problem</h3>
              <p className="whitespace-pre-line wrap-anywhere rounded-xl bg-s2 px-3 py-2 text-[13.5px]">{r.issue}</p>
            </section>
            <section aria-label="Details">
              <h3 className="mb-1.5 text-xs font-extrabold uppercase tracking-wider text-faint">Details</h3>
              <Facts>
                <Detail label="Asset">{r.asset.tag}: {r.asset.name}</Detail>
                <Detail label="It was">{r.previousStatusLabel}{r.heldBy ? `, held by ${who(r.heldBy)}` : ''}</Detail>
                <Detail label="Raised">{fmtDateTime(r.raisedAt)}{r.raisedBy ? ` by ${r.raisedBy.name}` : ''}</Detail>
                <Detail label="Service provider">{r.provider || 'Not set yet'}</Detail>
                <Detail label="Started">{r.startedAt ? fmtDateTime(r.startedAt) : 'Not started'}</Detail>
                <Detail label="Expected back">{r.expectedBack ? fmtDay(r.expectedBack) : 'Not set'}</Detail>
                {r.status === 'completed' && (
                  <>
                    <Detail label="Completed">{fmtDateTime(r.completedAt)}{r.completedBy ? ` by ${r.completedBy.name}` : ''}</Detail>
                    <Detail label="Condition after">{r.conditionAfter ? r.conditionAfter.charAt(0).toUpperCase() + r.conditionAfter.slice(1) : '—'}</Detail>
                    <Detail label="Cost">{r.costPaise === null ? 'Not recorded' : rupees(r.costPaise)}</Detail>
                    <Detail label="Given back to">{r.returnedTo ? who(r.returnedTo) : 'Available stock'}</Detail>
                  </>
                )}
                {r.status === 'cancelled' && <Detail label="Cancelled">{fmtDateTime(r.cancelledAt)}: {r.cancelReason}</Detail>}
              </Facts>
              {r.note && <p className="mt-2 whitespace-pre-line wrap-anywhere rounded-xl bg-s2 px-3 py-2 text-[13px]">{r.note}</p>}
            </section>
            {(r.temporaryReplacementAssetId || r.temporaryAssignmentId) && (
              <Callout title="A temporary replacement was given">
                {r.temporaryAssignmentId && <Link className="font-bold text-accent underline" to={`/hrms/assets/assignments?assignment=${r.temporaryAssignmentId}`}>Open the replacement’s assignment</Link>}
                {r.temporaryReplacementAssetId && <> · <Link className="font-bold text-accent underline" to={`/hrms/assets/inventory?asset=${r.temporaryReplacementAssetId}`}>Open the replacement asset</Link></>}
                <span className="mt-1 block">When the repaired asset is given back, the replacement is returned separately, on Asset Returns.</span>
              </Callout>
            )}
            {r.assignmentId && r.open && <p className="text-xs text-dim"><Link className="font-bold text-accent underline" to={`/hrms/assets/assignments?assignment=${r.assignmentId}`}>Open the assignment</Link> the asset stays on while it is away.</p>}
          </div>
        )}
      </Sheet>
      {r && dialog === 'start' && <StartRepairDialog repair={r} onClose={() => setDialog(null)} onDone={() => setDialog(null)} />}
      {r && dialog === 'replacement' && <ReplacementDialog repair={r} onClose={() => setDialog(null)} onDone={() => setDialog(null)} />}
      {r && dialog === 'complete' && <CompleteRepairDialog repair={r} onClose={() => setDialog(null)} onDone={() => setDialog(null)} />}
      {r && dialog === 'cancel' && <CancelRepairDialog repair={r} onClose={() => setDialog(null)} onDone={() => setDialog(null)} />}
    </>
  )
}
