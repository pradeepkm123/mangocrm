import { lazy } from 'react'
import { HeartHandshake } from 'lucide-react'
import type { ModuleDef } from '@/modules'

/** Who opens Customer CRM: the list (outreach.view) or follow-ups given to them (outreach.followup). */
const PERM = ['outreach.view', 'outreach.followup']

/** Customer CRM (docs/CHANNEL_NETWORK_PLAN.md, phase C): customers across the network, campaigns, follow-ups. */
export default {
  nav: [{ order: 65, to: '/outreach', label: 'Customer CRM', icon: HeartHandshake, kicker: 'Campaigns & follow-ups', perm: PERM, feature: 'whatsapp' }],
  routes: [{ path: '/outreach', perm: PERM, feature: 'whatsapp', element: lazy(() => import('./OutreachPage')) }],
} satisfies ModuleDef
