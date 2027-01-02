import { useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { ApiError, post } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Input, Select, Textarea } from '@/components/ui/form'
import type { Settlement, Step } from './types'
import { Callout } from './ui'
import { DIRECTION_WORDS, LIMITS, fmtDay, money, outcomeUnknown, useFieldErrors, useOpenerFocus, useSettlementMeta, useStep } from './util'

type Common = { s: Settlement; onClose: () => void; onDone: (s: Settlement) => void; onStale: (e: ApiError) => void }

function Shell({ id, title, description, submit, pending, danger, onClose, onSubmit, children }: {
  id: string
  title: string
  description: string
  submit: string
  pending: boolean
  danger?: boolean
  onClose: () => void
  onSubmit: () => void
  children: ReactNode
}) {
  useOpenerFocus()
  return (
    <Dialog
      open
      // A step that is on its way cannot be dismissed: the question would vanish, the button on the panel would be pressed again, and the step sent twice.
      onOpenChange={(o) => !o && !pending && onClose()}
      className="max-w-lg wrap-anywhere"
      title={title}
      description={description}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={pending}>{danger ? 'Keep it' : 'Cancel'}</Button>
          <Button form={id} type="submit" variant={danger ? 'danger' : 'primary'} loading={pending}>{submit}</Button>
        </>
      }
    >
      <form id={id} className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); onSubmit() }}>{children}</form>
    </Dialog>
  )
}

// =====================================================================================================
// One of the three confirmations
// =====================================================================================================

/** Says that one part of the settlement was checked, with an optional note. Recorded with the person and the time. */
export function VerifyDialog({ s, step, onClose, onDone, onStale }: Common & { step: Step }) {
  const [note, setNote] = useState('')
  const f = useFieldErrors()
  const run = useStep({
    run: () => post<Settlement>(`/hrms/settlements/${s.id}/verify`, { step: step.key, version: s.version, ...(note.trim() ? { note: note.trim() } : {}) }),
    onDone: (saved) => { toast.success(`Confirmed: ${step.label}.`); onDone(saved) },
    onStale,
    onError: (e) => f.onError(e, ['note']),
  })
  return (
    <Shell id="verify-form" title={`Confirm: ${step.label}`} description={`${s.settlementNo}: one of the three confirmations`} submit="Confirm it" pending={run.pending} onClose={onClose} onSubmit={() => { f.clear(); run.send(undefined) }}>
      <Callout>
        <b className="text-fg">You are saying:</b> {step.covers}
        <span className="mt-1 block">It is recorded with your name and the time. If any line changes later, all the confirmations are cleared and made again.</span>
      </Callout>
      <Field label="Note (optional)" error={f.errors.note} hint={`${note.length}/${LIMITS.verifyNote}`}>
        <Textarea rows={3} value={note} maxLength={LIMITS.verifyNote} onChange={(e) => setNote(e.target.value)} autoFocus />
      </Field>
    </Shell>
  )
}

// =====================================================================================================
// The payment
// =====================================================================================================

/**
 * Records the payment: a unique reference, the day it was made and how. MangoFlo records what HR says happened and moves no money. A reference and a
 * day are needed even when the net is nil or negative (the record is closed with them). A repeated reference is refused by the server and its words
 * are shown beside the field. The request is sent once however fast the button is pressed.
 *
 * A request that gets no answer (the connection dropped, a timeout, a server error) may or may not have been recorded. The settlement is then read
 * again ONCE, by itself, and the dialog says in words what that reading shows: recorded after all (the dialog closes, the panel shows the payment),
 * or not recorded (the dialog stays, and pressing the button again is safe: the server refuses a payment that is already recorded with a 409).
 */
export function PaymentDialog({ s, onClose, onDone, onStale, recheck }: Common & { recheck: () => Promise<Settlement | null> }) {
  const today = useSettlementMeta().data?.today
  const [reference, setReference] = useState('')
  const [date, setDate] = useState('')
  const [mode, setMode] = useState('')
  const [note, setNote] = useState('')
  const [local, setLocal] = useState<Record<string, string>>({})
  const [checking, setChecking] = useState(false)
  // What the settlement said when it was read again after a request that got no answer.
  const [unsure, setUnsure] = useState<string | null>(null)
  const f = useFieldErrors()
  const run = useStep({
    run: () => post<Settlement>(`/hrms/settlements/${s.id}/payment`, { reference: reference.trim(), date, mode, version: s.version, ...(note.trim() ? { note: note.trim() } : {}) }),
    onDone: (saved) => {
      // Nothing was paid when the employee owes the company or the net is nil: the record is closed, and the words say so.
      toast.success(saved.payment && saved.payment.direction !== 'to_employee' ? `${saved.settlementNo} was closed. Nothing was paid to the employee.` : `The payment of ${saved.settlementNo} was recorded.`)
      onDone(saved)
    },
    // A reference that is already used is a 409 about the field, not about the settlement: its words stay beside the reference.
    onStale: (e) => (/payment reference/i.test(e.message) ? f.setErrors({ reference: e.message }) : onStale(e)),
    onError: async (e) => {
      if (!outcomeUnknown(e)) return f.onError(e, ['reference', 'date', 'mode', 'note'])
      setChecking(true)
      setUnsure(null)
      try {
        const now = await recheck()
        if (now && now.payment && (now.status === 'paid' || now.status === 'released')) {
          toast.success(`The answer to the payment request did not arrive, but ${now.settlementNo} was read again and shows the payment recorded (reference ${now.payment.reference}, ${fmtDay(now.payment.date)}).`)
          onDone(now)
        } else if (now) {
          setUnsure(`The settlement was read again just now and shows no payment recorded${now.status === 'approved' ? ': it still waits for the payment' : `: it is now "${now.statusLabel}"`}. Nothing was recorded, so you can press the button again. If it had been recorded, the server would refuse a second payment.`)
        } else {
          setUnsure('The settlement could not be read again to check, so the payment may or may not have been recorded. Close this window and press Read again on the panel to see, before you record it again.')
        }
      } finally {
        setChecking(false)
      }
    },
  })
  const err = (k: string) => local[k] || f.errors[k]
  const clear = (k: string) => { setLocal((l) => (l[k] ? { ...l, [k]: '' } : l)); f.setErrors((x) => (x[k] ? { ...x, [k]: '' } : x)) }
  const t = s.totals
  const go = () => {
    const bad: Record<string, string> = {}
    if (!reference.trim()) bad.reference = 'Enter the payment reference: a transaction number, cheque number or voucher number'
    if (!date) bad.date = 'Choose the day the payment was made'
    else if (date < s.lastDay) bad.date = `The payment day cannot be before the last working day (${fmtDay(s.lastDay)})`
    else if (today && date > today) bad.date = 'The payment day cannot be in the future: record it when it is made'
    if (!mode) bad.mode = 'Choose how it was paid'
    f.clear()
    setLocal(bad)
    if (!Object.keys(bad).length) { setUnsure(null); run.send(undefined) }
  }
  return (
    <Shell id="payment-form" title="Record the payment" description={t.direction === 'to_employee' ? `${s.settlementNo}: what was paid, and when` : `${s.settlementNo}: the reference and the day that close it`} submit="Record the payment" pending={run.pending || checking} onClose={onClose} onSubmit={go}>
      {(checking || unsure) && (
        <Callout tone={checking ? 'info' : 'warn'} role={checking ? 'status' : 'alert'} title={checking ? 'Checking whether it was recorded' : 'The payment request got no answer'}>
          {checking ? 'The request got no answer, so the settlement is being read again to see whether the payment was recorded.' : unsure}
        </Callout>
      )}
      <Callout tone="warn" title="MangoFlo records the payment. It does not move money.">
        {t.direction === 'to_employee'
          ? 'Pay the employee yourself (bank transfer, cash, UPI or cheque) and then record it here with the reference of that payment. Once recorded it cannot be changed.'
          : 'There is nothing to pay the employee. Once recorded it cannot be changed.'}
      </Callout>
      <p className="text-[13px]">
        Net to record: <b className="tabular-nums">{money(t.netPaise)}</b> <span className="text-dim">({DIRECTION_WORDS[t.direction]})</span>
      </p>
      {t.direction !== 'to_employee' && (
        <Callout>
          {t.direction === 'from_employee' ? 'The employee owes the company, so nothing is paid to them and MangoFlo collects nothing.' : 'The net is nil, so nothing is paid.'} A reference and a day are still needed to close the record (a voucher or note number, and the day it was settled).
        </Callout>
      )}
      <Field label="Payment reference" error={err('reference')} hint={`Used once in the company. ${reference.length}/${LIMITS.reference}`}>
        <Input value={reference} maxLength={LIMITS.reference} onChange={(e) => { setReference(e.target.value); clear('reference') }} autoFocus />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Payment day" error={err('date')} hint={`Not before the last working day, ${fmtDay(s.lastDay)}, and not in the future.`}>
          <Input type="date" value={date} min={s.lastDay} max={today} onChange={(e) => { setDate(e.target.value); clear('date') }} />
        </Field>
        <Field label={t.direction === 'to_employee' ? 'How was it paid?' : 'How was it recorded?'} error={err('mode')}>
          <Select value={mode} onChange={(e) => { setMode(e.target.value); clear('mode') }}>
            <option value="">Choose…</option>
            {s.catalog.payModes.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
          </Select>
        </Field>
      </div>
      <Field label="Note (optional)" error={err('note')} hint={`${note.length}/${LIMITS.note}`}>
        <Input value={note} maxLength={LIMITS.note} onChange={(e) => setNote(e.target.value)} />
      </Field>
    </Shell>
  )
}

// =====================================================================================================
// Cancelling
// =====================================================================================================

/** Cancels a settlement that is not paid yet, with a reason. The statement filed in the employee's vault is revoked; the history stays. */
export function CancelDialog({ s, onClose, onDone, onStale }: Common) {
  const [reason, setReason] = useState('')
  const [local, setLocal] = useState('')
  const f = useFieldErrors()
  const run = useStep({
    run: () => post<Settlement>(`/hrms/settlements/${s.id}/cancel`, { reason: reason.trim(), version: s.version }),
    onDone: (saved) => { toast.success(`${saved.settlementNo} was cancelled.`); onDone(saved) },
    onStale,
    onError: (e) => f.onError(e, ['reason']),
  })
  const go = () => {
    f.clear()
    if (reason.trim().length < LIMITS.minReason) return setLocal(`Say why the settlement is cancelled (at least ${LIMITS.minReason} letters)`)
    setLocal('')
    run.send(undefined)
  }
  return (
    <Shell id="cancel-form" title="Cancel this settlement?" description={`${s.settlementNo}: stops it, with a reason`} submit="Cancel the settlement" danger pending={run.pending} onClose={onClose} onSubmit={go}>
      <Callout tone="warn" title="Cancelling stops the settlement">
        No line, confirmation, approval or payment can follow. {s.statement ? 'The statement filed in the employee’s documents is revoked. ' : ''}The history stays, and the settlement can be started again from the resignation. It cannot be cancelled once the payment is recorded.
      </Callout>
      <Field label="Why is it cancelled?" error={local || f.errors.reason} hint={`${reason.length}/${LIMITS.cancelReason}`}>
        <Textarea rows={3} value={reason} maxLength={LIMITS.cancelReason} onChange={(e) => { setReason(e.target.value); setLocal('') }} autoFocus />
      </Field>
    </Shell>
  )
}
