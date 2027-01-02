import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { FilePlus2, FileSignature, RotateCcw, Undo2 } from 'lucide-react'
import { get, post, qs } from '@/lib/api'
import { fmtBytes } from '@/lib/files'
import { fmtDateTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Sheet } from '@/components/ui/dialog'
import { Badge, Skeleton } from '@/components/ui/misc'
import { errMsg } from '../../shared'
import { Detail } from '../ui'
import { useReturnFocus } from '../util'
import { AckDialog } from './AckDialog'
import { InspectionView } from './Inspection'
import { ReturnDialog } from './ReturnDialog'
import { approvalBlock, useMe } from './approval'
import { ReturnReview } from './ReturnReview'
import type { Acknowledgement, Assignment, FileMeta } from './types'
import { AssignmentBadge, BlockedLink, Callout, Facts, OpenButton, RETURN_UNDER_REPAIR, SheetProblem } from './ui'
import { filePath, fmtDay, formPath, useAssetMeta, useOpenLink, useSingle, who } from './util'

type Dlg = 'ack-handover' | 'ack-return' | 'return' | 'review' | null

/** Files of an assignment (photographs, signed copies): metadata only, each opened through the audited opener when its button is pressed. */
function FileRows({ label, assetId, files, opener }: { label: string; assetId: string; files: FileMeta[]; opener: ReturnType<typeof useOpenLink> }) {
  if (!files.length) return null
  return (
    <ul className="space-y-1" aria-label={label}>
      {files.map((f) => (
        <li key={f.id} className="flex items-center gap-2 rounded-xl border border-line px-3 py-1.5">
          <span className="min-w-0 flex-1">
            <b className="block truncate text-[13px]">{f.name}</b>
            <small className="text-xs text-faint">{fmtBytes(f.size)}</small>
          </span>
          <OpenButton busy={opener.busy === f.id} onClick={() => void opener.open(f.id, filePath(assetId, f.id), f.name)} label={`Open ${f.name}`}>Open</OpenButton>
        </li>
      ))}
    </ul>
  )
}

/** What an acknowledgment says, in words: with a signed copy, or WITHOUT one and why. */
function AckText({ ack, form }: { ack: Acknowledgement; form: string }) {
  if (!ack.acknowledged) return <Badge tone="warn">Not yet acknowledged</Badge>
  return (
    <p className="text-[13px]">
      <Badge tone={ack.mode === 'signed_copy' ? 'ok' : 'warn'}>{ack.mode === 'signed_copy' ? 'Acknowledged with a signed copy' : 'Acknowledged WITHOUT a signed copy'}</Badge>
      <span className="mt-1 block text-xs text-dim">The {form} was recorded {fmtDateTime(ack.at)}{ack.by ? ` by ${ack.by.name}` : ''}.{ack.note ? ` Note: ${ack.note}` : ''}</span>
    </p>
  )
}

/**
 * One assignment, for HR (used on the Asset Assignment and the Asset Returns pages): what was handed over, the handover form (open it, make it again,
 * record the employee's acknowledgment), and, once the asset is coming back, the inspection, the approval and the return form. Employees have no asset
 * page: HR prints each form, gets it signed and records it here. Files open through the audited opener, in a new tab, only when pressed.
 */
export function AssignmentSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient()
  useReturnFocus()
  const me = useMe()
  const opener = useOpenLink()
  const meta = useAssetMeta().data
  const [dialog, setDialog] = useState<Dlg>(null)
  const q = useQuery({ queryKey: ['hrms', 'assets', 'assignment', id], queryFn: () => get<Assignment>(`/hrms/assets/assignments/${id}`), retry: false })
  const a = q.data
  const done = () => qc.invalidateQueries({ queryKey: ['hrms'] })
  const again = useMutation({
    mutationFn: (stage: 'handover' | 'return') => post<Assignment>(`/hrms/assets/assignments/${id}/handover${qs({ stage })}`),
    onSuccess: (r, stage) => {
      toast.success(`The ${stage} form was made again${r.form?.version ? ` (version ${r.form.version})` : ''}. Open it to print.`)
      done()
    },
    onError: errMsg,
  })
  const makeAgain = useSingle(again.mutateAsync)
  const purpose = meta?.options.filePurpose || 'hr.asset'
  const underRepair = a?.status === 'active' && a.asset.status === 'under_repair'
  const blocked = a?.return && a.status === 'return_pending' ? approvalBlock(a, me) : null

  return (
    <>
      <Sheet
        open
        className="wrap-anywhere"
        onOpenChange={(o) => !o && !dialog && onClose()}
        title={a ? `${a.asset.tag}: ${a.asset.name || ''}` : 'Assignment'}
        description={a ? `${who(a.employee)} · ${a.status === 'closed' ? 'returned' : a.status === 'return_pending' ? 'return waiting for approval' : 'with the employee'}` : q.error ? undefined : 'Loading the assignment'}
      >
        {q.error ? (
          <SheetProblem error={q.error} what="that assignment" onRetry={q.refetch} />
        ) : !a ? (
          <div className="space-y-3" aria-busy="true" aria-label="Loading the assignment"><Skeleton className="h-8" /><Skeleton className="h-40" /><Skeleton className="h-32" /></div>
        ) : (
          <div className="space-y-5">
            {opener.blocked && <BlockedLink link={opener.blocked} onClose={opener.clearBlocked} />}
            <div className="flex flex-wrap items-center gap-1.5">
              <AssignmentBadge a={a} />
              {a.overdue && <Badge tone="bad">Overdue for return</Badge>}
              {a.repairId && <Link to={`/hrms/assets/repairs?repair=${a.repairId}`} className="inline-flex"><Badge tone="info">A repair was opened: see it</Badge></Link>}
            </div>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Actions">
              {a.status === 'active' && <Button size="sm" className="min-h-9" onClick={() => setDialog('return')} disabled={underRepair} aria-describedby={underRepair ? 'return-under-repair' : undefined}><Undo2 className="h-4 w-4" aria-hidden /> Record the return</Button>}
              {a.status === 'return_pending' && <Button size="sm" className="min-h-9" onClick={() => setDialog('review')}>Review and approve</Button>}
              <Link to={`/hrms/assets/inventory?asset=${a.asset.id}`} className="inline-flex min-h-9 items-center rounded-full px-3 text-xs font-bold text-accent hover:bg-hover">Open the asset</Link>
              {a.employee && <Link to={`/hrms/employees/${a.employee.id}`} className="inline-flex min-h-9 items-center rounded-full px-3 text-xs font-bold text-accent hover:bg-hover">Open the employee</Link>}
            </div>
            {a.status === 'return_pending' && blocked && <Callout tone="warn" role="status">{blocked}</Callout>}
            {underRepair && <Callout tone="warn"><span id="return-under-repair">{RETURN_UNDER_REPAIR}</span></Callout>}

            <section aria-label="What was handed over">
              <h3 className="mb-1.5 text-xs font-extrabold uppercase tracking-wider text-faint">Handover</h3>
              <Facts>
                <Detail label="Employee">{who(a.employee)}</Detail>
                <Detail label="Given on">{fmtDay(a.assignedOn)}{a.assignedBy ? ` by ${a.assignedBy.name}` : ''}</Detail>
                <Detail label="Condition at handover">{a.conditionOutLabel}</Detail>
                <Detail label="Expected return">{a.expectedReturn ? fmtDay(a.expectedReturn) : 'Not set'}</Detail>
                <Detail label="Accessories handed over">{a.accessoriesOut.length ? a.accessoriesOut.join(', ') : 'None'}</Detail>
                <Detail label="Serial number">{a.asset.serial || '—'}</Detail>
              </Facts>
              {a.note && <p className="mt-2 whitespace-pre-line wrap-anywhere rounded-xl bg-s2 px-3 py-2 text-[13px]">{a.note}</p>}
              {a.files && <div className="mt-2"><FileRows label="Photographs at handover" assetId={a.asset.id} files={a.files.photosOut} opener={opener} /></div>}
            </section>

            <FormSection a={a} stage="handover" opener={opener} again={() => makeAgain('handover')} making={again.isPending && again.variables === 'handover'} onAck={() => setDialog('ack-handover')} scan={a.files?.signedCopy || null} />

            {a.return && (
              <section aria-label="The return">
                <h3 className="mb-1.5 text-xs font-extrabold uppercase tracking-wider text-faint">Return</h3>
                <InspectionView a={a} r={a.return} />
                {a.files && <div className="mt-2"><FileRows label="Photographs at return" assetId={a.asset.id} files={a.files.photosIn} opener={opener} /></div>}
              </section>
            )}
            {a.return && (
              <FormSection a={a} stage="return" opener={opener} again={() => makeAgain('return')} making={again.isPending && again.variables === 'return'} onAck={() => setDialog('ack-return')} scan={a.files?.returnSignedCopy || null} />
            )}

            {a.rejections.length > 0 && (
              <section aria-label="Returns sent back">
                <h3 className="mb-1.5 text-xs font-extrabold uppercase tracking-wider text-faint">Returns that were sent back ({a.rejections.length})</h3>
                <ul className="space-y-2">
                  {a.rejections.map((x, i) => (
                    <li key={x.at} className="rounded-xl border border-line px-3 py-2 text-[13px]">
                      <b className="block">Sent back {fmtDateTime(x.at)}{x.by ? ` by ${x.by.name}` : ''}</b>
                      <span className="block text-dim">Reason: {x.reason || '—'}</span>
                      {x.inspection && (
                        <span className="mt-1 block text-xs text-dim">
                          It had been recorded by {who(x.recordedBy, '—')}: {x.inspection.conditionInLabel || 'reported missing'}{x.inspection.missing.length ? `, not given back: ${x.inspection.missing.join(', ')}` : ''}{x.inspection.damaged.length ? `, damaged: ${x.inspection.damaged.join(', ')}` : ''}; proposed: {x.inspection.outcomeLabel}.{x.inspection.note ? ` Note: ${x.inspection.note}` : ''}
                        </span>
                      )}
                      {a.files?.rejected?.[i] && (a.files.rejected[i].photosIn.length > 0 || a.files.rejected[i].signedCopy) && (
                        <div className="mt-1.5 space-y-1">
                          <FileRows label={`Files of the return sent back ${fmtDateTime(x.at)}`} assetId={a.asset.id} files={[...a.files.rejected[i].photosIn, ...(a.files.rejected[i].signedCopy ? [a.files.rejected[i].signedCopy!] : [])]} opener={opener} />
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}
      </Sheet>
      {a && dialog === 'ack-handover' && <AckDialog assignment={a} stage="handover" purpose={purpose} onClose={() => setDialog(null)} onDone={() => setDialog(null)} />}
      {a && dialog === 'ack-return' && <AckDialog assignment={a} stage="return" purpose={purpose} onClose={() => setDialog(null)} onDone={() => setDialog(null)} />}
      {a && dialog === 'return' && <ReturnDialog assignment={a} onClose={() => setDialog(null)} onDone={() => setDialog(null)} />}
      {a && a.return && dialog === 'review' && <ReturnReview assignment={a} onClose={() => setDialog(null)} onDone={() => setDialog(null)} />}
    </>
  )
}

/** The handover form or the return form: open the PDF, make it again, and record the employee's acknowledgment (a signed copy, or without one). */
function FormSection({ a, stage, opener, again, making, onAck, scan }: {
  a: Assignment
  stage: 'handover' | 'return'
  opener: ReturnType<typeof useOpenLink>
  again: () => void
  making: boolean
  onAck: () => void
  scan: FileMeta | null
}) {
  const handover = stage === 'handover'
  const stored = handover ? a.handover.formStored : Boolean(a.return?.formStored)
  const ack = handover ? a.acknowledgement : a.return!.acknowledgement
  const form = handover ? 'handover form' : 'return form'
  return (
    <section aria-label={`The ${form}`}>
      <h3 className="mb-1.5 text-xs font-extrabold uppercase tracking-wider text-faint">{handover ? 'Handover form' : 'Return form'} and acknowledgment</h3>
      <div className="space-y-2.5 rounded-2xl border border-line p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          {stored ? (
            <OpenButton busy={opener.busy === `${a.id}:${stage}`} onClick={() => void opener.open(`${a.id}:${stage}`, formPath(a.id, stage), `The ${form} of ${a.asset.tag}`)} label={`Open the ${form} (PDF)`}>Open the {form} (PDF)</OpenButton>
          ) : (
            <Badge tone="warn">The {form} was not made</Badge>
          )}
          <Button size="sm" variant="secondary" className="min-h-9" loading={making} onClick={again}><RotateCcw className="h-4 w-4" aria-hidden /> Make it again</Button>
        </div>
        <p className="text-xs text-faint">The terms printed on the form are generic wording, not legal advice: the company’s adviser should review them, or write the company’s own in the Asset Dashboard settings. Opening it is recorded.</p>
        <AckText ack={ack} form={form} />
        {ack.acknowledged && ack.hasScan && scan && <FileRows label={`Signed copy of the ${form}`} assetId={a.asset.id} files={[scan]} opener={opener} />}
        {!ack.acknowledged && (
          <>
            <Button size="sm" className="min-h-9" onClick={onAck}><FileSignature className="h-4 w-4" aria-hidden /> Record the employee’s acknowledgment</Button>
            <p className="text-xs text-faint">The employee has no asset page. Print the {form}, get it signed, then upload the signed copy here, or record it without one and say why.</p>
          </>
        )}
        {!stored && !ack.acknowledged && <p className="flex items-center gap-1 text-xs text-dim"><FilePlus2 className="h-3.5 w-3.5" aria-hidden /> Make the form again before printing it.</p>}
      </div>
    </section>
  )
}
