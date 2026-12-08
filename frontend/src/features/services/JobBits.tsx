import { fmtDateTime, cn } from '@/lib/utils'
import { FileList } from '@/components/media'
import { STAGE_LABEL, type JobPhoto } from './ops'

/** Job photos with their stage (Before / After / Report) on each thumbnail. */
export function PhotoGrid({ photos }: { photos: JobPhoto[] }) {
  if (!photos.length) return null
  return (
    <div className="flex flex-wrap gap-2">
      {photos.map((p) => (
        <figure key={p.id} className="relative">
          <FileList files={[p]} />
          <figcaption className="pointer-events-none absolute bottom-1 left-1 rounded-md bg-surface/90 px-1.5 text-[10.5px] font-bold text-dim">{STAGE_LABEL[p.stage] || p.stage}</figcaption>
        </figure>
      ))}
    </div>
  )
}

/** Timestamp tiles (Ticket created, Assigned, Work started, Finished, Resolved) — only those that happened. */
export function TimeTiles({ tiles, className }: { tiles: [string, string][]; className?: string }) {
  return (
    <div className={cn('grid grid-cols-2 gap-2 sm:grid-cols-3', className)}>
      {tiles.map(([k, v]) => (
        <div key={k} className="rounded-xl bg-s2 px-3 py-2">
          <p className="text-[11px] font-bold uppercase tracking-wider text-faint">{k}</p>
          <p className="text-[13px] font-semibold tabular-nums">{fmtDateTime(v)}</p>
        </div>
      ))}
    </div>
  )
}
