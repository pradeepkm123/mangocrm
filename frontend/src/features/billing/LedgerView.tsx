import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ExternalLink, Printer } from 'lucide-react'
import { get } from '@/lib/api'
import { fmtDate, ymd } from '@/lib/utils'
import { buttonClass } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Empty, ErrorState, SkeletonRows } from '@/components/ui/misc'
import { useDocSheet } from './doc-sheet-store'
import { Amt, money } from './kit'
import type { Ledger, LedgerRow } from './types'

const KIND: Record<string, string> = { invoice: 'Invoice', credit_note: 'Credit note', payment: 'Payment', purchase: 'Purchase bill' }

/**
 * The ledger table: opening balance, each document and payment with the running balance, and the
 * closing balance. `onOpen` opens a row's document in place (quick view); otherwise rows link to it.
 */
export function LedgerTable({ l, vendor, onOpen }: { l: Ledger; vendor?: boolean; onOpen?: (r: LedgerRow) => void }) {
  if (!l.rows.length && !l.opening) return <Empty title="No transactions in this period" />
  const ref = (r: LedgerRow): ReactNode => {
    if (!r.refId) return <span>{r.ref}</span>
    if (onOpen && !vendor) return <button type="button" className="font-semibold text-accent hover:underline" onClick={() => onOpen(r)}>{r.ref}</button>
    return <Link className="text-accent hover:underline print:text-inherit" to={vendor ? `/billing/purchases/${r.refId}` : `/billing/${r.refId}`}>{r.ref}</Link>
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] text-[13px]">
        <thead>
          <tr className="border-b border-line text-left text-[11px] font-bold uppercase tracking-wider text-faint">
            <th className="px-2 py-2">Date</th>
            <th className="px-2 py-2">Particulars</th>
            <th className="px-2 py-2 text-right">{vendor ? 'Bills' : 'Debit'}</th>
            <th className="px-2 py-2 text-right">{vendor ? 'Paid' : 'Credit'}</th>
            <th className="px-2 py-2 text-right">Balance</th>
          </tr>
        </thead>
        <tbody>
          <tr className="border-b border-line/60 text-dim">
            <td className="px-2 py-1.5">{l.from ? fmtDate(`${l.from}T12:00:00+05:30`) : ''}</td>
            <td className="px-2 py-1.5 font-semibold">Opening balance</td>
            <td />
            <td />
            <td className="px-2 py-1.5 text-right tabular-nums">{money(l.opening)}</td>
          </tr>
          {l.rows.map((r, i) => (
            <tr key={i} className="border-b border-line/60 align-top">
              <td className="whitespace-nowrap px-2 py-1.5">{fmtDate(r.date)}</td>
              <td className="px-2 py-1.5">
                <b>{KIND[r.kind] || r.kind}</b> {ref(r)}
                {r.note && <span className="block text-xs text-dim">{r.note}</span>}
              </td>
              <td className="px-2 py-1.5 text-right"><Amt v={r.debit} blankZero /></td>
              <td className="px-2 py-1.5 text-right"><Amt v={r.credit} blankZero /></td>
              <td className="px-2 py-1.5 text-right font-semibold tabular-nums">{money(r.balance)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t-2 border-line font-extrabold">
            <td className="px-2 py-2" colSpan={2}>Closing balance</td>
            <td className="px-2 py-2 text-right tabular-nums">{money(l.totals.debit)}</td>
            <td className="px-2 py-2 text-right tabular-nums">{money(l.totals.credit)}</td>
            <td className="px-2 py-2 text-right tabular-nums">{money(l.closing)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  )
}

/** A customer's ledger in a pop-up (all time), with the full page and a printable copy one tap away. */
export function LedgerDialog({ customer, onClose }: { customer: { id: string; name: string } | null; onClose: () => void }) {
  const id = customer?.id || ''
  const range = { from: '', to: ymd() }
  const q = useQuery({
    queryKey: ['billing', 'ledger', 'customer', id, range],
    queryFn: () => get<Ledger>(`/billing/ledger/customer/${id}?to=${range.to}`),
    enabled: !!customer,
  })
  const page = `/billing/ledger/customer/${id}`
  const l = q.data
  return (
    <Dialog
      open={!!customer}
      onOpenChange={(o) => !o && onClose()}
      className="max-w-3xl"
      title={`Ledger · ${customer?.name || ''}`}
      description={l ? (l.closing > 0 ? `Balance due ${money(l.closing)}` : l.closing < 0 ? `In advance ${money(-l.closing)}` : 'Nothing due') : 'Bills, credit notes and payments with the running balance.'}
    >
      <div className="mb-3 flex flex-wrap justify-end gap-2">
        <a href={`${page}?print=1`} target="_blank" rel="noreferrer" className={buttonClass({ variant: 'secondary', size: 'sm' })} aria-label="Print the ledger">
          <Printer className="h-4 w-4" /> Print
        </a>
        <Link to={page} onClick={onClose} className={buttonClass({ variant: 'ghost', size: 'sm' })}>
          <ExternalLink className="h-4 w-4" /> Full page
        </Link>
      </div>
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !l ? (
        <SkeletonRows rows={4} />
      ) : (
        <LedgerTable l={l} onOpen={(r) => r.refId && useDocSheet.getState().open(r.refId)} />
      )}
    </Dialog>
  )
}
