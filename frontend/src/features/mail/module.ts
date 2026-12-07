import { lazy } from 'react'
import { Mail } from 'lucide-react'
import type { ModuleDef } from '@/modules'

/** Mail: each user's own mailbox (SMTP + IMAP) with an organisation relay as fallback. Plan feature `whatsapp` covers communications. */
export default {
  nav: [{ order: 140, to: '/mail', label: 'Mail', icon: Mail, kicker: 'Email', perm: 'mail.use', feature: 'whatsapp' }],
  routes: [{ path: '/mail', perm: 'mail.use', feature: 'whatsapp', element: lazy(() => import('./MailPage')) }],
} satisfies ModuleDef
