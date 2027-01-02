import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { toast } from 'sonner'
import { DndContext, DragOverlay, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type Announcements, type DragEndEvent, type DragStartEvent } from '@dnd-kit/core'
import { SortableContext, arrayMove, rectSortingStrategy, sortableKeyboardCoordinates } from '@dnd-kit/sortable'
import { RotateCcw, SlidersHorizontal } from 'lucide-react'
import { ApiError } from '@/lib/api'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { useConfirm } from '@/components/ui/dialog'
import { Empty, ErrorState, Skeleton } from '@/components/ui/misc'
import type { DashCtx, SourceKey } from './context'
import { EditFrame } from './EditFrame'
import { HiddenDialog } from './HiddenDialog'
import { moveShown, reorderShown, resolve, sameArrangement, setHidden, setSpan, shownIds, withKept, type Item } from './merge'
import { defaultSpan, isKnownWidget, presentWidgets, stackedOrder, widgetById, type WidgetDef } from './registry'
import { SPAN_LABEL, spanClass, type Span } from './spans'
import { useLeaveGuard, useOnce, useStill, type useDashboardLayout } from './useLayout'

type Layout = ReturnType<typeof useDashboardLayout>

/** A cell of the 12-column grid: where a widget sits and how wide it is. Each is a container, so what is inside follows its own width. */
const cellClass = (i: Item<WidgetDef>) => cn('min-w-0 @container empty:hidden', spanClass(i.span, i.def.size ?? 'block'), i.def.section && 'mt-4')

const say = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Something went wrong. Try again.')

function focusHandle(id: string) {
  document.querySelector<HTMLElement>(`[data-handle="${id}"]`)?.focus()
}

/**
 * The dashboard's grid, and the Super Admin's way of arranging it. Everyone draws the same grid: the standard order and widths
 * when nothing is saved. The Super Admin's Customize mode frames every widget (handle, move buttons, width, hide), keeps a working copy
 * that is only saved on Save, and asks before anything unsaved is thrown away.
 */
export function LayoutBoard({ ctx, layout }: { ctx: DashCtx; layout: Layout }) {
  const confirm = useConfirm()
  const once = useOnce()
  const still = useStill()
  const present = presentWidgets(ctx)
  const span = (w: WidgetDef) => defaultSpan(w, ctx)
  const view = resolve(present, layout.entries, span)
  const savedView = resolve(present, layout.saved, span)
  const { editing } = layout
  const dirty = editing && !sameArrangement(view, savedView)
  const shown = view.filter((i) => !i.hidden)
  const hidden = view.filter((i) => i.hidden)
  const busy = layout.saving || layout.resetting

  const [tray, setTray] = useState(false)
  const [said, setSaid] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [active, setActive] = useState<string | null>(null)
  const customizeRef = useRef<HTMLButtonElement>(null)
  const barRef = useRef<HTMLHeadingElement>(null)
  const trayRef = useRef<HTMLButtonElement>(null)
  const saveRef = useRef<HTMLButtonElement>(null)
  const resetRef = useRef<HTMLButtonElement>(null)
  const noticeRef = useRef<HTMLDivElement>(null)
  // Where keyboard focus goes once the page has changed (the control that was pressed may have moved, or gone).
  const after = useRef<(() => void) | null>(null)
  const trayFocus = useRef<string | null>(null)
  useEffect(() => {
    const go = after.current
    after.current = null
    go?.()
  })
  const toCustomize = () => {
    const go = () => customizeRef.current?.focus()
    after.current = go
    // A question that was just closed gives focus back to where it was asked; this is where it belongs now.
    window.setTimeout(() => document.activeElement === document.body && go(), 150)
  }

  useLeaveGuard(dirty, async () => (await confirm({ title: 'Leave without saving?', body: 'The changes you made to your dashboard are not saved yet. If you leave now, they are lost.', confirm: 'Leave without saving', danger: true })).ok)

  // ---------- changes to the working copy ----------
  const apply = (items: Item<WidgetDef>[]) => {
    setProblem(null)
    layout.setDraft(withKept(layout.entries, items, isKnownWidget))
  }
  const move = (id: string, by: -1 | 1) => {
    const next = moveShown(view, id, by)
    const at = shownIds(next).indexOf(id)
    apply(next)
    setSaid(`Moved ${widgetById(id)?.title} to position ${at + 1} of ${shown.length}.`)
    after.current = () => {
      const pick = (d: string) => document.querySelector<HTMLButtonElement>(`[data-move="${d}:${id}"]`)
      const first = pick(by === -1 ? 'earlier' : 'later')
      const other = pick(by === -1 ? 'later' : 'earlier')
      const next = first && !first.disabled ? first : other && !other.disabled ? other : null
      if (next) next.focus()
      else focusHandle(id)
    }
  }
  const hide = (id: string) => {
    const at = shown.findIndex((i) => i.def.id === id)
    const neighbour = shown[at + 1] ?? shown[at - 1]
    apply(setHidden(view, id, true))
    setSaid(`${widgetById(id)?.title} is hidden. It is in the list of hidden widgets.`)
    after.current = () => (neighbour ? focusHandle(neighbour.def.id) : trayRef.current?.focus())
  }
  const show = (id: string) => {
    apply(setHidden(view, id, false))
    setSaid(`${widgetById(id)?.title} is shown again.`)
    if (hidden.length <= 1) {
      // The last one: the list closes and focus goes to the widget that came back.
      trayFocus.current = id
      setTray(false)
    } else {
      after.current = () => document.querySelector<HTMLElement>('[data-show]')?.focus()
    }
  }
  const resize = (id: string, to: Span) => {
    apply(setSpan(view, id, to))
    setSaid(`${widgetById(id)?.title} is now ${SPAN_LABEL[to].toLowerCase()}.`)
  }

  // ---------- leaving Customize mode ----------
  // Where focus goes after a request fails: the control that was pressed is disabled while it runs, so the page would otherwise drop it on the body.
  const refocus = (get: () => HTMLElement | null) => {
    after.current = () => get()?.focus()
    window.setTimeout(() => document.activeElement === document.body && get()?.focus(), 150)
  }
  const refused = (e: unknown, what: string, back: () => HTMLElement | null) => {
    if (e instanceof ApiError && e.status === 403) {
      // The role changed: nothing can be saved any more, and the page says so.
      setNotice(e.message)
      toast.error(e.message)
      layout.end()
      layout.refresh()
      refocus(() => noticeRef.current)
      return true
    }
    setProblem(`${what} ${say(e)}`)
    refocus(back)
    return false
  }
  const begin = () => {
    setNotice(null)
    setProblem(null)
    layout.begin()
    after.current = () => barRef.current?.focus()
  }
  const save = () =>
    once(async () => {
      setProblem(null)
      try {
        // The whole arrangement, hidden widgets too, plus what is saved for widgets that are not available right now.
        await layout.save(withKept(layout.entries, view, isKnownWidget))
      } catch (e) {
        refused(e, 'Not saved.', () => saveRef.current)
        return
      }
      layout.end()
      setSaid('Your dashboard arrangement is saved.')
      toast.success('Dashboard arrangement saved')
      toCustomize()
    })
  const cancel = () =>
    once(async () => {
      if (dirty && !(await confirm({ title: 'Discard your changes?', body: 'The changes you made to your dashboard have not been saved. They are lost if you cancel.', confirm: 'Discard changes', danger: true })).ok) return
      layout.end()
      setProblem(null)
      setSaid('Changes discarded. Your dashboard is as it was.')
      toCustomize()
    })
  const reset = () =>
    once(async () => {
      const ok = await confirm({
        title: 'Reset to the standard layout?',
        body: 'Every widget comes back in the standard order and width. This also removes the arrangement you saved, and any changes you have not saved.',
        confirm: 'Reset to default',
        danger: true,
      })
      if (!ok.ok) return
      try {
        await layout.reset()
      } catch (e) {
        refused(e, 'Not reset.', () => resetRef.current)
        return
      }
      layout.end()
      setSaid('Your dashboard is back to the standard layout.')
      toast.success('Dashboard reset to the standard layout')
      toCustomize()
    })

  // Ctrl+S (Command+S) saves from anywhere in the list: the Save button is above every frame, and with five controls on each a keyboard
  // user would have to tab back through them all to reach it.
  const latest = useRef({ save, dirty, busy })
  useEffect(() => {
    latest.current = { save, dirty, busy }
  })
  useEffect(() => {
    if (!editing) return
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 's') return
      e.preventDefault()
      const now = latest.current
      if (now.dirty && !now.busy && !document.querySelector('[role="dialog"]')) void now.save()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [editing])

  // ---------- dragging ----------
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
  const ids = shownIds(view)
  const title = (id: unknown) => widgetById(String(id))?.title ?? 'The widget'
  const place = (id: unknown) => ids.indexOf(String(id)) + 1
  const announcements: Announcements = {
    onDragStart: ({ active: a }) => `Picked up ${title(a.id)}. It is in position ${place(a.id)} of ${ids.length}.`,
    // Over itself (straight after picking up) says nothing, so "Picked up" is not talked over.
    onDragOver: ({ active: a, over }) => (over ? (over.id === a.id ? undefined : `${title(a.id)} is over position ${place(over.id)} of ${ids.length}.`) : `${title(a.id)} is not over a place it can be dropped.`),
    onDragEnd: ({ active: a, over }) => (over && over.id !== a.id ? `Moved ${title(a.id)} to position ${place(over.id)} of ${ids.length}.` : `${title(a.id)} was dropped where it was, in position ${place(a.id)} of ${ids.length}.`),
    onDragCancel: ({ active: a }) => `Moving ${title(a.id)} was cancelled. It is still in position ${place(a.id)} of ${ids.length}.`,
  }
  const dragEnd = ({ active: a, over }: DragEndEvent) => {
    setActive(null)
    const id = String(a.id)
    after.current = () => focusHandle(id)
    if (!over || over.id === a.id) return
    apply(reorderShown(view, arrayMove(ids, ids.indexOf(id), ids.indexOf(String(over.id)))))
  }

  // ---------- where a widget's figures failed to load: one message at the first of them, none of the rest ----------
  const failed = (d: WidgetDef): SourceKey | undefined => d.needs?.find((s) => ctx[s].error && ctx[s].data === undefined)
  const lead: Partial<Record<SourceKey, string>> = {}
  for (const i of shown) {
    const s = failed(i.def)
    if (s && !lead[s]) lead[s] = i.def.id
  }

  // ---------- the page ----------
  if (layout.waiting) {
    return (
      <div className="grid grid-cols-12 gap-3 md:gap-4" aria-busy="true" aria-label="Loading your dashboard">
        <Skeleton className="col-span-12 h-64 rounded-[30px] lg:col-span-8" />
        <Skeleton className="col-span-12 h-64 rounded-[30px] lg:col-span-4" />
        <Skeleton className="col-span-12 h-80 rounded-[26px] lg:col-span-8" />
        <Skeleton className="col-span-12 h-80 rounded-[26px] lg:col-span-4" />
      </div>
    )
  }

  const hiddenCount = hidden.length
  // Nothing saved: on phones and tablets the standard arrangement stacks in its own order (see stackedOrder), not simply top to bottom.
  const stacked = !layout.saved && !editing ? stackedOrder(shown.map((i) => i.def.id)) : null
  return (
    <>
      <p role="status" aria-live="polite" className="sr-only">{said}</p>
      {/* The greeting is the page's heading while it is drawn; without it (hidden, or while arranging) the page still has one. */}
      {(editing || !shown.some((i) => i.def.id === 'welcome')) && <h1 className="sr-only">Dashboard</h1>}

      {layout.failed && (
        <div role="alert" className="mb-3 flex flex-wrap items-center gap-3 rounded-2xl bg-warn-d px-4 py-3 text-[13px] font-semibold text-warn">
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">Your saved arrangement could not be loaded, so the standard layout is shown. {layout.failed.message}</span>
          <Button size="sm" variant="secondary" onClick={layout.retry}>Try again</Button>
        </div>
      )}
      {notice && (
        <div ref={noticeRef} tabIndex={-1} role="alert" className="mb-3 rounded-2xl bg-warn-d px-4 py-3 text-[13px] font-semibold text-warn outline-none [overflow-wrap:anywhere]">
          {notice} Your dashboard is shown as it was saved.
        </div>
      )}

      {layout.canCustomize && !editing && (
        <div className="mb-3 flex justify-end">
          <Button ref={customizeRef} variant="secondary" onClick={begin}>
            <SlidersHorizontal className="h-4 w-4" aria-hidden /> Customize dashboard
          </Button>
        </div>
      )}

      {editing && (
        <>
          <section aria-label="Customize your dashboard" className="glass-frosted sticky top-[84px] z-10 mb-3 rounded-[22px] border border-card-line p-2.5 shadow-pop sm:p-3">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <div className="min-w-0 flex-1 basis-48">
                <h2 ref={barRef} tabIndex={-1} className="text-[15px] font-extrabold tracking-tight outline-none">Customizing your dashboard</h2>
                <p className="text-[12.5px] font-semibold text-dim" aria-live="polite">{dirty ? 'You have changes that are not saved.' : 'No changes yet.'}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button ref={trayRef} size="sm" variant="secondary" onClick={() => setTray(true)} disabled={busy} aria-label={`Hidden widgets (${hiddenCount})`}>
                  <span className="sm:hidden" aria-hidden>Hidden ({hiddenCount})</span>
                  <span className="hidden sm:inline" aria-hidden>Hidden widgets ({hiddenCount})</span>
                </Button>
                <Button ref={resetRef} size="sm" variant="ghost" onClick={reset} disabled={busy || (!layout.saved && !dirty)} loading={layout.resetting} aria-label="Reset to default">
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                  <span className="sm:hidden" aria-hidden>Reset</span>
                  <span className="hidden sm:inline" aria-hidden>Reset to default</span>
                </Button>
                <Button size="sm" variant="secondary" onClick={cancel} disabled={busy}>Cancel</Button>
                <Button ref={saveRef} size="sm" onClick={save} disabled={!dirty || busy} loading={layout.saving} aria-keyshortcuts="Control+S Meta+S">Save</Button>
              </div>
            </div>
            {problem && <p role="alert" className="mt-2 rounded-xl bg-bad-d px-3 py-2 text-[12.5px] font-semibold text-bad [overflow-wrap:anywhere]">{problem}</p>}
          </section>
          <p className="mb-4 px-1 text-[12.5px] leading-relaxed text-dim">
            Drag a widget by its handle, or use Move earlier and Move later. Choose how wide it is, or hide what you do not need: hidden widgets are kept in the list and can be shown again. Widths apply on large screens; on phones and tablets the widgets stack, and small figures sit two or three to a row. Nothing changes until you press Save (Ctrl+S, or Command+S on a Mac, also saves). The arrangement is saved for your login only: nobody else’s dashboard changes, and hiding a widget does not delete any data or change a figure.
          </p>
        </>
      )}

      {!editing && !shown.length && (
        <Empty title="Everything on your dashboard is hidden">
          {layout.canCustomize ? 'Press Customize dashboard, then Hidden widgets, to show what you need.' : 'There is nothing to show here yet.'}
        </Empty>
      )}

      {editing && !shown.length && (
        <Empty title="Every widget is hidden">Open Hidden widgets and press Show on what you want on your dashboard.</Empty>
      )}

      {editing ? (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          accessibility={{ announcements, screenReaderInstructions: { draggable: 'To pick up a widget, press Space or Enter on its drag handle. Use the arrow keys to move it, Space or Enter to drop it, and Escape to cancel. You can also use the Move earlier and Move later buttons.' } }}
          onDragStart={(e: DragStartEvent) => setActive(String(e.active.id))}
          onDragEnd={dragEnd}
          onDragCancel={() => setActive(null)}
        >
          <SortableContext items={ids} strategy={rectSortingStrategy}>
            <div className="grid grid-cols-12 gap-3 md:gap-4">
              {shown.map((i, n) => (
                <EditFrame
                  key={i.def.id}
                  item={i}
                  index={n}
                  count={shown.length}
                  className={cellClass(i)}
                  busy={busy}
                  stretch={i.def.fill !== false}
                  onMove={(by) => move(i.def.id, by)}
                  onHide={() => hide(i.def.id)}
                  onSpan={(s) => resize(i.def.id, s)}
                >
                  {failed(i.def) ? <p className="rounded-[22px] bg-bad-d p-4 text-[12.5px] font-semibold text-bad">Its figures could not be loaded just now.</p> : <i.def.Component />}
                </EditFrame>
              ))}
            </div>
          </SortableContext>
          <DragOverlay dropAnimation={still ? null : undefined}>
            {active ? <div className="rounded-2xl bg-surface px-4 py-3 text-[13px] font-extrabold shadow-pop ring-2 ring-accent">{title(active)}</div> : null}
          </DragOverlay>
        </DndContext>
      ) : (
        <div className="grid grid-cols-12 gap-3 md:gap-4">
          {shown.map((i) => {
            const s = failed(i.def)
            if (s) {
              return lead[s] === i.def.id ? (
                <div key={i.def.id} className="col-span-12 @container">
                  <ErrorState error={ctx[s].error} onRetry={ctx[s].refetch} />
                </div>
              ) : null
            }
            return (
              <div
                key={i.def.id}
                data-widget={i.def.id}
                className={cn(cellClass(i), i.def.fill !== false && '[&>*]:h-full', stacked && 'max-lg:order-(--stack)')}
                style={stacked ? ({ '--stack': stacked.get(i.def.id) } as CSSProperties) : undefined}
              >
                <i.def.Component />
              </div>
            )
          })}
        </div>
      )}

      <HiddenDialog
        open={tray}
        onOpenChange={setTray}
        items={hidden}
        onShow={show}
        onCloseAutoFocus={(e) => {
          // The list has no trigger of its own (it is opened from the bar), so the browser would drop focus on the page: it goes back to the
          // Hidden widgets button, or to the widget that was just shown.
          const id = trayFocus.current
          trayFocus.current = null
          e.preventDefault()
          if (id) window.setTimeout(() => focusHandle(id), 0)
          else trayRef.current?.focus()
        }}
      />
    </>
  )
}
