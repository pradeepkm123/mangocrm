import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { get, qs } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, SkeletonRows } from '@/components/ui/misc'
import { Table, money, th } from '../ui'

/** A balance: what is owed, or below zero what was paid ahead (never a negative debt). */
export const Balance = ({ p }: { p: number }) => (p < 0 ? <span className="text-ok">{money(-p)} paid ahead</span> : <>{money(p)}</>)

/** One calendar month of one account, worked out from its statement (backend: modules/partners/monthly-ledger.js). */
export type MonthRow = {
  month: string
  label: string
  opening: number
  billed: number
  received: number
  credited: number
  closing: number
  entries: number
  current: boolean
}
export type MonthsOf = { opening: number; closing: number; months: MonthRow[]; with?: { id: string; name: string }; name?: string }
type MonthEntries = {
  month: MonthRow
  opening: number
  closing: number
  rows: { date: string; kind: string; ref: string; note: string; debit: number; credit: number; balance: number }[]
}

type Words = {
  /** The account's balance at the start and the end of a month: "Owed", "Due to you". */
  owed?: string
  /** What is added to it: "Billed". */
  billed?: string
  /** What brings it down: "Paid". */
  paid?: string
}

/** The months of one account, newest first: what was owed at the start, billed, paid, credited, and owed at the end. */
export function MonthsTable({ months, words = {}, onOpen }: { months: MonthRow[]; words?: Words; onOpen: (m: MonthRow) => void }) {
  const { owed = 'Owed', billed = 'Billed', paid = 'Paid' } = words
  if (!months.length) return <Empty title="No months yet">Nothing has been billed yet.</Empty>
  return (
    <Table
      min={680}
      stack
      head={
        <tr>
          <th className={th}>Month</th>
          <th className={`${th} text-right`}>{owed} at start</th>
          <th className={`${th} text-right`}>{billed}</th>
          <th className={`${th} text-right`}>{paid}</th>
          <th className={`${th} text-right`}>Credited</th>
          <th className={`${th} text-right`}>{owed} at end</th>
          <th className={th} />
        </tr>
      }
    >
      {months.map((m) => (
        <tr key={m.month} className="border-t border-line">
          <td className={th}>
            {/* The month opens its entries too: in a narrow window the last column is off to the side. */}
            {m.entries ? <button type="button" className="font-semibold hover:text-accent" onClick={() => onOpen(m)}>{m.label}</button> : <span className="font-semibold">{m.label}</span>}
            {m.current && <Badge tone="neutral" className="ml-2">so far</Badge>}
          </td>
          <td className={`${th} text-right tabular-nums`} data-label={`${owed} at start`}><Balance p={m.opening} /></td>
          <td className={`${th} text-right tabular-nums`} data-label={billed}>{m.billed ? money(m.billed) : <span className="text-faint">—</span>}</td>
          <td className={`${th} text-right tabular-nums`} data-label={paid}>{m.received ? money(m.received) : <span className="text-faint">—</span>}</td>
          <td className={`${th} text-right tabular-nums`} data-label="Credited">{m.credited ? money(m.credited) : <span className="text-faint">—</span>}</td>
          <td className={`${th} text-right font-semibold tabular-nums`} data-label={`${owed} at end`}><Balance p={m.closing} /></td>
          <td className={`${th} text-right`}>
            <Button size="sm" variant="ghost" disabled={!m.entries} onClick={() => onOpen(m)}>
              {m.entries ? `${m.entries} ${m.entries === 1 ? 'entry' : 'entries'}` : 'No entries'}
            </Button>
          </td>
        </tr>
      ))}
    </Table>
  )
}

/** The entries of one month, with what was owed when it began and when it ended. */
export function MonthEntriesDialog({ url, title, month, onClose, words = {} }: { url: string; title: string; month: MonthRow | null; onClose: () => void; words?: Words }) {
  const { owed = 'Owed' } = words
  const q = useQuery({ queryKey: ['ledger-month', url, month?.month], queryFn: () => get<MonthEntries>(`${url}/${month!.month}`), enabled: !!month })
  return (
    <Dialog open={!!month} onOpenChange={(o) => !o && onClose()} className="max-w-3xl" title={`${title} · ${month?.label || ''}`} description={`${owed} at the start of the month and at its end, with every entry between.`}>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : (
        <Table
          min={560}
          stack
          head={
            <tr>
              <th className={th}>Date</th>
              <th className={th}>Entry</th>
              <th className={`${th} text-right`}>Debit</th>
              <th className={`${th} text-right`}>Credit</th>
              <th className={`${th} text-right`}>Balance</th>
            </tr>
          }
        >
          <tr className="border-t border-line bg-s2/50">
            <td className={th} />
            <td className={`${th} font-semibold`}>{owed} at start</td>
            <td className={th} />
            <td className={th} />
            <td className={`${th} text-right font-semibold tabular-nums`} data-label="Balance"><Balance p={q.data.opening} /></td>
          </tr>
          {q.data.rows.map((r, n) => (
            <tr key={n} className="border-t border-line">
              <td className={`${th} text-dim`}>{fmtDate(r.date)}</td>
              <td className={th}>
                <span className="font-semibold">{r.ref}</span>
                {r.note && <span className="block text-xs text-faint">{r.note}</span>}
              </td>
              <td className={`${th} text-right tabular-nums`} data-label="Debit">{r.debit ? money(r.debit) : ''}</td>
              <td className={`${th} text-right tabular-nums`} data-label="Credit">{r.credit ? money(r.credit) : ''}</td>
              <td className={`${th} text-right tabular-nums`} data-label="Balance"><Balance p={r.balance} /></td>
            </tr>
          ))}
          <tr className="border-t border-line font-extrabold">
            <td className={th} />
            <td className={th}>{owed} at end</td>
            <td className={th} />
            <td className={th} />
            <td className={`${th} text-right tabular-nums`} data-label="Balance"><Balance p={q.data.closing} /></td>
          </tr>
        </Table>
      )}
    </Dialog>
  )
}

/**
 * A partner's own ledger month by month, for its portal: a distributor's or dealer's with the company
 * (`/portal/trade/ledger/months`), a vendor's (`/portal/vendor/ledger/months`). Nothing to fill in: it follows the statement.
 */
export function PortalMonths({ base, words, title = 'Month by month' }: { base: string; words?: Words; title?: string }) {
  const q = useQuery({ queryKey: ['portal', 'ledger-months', base], queryFn: () => get<MonthsOf>(`${base}${qs({ months: 24 })}`) })
  const [open, setOpen] = useState<MonthRow | null>(null)
  return (
    <section className="mt-6" aria-label={title}>
      <h2 className="mb-1 text-sm font-extrabold">{title}</h2>
      <p className="mb-2 text-xs text-dim">Worked out by itself from your statement at the end of each month. A bill or payment corrected later changes its month and the ones after.</p>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : <MonthsTable months={q.data.months} words={words} onOpen={setOpen} />}
      <MonthEntriesDialog url={base} title={title} month={open} onClose={() => setOpen(null)} words={words} />
    </section>
  )
}
