import { lazy } from 'react'
import { PhoneIncoming } from 'lucide-react'
import type { ModuleDef } from '@/modules'

export default {
  nav: [{ order: 130, to: '/calls', label: 'Call leads', icon: PhoneIncoming, kicker: 'Sales', perm: 'calls.view', feature: 'leads' }],
  routes: [{ path: '/calls', perm: 'calls.view', feature: 'leads', element: lazy(() => import('./CallsPage')) }],
} satisfies ModuleDef
