import { Eye } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import type { Item } from './merge'
import { GROUPS, type WidgetDef } from './registry'

/**
 * The hidden widgets: what each one shows, grouped, with a Show button each, so nothing that was hidden is ever lost. A hidden widget
 * comes back where it was in the order.
 */
export function HiddenDialog({ open, onOpenChange, items, onShow, onCloseAutoFocus }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  items: Item<WidgetDef>[]
  onShow: (id: string) => void
  onCloseAutoFocus: (e: Event) => void
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      onCloseAutoFocus={onCloseAutoFocus}
      title="Hidden widgets"
      description={items.length ? 'These are not on your dashboard now. Show one to put it back where it was.' : undefined}
      footer={<Button onClick={() => onOpenChange(false)}>Done</Button>}
    >
      {!items.length ? (
        <p className="py-6 text-center text-[13px] text-dim">Nothing is hidden. Every widget you may use is on your dashboard.</p>
      ) : (
        <div className="space-y-5">
          {GROUPS.map((g) => {
            const list = items.filter((i) => i.def.group === g)
            if (!list.length) return null
            return (
              <section key={g} aria-label={g}>
                <h3 className="mb-2 text-[11px] font-extrabold uppercase tracking-wider text-faint">{g}</h3>
                <ul className="space-y-2">
                  {list.map((i) => (
                    <li key={i.def.id} className="flex items-center gap-3 rounded-2xl bg-s2 px-3 py-2.5">
                      <span className="min-w-0 flex-1">
                        <b className="block text-[13.5px] [overflow-wrap:anywhere]">{i.def.title}</b>
                        <small className="block text-[12px] leading-snug text-dim [overflow-wrap:anywhere]">{i.def.description}</small>
                      </span>
                      <Button size="sm" variant="secondary" data-show={i.def.id} aria-label={`Show ${i.def.title}`} onClick={(e) => e.detail < 2 && onShow(i.def.id)}>
                        <Eye className="h-4 w-4" aria-hidden /> Show
                      </Button>
                    </li>
                  ))}
                </ul>
              </section>
            )
          })}
        </div>
      )}
    </Dialog>
  )
}
