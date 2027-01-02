import { useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { ApiError, put } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import type { Line, Op, Settlement, Side } from './types'
import { Callout, SEG_TOUCH } from './ui'
import { LIMITS, assetTags, money, parseRupees, rupeesText, useFieldErrors, useOpenerFocus, useStep, words } from './util'

type Common = { s: Settlement; onClose: () => void; onDone: (s: Settlement) => void; onStale: (e: ApiError) => void }

const SHOWN = ['side', 'topic', 'label', 'amount', 'reason', 'note']

/** The one request every line dialog makes: the operations, with the version of the settlement the page read (the server refuses a stale one). */
function useOps({ s, onDone, onStale }: Omit<Common, 'onClose'>, said: string) {
  const f = useFieldErrors()
  // A refusal that is about no field (the reason must name the asset tag, a line that is gone) is read inside the dialog, where the eyes are.
  const [problem, setProblem] = useState('')
  // Any change to the figures clears the confirmations and approvals; say so only when there were some.
  const had = s.status !== 'draft' || s.verification.some((v) => v.done)
  const step = useStep({
    run: (ops: Op[]) => put<Settlement>(`/hrms/settlements/${s.id}/lines`, { version: s.version, ops }),
    onDone: (saved) => { toast.success(`${said}${had ? ' The confirmations and approvals were cleared.' : ''}`); onDone(saved) },
    onStale,
    onError: (e) => {
      setProblem('')
      if (e instanceof ApiError && e.status === 400 && !Object.keys(e.fieldErrors()).length) setProblem(e.message)
      else f.onError(e, SHOWN)
    },
  })
  return { ...step, ...f, problem, clear: () => { f.clear(); setProblem('') } }
}

/** A dialog shell: the words above, the form, the buttons; the form is submitted by Enter as well as by the button. */
function Shell({ title, description, submit, pending, onClose, onSubmit, children, danger, problem }: {
  title: string
  description: string
  submit: string
  pending: boolean
  onClose: () => void
  onSubmit: () => void
  children: ReactNode
  danger?: boolean
  problem?: string
}) {
  useOpenerFocus()
  return (
    <Dialog
      open
      // A change that is on its way cannot be dismissed (it would be pressed again from the panel and sent twice).
      onOpenChange={(o) => !o && !pending && onClose()}
      className="max-w-lg wrap-anywhere"
      title={title}
      description={description}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={pending}>Cancel</Button>
          <Button form="line-form" type="submit" variant={danger ? 'danger' : 'primary'} loading={pending}>{submit}</Button>
        </>
      }
    >
      <form id="line-form" className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); onSubmit() }}>
        {problem && <Callout tone="bad" role="alert" title="The line was not saved">{words(problem)}</Callout>}
        {children}
      </form>
    </Dialog>
  )
}

const reasonError = (r: string) => (r.trim().length < LIMITS.minReason ? `Give a reason (at least ${LIMITS.minReason} letters)` : '')
const amountError = (text: string, { zero }: { zero: boolean }) => {
  const n = parseRupees(text)
  if (n === null) return 'Enter an amount in rupees, for example 1500 or 1500.50'
  if (!zero && n <= 0) return 'Enter an amount above zero'
  if (n > LIMITS.maxRupees) return `The amount cannot be more than ${LIMITS.maxRupees.toLocaleString('en-IN')} rupees`
  return ''
}

// =====================================================================================================
// A line typed by hand
// =====================================================================================================

/** Adds a line HR types: an earning or a deduction with a name, an amount above zero and a reason. Nothing is computed for it. */
export function AddLineDialog({ s, side: first, topic: firstTopic, ...rest }: Common & { side: Side; topic?: string }) {
  const [side, setSide] = useState<Side>(first)
  const topics = s.catalog.manualTopics.filter((t) => t.side === side)
  const [topic, setTopic] = useState(firstTopic && topics.some((t) => t.key === firstTopic) ? firstTopic : '')
  const [label, setLabel] = useState('')
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  const [local, setLocal] = useState<Record<string, string>>({})
  const ops = useOps({ s, ...rest }, 'The line was added.')
  const err = (k: string) => local[k] || ops.errors[k]
  const clear = (k: string) => setLocal((l) => (l[k] ? { ...l, [k]: '' } : l))
  const tags = assetTags(s)
  const why = s.catalog.manualComponents.find((c) => c.side === side && c.topic === topic)?.why
  const go = () => {
    const bad: Record<string, string> = {}
    if (!topic) bad.topic = 'Choose what the line is for'
    if (!label.trim()) bad.label = 'Give the line a name'
    const a = amountError(amount, { zero: false })
    if (a) bad.amount = a
    const r = reasonError(reason)
    if (r) bad.reason = r
    ops.clear()
    setLocal(bad)
    if (Object.keys(bad).length) return
    ops.send([{ op: 'add', side, topic, label: label.trim(), amount: parseRupees(amount) as number, reason: reason.trim(), ...(note.trim() ? { note: note.trim() } : {}) }])
  }
  return (
    <Shell title={side === 'earning' ? 'Add an earning' : 'Add a deduction'} description={`${s.settlementNo}: a line typed by HR, with its reason`} submit="Add the line" pending={ops.pending} problem={ops.problem} onClose={rest.onClose} onSubmit={go}>
      <Callout>
        MangoFlo does not work this figure out: you type it, and the reason is kept with the line and printed on the statement. Deductions and benefits must be checked against the contract, the law and the company policy.
      </Callout>
      <Field label="This line is">
        <Segmented
          className={SEG_TOUCH}
          label="This line is"
          value={side}
          onChange={(v) => { setSide(v); setTopic(''); clear('topic') }}
          options={[{ value: 'earning', label: 'An earning' }, { value: 'deduction', label: 'A deduction' }]}
        />
      </Field>
      <Field label="What is it for?" error={err('topic')} hint={why ? words(why) : undefined}>
        <Select value={topic} onChange={(e) => { setTopic(e.target.value); clear('topic') }} autoFocus>
          <option value="">Choose…</option>
          {topics.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
        </Select>
      </Field>
      <Field label="Name of the line" error={err('label')} hint={`${label.length}/${LIMITS.label}`}>
        <Input value={label} maxLength={LIMITS.label} onChange={(e) => { setLabel(e.target.value); clear('label') }} />
      </Field>
      <Field label="Amount (₹)" error={err('amount')}>
        <Input inputMode="decimal" value={amount} onChange={(e) => { setAmount(e.target.value); clear('amount') }} className="w-44" />
      </Field>
      <Field
        label="Why is this line there?"
        error={err('reason')}
        hint={side === 'deduction' && topic === 'asset'
          ? `${tags.length ? `Name the asset tag in the reason (${tags.join(', ')}).` : 'This employee has no unreturned, damaged or missing asset on record.'} Enter only an approved figure: the purchase value of an asset is never a recovery. ${reason.length}/${LIMITS.reason}`
          : `${reason.length}/${LIMITS.reason}`}
      >
        <Textarea rows={3} value={reason} maxLength={LIMITS.reason} onChange={(e) => { setReason(e.target.value); clear('reason') }} />
      </Field>
      <Field label="Note (optional)" error={err('note')} hint={`${note.length}/${LIMITS.note}`}>
        <Input value={note} maxLength={LIMITS.note} onChange={(e) => { setNote(e.target.value); clear('note') }} />
      </Field>
    </Shell>
  )
}

/** Changes a line HR typed: its name, amount, reason or note. Only what changed is sent. */
export function ChangeLineDialog({ s, line, ...rest }: Common & { line: Line }) {
  const [label, setLabel] = useState(line.label)
  const [amount, setAmount] = useState(rupeesText(line.amountPaise))
  const [reason, setReason] = useState(line.reason || '')
  const [note, setNote] = useState(line.note || '')
  const [local, setLocal] = useState<Record<string, string>>({})
  const ops = useOps({ s, ...rest }, 'The line was changed.')
  const err = (k: string) => local[k] || ops.errors[k]
  const clear = (k: string) => setLocal((l) => (l[k] ? { ...l, [k]: '' } : l))
  const tags = assetTags(s)
  const go = () => {
    const bad: Record<string, string> = {}
    if (!label.trim()) bad.label = 'Give the line a name'
    const a = amountError(amount, { zero: false })
    if (a) bad.amount = a
    const r = reasonError(reason)
    if (r) bad.reason = r
    ops.clear()
    const n = parseRupees(amount)
    const change: Extract<Op, { op: 'change' }> = { op: 'change', key: line.key }
    if (label.trim() !== line.label) change.label = label.trim()
    if (n !== null && Math.round(n * 100) !== line.amountPaise) change.amount = n
    if (reason.trim() !== (line.reason || '')) change.reason = reason.trim()
    if (note.trim() !== (line.note || '')) change.note = note.trim()
    if (!Object.keys(bad).length && Object.keys(change).length === 2) bad.label = 'Nothing has changed'
    setLocal(bad)
    if (Object.keys(bad).length) return
    ops.send([change])
  }
  return (
    <Shell title="Change the line" description={`${s.settlementNo}: ${words(line.label)}`} submit="Save the line" pending={ops.pending} problem={ops.problem} onClose={rest.onClose} onSubmit={go}>
      <Field label="Name of the line" error={err('label')} hint={`${label.length}/${LIMITS.label}`}>
        <Input value={label} maxLength={LIMITS.label} onChange={(e) => { setLabel(e.target.value); clear('label') }} autoFocus />
      </Field>
      <Field label="Amount (₹)" error={err('amount')}>
        <Input inputMode="decimal" value={amount} onChange={(e) => { setAmount(e.target.value); clear('amount') }} className="w-44" />
      </Field>
      <Field
        label="Why is this line there?"
        error={err('reason')}
        hint={line.side === 'deduction' && line.topic === 'asset' ? `Name the asset tag in the reason (${tags.join(', ') || 'none on record'}). ${reason.length}/${LIMITS.reason}` : `${reason.length}/${LIMITS.reason}`}
      >
        <Textarea rows={3} value={reason} maxLength={LIMITS.reason} onChange={(e) => { setReason(e.target.value); clear('reason') }} />
      </Field>
      <Field label="Note (optional)" error={err('note')} hint={`${note.length}/${LIMITS.note}`}>
        <Input value={note} maxLength={LIMITS.note} onChange={(e) => { setNote(e.target.value); clear('note') }} />
      </Field>
    </Shell>
  )
}

// =====================================================================================================
// A computed line, changed by HR
// =====================================================================================================

/**
 * HR's own figure for a computed line, with a reason. A line that needs confirming (an earlier month payroll did not pay) is confirmed the same
 * way, with the amount owed (0 is an amount). A capped line (an advance, a notice recovery) can be lowered and never raised above what is owed.
 */
export function OverrideDialog({ s, line, ...rest }: Common & { line: Line }) {
  const confirming = line.needsConfirmation && !line.override
  const [amount, setAmount] = useState(confirming ? '' : rupeesText(line.amountPaise))
  const [reason, setReason] = useState(line.override?.reason || '')
  const [local, setLocal] = useState<Record<string, string>>({})
  const ops = useOps({ s, ...rest }, confirming ? 'The amount was confirmed.' : 'The amount was changed.')
  const err = (k: string) => local[k] || ops.errors[k]
  const clear = (k: string) => setLocal((l) => (l[k] ? { ...l, [k]: '' } : l))
  const suggested = typeof line.basis?.suggestedPaise === 'number' ? line.basis.suggestedPaise : null
  const computed = line.systemPaise ?? 0
  const go = () => {
    const bad: Record<string, string> = {}
    const a = amountError(amount, { zero: true })
    if (a) bad.amount = a
    else if (line.capped && (parseRupees(amount) as number) * 100 > computed + 0.5) bad.amount = `This can be lowered but never raised above ${money(computed)}, what the records say is owed`
    const r = reasonError(reason)
    if (r) bad.reason = r
    ops.clear()
    setLocal(bad)
    if (Object.keys(bad).length) return
    ops.send([{ op: 'override', key: line.key, amount: parseRupees(amount) as number, reason: reason.trim() }])
  }
  return (
    <Shell
      title={confirming ? 'Confirm the amount' : 'Change the amount'}
      description={`${s.settlementNo}: ${words(line.label)}`}
      submit={confirming ? 'Confirm the amount' : 'Save the amount'}
      pending={ops.pending}
      problem={ops.problem}
      onClose={rest.onClose}
      onSubmit={go}
    >
      <Callout>
        {confirming
          ? 'Payroll has no finalised payslip for this month, so MangoFlo cannot say what is owed. Enter the amount that is owed, or 0 if it was paid another way, and say why. Approval waits for this.'
          : `The line keeps the figure it replaces (${money(computed)}) and your reason. ${line.capped ? 'It can be lowered, never raised above what the records say is owed.' : ''}`}
        {line.basis?.summary && <span className="mt-1 block">{words(String(line.basis.summary))}</span>}
      </Callout>
      <Field label="Amount (₹)" error={err('amount')} hint={line.capped ? `At most ${money(computed)}` : undefined}>
        <div className="flex flex-wrap items-center gap-2">
          <Input inputMode="decimal" value={amount} onChange={(e) => { setAmount(e.target.value); clear('amount') }} className="w-44" autoFocus />
          {confirming && suggested !== null && (
            <Button type="button" size="sm" variant="secondary" className="min-h-9" onClick={() => { setAmount(rupeesText(suggested)); clear('amount') }}>Use the register’s {money(suggested)}</Button>
          )}
        </div>
      </Field>
      <Field label={confirming ? 'Why is this the amount?' : 'Why is the figure changed?'} error={err('reason')} hint={`${reason.length}/${LIMITS.reason}`}>
        <Textarea rows={3} value={reason} maxLength={LIMITS.reason} onChange={(e) => { setReason(e.target.value); clear('reason') }} />
      </Field>
    </Shell>
  )
}
