import { useEffect, useId, useRef, useState } from 'react'
import { FileText, Loader2, Paperclip, RotateCw, X } from 'lucide-react'
import { del } from '@/lib/api'
import { fmtBytes, uploadFileTracked } from '@/lib/files'
import type { FileRef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { PAPER } from './util'

type Waiting = { file: File; progress: number; error?: string; final?: boolean }

/**
 * Choose the paper of a policy version (a PDF or a Word file, up to 10 MB) and watch it go up. It is uploaded with the purpose the
 * server names for a policy paper (a confidential file: it has no link of its own and opens only through the audited opener) and belongs
 * to no record until the form that holds this sends its id. A paper taken off here is deleted from the store (only its uploader may, and
 * only while no record holds it). After choosing or removing a file, focus goes to the button that changes it.
 */
export function PaperPicker({ label, purpose, value, onChange, onBusy, describedBy, invalid }: {
  label: string
  purpose: string
  value: FileRef | null
  onChange: (f: FileRef | null) => void
  onBusy?: (busy: boolean) => void
  describedBy?: string
  invalid?: boolean
}) {
  const input = useRef<HTMLInputElement>(null)
  const choose_ = useRef<HTMLButtonElement>(null)
  const uid = useId()
  const [waiting, setWaiting] = useState<Waiting | null>(null)
  const busy = Boolean(waiting && !waiting.error)
  useEffect(() => {
    onBusy?.(busy)
  }, [busy, onBusy])
  // The button is switched off while a file goes up: when it ends, focus comes back to it (and to it after a file is taken off).
  const refocus = useRef(false)
  useEffect(() => {
    if (!busy && refocus.current) {
      refocus.current = false
      choose_.current?.focus()
    }
  }, [busy, value])

  const upload = async (item: Waiting) => {
    setWaiting({ ...item, error: undefined, progress: 0 })
    try {
      if (item.file.size > PAPER.maxBytes) throw new Error(`${item.file.name} is larger than 10 MB`)
      const stored = await uploadFileTracked(item.file, purpose, item.file.name, (p) => setWaiting((w) => (w ? { ...w, progress: p } : w)))
      refocus.current = true
      setWaiting(null)
      onChange(stored)
    } catch (e) {
      setWaiting({ ...item, progress: 0, error: (e as Error).message || 'The upload failed' })
    }
  }

  const choose = (list: FileList | null) => {
    const file = list?.[0]
    if (input.current) input.current.value = ''
    if (!file) return
    if (!PAPER.accept.test(file.type)) return setWaiting({ file, progress: 0, final: true, error: `${file.name} is not ${PAPER.kinds}` })
    if (file.size > PAPER.maxBytes) return setWaiting({ file, progress: 0, final: true, error: `${file.name} is larger than 10 MB` })
    if (value) del(`/files/${value.id}`).catch(() => undefined)
    onChange(null)
    void upload({ file, progress: 0 })
  }

  const take = () => {
    if (value) del(`/files/${value.id}`).catch(() => undefined)
    refocus.current = true
    onChange(null)
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <Button ref={choose_} type="button" variant="secondary" size="sm" className="min-h-9" onClick={() => input.current?.click()} disabled={busy} aria-describedby={describedBy} aria-invalid={invalid || undefined}>
          <Paperclip className="h-4 w-4" aria-hidden /> {value ? 'Choose another file' : 'Choose the paper'}
        </Button>
        <input ref={input} type="file" className="sr-only" tabIndex={-1} aria-label={label} accept={PAPER.attr} onChange={(e) => choose(e.target.files)} />
        <span className="text-xs text-faint">{PAPER.kinds[0].toUpperCase()}{PAPER.kinds.slice(1)}, up to 10 MB.</span>
      </div>
      {value && (
        <ul className="mt-2.5" aria-label={`${label}: the file`}>
          <li className="flex items-center gap-3 rounded-xl border border-line bg-surface p-2">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-s2 text-accent" aria-hidden><FileText className="h-5 w-5" /></span>
            <span className="min-w-0 flex-1">
              <b className="block text-[13px] [overflow-wrap:anywhere]">{value.name}</b>
              <small className="text-xs text-faint">{fmtBytes(value.size)} · uploaded</small>
            </span>
            <button type="button" onClick={take} className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-faint hover:bg-hover hover:text-fg" aria-label={`Remove ${value.name}`}>
              <X className="h-4 w-4" aria-hidden />
            </button>
          </li>
        </ul>
      )}
      {waiting && (
        <div className={`mt-2.5 rounded-xl border p-2.5 ${waiting.error ? 'border-bad/40 bg-bad-d' : 'border-line bg-surface'}`}>
          <div className="flex items-center gap-3">
            <span className="grid h-6 w-6 shrink-0 place-items-center text-accent" aria-hidden>{waiting.error ? null : <Loader2 className="h-4 w-4 animate-spin" />}</span>
            <span className="min-w-0 flex-1">
              <b className="block text-[13px] [overflow-wrap:anywhere]">{waiting.file.name}</b>
              {waiting.error ? <small role="alert" className="block text-xs font-semibold text-bad">{waiting.error}</small> : <small className="text-xs text-faint" role="status">Uploading… {Math.round(waiting.progress * 100)}%</small>}
            </span>
            {waiting.error && !waiting.final && <Button type="button" size="sm" variant="secondary" className="min-h-9" onClick={() => void upload(waiting)}><RotateCw className="h-3.5 w-3.5" aria-hidden /> Try again</Button>}
            {waiting.error && (
              <button type="button" onClick={() => setWaiting(null)} className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-faint hover:bg-hover hover:text-fg" aria-label={`Dismiss ${waiting.file.name}`}>
                <X className="h-4 w-4" aria-hidden />
              </button>
            )}
          </div>
          {!waiting.error && (
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-s2" role="progressbar" aria-labelledby={`${uid}-p`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(waiting.progress * 100)}>
              <span id={`${uid}-p`} className="sr-only">Uploading {waiting.file.name}</span>
              <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${Math.round(waiting.progress * 100)}%` }} />
            </div>
          )}
        </div>
      )}
    </div>
  )
}
