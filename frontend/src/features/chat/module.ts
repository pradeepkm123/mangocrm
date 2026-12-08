import { lazy } from 'react'
import { MessageSquare } from 'lucide-react'
import { get } from '@/lib/api'
import type { ModuleDef } from '@/modules'

export default {
  nav: [
    {
      order: 150,
      to: '/chat',
      label: 'Chat',
      icon: MessageSquare,
      kicker: 'Team chat',
      perm: 'chat.use',
      // Unread messages in unmuted chats. The key starts with "chat", so the server's chat events refresh it.
      badge: { queryKey: ['chat', 'unread'], fetch: async () => (await get<{ unread: number }>('/chats/unread')).unread, label: (n) => `${n} unread` },
    },
  ],
  routes: [{ path: '/chat', perm: 'chat.use', element: lazy(() => import('./ChatPage')) }],
} satisfies ModuleDef
