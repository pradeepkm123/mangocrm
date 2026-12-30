import { lazy, Suspense } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Segmented } from '@/components/ui/form'
import { PageHeader, SkeletonRows } from '@/components/ui/misc'

const DashboardTab = lazy(() => import('./DashboardTab'))
const AgingTab = lazy(() => import('./AgingTab'))
const AccountsTab = lazy(() => import('./AccountsTab'))
const RequestsTab = lazy(() => import('./RequestsTab'))
const HistoryTab = lazy(() => import('./HistoryTab'))

const TABS = ['dashboard', 'aging', 'accounts', 'requests', 'history'] as const
type Tab = (typeof TABS)[number]
const LABEL: Record<Tab, string> = { dashboard: 'Dashboard', aging: 'Aging', accounts: 'Credit accounts', requests: 'Credit requests', history: 'Credit history' }

/**
 * Finance & credit (/finance, docs/CHANNEL_NETWORK_PLAN.md phase G): the dashboard and the aging by
 * party (G2); every credit account (the
 * company's to its distributors and dealers, each distributor's to its dealers, each vendor's to the
 * company), the partners' requests for more credit, and the history of each account's changes.
 * billing.view sees it (vendor accounts also need vendors.view); billing.approve decides the requests
 * made to the company. A distributor decides its dealers' requests in its own portal.
 */
export default function FinancePage() {
  const [params, setParams] = useSearchParams()
  const asked = params.get('tab') as Tab | null
  const tab: Tab = asked && TABS.includes(asked) ? asked : 'dashboard'
  return (
    <div className="page-in">
      <PageHeader
        kicker="Finance"
        title="Finance & Credit"
        subtitle="Who gives whom credit, how much of it is used, what is overdue, and the requests for more."
      />
      <Segmented label="Finance" className="mb-4 flex-wrap" value={tab} onChange={(t) => setParams(new URLSearchParams({ tab: t }))} options={TABS.map((t) => ({ value: t, label: LABEL[t] }))} />
      <Suspense fallback={<SkeletonRows />}>
        {tab === 'dashboard' && <DashboardTab />}
        {tab === 'aging' && <AgingTab />}
        {tab === 'accounts' && <AccountsTab />}
        {tab === 'requests' && <RequestsTab />}
        {tab === 'history' && <HistoryTab />}
      </Suspense>
    </div>
  )
}
