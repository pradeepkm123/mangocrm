import { lazy } from 'react'
import { Landmark } from 'lucide-react'
import type { ModuleDef } from '@/modules'

/** Finance & credit (docs/CHANNEL_NETWORK_PLAN.md phase G): the dashboard, aging, credit accounts, requests for more credit and their history. */
export default {
  nav: [{ order: 94, to: '/finance', label: 'Finance & Credit', icon: Landmark, kicker: 'Dashboard, aging & credit', perm: ['billing.view'], feature: 'billing', parent: '/partners' }],
  routes: [{ path: '/finance', perm: ['billing.view'], feature: 'billing', element: lazy(() => import('./FinancePage')) }],
} satisfies ModuleDef
