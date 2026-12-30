import { lazy } from 'react'
import { ListTodo } from 'lucide-react'
import { get } from '@/lib/api'
import type { ModuleDef } from '@/modules'

/** Whoever sees at least one kind of item waiting opens the centre; the API holds each kind to its own permission. */
const SEE = ['purchases.view', 'billing.view', 'customers.view', 'rewards.view', 'payments.verify', 'warranty.view']

/** The action centre (docs/CHANNEL_NETWORK_PLAN.md G3): everything waiting on the company, from the sources the person sees. */
export default {
  nav: [{
    // Next to the dashboard: it is where the day's decisions wait.
    order: 25, to: '/actions', label: 'Action centre', icon: ListTodo, kicker: 'Waiting on the company', perm: SEE, feature: 'billing',
    badge: { queryKey: ['actions', 'mine'], fetch: async () => (await get<{ mine: number }>('/actions/mine-count')).mine, refetchInterval: 120_000, label: (n) => `${n} given to you` },
  }],
  routes: [{ path: '/actions', perm: SEE, feature: 'billing', element: lazy(() => import('./ActionsPage')) }],
} satisfies ModuleDef
