import {
  CheckSquare,
  Home,
  IndianRupee,
  Wrench,
  Contact,
  Users,
  Target,
  Receipt,
  BarChart3,
  Building2,
  ScrollText,
  Settings,
  UserCog,
  type LucideIcon,
} from 'lucide-react'
import type { Profile } from '@/lib/types'

export type NavItem = { to: string; label: string; icon: LucideIcon; kicker: string; perm?: string; superadmin?: boolean; mobile?: boolean }

/** Order mirrors the reference application's sidebar. */
export const NAV: NavItem[] = [
  { to: '/todo', label: 'To-do list', icon: CheckSquare, kicker: 'To-do list', perm: 'tasks.view', mobile: true },
  { to: '/dashboard', label: 'Dashboard', icon: Home, kicker: 'Overview', perm: 'dashboard.view', mobile: true },
  { to: '/payments', label: 'Payments', icon: IndianRupee, kicker: 'Payments', perm: 'payments.view' },
  { to: '/services', label: 'Services', icon: Wrench, kicker: 'Service desk', perm: 'services.view', mobile: true },
  { to: '/customers', label: 'Customers', icon: Contact, kicker: 'Directory', perm: 'customers.view' },
  { to: '/team', label: 'Team', icon: Users, kicker: 'People', perm: 'team.view' },
  { to: '/leads', label: 'Leads', icon: Target, kicker: 'Pipeline', perm: 'leads.view', mobile: true },
  { to: '/billing', label: 'Billing', icon: Receipt, kicker: 'Accounts', perm: 'billing.view' },
  { to: '/reports', label: 'Staff report', icon: BarChart3, kicker: 'Team performance', perm: 'reports.view' },
  { to: '/companies', label: 'Companies', icon: Building2, kicker: 'Platform owner', superadmin: true },
  { to: '/audit', label: 'Audit log', icon: ScrollText, kicker: 'Security', perm: 'audit.view' },
  { to: '/settings', label: 'Settings', icon: Settings, kicker: 'Organization', perm: 'settings.manage' },
  { to: '/profile', label: 'Profile', icon: UserCog, kicker: 'Account' },
]

export const visibleNav = (p: Profile | null) =>
  NAV.filter((n) => (n.superadmin ? p?.platformRole === 'superadmin' : !n.perm || p?.permissions.includes(n.perm)))

export const homePath = (p: Profile | null) => {
  const v = visibleNav(p)
  return (v.find((n) => n.to === '/dashboard') || v[0])?.to || '/profile'
}
