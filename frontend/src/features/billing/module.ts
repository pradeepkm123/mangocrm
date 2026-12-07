import { lazy } from 'react'
import type { ModuleDef } from '@/modules'

/**
 * Billing & inventory pages beyond the core billing routes in App.tsx (the Billing nav entry
 * stays in the core menu). Static segments such as /billing/purchases/... outrank /billing/:id.
 */
export default {
  routes: [
    { path: '/billing/purchases/new', perm: 'purchases.create', feature: 'billing', element: lazy(() => import('./PurchaseEditor')) },
    { path: '/billing/purchases/:id', perm: 'purchases.view', feature: 'billing', element: lazy(() => import('./PurchaseView')) },
    { path: '/billing/purchases/:id/edit', perm: 'purchases.edit', feature: 'billing', element: lazy(() => import('./PurchaseEditor')) },
    { path: '/billing/accounts', perm: 'accounts.view', feature: 'billing', element: lazy(() => import('./AccountsPage')) },
    { path: '/billing/accounts/:id', perm: 'accounts.view', feature: 'billing', element: lazy(() => import('./AccountStatement')) },
    { path: '/billing/ledger/:kind/:id', perm: 'billing.view', feature: 'billing', element: lazy(() => import('./LedgerPage')) },
  ],
} satisfies ModuleDef
