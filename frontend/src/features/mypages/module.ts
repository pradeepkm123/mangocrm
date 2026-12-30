import { lazy } from 'react'
import { MessageSquareWarning } from 'lucide-react'
import type { ModuleDef } from '@/modules'

/** End customers' service requests from their own pages (/my/<company>), and opening those pages. */
export default {
  nav: [{ order: 205, to: '/customer-requests', label: 'Customer requests', icon: MessageSquareWarning, kicker: 'After-sales', perm: 'services.view' }],
  routes: [{ path: '/customer-requests', perm: 'services.view', element: lazy(() => import('./RequestsPage')) }],
} satisfies ModuleDef
