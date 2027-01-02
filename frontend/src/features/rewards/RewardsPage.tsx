import { lazy, Suspense } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useCan } from '@/store/auth'
import { PageHeader, SkeletonRows } from '@/components/ui/misc'
import { useRewardSettings } from './kit'
import { TabBar } from './TabBar'

const OverviewTab = lazy(() => import('./OverviewTab'))
const PointsTab = lazy(() => import('./PointsTab'))
const CampaignsTab = lazy(() => import('./CampaignsTab'))
const GiftsTab = lazy(() => import('./GiftsTab'))
const RequestsTab = lazy(() => import('./RequestsTab'))
const CouponsTab = lazy(() => import('./CouponsTab'))
const TargetsTab = lazy(() => import('./TargetsTab'))
const TiersTab = lazy(() => import('./TiersTab'))
const TransactionsTab = lazy(() => import('./TransactionsTab'))
const ReportsTab = lazy(() => import('./ReportsTab'))
const SettingsTab = lazy(() => import('./SettingsTab'))

const TABS = ['overview', 'points', 'coupons', 'gifts', 'targets', 'campaigns', 'tiers', 'orders', 'transactions', 'reports', 'settings'] as const
type Tab = (typeof TABS)[number]
const LABEL: Record<Tab, string> = {
  overview: 'Overview', points: 'Reward points', coupons: 'Coupons', gifts: 'Gifts', targets: 'Sales targets', campaigns: 'Campaigns', tiers: 'Membership tiers',
  orders: 'Redemption requests', transactions: 'Transactions', reports: 'Reports', settings: 'Settings',
}
/**
 * Links made before the tabs were regrouped keep working: Members and Point rules are the two views of
 * Reward points (?tab=points&view=members or rules). Gifts keeps its own two views, Gift orders and Catalogue.
 */
const OLD: Record<string, { tab: Tab; view: 'members' | 'rules' }> = { members: { tab: 'points', view: 'members' }, rules: { tab: 'points', view: 'rules' } }

/**
 * Partner Rewards (/rewards, docs/CHANNEL_NETWORK_PLAN.md phase F): points distributors and dealers
 * earn on what they buy in the network, the rules and campaigns that give them, each member's tier
 * and ledger, gifts (redemptions, direct gifts and the catalogue), coupons on sales in the network,
 * sales targets, every points transaction, the rewards reports, and the programme's settings.
 * rewards.view sees it; rewards.manage changes rules, campaigns, gifts, coupons, targets and settings; rewards.approve
 * approves gift orders and adds or takes points by hand; the Reports tab needs reports.view.
 */
export default function RewardsPage() {
  const can = useCan()
  const [params, setParams] = useSearchParams()
  const asked = params.get('tab') || ''
  const old = OLD[asked]
  const tabs = TABS.filter((t) => t !== 'reports' || can('reports.view'))
  const found = old ? old.tab : (TABS as readonly string[]).includes(asked) ? (asked as Tab) : 'overview'
  const tab: Tab = tabs.includes(found) ? found : 'overview'
  const s = useRewardSettings()
  const off = s.data && !s.data.enabled
  return (
    <div className="page-in">
      <PageHeader
        kicker="Distributors & dealers"
        title="Partner Rewards"
        subtitle="Points your distributors and dealers earn on what they buy from you and from each other, campaigns that give more, membership tiers, and each partner's points history."
      />
      {off && (
        <p className="mb-4 rounded-2xl border border-warn/30 bg-warn-d px-4 py-3 text-[13px] text-warn">
          The programme is switched off: sales give no points until it is switched on in Settings. Points already given stay.
        </p>
      )}
      <TabBar id="rewards" label="Partner Rewards" value={tab} onChange={(t) => setParams(new URLSearchParams({ tab: t }))} tabs={tabs.map((t) => ({ key: t, label: LABEL[t] }))} />
      <div id="rewards-panel" role="tabpanel" aria-labelledby={`rewards-${tab}`}>
        <Suspense fallback={<SkeletonRows />}>
          {tab === 'overview' && <OverviewTab />}
          {tab === 'points' && <PointsTab first={old?.view} />}
          {tab === 'coupons' && <CouponsTab />}
          {tab === 'gifts' && <GiftsTab />}
          {tab === 'targets' && <TargetsTab />}
          {tab === 'campaigns' && <CampaignsTab />}
          {tab === 'tiers' && <TiersTab />}
          {tab === 'orders' && <RequestsTab />}
          {tab === 'transactions' && <TransactionsTab />}
          {tab === 'reports' && <ReportsTab />}
          {tab === 'settings' && <SettingsTab />}
        </Suspense>
      </div>
    </div>
  )
}
