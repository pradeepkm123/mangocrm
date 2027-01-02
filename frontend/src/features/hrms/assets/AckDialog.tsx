import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { post } from '@/lib/api'
import type { FileRef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Segmented, Textarea } from '@/components/ui/form'
import { useServerErrors } from '../../hr/ui'
import { useReturnFocus } from '../util'
import type { Assignment } from './types'
import { ScanPicker } from './pickers'
import { Callout, SEG_TOUCH } from './ui'
import { who } from './util'

type Mode = 'scan' | 'note'

/**
 * Record that the employee acknowledged the printed handover form (or return form): HR uploads the signed scan, or records it WITHOUT a scan
 * and says why. The page says plainly which was chosen, because the record says so for good: it can be recorded once and is not overwritten.
 */
export function AckDialog({ assignment, stage, purpose, onClose, onDone }: { assignment: Assignment; stage: 'handover' | 'return'; purpose: string; onClose: () => void; onDone: (a: Assignment) => void }) {
  const qc = useQueryClient()
  useReturnFocus()
  const { errors, onError, clear } = useServerErrors()
  const [mode, setMode] = useState<Mode>('scan')
  const [scan, setScan] = useState<FileRef | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [local, setLocal] = useState<Record<string, string>>({})
  const form = stage === 'return' ? 'return form' : 'handover form'
  const name = who(assignment.employee, 'the employee')

  const save = useMutation({
    mutationFn: () => post<Assignment>(`/hrms/assets/assignments/${assignment.id}/acknowledge`, {
      stage,
      ...(mode === 'scan' && scan ? { fileId: scan.id } : {}),
      ...(note.trim() ? { note: note.trim() } : {}),
    }),
    onSuccess: (a) => {
      toast.success(mode === 'scan' ? `Recorded the signed ${form} of ${a.asset.tag} from ${name}` : `Recorded that ${name} acknowledged the ${form} of ${a.asset.tag}, WITHOUT a signed copy`)
      qc.invalidateQueries({ queryKey: ['hrms'] })
      onDone(a)
    },
    onError,
  })
  const submit = () => {
    clear()
    const bad: Record<string, string> = {}
    if (mode === 'scan' && !scan) bad.file = 'Choose the signed copy, or record it without one'
    if (mode === 'note' && note.trim().length < 3) bad.note = 'Say why there is no signed copy, for example that the employee is on leave and will sign on return'
    setLocal(bad)
    if (!Object.keys(bad).length) save.mutate()
  }
  const err = (k: string) => local[k] || errors[k] || (k === 'file' ? errors.fileId : undefined)

  return (
    <Dialog
      open
      className="wrap-anywhere"
      onOpenChange={(o) => !o && onClose()}
      title={`Acknowledgment of the ${form}`}
      description={`${assignment.asset.tag}: ${assignment.asset.name || ''} · ${name}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button form="ack-form" type="submit" loading={save.isPending} disabled={busy}>{busy ? 'Uploading…' : mode === 'scan' ? 'Record with the signed copy' : 'Record without a signed copy'}</Button>
        </>
      }
    >
      <form id="ack-form" className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); submit() }}>
        <p className="text-[13px] text-dim">The employee has no asset page. HR prints the {form}, the employee signs it, and HR records that here. Choose how you are recording it.</p>
        <Segmented
          className={SEG_TOUCH}
          label="How the acknowledgment is recorded"
          value={mode}
          onChange={(m) => { setMode(m); setLocal({}) }}
          options={[{ value: 'scan', label: 'Upload the signed copy' }, { value: 'note', label: 'Record without a scan' }]}
        />
        {mode === 'scan' ? (
          <>
            <Field label="The signed copy" error={err('file')}>
              <ScanPicker label="Choose the signed copy of the form" purpose={purpose} value={scan} onChange={(f) => { setScan(f); setLocal({}) }} onBusy={setBusy} />
            </Field>
            <Field label="Note (optional)" error={err('note')}>
              <Textarea rows={2} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
            </Field>
            <Callout>It will be recorded as acknowledged <b>with a signed copy</b>. The copy is confidential and opens only from the assignment, through a link that lasts a few minutes.</Callout>
          </>
        ) : (
          <>
            <Field label="Why is there no signed copy?" error={err('note')} hint={`${note.length}/500`}>
              <Textarea rows={3} value={note} maxLength={500} onChange={(e) => { setNote(e.target.value); setLocal({}) }} autoFocus />
            </Field>
            <Callout tone="warn" title="Recorded WITHOUT a signed copy">
              The record will say that {name} acknowledged the {form} without a signed copy, with your note and your name. It is recorded once and cannot be changed afterwards.
            </Callout>
          </>
        )}
      </form>
    </Dialog>
  )
}
