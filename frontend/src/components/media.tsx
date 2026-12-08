import { useEffect, useRef, useState } from 'react'
import { Camera, FileText, Loader2, Mic, Paperclip, Square, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { uploadFile, uploadPhoto, fmtBytes } from '@/lib/files'
import type { FileRef } from '@/lib/types'
import { cn } from '@/lib/utils'
import { errMsg } from '@/features/shared'

/**
 * Photo picker: opens the camera on phones (`capture`), shrinks and uploads each photo, and
 * reports the uploaded files. The parent keeps the list and sends the ids with its form.
 */
export function PhotoPicker({
  value,
  onChange,
  purpose,
  max = 6,
  camera = true,
  label = 'Add photo',
  className,
}: {
  value: FileRef[]
  onChange: (files: FileRef[]) => void
  purpose: string
  max?: number
  camera?: boolean
  label?: string
  className?: string
}) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const pick = async (list: FileList | null) => {
    if (!list?.length) return
    setBusy(true)
    const added: FileRef[] = []
    try {
      for (const f of Array.from(list).slice(0, max - value.length)) added.push(await uploadPhoto(f, purpose))
    } catch (e) {
      errMsg(e)
    } finally {
      setBusy(false)
      if (input.current) input.current.value = ''
      if (added.length) onChange([...value, ...added])
    }
  }
  return (
    <div className={cn('flex flex-wrap gap-2', className)}>
      {value.map((f) => (
        <div key={f.id} className="relative">
          <a href={f.url} target="_blank" rel="noreferrer">
            <img src={f.url} alt={f.name} className="h-20 w-20 rounded-xl border border-line object-cover" />
          </a>
          <button type="button" onClick={() => onChange(value.filter((x) => x.id !== f.id))} className="absolute -right-1.5 -top-1.5 grid h-6 w-6 place-items-center rounded-full bg-bad text-white shadow" aria-label={`Remove ${f.name}`}>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
      {value.length < max && (
        <button type="button" onClick={() => input.current?.click()} disabled={busy} className="grid h-20 w-20 place-items-center rounded-xl border border-dashed border-line text-faint hover:border-accent hover:text-accent disabled:opacity-60">
          {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <span className="flex flex-col items-center gap-1 text-[11px] font-bold"><Camera className="h-5 w-5" />{label}</span>}
        </button>
      )}
      <input ref={input} type="file" accept="image/*" multiple={max - value.length > 1} {...(camera ? { capture: 'environment' as const } : {})} hidden onChange={(e) => pick(e.target.files)} aria-label={label} />
    </div>
  )
}

/** Generic attachment picker (PDF, images, documents). */
export function AttachButton({ purpose, onUploaded, accept = 'image/*,application/pdf,.docx,.xlsx,.csv', label = 'Attach file' }: { purpose: string; onUploaded: (f: FileRef) => void; accept?: string; label?: string }) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  return (
    <>
      <Button variant="secondary" size="sm" loading={busy} onClick={() => input.current?.click()}>
        <Paperclip className="h-4 w-4" />
        {label}
      </Button>
      <input
        ref={input}
        type="file"
        accept={accept}
        hidden
        aria-label={label}
        onChange={async (e) => {
          const f = e.target.files?.[0]
          if (!f) return
          setBusy(true)
          try {
            onUploaded(f.type.startsWith('image/') ? await uploadPhoto(f, purpose) : await uploadFile(f, purpose))
          } catch (err) {
            errMsg(err)
          } finally {
            setBusy(false)
            e.target.value = ''
          }
        }}
      />
    </>
  )
}

/** Thumbnails / file chips for stored files. Images open full size in a new tab. */
export function FileList({ files, onRemove, className }: { files: FileRef[]; onRemove?: (f: FileRef) => void; className?: string }) {
  if (!files?.length) return null
  return (
    <div className={cn('flex flex-wrap gap-2', className)}>
      {files.map((f) =>
        f.mime.startsWith('image/') ? (
          <div key={f.id} className="relative">
            <a href={f.url} target="_blank" rel="noreferrer" title={f.name}>
              <img src={f.url} alt={f.name} loading="lazy" className="h-20 w-20 rounded-xl border border-line object-cover" />
            </a>
            {onRemove && (
              <button type="button" onClick={() => onRemove(f)} className="absolute -right-1.5 -top-1.5 grid h-6 w-6 place-items-center rounded-full bg-bad text-white" aria-label={`Remove ${f.name}`}>
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        ) : f.mime.startsWith('audio/') ? (
          <audio key={f.id} controls preload="none" src={f.url} className="h-10 max-w-full" />
        ) : (
          <span key={f.id} className="inline-flex items-center gap-2 rounded-xl border border-line px-3 py-2 text-xs font-bold">
            <FileText className="h-4 w-4 text-faint" />
            <a href={f.url} target="_blank" rel="noreferrer" className="max-w-[14rem] truncate hover:text-accent">
              {f.name}
            </a>
            <span className="text-faint">{fmtBytes(f.size)}</span>
            {onRemove && (
              <button type="button" onClick={() => onRemove(f)} aria-label={`Remove ${f.name}`} className="text-faint hover:text-bad">
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </span>
        ),
      )}
    </div>
  )
}

const RECORD_TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg', 'audio/mp4']

/**
 * Voice note recorder (MediaRecorder). Records up to `maxSeconds`, uploads the clip, and calls
 * onRecorded with the stored file and the recorded length in seconds. Needs microphone permission
 * and HTTPS (or localhost). `mimeTypes` limits recording to those formats, in order of preference
 * (a browser that supports none of them is told `unsupportedText`); `compact` shows an icon-only
 * microphone button; `hero` shows a large round microphone with a title and hint (Record & schedule).
 */
export function VoiceRecorder({
  purpose,
  onRecorded,
  maxSeconds = 180,
  label = 'Voice note',
  mimeTypes,
  unsupportedText,
  compact = false,
  disabled = false,
  hero,
}: {
  purpose: string
  onRecorded: (f: FileRef, meta: { seconds: number }) => void
  maxSeconds?: number
  label?: string
  mimeTypes?: string[]
  unsupportedText?: string
  compact?: boolean
  disabled?: boolean
  hero?: { title: string; hint: string }
}) {
  const [state, setState] = useState<'idle' | 'recording' | 'uploading'>('idle')
  const [secs, setSecs] = useState(0)
  const rec = useRef<MediaRecorder | null>(null)
  const chunks = useRef<Blob[]>([])
  const timer = useRef<number | undefined>(undefined)
  const startedAt = useRef(0)
  useEffect(() => () => { window.clearInterval(timer.current); rec.current?.stream.getTracks().forEach((t) => t.stop()) }, [])

  const start = async () => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') return toast.error('This browser cannot record audio.')
    const type = (mimeTypes || RECORD_TYPES).find((t) => MediaRecorder.isTypeSupported(t)) || ''
    if (mimeTypes && !type) return toast.error(unsupportedText || 'This browser cannot record audio in a supported format.')
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const r = new MediaRecorder(stream, type ? { mimeType: type } : undefined)
      chunks.current = []
      r.ondataavailable = (e) => e.data.size && chunks.current.push(e.data)
      r.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop())
        window.clearInterval(timer.current)
        const seconds = Math.min(maxSeconds, Math.max(0, Math.round((Date.now() - startedAt.current) / 1000)))
        const mime = (r.mimeType || 'audio/webm').split(';')[0]
        const blob = new Blob(chunks.current, { type: mime })
        if (!blob.size) return setState('idle')
        setState('uploading')
        try {
          onRecorded(await uploadFile(blob, purpose, `voice-${Date.now()}.${mime.includes('mp4') ? 'm4a' : mime.split('/')[1]}`), { seconds })
        } catch (e) {
          errMsg(e)
        } finally {
          setState('idle')
        }
      }
      rec.current = r
      r.start()
      startedAt.current = Date.now()
      setSecs(0)
      setState('recording')
      timer.current = window.setInterval(() => setSecs((s) => {
        if (s + 1 >= maxSeconds) r.stop()
        return s + 1
      }), 1000)
    } catch {
      toast.error('Microphone permission is blocked. Allow it in your browser settings.')
    }
  }
  if (hero) {
    const recording = state === 'recording'
    const clock = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`
    return (
      <div className="flex flex-col items-center gap-2 text-center">
        <button
          type="button"
          onClick={recording ? () => rec.current?.stop() : start}
          disabled={disabled || state === 'uploading'}
          aria-label={recording ? 'Stop recording' : hero.title}
          className={cn('grid h-20 w-20 place-items-center rounded-full text-white shadow-lg transition disabled:opacity-60', recording ? 'animate-pulse bg-bad' : 'bg-accent hover:brightness-110')}
        >
          {state === 'uploading' ? <Loader2 className="h-8 w-8 animate-spin" /> : recording ? <Square className="h-7 w-7" /> : <Mic className="h-8 w-8" />}
        </button>
        <b className="text-[14px]">{state === 'uploading' ? 'Saving the recording…' : recording ? `Recording · ${clock} — tap to stop` : hero.title}</b>
        <span className="text-xs text-dim" role="status">{hero.hint}</span>
      </div>
    )
  }
  if (state === 'recording')
    return (
      <Button variant="danger" size="sm" onClick={() => rec.current?.stop()}>
        <Square className="h-3.5 w-3.5" /> Stop · {Math.floor(secs / 60)}:{String(secs % 60).padStart(2, '0')}
      </Button>
    )
  if (compact)
    return (
      <Button variant="ghost" size="icon" onClick={start} loading={state === 'uploading'} disabled={disabled} aria-label="Record a voice note">
        {state !== 'uploading' && <Mic className="h-4 w-4" />}
      </Button>
    )
  return (
    <Button variant="secondary" size="sm" onClick={start} loading={state === 'uploading'} disabled={disabled}>
      <Mic className="h-4 w-4" /> {label}
    </Button>
  )
}
