import type { ReactNode } from 'react'
import { FileText, Pin } from 'lucide-react'
import type { FileRef } from '@/lib/types'
import { fmtBytes } from '@/lib/files'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/misc'
import type { Priority } from './types'
import { PRIORITY, TZ, isPicture, isVideo, safeUrl } from './util'

export function PriorityBadge({ priority }: { priority: Priority }) {
  return priority === 'normal' ? null : <Badge tone={PRIORITY[priority].tone}>{PRIORITY[priority].label}</Badge>
}

export function PinnedBadge() {
  return (
    <Badge tone="accent">
      <Pin className="h-3 w-3" aria-hidden /> Pinned
    </Badge>
  )
}

/** The small "label: value" pair of the detail panels. */
export function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-faint">{label}</dt>
      <dd className="break-words text-[13.5px] font-semibold">{children}</dd>
    </div>
  )
}

/** A one-figure tile (the counts on the pages). */
export function Figure({ label, value, tone }: { label: string; value: ReactNode; tone?: 'ok' | 'warn' | 'bad' }) {
  return (
    <div className="min-w-0 rounded-2xl border border-line bg-surface px-3 py-2.5">
      <b className={cn('block text-[20px] font-extrabold leading-tight tracking-tight', tone === 'ok' && 'text-ok', tone === 'warn' && 'text-warn', tone === 'bad' && 'text-bad')}>{value}</b>
      <small className="block text-[11.5px] font-bold leading-tight text-dim">{label}</small>
    </div>
  )
}

/** The calendar tile of an event: its day and month, in India time. */
export function DateTile({ at, className }: { at: string; className?: string }) {
  const d = new Date(at)
  return (
    <span className={cn('grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-tint leading-none text-accent', className)} aria-hidden>
      <span>
        <b className="block text-center text-[20px] font-extrabold">{d.toLocaleDateString('en-IN', { timeZone: TZ, day: 'numeric' })}</b>
        <small className="block text-center text-[10px] font-bold uppercase tracking-wider">{d.toLocaleDateString('en-IN', { timeZone: TZ, month: 'short' })}</small>
      </span>
    </span>
  )
}

/**
 * The files of a post or an event: pictures (a tap opens the full picture), videos with their own player, and PDFs
 * and other papers as links. Each opens through its signed link.
 */
export function Attachments({ files, className }: { files: FileRef[]; className?: string }) {
  if (!files.length) return null
  const pictures = files.filter(isPicture)
  const videos = files.filter(isVideo)
  const papers = files.filter((f) => !isPicture(f) && !isVideo(f))
  return (
    <div className={cn('space-y-3', className)}>
      {pictures.length > 0 && (
        <ul className={cn('grid gap-2', pictures.length > 1 && 'sm:grid-cols-2')} aria-label="Pictures">
          {pictures.map((f) => (
            <li key={f.id}>
              <a href={safeUrl(f.url)} target="_blank" rel="noreferrer" aria-label={`Open the picture ${f.name}`}>
                <img src={safeUrl(f.url)} alt={f.name} loading="lazy" className="max-h-80 w-full rounded-xl border border-line bg-s2 object-cover" />
              </a>
            </li>
          ))}
        </ul>
      )}
      {videos.length > 0 && (
        <ul className="space-y-2" aria-label="Videos">
          {videos.map((f) => (
            <li key={f.id}>
              <video controls preload="metadata" src={safeUrl(f.url)} aria-label={f.name} className="max-h-80 w-full rounded-xl border border-line bg-black" />
            </li>
          ))}
        </ul>
      )}
      {papers.length > 0 && (
        <ul className="space-y-1.5" aria-label="Documents">
          {papers.map((f) => (
            <li key={f.id}>
              <a href={safeUrl(f.url)} target="_blank" rel="noreferrer" className="flex items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2 hover:bg-hover" aria-label={`Open ${f.name}`}>
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-tint text-accent" aria-hidden><FileText className="h-[18px] w-[18px]" /></span>
                <span className="min-w-0 flex-1">
                  <b className="block truncate text-[13px]">{f.name}</b>
                  <small className="text-xs text-faint">{f.mime === 'application/pdf' ? 'PDF' : 'Document'} · {fmtBytes(f.size)}</small>
                </span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
