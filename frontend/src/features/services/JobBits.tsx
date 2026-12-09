import type { ReactNode, Ref } from 'react'
import { ChevronDown, type LucideIcon } from 'lucide-react'
import { fmtDateTime, cn } from '@/lib/utils'
import { FileList } from '@/components/media'
import { Panel } from '@/components/ui/misc'
import { STAGE_LABEL, type JobPhoto } from './ops'

/**
 * A ticket section. On the full ticket page it is the usual Panel card (`title`, `actions`,
 * `className` go to the Panel unchanged). Inside the ticket quick-view panel (`bare`) it is a block
 * under a divider with a small uppercase heading (`label`, `icon`), like the lead panel's sections.
 * With `toggle` the bare heading opens and closes the section.
 */
export function JobFrame({ bare, title, label, icon: Icon, iconClass = 'text-accent', actions, className, toggle, sectionRef, children }: {
  bare?: boolean
  title?: ReactNode
  label: string
  icon: LucideIcon
  iconClass?: string
  actions?: ReactNode
  className?: string
  toggle?: { open: boolean; onToggle: () => void; extra?: ReactNode }
  sectionRef?: Ref<HTMLElement>
  children?: ReactNode
}) {
  if (!bare)
    return (
      <Panel title={title} actions={actions} className={className}>
        {children}
      </Panel>
    )
  const heading = (
    <>
      <Icon className={cn('h-4 w-4 shrink-0', iconClass)} aria-hidden /> {label}
      {toggle?.extra && <span className="font-semibold normal-case tracking-normal">{toggle.extra}</span>}
    </>
  )
  return (
    <section ref={sectionRef} aria-label={label} className="scroll-mt-4 border-t border-line pt-5">
      <div className="mb-2.5 flex flex-wrap items-center gap-2">
        {toggle ? (
          <h3 className="flex min-w-0 flex-1">
            <button type="button" onClick={toggle.onToggle} aria-expanded={toggle.open} className="-my-2 flex w-full items-center gap-2 py-2 text-left text-[11.5px] font-extrabold uppercase tracking-wider text-faint hover:text-fg">
              {heading}
              <ChevronDown className={cn('ml-auto h-4 w-4 shrink-0 transition-transform', !toggle.open && '-rotate-90')} aria-hidden />
            </button>
          </h3>
        ) : (
          <h3 className="flex min-w-0 flex-1 items-center gap-2 text-[11.5px] font-extrabold uppercase tracking-wider text-faint">{heading}</h3>
        )}
        {actions}
      </div>
      {children}
    </section>
  )
}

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
