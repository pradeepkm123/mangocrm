import type { ComponentType } from 'react'
import type { NavItem } from '@/components/layout/nav'
import type { Profile } from '@/lib/types'

/**
 * Feature module registry. Each folder in src/features may contain a `module.ts` whose default
 * export adds sidebar entries and routes; App.tsx and the sidebar pick them up automatically,
 * so new modules never edit shared files.
 *
 *   export default {
 *     nav: [{ order: 220, to: '/attendance', label: 'Attendance', icon: Clock, kicker: 'HR', perm: 'attendance.mark', feature: 'attendance' }],
 *     routes: [{ path: '/attendance', perm: 'attendance.mark', feature: 'attendance', element: lazy(() => import('./AttendancePage')) }],
 *   } satisfies ModuleDef
 *
 * `perm` (any of) and `feature` are checked by the route gate exactly like the sidebar; the API
 * enforces the same rules. `when` hides a route for some profiles (it sends them home), like a nav item's.
 */
export type ModuleRoute = { path: string; perm?: string | string[]; feature?: string; when?: (p: Profile) => boolean; element: ComponentType }
export type ModuleDef = { nav?: NavItem[]; routes?: ModuleRoute[] }

const found = import.meta.glob<{ default: ModuleDef }>('./features/*/module.ts', { eager: true })
export const MODULES: ModuleDef[] = Object.keys(found)
  .sort()
  .map((k) => found[k].default)
