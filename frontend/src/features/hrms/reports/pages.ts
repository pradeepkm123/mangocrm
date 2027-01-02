import { lazy } from 'react'
import { FileBarChart } from 'lucide-react'
import type { NavItem } from '@/components/layout/nav'
import type { ModuleRoute } from '@/modules'

/**
 * HR Reports (docs/HRMS_PLAN.md, phase H7), under "Administration". HR's and the Super Admin's only (`hrms.manage`): the menu shows it to
 * nobody else, and the route says "This page is for HR only" to anyone who opens it by its address. The Human Resources module
 * (../module.ts) adds it to its own lists.
 */
const feature = 'attendance'

export const reportsNav: NavItem[] = [
  { parent: '/hrms', kicker: 'HR', feature, perm: 'hrms.manage', section: 'Administration', order: 249.81, to: '/hrms/reports', label: 'HR Reports', icon: FileBarChart },
]

export const reportsRoutes: ModuleRoute[] = [
  { path: '/hrms/reports', perm: 'hrms.manage', feature, element: lazy(() => import('./ReportsPage')) },
]
