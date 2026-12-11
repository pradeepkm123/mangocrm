import { lazy } from 'react'
import { Cake } from 'lucide-react'
import type { ModuleDef } from '@/modules'

/** Birthday Automation: wishes on WhatsApp and email, settings and delivery history (HR). */
export default {
  nav: [{ order: 245, to: '/birthday-automation', label: 'Birthday Automation', icon: Cake, kicker: 'HR', perm: 'birthdays.manage' }],
  routes: [{ path: '/birthday-automation', perm: 'birthdays.manage', element: lazy(() => import('./BirthdayAutomationPage')) }],
} satisfies ModuleDef
