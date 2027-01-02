import { useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Textarea } from '@/components/ui/form'
import { useReturnFocus } from '../util'
import { Counter } from './ui'

/**
 * A question that needs a written answer before something is done: the answer that resolves a ticket, the reason for closing one,
 * the reason a request to reopen is refused. The text has a minimum and a maximum (the server's own), a live counter and an
 * error that says what is missing; `onSubmit` does the work and `busy` holds the button while it runs.
 */
export function TextDialog({ title, description, label, hint, note, min, max, confirm, danger, busy, rows = 5, onClose, onSubmit }: {
  title: string
  description?: ReactNode
  label: string
  hint?: string
  /** What happens to the text, said plainly above the box (who reads it). */
  note?: ReactNode
  min: number
  max: number
  confirm: string
  danger?: boolean
  busy: boolean
  rows?: number
  onClose: () => void
  onSubmit: (text: string) => void
}) {
  useReturnFocus()
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const id = `text-dialog-${title.replace(/\W+/g, '-').toLowerCase()}`
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !busy && onClose()}
      title={title}
      description={description}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button form={id} type="submit" variant={danger ? 'danger' : 'primary'} loading={busy}>{confirm}</Button>
        </>
      }
    >
      <form
        id={id}
        noValidate
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault()
          const t = text.trim()
          if (t.length < min) return setError(`Write at least ${min} characters`)
          setError('')
          onSubmit(t)
        }}
      >
        {note && <div className="rounded-2xl bg-tint px-3.5 py-3 text-[13px] text-dim">{note}</div>}
        <Field label={label} error={error} hint={hint}>
          <Textarea rows={rows} value={text} onChange={(e) => { setText(e.target.value); setError('') }} maxLength={max} autoFocus />
        </Field>
        <div className="flex justify-end"><Counter n={text.length} max={max} min={min} /></div>
      </form>
    </Dialog>
  )
}
