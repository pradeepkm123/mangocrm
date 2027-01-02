import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ApiError, post } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Checkbox, Field, Textarea } from '@/components/ui/form'
import { useReturnFocus } from '../util'
import type { CaseDetail, Completed, Missing } from './types'
import { Callout } from './ui'
import { isStale, refreshLists, useAsk, useFieldErrors, useSingle, who, words } from './util'

/**
 * "Complete the exit": the last step. It lists what is not done yet; only the Super Admin may close over it, with a reason that is written
 * into the history. Closing switches the person's sign-in off (every device is signed out, nothing is deleted), so the button says so and a
 * question asks again with the name before anything is sent. The server refuses your own account and the last Super Admin, in its own words.
 */
export function CompleteDialog({ c, blockers, own, onClose, onDone, onStale, onRead }: {
  c: CaseDetail
  blockers: Missing[]
  own: boolean
  onClose: () => void
  onDone: () => void
  onStale: (m: string) => void
  /** The case is read again (the list of what is missing changed). */
  onRead: () => void
}) {
  const qc = useQueryClient()
  const ask = useAsk()
  useReturnFocus()
  const { errors, onError, clear } = useFieldErrors()
  const [force, setForce] = useState(false)
  const [reason, setReason] = useState('')
  const [told, setTold] = useState<{ words: string; missing?: Missing[] } | null>(null)
  const [localError, setLocalError] = useState('')
  const name = who(c.employee)
  const shown = told?.missing ?? blockers
  const early = shown.length > 0
  const run = useMutation({
    mutationFn: () => post<Completed>(`/hrms/exits/${c.id}/complete`, early && force ? { force: true, forceReason: reason.trim() } : {}),
    onSuccess: (r) => {
      toast.success(r.forced ? 'The exit was closed early and the sign-in was switched off.' : 'The exit is completed and the sign-in was switched off.')
      refreshLists(qc)
      onDone()
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'EXIT_NOT_READY') {
        const missing = (e.details?.missing as Missing[] | undefined) ?? []
        setTold({ words: e.message, missing })
        onRead()
        return
      }
      if (isStale(e)) return onStale(e.message)
      // A refusal in words (your own account, the last Super Admin): it stays in the dialog, beside the button.
      if (e instanceof ApiError && e.status === 400) return setTold({ words: e.message })
      onError(e)
    },
  })
  const send = useSingle(run.mutateAsync)
  const go = async () => {
    clear()
    setTold(null)
    if (early && !c.can.forceComplete) return
    if (early && force && reason.trim().length < 5) return setLocalError('Say in writing why this is closed before everything is done')
    setLocalError('')
    const { ok } = await ask({
      title: `Switch off ${name}'s sign-in and complete ${c.caseNo}?`,
      body: (
        <>
          <p>This completes the exit of <b className="wrap-anywhere">{name}</b> and switches off their sign-in now: every device is signed out. Nothing is deleted, so their records, history and letters stay.</p>
          {early && <p className="mt-2 font-semibold text-warn">It is closed before everything is done ({shown.length} {shown.length === 1 ? 'thing' : 'things'} gone past), and your reason is written into the history.</p>}
        </>
      ),
      confirm: 'Yes, complete the exit',
      danger: true,
    })
    if (ok) send(undefined)
  }
  const blockedNow = early && !c.can.forceComplete
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      className="max-w-lg wrap-anywhere"
      title="Complete the exit"
      description={`${c.caseNo}: the last step`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="danger" onClick={() => void go()} loading={run.isPending} disabled={own || blockedNow || (early && !force)}>
            Complete the exit and switch off sign-in
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Callout tone="warn" title="This switches off the sign-in">
          Completing the exit closes <b>{name}</b>&apos;s account: they are signed out of every device and cannot sign in again. Nothing is deleted; their records, history and letters stay. Nothing is emailed or texted to them.
        </Callout>
        {own && <Callout tone="bad" role="alert" title="This is your own account">You cannot complete your own exit. Ask another Super Admin.</Callout>}
        {early ? (
          <div className="space-y-3">
            <Callout tone="bad" role={told?.missing ? 'alert' : undefined} title="Not everything is done yet">
              <ul className="mt-1 list-disc space-y-0.5 pl-5" aria-label="What is not done yet">
                {shown.map((m) => <li key={m.key} className="wrap-anywhere">{words(m.label)}</li>)}
              </ul>
            </Callout>
            {c.can.forceComplete ? (
              <div className="space-y-2 rounded-2xl border border-line p-3.5">
                <Checkbox checked={force} onChange={setForce} label="Close it anyway, as the Super Admin" className="min-h-9" />
                <p className="text-xs text-dim">Only the Super Admin can do this. The exit is closed over the things above, and the history records who did it, your reason and what was gone past.</p>
                {force && (
                  <Field label="Why is it closed before everything is done?" error={errors.forceReason || localError} hint={`${reason.length}/300`}>
                    <Textarea rows={3} value={reason} maxLength={300} onChange={(e) => { setReason(e.target.value); setLocalError('') }} autoFocus />
                  </Field>
                )}
              </div>
            ) : (
              <p className="text-[13px] text-dim">Only the Super Admin can close an exit before everything is done. Finish the things above first, then come back.</p>
            )}
          </div>
        ) : (
          <Callout tone="ok" title="Everything is done">The last working day has come, the clearance is complete, both letters are released{c.settlement.registered ? ' and the full and final settlement is closed.' :'. The full and final settlement is not set up in the app yet, so it is not checked here.'}</Callout>
        )}
        {told && !told.missing && <Callout tone="bad" role="alert" title="The exit was not completed">{told.words}</Callout>}
      </div>
    </Dialog>
  )
}
