import { useState } from 'react'
import { Link } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { get, qs } from '@/lib/api'
import { inr, inrShort } from '@/lib/utils'
import { HBarChart } from '@/components/charts'
import { Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { MoneySeries, type SeriesKey } from '../charts'
import { DateRange, Stat, periodLabel, presetRange, type Range } from '../kit'
import type { Insights } from '../types'

const change = (v: number | null, goodUp = true) =>
  v === null ? 'No earlier data' : <span className={v === 0 ? '' : (v > 0) === goodUp ? 'text-ok' : 'text-bad'}>{`${v > 0 ? '▲' : v < 0 ? '▼' : ''} ${Math.abs(v)}% vs previous period`}</span>

/** Trends for a period compared with the period just before it. */
export default function InsightsTab() {
  const [range, setRange] = useState<Range>(() => presetRange('12m'))
  const { data: d, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ['billing', 'insights', range],
    queryFn: () => get<Insights>(`/billing/insights${qs(range)}`),
    placeholderData: keepPreviousData,
  })
  const keys: SeriesKey[] = ['sales', 'received', ...(d?.show.purchases ? (['purchases'] as const) : []), ...(d?.show.expenses ? (['expenses'] as const) : [])]
  return (
    <div className="space-y-4">
      <div className="no-print">
        <DateRange value={range} onChange={setRange} />
      </div>
      {error ? (
        <ErrorState error={error} onRetry={refetch} />
      ) : isLoading || !d ? (
        <SkeletonRows rows={6} />
      ) : (
        <div className={isFetching ? 'opacity-60 transition-opacity' : 'transition-opacity'}>
          <p className="mb-3 text-xs text-faint">
            {periodLabel(d)} · compared with {periodLabel(d.previous)}
          </p>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Sales" value={inrShort(d.totals.sales)} sub={change(d.change.sales)} />
            <Stat label="Received" value={inrShort(d.totals.received)} sub={change(d.change.received)} />
            {d.show.purchases && <Stat label="Purchases" value={inrShort(d.totals.purchases)} sub={change(d.change.purchases, false)} />}
            {d.show.expenses && <Stat label="Expenses" value={inrShort(d.totals.expenses)} sub={change(d.change.expenses, false)} />}
            <Stat label="Collection efficiency" value={d.collectionEfficiency === null ? '—' : `${d.collectionEfficiency}%`} sub="Received ÷ invoiced in the period" />
            <Stat label="Days sales outstanding" value={d.dso === null ? '—' : `${d.dso} days`} sub={`Receivable ${inrShort(d.receivable)}`} />
            <Stat label="Average invoice" value={inrShort(d.avgInvoice)} sub={`${d.totals.invoices} invoices`} />
          </div>
          <Panel title="Month by month" className="mt-4">
            <MoneySeries rows={d.series} keys={keys} title="Month by month" />
            <p className="mt-2 text-xs text-faint">Sales are net of credit notes; all amounts include GST.</p>
          </Panel>
          <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Panel title="Top products & services">
              {d.topProducts.length ? (
                <>
                  <HBarChart ariaLabel="Top products by taxable sales" data={d.topProducts.map((p) => ({ label: p.name, value: p.amount }))} format={(v) => inrShort(v)} />
                  <p className="mt-2 text-xs text-faint">Taxable value after returns.</p>
                </>
              ) : (
                <Empty title="No sales in this period" />
              )}
            </Panel>
            <Panel title="Top customers">
              {d.topCustomers.length ? (
                <ul className="divide-y divide-line">
                  {d.topCustomers.map((c, i) => (
                    <li key={c.id} className="flex items-center gap-3 py-2.5 text-[13.5px]">
                      <span className="w-5 text-xs font-bold text-faint">{i + 1}</span>
                      <Link to={`/billing/ledger/customer/${c.id}`} className="min-w-0 flex-1 truncate font-semibold hover:text-accent">
                        {c.name}
                      </Link>
                      <span className="text-xs text-dim">{c.invoices} inv.</span>
                      <b className="tabular-nums">{inr(c.amount)}</b>
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty title="No sales in this period" />
              )}
            </Panel>
          </div>
        </div>
      )}
    </div>
  )
}
