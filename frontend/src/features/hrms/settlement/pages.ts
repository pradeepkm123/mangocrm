import { lazy } from 'react'
import { HandCoins } from 'lucide-react'
import { api } from '@/lib/api'
import type { NavItem } from '@/components/layout/nav'
import type { ModuleRoute } from '@/modules'
import type { Listed, SettlementList } from './types'

/**
 * The page of "Full & Final Settlement" (docs/HRMS_PLAN.md, phase H5), filed under "Exit Management" between the exit interviews and the letters, where
 * the owner's brief puts it. It is HR's and the Super Admin's (`hrms.manage`): the menu shows it to nobody else, and the route says "This page is for HR
 * only" to anyone who opens it by its address. The employee whose exit it is, vendors, distributors, dealers and customers have no such page. The Human
 * Resources module (../module.ts) adds it to its own lists.
 */
const feature = 'attendance'
const at = { parent: '/hrms', kicker: 'HR', feature, perm: 'hrms.manage', section: 'Exit Management' } as const

export const settlementNav: NavItem[] = [
  {
    ...at,
    order: 249.45,
    to: '/hrms/settlements',
    label: 'Full & Final Settlement',
    icon: HandCoins,
    // Settlements that wait for a person to act: an approval (HR's or the Super Admin's) or the payment. The server counts them; nothing is added up from amounts.
    badge: {
      queryKey: ['hrms', 'badge', 'settlements'],
      fetch: async () => {
        const { counts } = (await api<Listed<SettlementList>>('/hrms/settlements?limit=1')).data
        return counts.verified + counts.hr_approved + counts.approved
      },
      label: (n) => `${n} waiting for approval or payment`,
    },
  },
]

export const settlementRoutes: ModuleRoute[] = [
  { path: '/hrms/settlements', perm: 'hrms.manage', feature, element: lazy(() => import('./SettlementsPage')) },
]
