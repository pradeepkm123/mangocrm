import { lazy } from 'react'
import { Tags } from 'lucide-react'
import type { ModuleDef } from '@/modules'

/** Price List: the company price list PDF. Everyone views it; only the Super Admin changes it. */
export default {
  nav: [{ order: 95, to: '/price-list', label: 'Price List', icon: Tags, kicker: 'Sales', perm: 'price_list.view' }],
  routes: [{ path: '/price-list', perm: 'price_list.view', element: lazy(() => import('./PriceListPage')) }],
} satisfies ModuleDef
