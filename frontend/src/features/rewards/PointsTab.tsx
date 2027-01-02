import { lazy, Suspense } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Segmented } from '@/components/ui/form'
import { SkeletonRows } from '@/components/ui/misc'

const MembersTab = lazy(() => import('./MembersTab'))
const RulesTab = lazy(() => import('./RulesTab'))

const VIEWS = ['members', 'rules'] as const
type View = (typeof VIEWS)[number]

/**
 * Reward points: the distributors and dealers with their points and tiers (open one for its ledger and to
 * add or take points by hand), and the point rules that decide what a sale earns. The view is in the address
 * (?tab=points&view=rules), so the old links to Members and Point rules keep working.
 */
export default function PointsTab({ first }: { first?: View }) {
  const [params, setParams] = useSearchParams()
  const asked = params.get('view') as View | null
  const view: View = asked && VIEWS.includes(asked) ? asked : first || 'members'
  return (
    <div className="space-y-3">
      <Segmented
        label="Reward points"
        value={view}
        onChange={(v) => setParams(new URLSearchParams({ tab: 'points', view: v }), { replace: true })}
        options={[{ value: 'members', label: 'Partners and their points' }, { value: 'rules', label: 'Point rules' }]}
      />
      <Suspense fallback={<SkeletonRows />}>{view === 'members' ? <MembersTab /> : <RulesTab />}</Suspense>
    </div>
  )
}
