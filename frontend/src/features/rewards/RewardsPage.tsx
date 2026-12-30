import { lazy, Suspense } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Segmented } from '@/components/ui/form'
import { PageHeader, SkeletonRows } from '@/components/ui/misc'
import { useRewardSettings } from './kit'

const OverviewTab = lazy(() => import('./OverviewTab'))
const MembersTab = lazy(() => import('./MembersTab'))
const RulesTab = lazy(() => import('./RulesTab'))
const CampaignsTab = lazy(() => import('./CampaignsTab'))
const GiftsTab = lazy(() => import('./GiftsTab'))
const CouponsTab = lazy(() => import('./CouponsTab'))
const TargetsTab = lazy(() => import('./TargetsTab'))
const SettingsTab = lazy(() => import('./SettingsTab'))

const TABS = ['overview', 'members', 'gifts', 'coupons', 'targets', 'rules', 'campaigns', 'settings'] as const
type Tab = (typeof TABS)[number]
const LABEL: Record<Tab, string> = { overview: 'Overview', members: 'Members', gifts: 'Gifts', coupons: 'Coupons', targets: 'Targets', rules: 'Point rules', campaigns: 'Campaigns', settings: 'Settings' }

/**
 * Partner Rewards (/rewards, docs/CHANNEL_NETWORK_PLAN.md phase F): points distributors and dealers
 * earn on what they buy in the network, the rules and campaigns that give them, each member's tier
 * and ledger, gifts (redemptions, direct gifts and the catalogue), coupons on sales in the network,
 * sales targets, and the programme's settings.
 * rewards.view sees it; rewards.manage changes rules, campaigns, gifts, coupons, targets and settings; rewards.approve
 * approves gift orders and adds or takes points by hand.
 */
export default function RewardsPage() {
  const [params, setParams] = useSearchParams()
  const asked = params.get('tab') as Tab | null
  const tab: Tab = asked && TABS.includes(asked) ? asked : 'overview'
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
      <Segmented label="Partner Rewards" className="mb-4 flex-wrap" value={tab} onChange={(t) => setParams(new URLSearchParams({ tab: t }))} options={TABS.map((t) => ({ value: t, label: LABEL[t] }))} />
      <Suspense fallback={<SkeletonRows />}>
        {tab === 'overview' && <OverviewTab />}
        {tab === 'members' && <MembersTab />}
        {tab === 'rules' && <RulesTab />}
        {tab === 'campaigns' && <CampaignsTab />}
        {tab === 'gifts' && <GiftsTab />}
        {tab === 'coupons' && <CouponsTab />}
        {tab === 'targets' && <TargetsTab />}
        {tab === 'settings' && <SettingsTab />}
      </Suspense>
    </div>
  )
}
