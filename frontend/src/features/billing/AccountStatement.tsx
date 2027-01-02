import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowLeft, Printer, Trash2 } from 'lucide-react'
import { del, get, qs } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { useConfirm } from '@/components/ui/dialog'
import { errMsg } from '../shared'
import { Amt, DateRange, money, periodLabel, presetRange, refreshBilling, type Range } from './kit'
import type { Statement } from './types'

/** Statement of one cash/bank account with a running balance; printable. */
export default function AccountStatement() {
  const { id = '' } = useParams()
  const can = useCan()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const org = useAuth((s) => s.profile?.tenant)
  const [range, setRange] = useState<Range>(() => presetRange('month'))
  const { data: s, isLoading, error, refetch, isFetching } = useQuery({ queryKey: ['billing', 'statement', id, range], queryFn: () => get<Statement>(`/billing/accounts/${id}/statement${qs(range)}`), placeholderData: keepPreviousData })
  const remove = useMutation({
    mutationFn: (eid: string) => del(`/billing/account-entries/${eid}`),
    onSuccess: () => {
      toast.success('Entry deleted')
      refreshBilling(qc)
    },
    onError: errMsg,
  })
  return (
    <div className="page-in">
      <div className="no-print">
        <Link to="/billing/accounts" className="mb-3 mt-2 inline-flex items-center gap-1.5 text-[13px] font-bold text-dim hover:text-accent">
          <ArrowLeft className="h-4 w-4" /> Cash & bank
        </Link>
        <div className="mb-4 flex flex-wrap items-end gap-2">
          <h1 className="mr-auto text-[26px] font-extrabold tracking-tight">{s?.account.name || 'Statement'}</h1>
          <DateRange value={range} onChange={setRange} />
          <Button variant="secondary" onClick={() => window.print()} disabled={!s}>
            <Printer className="h-4 w-4" /> Print
          </Button>
        </div>
      </div>
      {error ? (
        <ErrorState error={error} onRetry={refetch} />
      ) : isLoading || !s ? (
        <SkeletonRows rows={8} />
      ) : (
        <Panel className={`print:border-0 print:p-0 print:shadow-none ${isFetching ? 'opacity-60' : ''}`}>
          <div className="mb-3">
            <p className="hidden text-sm font-bold print:block">{org?.settings?.legalName || org?.name}</p>
            <h2 className="text-lg font-extrabold">
              Account statement · {s.account.name}
            </h2>
            <p className="text-xs text-dim">{periodLabel(s)}</p>
          </div>
          <div className="mb-3 flex flex-wrap gap-x-6 gap-y-1 text-[13px]">
            <span>
              Opening <b className="tabular-nums">{money(s.opening)}</b>
            </span>
            <span>
              In <b className="tabular-nums text-ok">{money(s.totals.in)}</b>
            </span>
            <span>
              Out <b className="tabular-nums text-bad">{money(s.totals.out)}</b>
            </span>
            <span>
              Closing <b className="tabular-nums">{money(s.closing)}</b>
            </span>
          </div>
          {!s.rows.length ? (
            <Empty title="No transactions in this period" />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-[13px]">
                <thead>
                  <tr className="border-b border-line text-left text-[11px] font-bold uppercase tracking-wider text-faint">
                    <th className="px-2 py-2">Date</th>
                    <th className="px-2 py-2">Particulars</th>
                    <th className="px-2 py-2">Reference</th>
                    <th className="px-2 py-2 text-right">In</th>
                    <th className="px-2 py-2 text-right">Out</th>
                    <th className="px-2 py-2 text-right">Balance</th>
                    <th className="no-print w-10" />
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-b border-line/60 text-dim">
                    <td className="px-2 py-1.5" />
                    <td className="px-2 py-1.5 font-semibold">Opening balance</td>
                    <td />
                    <td />
                    <td />
                    <td className="px-2 py-1.5 text-right tabular-nums">{money(s.opening)}</td>
                    <td className="no-print" />
                  </tr>
                  {s.rows.map((r) => (
                    <tr key={`${r.source}-${r.id}`} className="border-b border-line/60 align-top">
                      <td className="whitespace-nowrap px-2 py-1.5">{fmtDate(r.date)}</td>
                      <td className="px-2 py-1.5">
                        <b>{r.kind}</b>
                        {r.party && <span className="text-dim"> · {r.party}</span>}
                        {r.note && <span className="block text-xs text-dim">{r.note}</span>}
                      </td>
                      <td className="px-2 py-1.5">
                        {r.refId && can(r.source === 'vendor_payment' ? 'purchases.view' : 'billing.view') ? (
                          <Link className="text-accent hover:underline print:text-inherit" to={r.source === 'vendor_payment' ? `/billing/purchases/${r.refId}` : `/billing/${r.refId}`}>
                            {r.ref}
                          </Link>
                        ) : (
                          r.ref || '—'
                        )}
                      </td>
                      <td className="px-2 py-1.5 text-right">
                        <Amt v={r.in} blankZero />
                      </td>
                      <td className="px-2 py-1.5 text-right">
                        <Amt v={r.out} blankZero />
                      </td>
                      <td className="px-2 py-1.5 text-right font-semibold tabular-nums">{money(r.balance)}</td>
                      <td className="no-print px-1 py-1">
                        {r.source === 'entry' && can('accounts.manage') && (
                          <Button size="icon" variant="ghost" aria-label="Delete entry" onClick={async () => (await confirm({ title: 'Delete this entry?', confirm: 'Delete', danger: true })).ok && remove.mutate(r.id)}>
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-line font-extrabold">
                    <td className="px-2 py-2" colSpan={3}>
                      Closing balance
                    </td>
                    <td className="px-2 py-2 text-right tabular-nums">{money(s.totals.in)}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{money(s.totals.out)}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{money(s.closing)}</td>
                    <td className="no-print" />
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </Panel>
      )}
    </div>
  )
}
