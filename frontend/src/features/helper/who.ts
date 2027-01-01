import type { Profile } from '@/lib/types'
import { allowed } from '@/components/layout/nav'
import { useUi } from '@/store/ui'
import type { HelperWho } from './Helper'

/** The Helper of a staff login: the company's people and the platform owner. A stage opens for whoever the menu opens its page for. */
export function staffWho(profile: Profile): HelperWho {
  return {
    kind: 'staff',
    line: [profile.user.name, profile.role.name, profile.tenant.name].filter(Boolean).join(' · '),
    canOpen: (s) => allowed(profile, s.access ?? {}),
    href: (s) => s.to ?? null,
    askMango: () => useUi.getState().setHelp(true),
    floating: 'phone',
    // Staff get the full Helper page (HelperPage.tsx) rather than the panel.
    page: '/helper',
  }
}
