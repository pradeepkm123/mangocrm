import { lazy } from 'react'
import { ShieldCheck } from 'lucide-react'
import type { NavItem } from '@/components/layout/nav'
import type { ModuleRoute } from '@/modules'

/**
 * Roles & Permissions (docs/HRMS_PLAN.md, phase H7): a read-only page that shows who holds the HR rights. HR's and the Super Admin's only
 * (`hrms.manage`). It changes nothing: roles and people are changed in Team, by the Super Admin alone.
 */
const feature = 'attendance'

export const accessNav: NavItem[] = [
  { parent: '/hrms', kicker: 'HR', feature, perm: 'hrms.manage', section: 'Administration', order: 249.83, to: '/hrms/access', label: 'Roles & Permissions', icon: ShieldCheck },
]

export const accessRoutes: ModuleRoute[] = [
  { path: '/hrms/access', perm: 'hrms.manage', feature, element: lazy(() => import('./AccessPage')) },
]
