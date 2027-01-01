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
    // Every kind of login gets the Helper page (HelperPage.tsx) rather than the panel.
    page: '/helper',
  }
}

/** The Helper of a vendor's, distributor's or dealer's portal login. A stage opens when the login's partner role allows its page. */
export function portalWho(profile: Profile, can: (perm: string) => boolean): HelperWho | null {
  const partner = profile.partner
  if (!partner || (partner.kind !== 'vendor' && partner.kind !== 'distributor' && partner.kind !== 'dealer')) return null
  return {
    kind: partner.kind,
    line: [profile.user.name, partner.name, partner.role?.name].filter(Boolean).join(' · '),
    canOpen: (s) => !s.needs || can(s.needs),
    href: (s) => s.to ?? null,
    floating: 'phone',
    page: '/portal/helper',
    back: 'your portal',
  }
}

/** The Helper of a company's end customers ("My pages"): signed in or not (the guide also explains how to sign in). */
export function customerWho(company: string, base: string): HelperWho {
  return {
    kind: 'customer',
    line: `${company} · customer`,
    canOpen: () => true,
    href: (s) => (s.to === undefined ? null : s.to ? `${base}/${s.to}` : base),
    floating: 'always',
    page: `${base}/helper`,
    back: company,
  }
}
