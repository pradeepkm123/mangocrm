import { useEffect, useId, useRef, useState } from 'react'
import { FileText, Image as ImageIcon, Loader2, Paperclip, RotateCw, X } from 'lucide-react'
import { del } from '@/lib/api'
import { fmtBytes, shrinkImage, uploadFileTracked } from '@/lib/files'
import type { FileRef } from '@/lib/types'
import { Button } from '@/components/ui/button'

const MAX_BYTES = 10 * 1024 * 1024
const KINDS = /^(application\/pdf|image\/(jpeg|png|webp))$/
/** The purpose of every employee document file: a confidential file, never listed and opened only through the audited opener. */
export const DOC_PURPOSE = 'hr.doc'

type Waiting = { file: File; progress: number; error?: string; final?: boolean }

/**
 * Choose one scanned paper (a PDF, or a JPEG, PNG or WebP picture, up to 10 MB), watch it go up and take it off again. The file
 * is uploaded as a confidential `hr.doc` file with the tracked upload; it belongs to no record until the form that holds this
 * registers it. A paper taken off here is deleted from the store (only its uploader may, and only while no record holds it).
 * A picture is sent as it is when it fits: a scan is not shrunk, which would blur the small print.
 */
export function ScanPicker({ label, value, onChange, onBusy, describedBy }: { label: string; value: FileRef | null; onChange: (f: FileRef | null) => void; onBusy?: (busy: boolean) => void; describedBy?: string }) {
  const input = useRef<HTMLInputElement>(null)
  const uid = useId()
  const [waiting, setWaiting] = useState<Waiting | null>(null)
  const busy = Boolean(waiting && !waiting.error)
  useEffect(() => {
    onBusy?.(busy)
  }, [busy, onBusy])

  const upload = async (item: Waiting) => {
    setWaiting({ ...item, error: undefined, progress: 0 })
    try {
      let blob: Blob = item.file
      let name = item.file.name
      if (blob.size > MAX_BYTES && /^image\/(jpeg|png|webp)$/.test(item.file.type)) {
        blob = await shrinkImage(item.file)
        name = blob === item.file ? name : name.replace(/\.\w+$/, '') + '.jpg'
      }
      if (blob.size > MAX_BYTES) throw new Error(`${item.file.name} is larger than 10 MB`)
      const stored = await uploadFileTracked(blob, DOC_PURPOSE, name, (p) => setWaiting((w) => (w ? { ...w, progress: p } : w)))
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
    if (!KINDS.test(file.type)) return setWaiting({ file, progress: 0, final: true, error: `${file.name} is not a PDF or a picture (JPEG, PNG or WebP)` })
    if (file.size > MAX_BYTES && !/^image\//.test(file.type)) return setWaiting({ file, progress: 0, final: true, error: `${file.name} is larger than 10 MB` })
    if (value) del(`/files/${value.id}`).catch(() => undefined)
    onChange(null)
    void upload({ file, progress: 0 })
  }

  const take = () => {
    if (value) del(`/files/${value.id}`).catch(() => undefined)
    onChange(null)
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="secondary" size="sm" className="min-h-9" onClick={() => input.current?.click()} disabled={busy}>
          <Paperclip className="h-4 w-4" aria-hidden /> {value ? 'Choose another file' : 'Choose the scanned paper'}
        </Button>
        <input ref={input} type="file" className="sr-only" tabIndex={-1} aria-label={label} aria-describedby={describedBy} accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => choose(e.target.files)} />
        <span className="text-xs text-faint">A PDF or a picture, up to 10 MB.</span>
      </div>
      {value && (
        <ul className="mt-2.5" aria-label={`${label}: the file`}>
          <li className="flex items-center gap-3 rounded-xl border border-line bg-surface p-2">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-s2 text-accent" aria-hidden>{/^image\//.test(value.mime) ? <ImageIcon className="h-5 w-5" /> : <FileText className="h-5 w-5" />}</span>
            <span className="min-w-0 flex-1">
              <b className="block truncate text-[13px]">{value.name}</b>
              <small className="text-xs text-faint">{fmtBytes(value.size)} · uploaded</small>
            </span>
            <button type="button" onClick={take} className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-faint hover:bg-hover hover:text-fg" aria-label={`Remove ${value.name}`}>
              <X className="h-4 w-4" />
            </button>
          </li>
        </ul>
      )}
      {waiting && (
        <div className={`mt-2.5 rounded-xl border p-2.5 ${waiting.error ? 'border-bad/40 bg-bad-d' : 'border-line bg-surface'}`}>
          <div className="flex items-center gap-3">
            <span className="grid h-6 w-6 shrink-0 place-items-center text-accent" aria-hidden>{waiting.error ? null : <Loader2 className="h-4 w-4 animate-spin" />}</span>
            <span className="min-w-0 flex-1">
              <b className="block truncate text-[13px]">{waiting.file.name}</b>
              {waiting.error ? <small role="alert" className="block text-xs font-semibold text-bad">{waiting.error}</small> : <small className="text-xs text-faint" role="status">Uploading… {Math.round(waiting.progress * 100)}%</small>}
            </span>
            {waiting.error && !waiting.final && <Button type="button" size="sm" variant="secondary" className="min-h-9" onClick={() => void upload(waiting)}><RotateCw className="h-3.5 w-3.5" aria-hidden /> Try again</Button>}
            {waiting.error && (
              <button type="button" onClick={() => setWaiting(null)} className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-faint hover:bg-hover hover:text-fg" aria-label={`Dismiss ${waiting.file.name}`}>
                <X className="h-4 w-4" />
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
