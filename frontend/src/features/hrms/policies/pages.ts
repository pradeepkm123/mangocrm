import { lazy } from 'react'
import { ScrollText } from 'lucide-react'
import type { NavItem } from '@/components/layout/nav'
import type { ModuleRoute } from '@/modules'

/**
 * Policies (docs/HRMS_PLAN.md, phase H7): the policy library and the read-only overview of the HR settings. HR and the Super Admin only
 * (`hrms.manage`); there is no employee page: a policy reaches employees only through a Company News announcement HR writes.
 */
const feature = 'attendance'

export const policiesNav: NavItem[] = [
  { parent: '/hrms', kicker: 'HR', feature, perm: 'hrms.manage', section: 'Administration', order: 249.82, to: '/hrms/policies', label: 'Policies', icon: ScrollText },
]

export const policiesRoutes: ModuleRoute[] = [
  { path: '/hrms/policies', perm: 'hrms.manage', feature, element: lazy(() => import('./PoliciesPage')) },
  { path: '/hrms/policies/settings', perm: 'hrms.manage', feature, element: lazy(() => import('./SettingsPage')) },
]
