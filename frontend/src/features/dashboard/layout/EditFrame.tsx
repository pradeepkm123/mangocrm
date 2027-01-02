import { useId, type MouseEvent, type ReactNode } from 'react'
import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { ArrowLeft, ArrowRight, EyeOff, GripVertical } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Select } from '@/components/ui/form'
import type { Item } from './merge'
import type { WidgetDef } from './registry'
import { SPANS, SPAN_LABEL, type Span } from './spans'
import { useStill } from './useLayout'

/**
 * A second press of a double-click is dropped. The widget moves or goes when the first press is handled, so the second would land on the
 * button of whichever widget is under the mouse now and hide or move that one too. (A key press has no click count, so the keyboard is unaffected.)
 */
const once = (fn: () => void) => (e: MouseEvent<HTMLElement>) => {
  if (e.detail < 2) fn()
}

const tool = 'grid h-9 w-9 shrink-0 place-items-center rounded-full text-dim transition hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--ring)] disabled:opacity-40 disabled:pointer-events-none sm:h-8 sm:w-8'

/**
 * One widget while the arrangement is being edited: a frame with its title and handle, Move earlier / Move later, its width and Hide.
 * What is inside is a picture of the widget: it cannot be pressed or focused, so dragging never opens anything.
 */
export function EditFrame({ item, index, count, className, busy, stretch, onMove, onHide, onSpan, children }: {
  item: Item<WidgetDef>
  /** Its place among the widgets that are drawn (0 based) and how many there are. */
  index: number
  count: number
  className: string
  busy: boolean
  stretch: boolean
  onMove: (by: -1 | 1) => void
  onHide: () => void
  onSpan: (span: Span) => void
  children: ReactNode
}) {
  const { id, title } = item.def
  const titleId = useId()
  const still = useStill()
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id, disabled: busy, transition: still ? null : { duration: 180, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' } })
  return (
    <div
      ref={setNodeRef}
      role="group"
      aria-labelledby={titleId}
      data-widget={id}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(className, 'relative flex flex-col rounded-[30px] border-2 border-dashed border-accent/45 bg-[color-mix(in_srgb,var(--surface)_55%,transparent)] p-2', isDragging && 'z-20 opacity-40')}
    >
      <div className="flex flex-wrap items-center gap-1 px-1 pb-2">
        <button
          type="button"
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          aria-label={`Drag ${title}`}
          data-handle={id}
          className="grid h-9 w-9 shrink-0 cursor-grab touch-none place-items-center rounded-full text-dim transition hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--ring)] active:cursor-grabbing sm:h-8 sm:w-8"
        >
          <GripVertical className="h-[18px] w-[18px]" aria-hidden />
        </button>
        <span id={titleId} className="min-w-[5.5rem] flex-1 basis-24 text-[13px] font-extrabold leading-tight [overflow-wrap:anywhere]">
          {title}
        </span>
        <div className="flex flex-wrap items-center gap-1">
          <button type="button" className={tool} disabled={busy || index === 0} onClick={once(() => onMove(-1))} aria-label={`Move ${title} earlier`} data-move={`earlier:${id}`}>
            <ArrowLeft className="h-4 w-4" aria-hidden />
          </button>
          <button type="button" className={tool} disabled={busy || index === count - 1} onClick={once(() => onMove(1))} aria-label={`Move ${title} later`} data-move={`later:${id}`}>
            <ArrowRight className="h-4 w-4" aria-hidden />
          </button>
          <Select aria-label={`Width of ${title}`} value={item.span} disabled={busy} onChange={(e) => onSpan(Number(e.target.value) as Span)} className="h-9 w-auto min-w-0 max-w-full py-0 text-xs font-bold sm:h-8">
            {SPANS.map((s) => (
              <option key={s} value={s}>
                {SPAN_LABEL[s]}
              </option>
            ))}
          </Select>
          <button type="button" className={cn(tool, 'flex w-auto items-center justify-center gap-1 px-2.5 text-xs font-bold sm:w-auto')} disabled={busy} onClick={once(onHide)} aria-label={`Hide ${title}`} data-hide={id}>
            <EyeOff className="h-4 w-4" aria-hidden />
            <span className="hidden @min-[380px]:inline">Hide</span>
          </button>
        </div>
      </div>
      {/* A picture of the widget as it would look: inert, so it takes no press and no focus. */}
      <div inert className={cn('pointer-events-none min-h-0 flex-1 select-none overflow-hidden rounded-[24px]', stretch ? '[&>*]:h-full' : '[&>*]:static!')}>
        {children}
      </div>
    </div>
  )
}
