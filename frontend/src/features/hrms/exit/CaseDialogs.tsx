import { useState, type ReactNode } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { post } from '@/lib/api'
import { addDays, ymd } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Input, Textarea } from '@/components/ui/form'
import { useReturnFocus } from '../util'
import type { CaseDetail } from './types'
import { Callout } from './ui'
import { fmtDay, isStale, refreshLists, useExitMeta, useFieldErrors, useMe, useSingle } from './util'

/** Today in India as the server says it (the date boxes only offer days from here; the server checks them again). */
const useToday = () => useExitMeta().data?.today ?? ymd()

type Props = { c: CaseDetail; onClose: () => void; onDone: (c: CaseDetail) => void; onStale: (message: string) => void }

/**
 * One step of the life of a case in a small form: the words above, the fields, the server's answer (the case as it is now). A refusal because
 * someone else changed the case first (409) is handed up so the panel reads the case again and shows the state it is in now; any other refusal
 * stays beside the field it is about.
 */
function ActionDialog({ c, title, description, submit, danger, path, body, check, said, onClose, onDone, onStale, children }: Props & {
  title: string
  description: string
  submit: string
  danger?: boolean
  path: string
  body: () => Record<string, unknown>
  check: () => Record<string, string>
  said: string
  children: (err: (k: string) => string | undefined, changed: (k: string) => void) => ReactNode
}) {
  const qc = useQueryClient()
  useReturnFocus()
  const { errors, onError, clear } = useFieldErrors()
  const [local, setLocal] = useState<Record<string, string>>({})
  const run = useMutation({
    mutationFn: () => post<CaseDetail>(path, body()),
    onSuccess: (saved) => {
      toast.success(said)
      refreshLists(qc)
      onDone(saved)
    },
    onError: (e) => (isStale(e) ? onStale(e.message) : onError(e)),
  })
  const send = useSingle(run.mutateAsync)
  const go = () => {
    const bad = check()
    clear()
    setLocal(bad)
    if (!Object.keys(bad).length) send(undefined)
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      className="max-w-lg wrap-anywhere"
      title={title}
      description={`${c.caseNo}: ${description}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button form="case-action-form" type="submit" variant={danger ? 'danger' : 'primary'} loading={run.isPending}>{submit}</Button>
        </>
      }
    >
      <form id="case-action-form" className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); go() }}>
        {children((k) => local[k] || errors[k], (k) => setLocal((l) => (l[k] ? { ...l, [k]: '' } : l)))}
      </form>
    </Dialog>
  )
}

/**
 * HR's review: accepts and acknowledges the resignation. Not by the person who recorded it (the server enforces this too). The server tells the Super
 * Admins other than the reviewer (exit.js, review): when the reviewer is the Super Admin nobody is told to approve it for them, and the words say so.
 */
export function ReviewDialog(p: Props) {
  const [notes, setNotes] = useState('')
  const me = useMe()
  return (
    <ActionDialog
      {...p}
      title="Review the resignation"
      description="HR accepts and acknowledges it"
      submit="Mark it as reviewed"
      path={`/hrms/exits/${p.c.id}/review`}
      body={() => (notes.trim() ? { notes: notes.trim() } : {})}
      check={() => ({})}
      said={me.superAdmin ? `Reviewed ${p.c.caseNo}. You are the Super Admin, so the approval is yours to give.` : `Reviewed ${p.c.caseNo}. It now waits for the Super Admin to approve it.`}
    >
      {(err) => (
        <>
          <Callout>
            {me.superAdmin
              ? 'You are the Super Admin: the next step, the approval, is yours to give. Any other Super Admin is told in the app that it is ready; you are not. The employee is told nothing, and nothing is emailed or texted.'
              : 'Reviewing tells the Super Admin it is ready for approval (in the app). The employee is told nothing, and nothing is emailed or texted.'}
          </Callout>
          <Field label="Notes on the review (optional)" error={err('notes')} hint={`${notes.length}/1000`}>
            <Textarea rows={3} value={notes} maxLength={1000} onChange={(e) => setNotes(e.target.value)} autoFocus />
          </Field>
        </>
      )}
    </ActionDialog>
  )
}

/** The Super Admin's approval, which confirms the last working day. */
export function ApproveDialog(p: Props) {
  const today = useToday()
  const earliest = p.c.resignationDate > today ? p.c.resignationDate : today
  const [day, setDay] = useState(p.c.proposedLastDay)
  const [notes, setNotes] = useState('')
  return (
    <ActionDialog
      {...p}
      title="Approve the resignation"
      description="the Super Admin confirms the last working day"
      submit="Approve it"
      path={`/hrms/exits/${p.c.id}/approve`}
      body={() => ({ confirmedLastDay: day, ...(notes.trim() ? { notes: notes.trim() } : {}) })}
      check={() => {
        const bad: Record<string, string> = {}
        if (!day) bad.confirmedLastDay = 'Choose the last working day'
        else if (day < p.c.resignationDate) bad.confirmedLastDay = 'The last working day cannot be before the resignation date'
        else if (day < today) bad.confirmedLastDay = 'The last working day cannot be before today'
        return bad
      }}
      said={`Approved ${p.c.caseNo}. The last working day is confirmed and the handover and clearance can go ahead.`}
    >
      {(err, changed) => (
        <>
          <Field label="Confirmed last working day" error={err('confirmedLastDay')} hint={`Proposed: ${fmtDay(p.c.proposedLastDay)}. It cannot be before ${p.c.resignationDate > today ? 'the resignation date' : 'today'}.`}>
            <Input type="date" value={day} min={earliest} onChange={(e) => { setDay(e.target.value); changed('confirmedLastDay') }} autoFocus />
          </Field>
          <Field label="Notes on the approval (optional)" error={err('notes')} hint={`${notes.length}/1000`}>
            <Textarea rows={3} value={notes} maxLength={1000} onChange={(e) => setNotes(e.target.value)} />
          </Field>
        </>
      )}
    </ActionDialog>
  )
}

/** The Super Admin waives (part of) the notice: a strictly earlier last working day, not in the past, with a reason. */
export function WaiveDialog(p: Props) {
  const today = useToday()
  const earliest = p.c.resignationDate > today ? p.c.resignationDate : today
  const [day, setDay] = useState('')
  const [reason, setReason] = useState('')
  const before = addDays(p.c.lastWorkingDay, -1)
  return (
    <ActionDialog
      {...p}
      title="Waive the notice period"
      description="an earlier last working day, with a reason"
      submit="Waive the notice"
      path={`/hrms/exits/${p.c.id}/waive-notice`}
      body={() => ({ newLastDay: day, reason: reason.trim() })}
      check={() => {
        const bad: Record<string, string> = {}
        if (!day) bad.newLastDay = 'Choose the new last working day'
        else if (day >= p.c.lastWorkingDay) bad.newLastDay = `A waiver gives a day earlier than the current last working day (${fmtDay(p.c.lastWorkingDay)})`
        else if (day < today) bad.newLastDay = 'The last working day cannot be before today'
        else if (day < p.c.resignationDate) bad.newLastDay = 'The last working day cannot be before the resignation date'
        if (reason.trim().length < 5) bad.reason = 'Say why the notice is waived'
        return bad
      }}
      said={`Waived the notice of ${p.c.caseNo}. The last working day is earlier now.`}
    >
      {(err, changed) => (
        <>
          <Callout>The current last working day is <b>{fmtDay(p.c.lastWorkingDay)}</b>. A waiver gives an earlier one, and the history records who waived it and why. Only the Super Admin can do this.</Callout>
          <Field label="New last working day" error={err('newLastDay')} hint={earliest > before ? 'There is no earlier day to choose: the last working day is already the earliest it can be.' : `Between ${fmtDay(earliest)} and ${fmtDay(before)}.`}>
            <Input type="date" value={day} min={earliest} max={before} onChange={(e) => { setDay(e.target.value); changed('newLastDay') }} autoFocus />
          </Field>
          <Field label="Why is the notice waived?" error={err('reason')} hint={`${reason.length}/300`}>
            <Textarea rows={3} value={reason} maxLength={300} onChange={(e) => { setReason(e.target.value); changed('reason') }} />
          </Field>
        </>
      )}
    </ActionDialog>
  )
}

/** Withdraws a case: it reopens nothing, and the person may be recorded again later. */
export function WithdrawDialog(p: Props) {
  const [reason, setReason] = useState('')
  return (
    <ActionDialog
      {...p}
      title="Withdraw the resignation"
      description="the resignation is taken back"
      submit="Withdraw it"
      danger
      path={`/hrms/exits/${p.c.id}/withdraw`}
      body={() => ({ reason: reason.trim() })}
      check={() => {
        const bad: Record<string, string> = {}
        if (reason.trim().length < 3) bad.reason = 'Say why the resignation is withdrawn'
        return bad
      }}
      said={`Withdrew ${p.c.caseNo}.`}
    >
      {(err, changed) => (
        <>
          <Callout tone="warn">Withdrawing closes this case. No account, asset, lead or to-do is changed, and the person can be recorded again later. The employee is told nothing.</Callout>
          <Field label="Why is it withdrawn?" error={err('reason')} hint={`${reason.length}/300`}>
            <Textarea rows={3} value={reason} maxLength={300} onChange={(e) => { setReason(e.target.value); changed('reason') }} autoFocus />
          </Field>
        </>
      )}
    </ActionDialog>
  )
}
