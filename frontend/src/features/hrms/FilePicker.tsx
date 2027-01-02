import { useEffect, useId, useRef, useState } from 'react'
import { FileText, Film, Loader2, Paperclip, RotateCw, X } from 'lucide-react'
import { del } from '@/lib/api'
import { fmtBytes, shrinkImage, uploadFileTracked } from '@/lib/files'
import type { FileRef } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { NEWS_FILES, isPicture, isVideo, safeUrl } from './util'

const MAX_BYTES = 10 * 1024 * 1024


type Waiting = { key: string; file: File; progress: number; error?: string; /** The failure cannot be put right by trying again (a wrong kind of file, too big). */ final?: boolean }

/**
 * Attach files to a form: choose them, watch each go up, see which failed and why (with Try again), and take them off.
 * `value` is the files already stored (the form saves their ids); this adds to it when an upload is done.
 * `onBusy` tells the form that uploads are still going, so it can hold the Save button.
 */
export function FilePicker({ label, purpose, value, onChange, kinds = NEWS_FILES, max = 10, onBusy, hint }: {
  label: string
  purpose: string
  value: FileRef[]
  onChange: (files: FileRef[]) => void
  kinds?: typeof NEWS_FILES
  max?: number
  onBusy?: (busy: boolean) => void
  hint?: string
}) {
  const input = useRef<HTMLInputElement>(null)
  const uid = useId()
  const [waiting, setWaiting] = useState<Waiting[]>([])
  // Uploads finish one by one, each after the form last rendered: keep the latest list here so none is lost.
  const latest = useRef(value)
  useEffect(() => {
    latest.current = value
  })
  // Files put up in this form that no record holds yet: taking one off deletes it from the store.
  const fresh = useRef(new Set<string>())
  const single = max === 1
  const busy = waiting.some((w) => !w.error)
  useEffect(() => {
    onBusy?.(busy)
  }, [busy, onBusy])

  const patch = (key: string, change: Partial<Waiting>) => setWaiting((w) => w.map((x) => (x.key === key ? { ...x, ...change } : x)))

  const upload = async (item: Waiting) => {
    patch(item.key, { error: undefined, progress: 0 })
    try {
      const blob = await shrinkImage(item.file)
      if (blob.size > MAX_BYTES) throw new Error(`${item.file.name} is larger than 10 MB`)
      const name = blob === item.file ? item.file.name : item.file.name.replace(/\.\w+$/, '') + '.jpg'
      const stored = await uploadFileTracked(blob, purpose, name, (p) => patch(item.key, { progress: p }))
      fresh.current.add(stored.id)
      // A picture that replaces one put up in this form: the old one is no longer wanted.
      if (single && latest.current[0] && fresh.current.delete(latest.current[0].id)) del(`/files/${latest.current[0].id}`).catch(() => undefined)
      const next = single ? [stored] : [...latest.current, stored]
      latest.current = next
      onChange(next)
      setWaiting((w) => w.filter((x) => x.key !== item.key))
    } catch (e) {
      patch(item.key, { error: (e as Error).message || 'The upload failed' })
    }
  }

  const choose = (list: FileList | null) => {
    if (!list?.length) return
    const room = single ? 1 : max - latest.current.length - waiting.filter((w) => !w.final).length
    const picked = [...list]
    const items: Waiting[] = picked.map((file, i) => {
      const key = `${uid}-${Date.now()}-${i}-${file.name}`
      if (!kinds.accept.test(file.type)) return { key, file, progress: 0, final: true, error: `${file.name} is not ${kinds.kinds}` }
      if (file.size > MAX_BYTES && !/^image\/(jpeg|png|webp)$/.test(file.type)) return { key, file, progress: 0, final: true, error: `${file.name} is larger than 10 MB` }
      if (i >= room) return { key, file, progress: 0, final: true, error: single ? 'Only one file can be attached' : `${file.name} was not added: up to ${max} files` }
      return { key, file, progress: 0 }
    })
    setWaiting((w) => [...w, ...items])
    for (const it of items) if (!it.error) void upload(it)
    if (input.current) input.current.value = ''
  }

  const take = (f: FileRef) => {
    const next = latest.current.filter((x) => x.id !== f.id)
    latest.current = next
    onChange(next)
    if (fresh.current.delete(f.id)) del(`/files/${f.id}`).catch(() => undefined)
  }

  const full = !single && value.length + waiting.filter((w) => !w.final).length >= max
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="secondary" size="sm" className="max-sm:h-9" onClick={() => input.current?.click()} disabled={full}>
          <Paperclip className="h-4 w-4" /> {single && value.length ? 'Replace' : single ? 'Choose a picture' : 'Add files'}
        </Button>
        <input ref={input} type="file" className="sr-only" tabIndex={-1} aria-label={label} accept={kinds.attr} multiple={!single} onChange={(e) => choose(e.target.files)} />
        <span className="text-xs text-faint">{hint || `${kinds.kinds[0].toUpperCase()}${kinds.kinds.slice(1)}, up to 10 MB each${single ? '' : `, up to ${max} files`}.`}</span>
      </div>
      {(value.length > 0 || waiting.length > 0) && (
        <ul className="mt-2.5 space-y-1.5" aria-label={`${label}: the files`}>
          {value.map((f) => (
            <li key={f.id} className="flex items-center gap-3 rounded-xl border border-line bg-surface p-2">
              <span className="grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded-lg bg-s2 text-accent" aria-hidden>
                {/* A confidential file (purpose hr.*) has no link of its own, so its picture is not drawn: the icon stands in. */}
                {isPicture(f) && safeUrl(f.url) ? <img src={safeUrl(f.url)} alt="" className="h-full w-full object-cover" /> : isVideo(f) ? <Film className="h-5 w-5" /> : <FileText className="h-5 w-5" />}
              </span>
              <span className="min-w-0 flex-1">
                <b className="block truncate text-[13px]">{f.name}</b>
                <small className="text-xs text-faint">{fmtBytes(f.size)}</small>
              </span>
              <button type="button" onClick={() => take(f)} className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-faint hover:bg-hover hover:text-fg sm:h-8 sm:w-8" aria-label={`Remove ${f.name}`}>
                <X className="h-4 w-4" />
              </button>
            </li>
          ))}
          {waiting.map((w) => (
            <li key={w.key} className={cn('rounded-xl border p-2.5', w.error ? 'border-bad/40 bg-bad-d' : 'border-line bg-surface')}>
              <div className="flex items-center gap-3">
                <span className="grid h-6 w-6 shrink-0 place-items-center text-accent" aria-hidden>{w.error ? null : <Loader2 className="h-4 w-4 animate-spin" />}</span>
                <span className="min-w-0 flex-1">
                  <b className="block truncate text-[13px]">{w.file.name}</b>
                  {w.error ? (
                    <small role="alert" className="block text-xs font-semibold text-bad">{w.error}</small>
                  ) : (
                    <small className="text-xs text-faint">Uploading… {Math.round(w.progress * 100)}%</small>
                  )}
                </span>
                {w.error && !w.final && (
                  <Button type="button" size="sm" variant="secondary" onClick={() => void upload(w)}><RotateCw className="h-3.5 w-3.5" /> Try again</Button>
                )}
                {w.error && (
                  <button type="button" onClick={() => setWaiting((x) => x.filter((y) => y.key !== w.key))} className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-faint hover:bg-hover hover:text-fg sm:h-8 sm:w-8" aria-label={`Dismiss ${w.file.name}`}>
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
              {!w.error && (
                <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-s2" role="progressbar" aria-label={`Uploading ${w.file.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(w.progress * 100)}>
                  <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${Math.round(w.progress * 100)}%` }} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
