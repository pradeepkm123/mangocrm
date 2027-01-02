import { lazy } from 'react'
import { FileText, FolderLock, IdCard, Receipt } from 'lucide-react'
import type { NavItem } from '@/components/layout/nav'
import type { ModuleRoute } from '@/modules'

/**
 * The pages of "Employee Management" (docs/HRMS_PLAN.md, phase H3): the employee directory, employee documents, letter templates and payslip
 * files. Every one is HR's and the Super Admin's (`hrms.manage`): the menu shows them to nobody else, and the route says "This page is for HR
 * only" to anyone who opens one by its address. The Human Resources module (../module.ts) adds these to its own lists.
 */
const feature = 'attendance'
const at = { parent: '/hrms', kicker: 'HR', feature, perm: 'hrms.manage', section: 'Employee Management' } as const

export const docsNav: NavItem[] = [
  { ...at, order: 249.31, to: '/hrms/employees', label: 'Employee Directory', icon: IdCard },
  { ...at, order: 249.32, to: '/hrms/documents', label: 'Employee Documents', icon: FolderLock },
  { ...at, order: 249.33, to: '/hrms/templates', label: 'Document Templates', icon: FileText },
  { ...at, order: 249.34, to: '/hrms/payslips', label: 'Payslip Files', icon: Receipt },
]

export const docsRoutes: ModuleRoute[] = [
  { path: '/hrms/employees', perm: 'hrms.manage', feature, element: lazy(() => import('./EmployeesPage')) },
  { path: '/hrms/employees/:id', perm: 'hrms.manage', feature, element: lazy(() => import('./EmployeeProfilePage')) },
  { path: '/hrms/documents', perm: 'hrms.manage', feature, element: lazy(() => import('./DocumentsPage')) },
  { path: '/hrms/templates', perm: 'hrms.manage', feature, element: lazy(() => import('./TemplatesPage')) },
  { path: '/hrms/payslips', perm: 'hrms.manage', feature, element: lazy(() => import('./PayslipsPage')) },
]
