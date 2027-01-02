import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { get, qs } from '@/lib/api'
import { TrendLines } from '@/components/charts'
import { Segmented } from '@/components/ui/form'
import { Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { pts, type PointSeries } from './types'

/** On the chart's axis: "Aug 26", as on the other dashboards. In the table, with the whole year: "Aug 2026". */
const monthLabel = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' })
const monthName = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' })

/**
 * "Monthly reward points activity": points issued against points redeemed for each of the last 6 or 12
 * months (India's calendar months, the current one counted so far). The chart has a legend and a hover
 * tooltip; "Table" shows the same numbers as a table. Every figure comes from GET /rewards/overview/series,
 * the same ledger the Overview tiles and the Reports read.
 */
export default function OverviewChart() {
  const [months, setMonths] = useState<'6' | '12'>('6')
  const [view, setView] = useState<'chart' | 'table'>('chart')
  const q = useQuery({ queryKey: ['rewards', 'overview', 'series', months], queryFn: () => get<PointSeries>(`/rewards/overview/series${qs({ months })}`), placeholderData: keepPreviousData })
  const v = q.data
  const quiet = !!v && v.totals.issued === 0 && v.totals.redeemed === 0 && v.totals.takenBack === 0
  return (
    <Panel
      className="min-w-0"
      title="Monthly reward points activity"
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Segmented label="Months shown" value={months} onChange={setMonths} options={[{ value: '6', label: '6 months' }, { value: '12', label: '12 months' }]} />
          <Segmented label="Show as" value={view} onChange={setView} options={[{ value: 'chart', label: 'Chart' }, { value: 'table', label: 'Table' }]} />
        </div>
      }
    >
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !v ? <SkeletonRows rows={4} /> : quiet ? (
        <Empty title={`No points issued or redeemed in the last ${v.months} months`}>Points show here once a sale gives some, or a partner redeems them for a gift.</Empty>
      ) : view === 'chart' ? (
        <div data-testid="rewards-series-chart">
          <TrendLines
            data={v.items.map((i) => ({ month: i.month, issued: i.issued, redeemed: i.redeemed }))}
            x="month"
            series={[{ key: 'issued', label: 'Points issued', color: 'var(--series-1)' }, { key: 'redeemed', label: 'Points redeemed', color: 'var(--series-2)' }]}
            xLabel={monthLabel}
            format={pts}
            ariaLabel={`Points issued and redeemed for each of the last ${v.months} months`}
            caption="Points issued and redeemed per month"
          />
          <p className="mt-2 text-xs text-faint">Issued: earned on sales, target bonuses and points added by hand. Redeemed: spent on gifts and coupons, with requests still waiting. The current month is counted so far.</p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-line" data-testid="rewards-series-table">
          <table className="w-full min-w-[300px] text-[12.5px] sm:text-[13px]">
            <caption className="sr-only">Points issued, redeemed and taken back per month</caption>
            <thead className="bg-s2 text-left text-xs font-bold text-dim">
              <tr><th scope="col" className="px-2 py-2 sm:px-3">Month</th><th scope="col" className="px-2 py-2 text-right sm:px-3">Issued</th><th scope="col" className="px-2 py-2 text-right sm:px-3">Redeemed</th><th scope="col" className="px-2 py-2 text-right sm:px-3">Taken back</th></tr>
            </thead>
            <tbody className="divide-y divide-line">
              {v.items.map((i) => (
                <tr key={i.month}>
                  <th scope="row" className="whitespace-nowrap px-2 py-2 text-left font-semibold sm:px-3">{monthName(i.month)}</th>
                  <td className="px-2 py-2 text-right tabular-nums sm:px-3">{pts(i.issued)}</td>
                  <td className="px-2 py-2 text-right tabular-nums sm:px-3">{pts(i.redeemed)}</td>
                  <td className="px-2 py-2 text-right tabular-nums sm:px-3">{pts(i.takenBack)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot className="border-t border-line bg-s2/60 font-bold">
              <tr><th scope="row" className="px-2 py-2 text-left sm:px-3">In all {v.months} months</th><td className="px-2 py-2 text-right tabular-nums sm:px-3">{pts(v.totals.issued)}</td><td className="px-2 py-2 text-right tabular-nums sm:px-3">{pts(v.totals.redeemed)}</td><td className="px-2 py-2 text-right tabular-nums sm:px-3">{pts(v.totals.takenBack)}</td></tr>
            </tfoot>
          </table>
        </div>
      )}
    </Panel>
  )
}
