import { lazy, Suspense, useState } from 'react'
import { Segmented } from '@/components/ui/form'
import { Panel, SkeletonRows } from '@/components/ui/misc'

const GiftOrders = lazy(() => import('./GiftOrders'))
const GiftCatalogue = lazy(() => import('./GiftCatalogue'))

/** Gifts (phase F2): the gift orders waiting on the company, and the catalogue with its stock. */
export default function GiftsTab() {
  const [view, setView] = useState<'orders' | 'catalogue'>('orders')
  return (
    <Panel>
      <Segmented label="Gifts" className="mb-3" value={view} onChange={setView} options={[{ value: 'orders', label: 'Gift orders' }, { value: 'catalogue', label: 'Catalogue' }]} />
      <Suspense fallback={<SkeletonRows />}>{view === 'orders' ? <GiftOrders /> : <GiftCatalogue />}</Suspense>
    </Panel>
  )
}
