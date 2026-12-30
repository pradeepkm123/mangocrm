import { lazy } from 'react'
import { MessagesSquare } from 'lucide-react'
import { get } from '@/lib/api'
import type { ModuleDef } from '@/modules'

/**
 * Conversations with vendors, distributors, dealers and end customers (backend modules/conversations).
 * Each person sees those their role covers: purchases.view for vendors, billing.view for distributors
 * and dealers, warranty.view or services.view for customers.
 */
const READERS = ['purchases.view', 'billing.view', 'warranty.view', 'services.view']

export default {
  nav: [{
    order: 91, to: '/messages', label: 'Messages', icon: MessagesSquare, kicker: 'Partners & customers', perm: READERS,
    badge: { queryKey: ['conversations', 'staff', 'unread'], fetch: async () => (await get<{ unread: number }>('/conversations/unread')).unread, refetchInterval: 60_000, label: (n) => `${n} unread` },
  }],
  routes: [{ path: '/messages', perm: READERS, element: lazy(() => import('./MessagesPage')) }],
} satisfies ModuleDef
