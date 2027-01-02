import { lazy, Suspense } from 'react'
import { Panel, SkeletonRows } from '@/components/ui/misc'

const GiftOrders = lazy(() => import('./GiftOrders'))

/**
 * Redemption requests (phase F2): what partners asked for with their points and the direct gifts waiting for
 * approval, then packing, dispatch with courier and tracking number, and delivery.
 */
export default function RequestsTab() {
  return (
    <Panel>
      <Suspense fallback={<SkeletonRows />}>
        <GiftOrders />
      </Suspense>
    </Panel>
  )
}
