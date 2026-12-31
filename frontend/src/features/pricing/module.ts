import { lazy } from 'react'
import { Tags } from 'lucide-react'
import type { ModuleDef } from '@/modules'

/** Partner prices (docs/CHANNEL_NETWORK_PLAN.md H1): price lists for distributors, dealers and single partners, with slabs and campaigns. */
export default {
  nav: [{ order: 92.5, to: '/pricing', label: 'Partner prices', icon: Tags, kicker: 'Lists, slabs & campaigns', perm: ['pricing.view'], feature: 'billing', parent: '/partners' }],
  routes: [{ path: '/pricing', perm: ['pricing.view'], feature: 'billing', element: lazy(() => import('./PricingPage')) }],
} satisfies ModuleDef
