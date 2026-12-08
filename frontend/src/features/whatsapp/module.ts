import { lazy } from 'react'
import { LayoutTemplate, Megaphone, MessageCircle } from 'lucide-react'
import type { ModuleDef } from '@/modules'
import { get } from '@/lib/api'

/** WhatsApp Cloud API: shared inbox, bulk campaigns and message templates (plan feature `whatsapp`). */
export default {
  nav: [
    {
      order: 160, to: '/whatsapp', label: 'WhatsApp', icon: MessageCircle, kicker: 'Inbox', perm: 'whatsapp.view', feature: 'whatsapp', mobile: true,
      // Unread customer messages in the chats this person can see; refreshed by 'whatsapp' socket events.
      badge: { queryKey: ['whatsapp', 'unread'], fetch: async () => (await get<{ unread: number }>('/whatsapp/unread')).unread, label: (n) => `${n} unread` },
    },
    { order: 170, to: '/whatsapp/bulk', label: 'Bulk WhatsApp', icon: Megaphone, kicker: 'Campaigns', perm: 'whatsapp.bulk', feature: 'whatsapp' },
    { order: 180, to: '/whatsapp/templates', label: 'WhatsApp Templates', icon: LayoutTemplate, kicker: 'Templates', perm: ['whatsapp.templates', 'whatsapp.view'], feature: 'whatsapp' },
  ],
  routes: [
    { path: '/whatsapp', perm: 'whatsapp.view', feature: 'whatsapp', element: lazy(() => import('./InboxPage')) },
    { path: '/whatsapp/bulk', perm: 'whatsapp.bulk', feature: 'whatsapp', element: lazy(() => import('./BulkPage')) },
    { path: '/whatsapp/templates', perm: ['whatsapp.templates', 'whatsapp.view'], feature: 'whatsapp', element: lazy(() => import('./TemplatesPage')) },
  ],
} satisfies ModuleDef
