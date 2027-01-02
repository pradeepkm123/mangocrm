import { lazy } from 'react'
import { Boxes, ClipboardCheck, LayoutDashboard, Undo2, UserRoundCheck, Wrench } from 'lucide-react'
import { api } from '@/lib/api'
import type { NavItem } from '@/components/layout/nav'
import type { ModuleRoute } from '@/modules'

/**
 * The pages of "Asset Management" (docs/HRMS_PLAN.md, phase H6): the dashboard, the register, the loans, the returns, the repairs and the
 * physical audits of the company's assets. Every one is HR's and the Super Admin's (`hrms.manage`): the menu shows them to nobody else, and
 * the route says "This page is for HR only" to anyone who opens one by its address. Employees, vendors, distributors, dealers and customers
 * have no asset page. The Human Resources module (../module.ts) adds these to its own lists.
 */
const feature = 'attendance'
const at = { parent: '/hrms', kicker: 'HR', feature, perm: 'hrms.manage', section: 'Asset Management' } as const

export const assetsNav: NavItem[] = [
  { ...at, order: 249.61, to: '/hrms/assets', label: 'Asset Dashboard', icon: LayoutDashboard },
  { ...at, order: 249.62, to: '/hrms/assets/inventory', label: 'Asset Inventory', icon: Boxes },
  { ...at, order: 249.63, to: '/hrms/assets/assignments', label: 'Asset Assignment', icon: UserRoundCheck },
  {
    ...at,
    order: 249.64,
    to: '/hrms/assets/returns',
    label: 'Asset Returns',
    icon: Undo2,
    // Returns that were recorded and wait for someone to approve them.
    badge: {
      queryKey: ['hrms', 'badge', 'asset-returns'],
      fetch: async () => (await api<{ meta: { total: number } }>('/hrms/assets/assignments?status=return_pending&limit=1')).meta.total,
      label: (n) => `${n} waiting for approval`,
    },
  },
  { ...at, order: 249.65, to: '/hrms/assets/repairs', label: 'Repair & Maintenance', icon: Wrench },
  { ...at, order: 249.66, to: '/hrms/assets/audits', label: 'Asset Audit', icon: ClipboardCheck },
]

export const assetsRoutes: ModuleRoute[] = [
  { path: '/hrms/assets', perm: 'hrms.manage', feature, element: lazy(() => import('./DashboardPage')) },
  { path: '/hrms/assets/inventory', perm: 'hrms.manage', feature, element: lazy(() => import('./InventoryPage')) },
  { path: '/hrms/assets/assignments', perm: 'hrms.manage', feature, element: lazy(() => import('./AssignmentsPage')) },
  { path: '/hrms/assets/returns', perm: 'hrms.manage', feature, element: lazy(() => import('./ReturnsPage')) },
  { path: '/hrms/assets/repairs', perm: 'hrms.manage', feature, element: lazy(() => import('./RepairsPage')) },
  { path: '/hrms/assets/audits', perm: 'hrms.manage', feature, element: lazy(() => import('./AuditsPage')) },
]
