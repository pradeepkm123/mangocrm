import { lazy } from 'react'
import { Gem } from 'lucide-react'
import type { ModuleDef } from '@/modules'
import type { Profile } from '@/lib/types'

/** A company's own plan page: only while the platform sells plans (off while the CRM runs one company). */
const sellingPlans = (p: Profile) => p.platformRole !== 'superadmin' && p.plans !== false

export default {
  nav: [{ order: 905, to: '/plan', label: 'Plan & billing', icon: Gem, kicker: 'Organization', perm: 'settings.manage', when: sellingPlans }],
  routes: [
    { path: '/plan', perm: 'settings.manage', when: sellingPlans, element: lazy(() => import('./PlanPage')) },
    { path: '/plan/invoices/:id', perm: 'settings.manage', when: sellingPlans, element: lazy(() => import('./InvoicePage')) },
  ],
} satisfies ModuleDef
