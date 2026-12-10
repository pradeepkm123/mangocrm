import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { get, qs } from '@/lib/api'
import { inrShort } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { ErrorState, SkeletonRows } from '@/components/ui/misc'
import { Mini, PanelLink, RangePill } from '../insights/bits'
import { RANGES, span, type Period } from '../insights/format'
import { OverviewPanel } from '../insights/OverviewPanel'
import { AgingPanel, CashFlowPanel, CategoriesPanel, CustomersPanel, ExpensesPanel, InventoryPanel, ProductsPanel, VendorsPanel } from '../insights/panels'
import type { InsightsData } from '../insights/types'

const greeting = (h = new Date().getHours()) => (h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening')

/** How the business did in a period, against the period of the same length just before it. */
export default function InsightsTab() {
  const profile = useAuth((s) => s.profile)
  const [period, setPeriod] = useState<Period>(() => ({ key: '30d', ...RANGES[1].range() }))
  const { data: d, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ['billing', 'insights', period.from, period.to],
    queryFn: () => get<InsightsData>(`/billing/insights${qs({ from: period.from, to: period.to })}`),
    placeholderData: keepPreviousData,
  })
  const first = profile?.user.name.trim().split(/\s+/)[0]
  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[22px] font-extrabold tracking-tight">
            {greeting()}
            {first ? `, ${first}` : ''}
          </h2>
          <p className="text-[13px] text-dim">
            {profile?.tenant.name ? `${profile.tenant.name} · ` : ''}
            {d ? `${span(d.from, d.to)} compared with ${span(d.previous.from, d.previous.to)}` : 'Loading the period…'}
          </p>
        </div>
        <div className="no-print">
          <RangePill value={period} onChange={setPeriod} />
        </div>
      </header>

      {error ? (
        <ErrorState error={error} onRetry={refetch} />
      ) : isLoading || !d ? (
        <SkeletonRows rows={8} />
      ) : (
        <div className={isFetching ? 'space-y-4 opacity-60 transition-opacity' : 'space-y-4 transition-opacity'} aria-busy={isFetching}>
          <OverviewPanel d={d} />
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <AgingPanel title="Receivables" a={d.receivables} doc="invoice" party="customer" action={<PanelLink to="/billing?tab=invoice&overdue=true">Overdue invoices</PanelLink>}>
              <div className="mt-4 grid grid-cols-2 gap-2.5 xl:grid-cols-4">
                <Mini label="Collected" value={inrShort(d.totals.received)} sub="in this period" />
                <Mini label="Collection rate" value={d.collectionEfficiency === null ? '—' : `${d.collectionEfficiency}%`} sub="received ÷ invoiced" />
                <Mini label="Days to collect" value={d.dso === null ? '—' : d.dso} sub="sales outstanding" />
                <Mini label="Average invoice" value={inrShort(d.avgInvoice)} sub={`${d.totals.invoices} invoiced`} />
              </div>
            </AgingPanel>
            {d.payables && <AgingPanel title="Payables" a={d.payables} doc="bill" party="vendor" action={<PanelLink to="/billing?tab=purchases">Open purchases</PanelLink>} />}
            <CashFlowPanel d={d} />
            {d.expenses && <ExpensesPanel e={d.expenses} />}
            <CustomersPanel c={d.customers} sales={d.overview.totals.sales} />
            {d.vendors && <VendorsPanel v={d.vendors} />}
            <ProductsPanel p={d.products} />
            {d.categories && <CategoriesPanel c={d.categories} invoices={d.overview.totals.invoices} />}
            {d.inventory && <InventoryPanel s={d.inventory} />}
          </div>
        </div>
      )}
    </div>
  )
}
