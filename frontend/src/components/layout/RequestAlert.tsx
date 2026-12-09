import { useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import * as D from '@radix-ui/react-dialog'
import { BellRing } from 'lucide-react'
import { post } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { useTicketSheet } from '@/features/services/sheet-store'
import { REQUEST_TYPES, useRequestAlerts } from './request-alerts'

/**
 * "New request" pop-up: a leave / attendance request, a discount or material request, a credit
 * approval or a call to ignore, the moment it reaches someone who decides it. "Later" leaves it
 * unread in the bell; the other button marks it read and opens it (a ticket opens in its quick view).
 */
export function RequestAlertHost() {
  const n = useRequestAlerts((s) => s.queue[0])
  const more = useRequestAlerts((s) => s.queue.length - 1)
  const next = useRequestAlerts((s) => s.next)
  const navigate = useNavigate()
  const qc = useQueryClient()

  const open = async () => {
    if (!n) return
    next()
    try {
      await post(`/notifications/${n.id}/read`)
    } catch {
      // Opening the request matters more than the read mark: the bell still lists it.
    }
    qc.invalidateQueries({ queryKey: ['notifications'] })
    const ticket = n.link?.match(/^\/services\/([a-f0-9]{24})$/)
    if (ticket) useTicketSheet.getState().open(ticket[1])
    else if (n.link) navigate(n.link)
  }

  return (
    <D.Root open={!!n} onOpenChange={(o) => !o && next()}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-[60] bg-[rgba(23,23,60,0.35)] backdrop-blur-[3px] data-[state=open]:animate-in" />
        {n && (
          <D.Content className="fixed left-1/2 top-1/2 z-[60] w-[calc(100vw-24px)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-[28px] border border-card-line bg-surface px-6 pb-6 pt-7 text-center shadow-pop outline-none data-[state=open]:animate-in">
            <span className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-accent text-accent-fg shadow-pop" aria-hidden>
              <BellRing className="h-6 w-6" />
            </span>
            <p className="mt-4 text-[11px] font-extrabold uppercase tracking-[0.18em] text-accent">New request</p>
            <D.Title className="mt-1 text-lg font-extrabold tracking-tight">{n.title}</D.Title>
            <D.Description className="mt-2 text-[13.5px] leading-relaxed text-dim">{n.body || 'Open it to decide.'}</D.Description>
            {more > 0 && <p className="mt-2 text-xs font-semibold text-faint">{more} more waiting after this</p>}
            <div className="mt-6 grid grid-cols-2 gap-2">
              <Button variant="secondary" onClick={next}>Later</Button>
              <Button onClick={open}>{REQUEST_TYPES[n.type] || 'Open'}</Button>
            </div>
          </D.Content>
        )}
      </D.Portal>
    </D.Root>
  )
}
