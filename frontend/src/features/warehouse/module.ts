import { lazy } from 'react'
import { Warehouse } from 'lucide-react'
import type { ModuleDef } from '@/modules'

/**
 * Inventory: the company's own inventory software, read from its database and never changed. The
 * Super Admin connects it; the page shows warehouse stock, products, dispatches, reports and warranty.
 * Not the Billing Desk's own stock (/billing?tab=inventory).
 */
export default {
  nav: [{ order: 96, to: '/warehouse', label: 'Inventory Sales', icon: Warehouse, kicker: 'Warehouse', perm: 'warehouse.view' }],
  routes: [{ path: '/warehouse', perm: 'warehouse.view', element: lazy(() => import('./WarehousePage')) }],
} satisfies ModuleDef
