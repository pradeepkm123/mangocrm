import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { ArrowLeft, FilePlus2, Printer, ShieldCheck } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { fmtDate, ymd } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button, buttonClass } from '@/components/ui/button'
import { Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { Amt, DateRange, money, periodLabel, type Range } from './kit'
import { TermsDialog } from './tabs/CustomersTab'
import type { Ledger, LedgerRow } from './types'

const KIND: Record<string, string> = { invoice: 'Invoice', credit_note: 'Credit note', payment: 'Payment', purchase: 'Purchase bill' }

/** Customer or vendor ledger: opening balance, documents, payments and running balance. */
export default function LedgerPage() {
  const { kind = 'customer', id = '' } = useParams()
  const vendor = kind === 'vendor'
  const can = useCan()
  const org = useAuth((s) => s.profile?.tenant)
  const [range, setRange] = useState<Range>({ from: '', to: ymd() })
  const [terms, setTerms] = useState(false)
  const { data: l, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ['billing', 'ledger', kind, id, range],
    queryFn: () => get<Ledger>(`/billing/ledger/${vendor ? 'vendor' : 'customer'}/${id}${qs(range)}`),
    placeholderData: keepPreviousData,
  })
  const link = (r: LedgerRow) => (r.refId ? (vendor ? `/billing/purchases/${r.refId}` : `/billing/${r.refId}`) : null)
  return (
    <div className="page-in">
      <div className="no-print">
        <Link to={`/billing?tab=${vendor ? 'vendors' : 'customers'}`} className="mb-3 mt-2 inline-flex items-center gap-1.5 text-[13px] font-bold text-dim hover:text-accent">
          <ArrowLeft className="h-4 w-4" /> {vendor ? 'Vendors' : 'Customers'}
        </Link>
        <div className="mb-4 flex flex-wrap items-end gap-2">
          <h1 className="mr-auto text-[26px] font-extrabold tracking-tight">{l?.party.name || 'Ledger'}</h1>
          <DateRange value={range} onChange={setRange} allowAll />
          {!vendor && can('customers.edit') && can('billing.approve') && (
            <Button variant="secondary" onClick={() => setTerms(true)}>
              <ShieldCheck className="h-4 w-4" /> Terms
            </Button>
          )}
          {!vendor && can('billing.create') && (
            <Link to={`/billing/new?type=invoice&customer=${id}`} className={buttonClass({ variant: 'secondary' })}>
              <FilePlus2 className="h-4 w-4" /> Invoice
            </Link>
          )}
          <Button variant="secondary" onClick={() => window.print()} disabled={!l}>
            <Printer className="h-4 w-4" /> Print
          </Button>
        </div>
      </div>
      {error ? (
        <ErrorState error={error} onRetry={refetch} />
      ) : isLoading || !l ? (
        <SkeletonRows rows={8} />
      ) : (
        <Panel className={`print:border-0 print:p-0 print:shadow-none ${isFetching ? 'opacity-60' : ''}`}>
          <header className="mb-4 flex flex-wrap justify-between gap-4 border-b border-line pb-4">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-faint">{vendor ? 'Vendor ledger' : 'Customer statement'}</p>
              <h2 className="text-lg font-extrabold">{l.party.name}</h2>
              {l.party.company && <p className="text-[13px]">{l.party.company}</p>}
              {l.party.address && <p className="max-w-xs whitespace-pre-line text-[13px] text-dim">{l.party.address}</p>}
              <p className="text-[13px] text-dim">{[l.party.state, l.party.phone, l.party.gstin && `GSTIN ${l.party.gstin}`].filter(Boolean).join(' · ')}</p>
            </div>
            <div className="text-right text-[13px]">
              <p className="font-bold">{org?.settings?.legalName || org?.name}</p>
              <p className="text-dim">{periodLabel(l)}</p>
              <p className="mt-2 text-[11px] font-bold uppercase tracking-wider text-faint">{vendor ? 'Payable' : 'Balance due'}</p>
              <p className={`text-xl font-extrabold tabular-nums ${l.closing > 0 ? (vendor ? 'text-warn' : 'text-bad') : ''}`}>{money(l.closing)}</p>
            </div>
          </header>
          {!l.rows.length && !l.opening ? (
            <Empty title="No transactions in this period" />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-[13px]">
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
                  {l.rows.map((r, i) => {
                    const to = link(r)
                    return (
                      <tr key={i} className="border-b border-line/60 align-top">
                        <td className="whitespace-nowrap px-2 py-1.5">{fmtDate(r.date)}</td>
                        <td className="px-2 py-1.5">
                          <b>{KIND[r.kind] || r.kind}</b>{' '}
                          {to ? (
                            <Link className="text-accent hover:underline print:text-inherit" to={to}>
                              {r.ref}
                            </Link>
                          ) : (
                            <span>{r.ref}</span>
                          )}
                          {r.note && <span className="block text-xs text-dim">{r.note}</span>}
                        </td>
                        <td className="px-2 py-1.5 text-right">
                          <Amt v={r.debit} blankZero />
                        </td>
                        <td className="px-2 py-1.5 text-right">
                          <Amt v={r.credit} blankZero />
                        </td>
                        <td className="px-2 py-1.5 text-right font-semibold tabular-nums">{money(r.balance)}</td>
                      </tr>
                    )
                  })}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-line font-extrabold">
                    <td className="px-2 py-2" colSpan={2}>
                      Closing balance
                    </td>
                    <td className="px-2 py-2 text-right tabular-nums">{money(l.totals.debit)}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{money(l.totals.credit)}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{money(l.closing)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </Panel>
      )}
      {!vendor && <TermsDialog customer={terms && l ? { id, name: l.party.name } : null} onOpenChange={setTerms} />}
    </div>
  )
}
