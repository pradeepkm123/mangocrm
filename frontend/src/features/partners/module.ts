import { lazy } from 'react'
import { Network } from 'lucide-react'
import type { ModuleDef } from '@/modules'

/** Who sees Partners: any of these, as Billing › Partners (each view inside checks its own). */
const PERM = ['customers.view', 'vendors.view', 'billing.view', 'warranty.view']

/** Partners: the vendors, distributors and dealers with portal logins (also a tab in Billing). */
export default {
  nav: [{ order: 92, to: '/partners', label: 'Partners', icon: Network, kicker: 'Vendors, distributors & dealers', perm: PERM, feature: 'billing' }],
  routes: [{ path: '/partners', perm: PERM, feature: 'billing', element: lazy(() => import('./PartnersPage')) }],
} satisfies ModuleDef
