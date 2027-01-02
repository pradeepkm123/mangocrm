import { lazy } from 'react'
import { FileBarChart } from 'lucide-react'
import type { ModuleDef } from '@/modules'

/**
 * The reports centre (docs/CHANNEL_NETWORK_PLAN.md H4): the company's twenty-seven reports on its whole
 * network. Each report is held to its own page's permission on the server; the list shows only those
 * a person may open.
 */
export default {
  nav: [{ order: 94.5, to: '/network-reports', label: 'Reports centre', icon: FileBarChart, kicker: 'The whole network', perm: ['reports.view'], feature: 'billing', parent: '/partners' }],
  routes: [{ path: '/network-reports', perm: ['reports.view'], feature: 'billing', element: lazy(() => import('./ReportsCentre')) }],
} satisfies ModuleDef
