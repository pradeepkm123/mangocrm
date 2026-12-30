import { lazy } from 'react'
import { Boxes } from 'lucide-react'
import type { ModuleDef } from '@/modules'

/**
 * Warehouses (docs/CHANNEL_NETWORK_PLAN.md H3): the company's warehouses with bins, its stock split
 * over them, the inventory by status, transfers between warehouses and stock audits. Not Inventory
 * Sales (/warehouse), the inventory software read only.
 */
export default {
  nav: [{ order: 95.5, to: '/warehouses', label: 'Warehouses', icon: Boxes, kicker: 'Stock, transfers & audits', perm: ['inventory.view'], feature: 'billing' }],
  routes: [{ path: '/warehouses', perm: ['inventory.view'], feature: 'billing', element: lazy(() => import('./WarehousesPage')) }],
} satisfies ModuleDef
