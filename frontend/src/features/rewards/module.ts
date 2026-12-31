import { lazy } from 'react'
import { Award } from 'lucide-react'
import type { ModuleDef } from '@/modules'

/** Partner Rewards (docs/CHANNEL_NETWORK_PLAN.md, phase F): points, campaigns and tiers for distributors and dealers. */
export default {
  nav: [{ order: 93, to: '/rewards', label: 'Partner Rewards', icon: Award, kicker: 'Points, campaigns & tiers', perm: ['rewards.view'], feature: 'billing', parent: '/partners' }],
  routes: [{ path: '/rewards', perm: ['rewards.view'], feature: 'billing', element: lazy(() => import('./RewardsPage')) }],
} satisfies ModuleDef
