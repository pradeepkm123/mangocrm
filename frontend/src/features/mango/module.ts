import { lazy } from 'react'
import { Bot } from 'lucide-react'
import { get } from '@/lib/api'
import type { ModuleDef } from '@/modules'

/**
 * Mango AI: the approval queue and the action log. In the menu for people who manage settings (they
 * approve); everyone can open it from a notification to see their own requests and activity.
 */
export default {
  nav: [
    {
      order: 905,
      to: '/mango',
      label: 'Mango AI',
      icon: Bot,
      kicker: 'Assistant',
      perm: 'settings.manage',
      // Requests this person can decide; the key starts with "mango", so Mango's socket events refresh it.
      badge: { queryKey: ['mango', 'approvals', 'badge'], fetch: async () => (await get<{ waitingForMe: number }>('/assist/approvals?status=pending')).waitingForMe, label: (n) => `${n} waiting for approval` },
    },
  ],
  routes: [{ path: '/mango', element: lazy(() => import('./MangoPage')) }],
} satisfies ModuleDef
