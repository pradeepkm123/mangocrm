import { lazy } from 'react'
import { MessageSquare } from 'lucide-react'
import type { ModuleDef } from '@/modules'

export default {
  nav: [{ order: 150, to: '/chat', label: 'Chat', icon: MessageSquare, kicker: 'Team chat', perm: 'chat.use' }],
  routes: [{ path: '/chat', perm: 'chat.use', element: lazy(() => import('./ChatPage')) }],
} satisfies ModuleDef
