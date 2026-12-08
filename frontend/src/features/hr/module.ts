import { lazy } from 'react'
import { CalendarHeart, Clock, Wallet } from 'lucide-react'
import type { ModuleDef } from '@/modules'

const PAYROLL_PERMS = ['payroll.self', 'payroll.manage', 'advances.manage']

/** HR: attendance, leave and permission, payroll and advances, holidays and birthdays. */
export default {
  nav: [
    { order: 220, to: '/attendance', label: 'Attendance', icon: Clock, kicker: 'HR', perm: 'attendance.mark', feature: 'attendance', mobile: true },
    {
      order: 230,
      to: '/payroll',
      label: 'My Salary',
      labelFor: (p) => (p.permissions.includes('payroll.manage') ? 'Payroll' : 'My Salary'),
      icon: Wallet,
      kicker: 'HR',
      perm: PAYROLL_PERMS,
      feature: 'attendance',
    },
    { order: 240, to: '/holidays', label: 'Holidays', icon: CalendarHeart, kicker: 'HR', perm: 'holidays.view' },
  ],
  routes: [
    { path: '/attendance', perm: 'attendance.mark', feature: 'attendance', element: lazy(() => import('./AttendancePage')) },
    { path: '/payroll', perm: PAYROLL_PERMS, feature: 'attendance', element: lazy(() => import('./PayrollPage')) },
    { path: '/payroll/print/:month', perm: ['payroll.self', 'payroll.manage'], feature: 'attendance', element: lazy(() => import('./PayrollPrint')) },
    { path: '/holidays', perm: 'holidays.view', element: lazy(() => import('./HolidaysPage')) },
  ],
} satisfies ModuleDef
