import { lazy, Suspense } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Segmented } from '@/components/ui/form'
import { PageHeader, SkeletonRows } from '@/components/ui/misc'

const OverviewTab = lazy(() => import('./OverviewTab'))
const WarehousesTab = lazy(() => import('./WarehousesTab'))
const TransfersTab = lazy(() => import('./TransfersTab'))
const AuditsTab = lazy(() => import('./AuditsTab'))

const TABS = ['overview', 'warehouses', 'transfers', 'audits'] as const
type Tab = (typeof TABS)[number]
const LABEL: Record<Tab, string> = { overview: 'Inventory', warehouses: 'Warehouses', transfers: 'Transfers', audits: 'Stock audits' }

/**
 * Warehouses (/warehouses, docs/CHANNEL_NETWORK_PLAN.md H3): the inventory by warehouse and status,
 * the warehouses with their bins, transfers between them and stock audits. inventory.view sees it;
 * inventory.adjust asks for transfers, receives them and counts; inventory.approve sets up
 * warehouses and approves dispatches, write-offs and audits.
 */
export default function WarehousesPage() {
  const [params, setParams] = useSearchParams()
  const asked = params.get('tab') as Tab | null
  const tab: Tab = asked && TABS.includes(asked) ? asked : 'overview'
  return (
    <div className="page-in">
      <PageHeader
        kicker="Stock, transfers & audits"
        title="Warehouses"
        subtitle="Where the company's stock is, what is on the way between warehouses, and the stock counts. The main warehouse holds whatever is not in another one."
      />
      <Segmented label="Warehouses" className="mb-4 flex-wrap" value={tab} onChange={(t) => setParams(new URLSearchParams({ tab: t }))} options={TABS.map((t) => ({ value: t, label: LABEL[t] }))} />
      <Suspense fallback={<SkeletonRows />}>
        {tab === 'overview' && <OverviewTab />}
        {tab === 'warehouses' && <WarehousesTab />}
        {tab === 'transfers' && <TransfersTab />}
        {tab === 'audits' && <AuditsTab />}
      </Suspense>
    </div>
  )
}
