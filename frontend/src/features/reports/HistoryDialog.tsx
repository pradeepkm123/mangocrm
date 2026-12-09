import { useEffect, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Activity, Clock, FileText, IndianRupee, MapPin, MessageCircle, Phone, Printer, StickyNote, Target, User, Wrench } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { ErrorState, SkeletonRows } from '@/components/ui/misc'
import { clock, dayHeading, printDialog, summaryLine } from './format'
import type { History, HistoryEvent, StaffRow } from './types'

const ICON: Record<string, ReactNode> = {
  call: <Phone className="h-3.5 w-3.5" />,
  attendance: <Clock className="h-3.5 w-3.5" />,
  note: <StickyNote className="h-3.5 w-3.5" />,
  visit: <MapPin className="h-3.5 w-3.5" />,
  whatsapp: <MessageCircle className="h-3.5 w-3.5" />,
  lead: <Target className="h-3.5 w-3.5" />,
  service: <Wrench className="h-3.5 w-3.5" />,
  warrantycase: <Wrench className="h-3.5 w-3.5" />,
  billing: <FileText className="h-3.5 w-3.5" />,
  billingdoc: <FileText className="h-3.5 w-3.5" />,
  payment: <IndianRupee className="h-3.5 w-3.5" />,
  customer: <User className="h-3.5 w-3.5" />,
}

const groupByDay = (events: HistoryEvent[]) => {
  const days: { day: string; events: HistoryEvent[] }[] = []
  for (const e of events) {
    const last = days.at(-1)
    if (last?.day === e.day) last.events.push(e)
    else days.push({ day: e.day, events: [e] })
  }
  return days
}

/** What one person did in the dates picked, newest first, a heading per day. */
export function HistoryDialog({ row, from, to, onClose }: { row: StaffRow | null; from: string; to: string; onClose: () => void }) {
  const open = !!row
  const q = useQuery({
    queryKey: ['staff-report', 'history', row?.id, from, to],
    queryFn: () => get<History>(`/staff-report/people/${row!.id}/history${qs({ from, to })}`),
    enabled: open,
  })
  useEffect(() => () => document.body.classList.remove('print-dialog'), [])
  const days = q.data ? groupByDay(q.data.events) : []

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      className="max-w-2xl"
      title={`${row?.name || ''} · history`}
      description={row ? summaryLine(row, from, to) : undefined}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Close</Button>
          <Button onClick={printDialog} disabled={!q.data?.events.length}><Printer className="h-4 w-4" /> Print</Button>
        </>
      }
    >
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows rows={6} /> : !days.length ? (
        <p className="py-10 text-center text-[13.5px] text-faint" data-testid="history-empty">Nothing in this period.</p>
      ) : (
        <div className="space-y-5" data-testid="history-days">
          {days.map((d) => (
            <section key={d.day} aria-label={dayHeading(d.day)}>
              <h4 className="sticky top-0 z-[1] -mx-1 mb-2 bg-surface px-1 py-1 text-[11px] font-extrabold uppercase tracking-[0.12em] text-faint">
                {dayHeading(d.day)} · {d.events.length}
              </h4>
              <ol className="space-y-1.5">
                {d.events.map((e, i) => (
                  <li key={`${e.at}-${i}`} className="flex items-start gap-3 rounded-xl border border-line px-3 py-2">
                    <span className="mt-0.5 w-[62px] shrink-0 text-[11.5px] font-bold tabular-nums text-dim">{clock(e.at)}</span>
                    <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-lg bg-tint text-accent" aria-hidden>{ICON[e.kind] || <Activity className="h-3.5 w-3.5" />}</span>
                    <span className="min-w-0 flex-1 break-words text-[13px] leading-snug">{e.text}</span>
                  </li>
                ))}
              </ol>
            </section>
          ))}
          {q.data.more && <p className="text-center text-[12px] text-faint">Showing the latest 400 entries. Pick fewer dates to see the rest.</p>}
        </div>
      )}
    </Dialog>
  )
}
