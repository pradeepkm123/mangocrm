import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Link } from 'react-router-dom'
import { post } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Segmented, Select, Textarea } from '@/components/ui/form'
import { useServerErrors } from '../../hr/ui'
import { useReturnFocus } from '../util'
import type { Assignment } from './types'
import { InspectionView } from './Inspection'
import { approvalBlock, useMe } from './approval'
import { Callout, SEG_TOUCH } from './ui'
import { useAssetMeta, who } from './util'

type Mode = 'approve' | 'reject'

/**
 * A returned asset waiting for approval: the inspection beside the handover condition, then approve (the approver may change the outcome, and
 * must say why when they do) or send it back with a reason (the assignment is active again and the inspection stays on record with the rejection).
 */
export function ReturnReview({ assignment: a, onClose, onDone }: { assignment: Assignment; onClose: () => void; onDone: (a: Assignment) => void }) {
  const qc = useQueryClient()
  useReturnFocus()
  const me = useMe()
  const options = useAssetMeta().data?.options
  const { errors, onError, clear } = useServerErrors()
  const r = a.return!
  const [mode, setMode] = useState<Mode>('approve')
  const [outcome, setOutcome] = useState(r.outcome)
  const [note, setNote] = useState('')
  const [reason, setReason] = useState('')
  const [local, setLocal] = useState<Record<string, string>>({})
  const blocked = approvalBlock(a, me)
  const changed = outcome !== r.outcome
  const damaged = r.conditionIn === 'damaged' || r.damaged.length > 0
  const mismatch = r.serialVerified === false
  const noteNeeded = changed || mismatch
  // The same rule as the server's: more letters when the approver changes the outcome, fewer when only the serial number did not match.
  const noteMin = changed ? options?.limits.approvalNoteChanged ?? 1 : mismatch ? options?.limits.approvalNoteMismatch ?? 1 : 0

  const approve = useMutation({
    mutationFn: () => post<Assignment>(`/hrms/assets/assignments/${a.id}/approve-return`, { ...(changed ? { outcome } : {}), ...(note.trim() ? { note: note.trim() } : {}) }),
    onSuccess: (x) => {
      toast.success(`Approved the return of ${x.asset.tag}. It is now ${x.assetStatus?.label.toLowerCase() || 'updated'}.${x.repairId ? ' A repair request was opened: see Repair & Maintenance.' : ''}`, { duration: 7000 })
      qc.invalidateQueries({ queryKey: ['hrms'] })
      onDone(x)
    },
    onError,
  })
  const reject = useMutation({
    mutationFn: () => post<Assignment>(`/hrms/assets/assignments/${a.id}/reject-return`, { reason: reason.trim() }),
    onSuccess: (x) => {
      toast.success(`Sent the return of ${x.asset.tag} back. The asset is with the employee again, and the inspection stays on record.`, { duration: 7000 })
      qc.invalidateQueries({ queryKey: ['hrms'] })
      onDone(x)
    },
    onError,
  })

  const submit = () => {
    clear()
    const bad: Record<string, string> = {}
    if (mode === 'approve') {
      if (noteNeeded && note.trim().length < noteMin) bad.note = changed ? `You are changing the outcome from “${r.outcomeLabel}”: say why, in at least ${noteMin} letters` : `The serial number did not match: say why you approve this return, in at least ${noteMin} letters`
      if (outcome === 'available' && damaged) bad.outcome = 'A damaged asset cannot go straight back to available stock: choose repair, quarantine or retire'
    } else if (reason.trim().length < 3) bad.reason = 'Say why the return is sent back'
    setLocal(bad)
    if (Object.keys(bad).length) return
    if (mode === 'approve') approve.mutate()
    else reject.mutate()
  }
  const err = (k: string) => local[k] || errors[k]

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      className="wrap-anywhere max-w-2xl"
      title={`Return of ${a.asset.tag} from ${a.employee?.name || 'the employee'}`}
      description={a.asset.name}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          {mode === 'approve' ? (
            <Button form="review-form" type="submit" loading={approve.isPending} disabled={Boolean(blocked)} aria-describedby={blocked ? 'review-block' : undefined}>Approve the return</Button>
          ) : (
            <Button form="review-form" type="submit" variant="danger" loading={reject.isPending}>Send the return back</Button>
          )}
        </>
      }
    >
      <form id="review-form" className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); submit() }}>
        <InspectionView a={a} r={r} />
        <Callout title="Two people are needed" tone={blocked ? 'warn' : 'info'}>
          One person records the return and another approves it. The approver is not {a.return?.recordedBy ? <b>{a.return.recordedBy.name}</b> : 'the person who recorded it'} (who recorded it), and not {a.employee ? <b>{a.employee.name}</b> : 'the employee'} (who is giving the asset back). The Super Admin may approve any return.
        </Callout>
        <Segmented
          className={SEG_TOUCH}
          label="What to do with this return"
          value={mode}
          onChange={(m) => { setMode(m); setLocal({}) }}
          options={[{ value: 'approve', label: 'Approve it' }, { value: 'reject', label: 'Send it back' }]}
        />
        {mode === 'approve' ? (
          <>
            {blocked && <Callout tone="warn" role="status"><span id="review-block">{blocked}</span></Callout>}
            <Field label="Where the asset goes" error={err('outcome')} hint={`Proposed by ${who(r.recordedBy, 'the person who recorded it')}: ${r.outcomeLabel}. You may change it, and then you must say why.`}>
              <Select value={outcome} onChange={(e) => { setOutcome(e.target.value); setLocal({}) }} disabled={!options || Boolean(blocked)}>
                {(options?.outcomes || []).map((o) => <option key={o.key} value={o.key} disabled={o.key === 'available' && damaged}>{o.label}{o.key === r.outcome ? ' (proposed)' : ''}{o.key === 'available' && damaged ? ' (not for a damaged asset)' : ''}</option>)}
              </Select>
            </Field>
            {changed && <Callout tone="warn" role="status">You are changing the outcome from “{r.outcomeLabel}”. A note saying why is required (at least {noteMin} letters).</Callout>}
            <Field label={noteNeeded ? 'Note (required)' : 'Note (optional)'} error={err('note')} hint={mismatch && !changed ? 'The serial number did not match, so a note is required.' : `${note.length}/500`}>
              <Textarea rows={3} value={note} maxLength={500} onChange={(e) => { setNote(e.target.value); setLocal({}) }} aria-required={noteNeeded || undefined} disabled={Boolean(blocked)} />
            </Field>
            <p className="text-xs text-faint">
              The asset’s condition becomes the one found ({r.conditionInLabel || 'not inspected'}), the employee stays on record as the last holder{r.outcome === 'repair' || outcome === 'repair' ? ', and a repair request is opened' : ''}. {a.asset.id && <Link className="font-bold text-accent underline" to={`/hrms/assets/inventory?asset=${a.asset.id}`}>Open the asset</Link>}
            </p>
          </>
        ) : (
          <Field label="Why is it sent back?" error={err('reason')} hint={`${reason.length}/300. The asset is with the employee again, and the return can be recorded afresh. What was found stays on record with this.`}>
            <Textarea rows={3} value={reason} maxLength={300} onChange={(e) => { setReason(e.target.value); setLocal({}) }} autoFocus />
          </Field>
        )}
      </form>
    </Dialog>
  )
}
