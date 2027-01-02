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
import { MODULES } from '@/modules'

/**
 * A live count on a menu entry (unread chats, waiting conversations…). The shell fetches it with
 * React Query under `queryKey` and shows "99+" style pills on the violet rail, the phone tab bar
 * and the phone "More" sheet (the More button adds up the entries it hides). Zero hides the pill.
 *
 * Refreshing: start the key with the entity name the server sends in `changed { entity }` socket
 * events (src/lib/socket.ts invalidates every query whose key starts with it), e.g. in a module.ts:
 *   badge: { queryKey: ['chat', 'unread'], fetch: async () => (await get<{ unread: number }>('/chats/unread')).unread }
 * `refetchInterval` (default 2 minutes) is the fallback while the socket is down.
 */
export type NavBadge = {
  queryKey: readonly unknown[]
  fetch: () => Promise<number>
  refetchInterval?: number
  /** Screen-reader wording, e.g. (n) => `${n} unread`. Default "n new". */
  label?: (n: number) => string
}

/**
 * A sidebar entry. `perm` may list several permissions: any one of them shows the item.
 * `feature` hides the item when the organization's plan does not include it.
 * `order` places it in the reference application's menu order (steps of 10).
 * `badge` shows a live count (see NavBadge).
 */
export type NavItem = {
  to: string
  label: string
  icon: LucideIcon
  kicker: string
  order: number
  perm?: string | string[]
  feature?: string
  superadmin?: boolean
  mobile?: boolean
  /** Label that depends on the user, e.g. "Payroll" for managers and "My Salary" for everyone else. */
  labelFor?: (p: Profile) => string
  /** Extra visibility rule for the menu only, e.g. "My Jobs" is shown to technicians (their role is, or works like, Technician). */
  when?: (p: Profile) => boolean
  badge?: NavBadge
  /**
   * File this page under another menu entry: the `to` of a top-level entry, e.g. '/partners'. The sidebar draws
   * it as a sub-item of that entry (a group that opens and closes). A person who cannot see the parent entry
   * still gets the page, standing on its own. Only one level: a parent has no parent.
   */
  parent?: string
  /**
   * A small, non-clickable heading inside the group this page is filed under (see `parent`): one of NAV_SECTIONS, e.g.
   * 'Employee Engagement' in Human Resources. Pages with the same section sit together under it, whatever their `order`.
   * A page with no section sits above the headings. Ignored for a page that stands on its own.
   */
  section?: string
}

/** The headings inside the Human Resources group, in the order they appear (docs/HRMS_PLAN.md). Phases add pages under them. */
export const NAV_SECTIONS = ['Employee Engagement', 'Employee Management', 'Exit Management', 'Asset Management', 'Administration'] as const

/** One top-level row of the sidebar: an entry and the pages filed under it (see `parent`). */
export type NavRow = { item: NavItem; children: NavItem[] }

/** The pages of a group that share one heading (`heading` is missing for pages with no section). */
export type NavSection = { heading?: string; items: NavItem[] }

/** Position of a heading: pages with no section first, then NAV_SECTIONS in their order, then any other heading as first seen. */
const sectionRank = (s: string | undefined, seen: string[]) => {
  if (!s) return -1
  const known = (NAV_SECTIONS as readonly string[]).indexOf(s)
  return known >= 0 ? known : NAV_SECTIONS.length + seen.indexOf(s)
}

/** The pages filed under one entry, gathered under their headings. A group with no headings (Partners) is one section with none. */
export function navSections(children: NavItem[]): NavSection[] {
  const seen: string[] = []
  for (const c of children) if (c.section && !seen.includes(c.section)) seen.push(c.section)
  const out: NavSection[] = []
  for (const c of [...children].sort((a, b) => sectionRank(a.section, seen) - sectionRank(b.section, seen))) {
    const last = out[out.length - 1]
    if (last && last.heading === c.section) last.items.push(c)
    else out.push({ heading: c.section, items: [c] })
  }
  return out
}

/**
 * Group the visible entries for the sidebar. Order is kept; a child follows its parent, gathered under its section heading.
 * A page whose parent the person cannot see stands on its own (an employee gets "Company Updates" without the Human Resources group).
 */
export function navTree(items: NavItem[]): NavRow[] {
  const paths = new Set(items.map((n) => n.to))
  return items
    .filter((n) => !n.parent || !paths.has(n.parent))
    .map((item) => ({ item, children: navSections(items.filter((c) => c.parent === item.to)).flatMap((s) => s.items) }))
}

/** "99+" style text for a badge count. */
export const badgeText = (n: number) => (n > 99 ? '99+' : String(n))

export type Access = { perm?: string | string[]; feature?: string; superadmin?: boolean }

/** The same rule the API applies: permission (any of) + plan feature. Super admins pass plan checks. */
export function allowed(p: Profile | null, a: Access) {
  if (!p) return false
  if (a.superadmin) return p.platformRole === 'superadmin'
  const perms = a.perm === undefined ? [] : Array.isArray(a.perm) ? a.perm : [a.perm]
  if (perms.length && !perms.some((x) => p.permissions.includes(x))) return false
  if (a.feature && p.platformRole !== 'superadmin' && !(p.features || []).includes(a.feature)) return false
  return true
}

/** Core entries; feature modules add theirs through src/features/<name>/module.ts. */
const CORE: NavItem[] = [
  { order: 10, to: '/todo', label: 'To-do list', icon: CheckSquare, kicker: 'To-do list', perm: 'tasks.view', mobile: true },
  { order: 20, to: '/dashboard', label: 'Dashboard', icon: Home, kicker: 'Overview', perm: 'dashboard.view', mobile: true },
  { order: 40, to: '/payments', label: 'Payments', icon: IndianRupee, kicker: 'Payments', perm: 'payments.view' },
  { order: 50, to: '/services', label: 'Services', icon: Wrench, kicker: 'Service desk', perm: 'services.view', feature: 'service', mobile: true },
  { order: 60, to: '/customers', label: 'Customers', icon: Contact, kicker: 'Directory', perm: 'customers.view' },
  { order: 70, to: '/team', label: 'Team', icon: Users, kicker: 'People', perm: 'team.view' },
  { order: 80, to: '/leads', label: 'Leads', icon: Target, kicker: 'Pipeline', perm: 'leads.view', feature: 'leads', mobile: true },
  { order: 90, to: '/billing', label: 'Billing', icon: Receipt, kicker: 'Accounts', perm: 'billing.view', feature: 'billing' },
  { order: 100, to: '/companies', label: 'Companies', icon: Building2, kicker: 'Platform owner', superadmin: true },
  { order: 110, to: '/reports', label: 'Staff report', icon: BarChart3, kicker: 'Team performance', perm: 'reports.view' },
  { order: 900, to: '/audit', label: 'Audit log', icon: ScrollText, kicker: 'Security', perm: 'audit.view' },
  { order: 910, to: '/settings', label: 'Settings', icon: Settings, kicker: 'Organization', perm: 'settings.manage' },
  { order: 1000, to: '/profile', label: 'Profile', icon: UserCog, kicker: 'Account' },
]

/** Reference order: …Staff report (110), Field Visits (120), Call leads (130), Mail (140), Chat (150), WhatsApp (160),
 *  Bulk WhatsApp (170), WhatsApp Templates (180), Projects (190), Warranty & Service (200), Issues (210),
 *  Attendance (220), Payroll / My Salary (230), Holidays (240); My Jobs is 30. */
export const NAV: NavItem[] = [...CORE, ...MODULES.flatMap((m) => m.nav || [])].sort((a, b) => a.order - b.order)

export const navLabel = (n: NavItem, p: Profile | null) => (p && n.labelFor ? n.labelFor(p) : n.label)

export const visibleNav = (p: Profile | null) => NAV.filter((n) => allowed(p, n) && (!n.when || (p !== null && n.when(p))))

export const homePath = (p: Profile | null) => {
  if (p?.partner) return '/portal' // a partner portal login
  const v = visibleNav(p)
  return (v.find((n) => n.to === '/dashboard') || v[0])?.to || '/profile'
}
