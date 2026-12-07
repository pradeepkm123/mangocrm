import { lazy } from 'react'
import { Gem } from 'lucide-react'
import type { ModuleDef } from '@/modules'

export default {
  nav: [{ order: 905, to: '/plan', label: 'Plan & billing', icon: Gem, kicker: 'Organization', perm: 'settings.manage', when: (p) => p.platformRole !== 'superadmin' }],
  routes: [
    { path: '/plan', perm: 'settings.manage', element: lazy(() => import('./PlanPage')) },
    { path: '/plan/invoices/:id', perm: 'settings.manage', element: lazy(() => import('./InvoicePage')) },
  ],
} satisfies ModuleDef
