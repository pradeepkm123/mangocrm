import { lazy } from 'react'
import { Bot } from 'lucide-react'
import type { ModuleDef } from '@/modules'
import type { Profile } from '@/lib/types'

/** Shown only while the server has AI calls switched on (AI_CALLS_ENABLED). */
const on = (p: Profile) => p.aiCalls === true

/** AI calls: upload a list and let the AI assistant phone each person (plan feature `leads`). */
export default {
  nav: [{ order: 132, to: '/ai-calls', label: 'AI calls', icon: Bot, kicker: 'Sales', perm: 'ai_calls.manage', feature: 'leads', when: on }],
  routes: [{ path: '/ai-calls', perm: 'ai_calls.manage', feature: 'leads', when: on, element: lazy(() => import('./AiCallsPage')) }],
} satisfies ModuleDef
