import { lazy, Suspense, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Segmented } from '@/components/ui/form'
import { Panel, SkeletonRows } from '@/components/ui/misc'

const GiftOrders = lazy(() => import('./GiftOrders'))
const GiftCatalogue = lazy(() => import('./GiftCatalogue'))

/**
 * Gifts (phase F2): the gift orders waiting on the company, and the catalogue with its stock.
 * ?tab=gifts&view=catalogue opens the catalogue. (Redemption requests is the same list of orders as its own tab.)
 */
export default function GiftsTab() {
  const [params] = useSearchParams()
  const [view, setView] = useState<'orders' | 'catalogue'>(params.get('view') === 'catalogue' ? 'catalogue' : 'orders')
  return (
    <Panel>
      <Segmented label="Gifts" className="mb-3" value={view} onChange={setView} options={[{ value: 'orders', label: 'Gift orders' }, { value: 'catalogue', label: 'Catalogue' }]} />
      <Suspense fallback={<SkeletonRows />}>{view === 'orders' ? <GiftOrders /> : <GiftCatalogue />}</Suspense>
    </Panel>
  )
}
