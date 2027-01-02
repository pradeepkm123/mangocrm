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

/** What the Helper greets a vendor's, distributor's or dealer's login by: the company the account belongs to, else the person's first name. */
export const portalName = (profile: Profile) => profile.partner?.name?.trim() || profile.user.name.split(' ')[0] || 'there'

/** The Helper of a vendor's, distributor's or dealer's portal login. A stage opens when the login's partner role allows its page. */
export function portalWho(profile: Profile, can: (perm: string) => boolean): HelperWho | null {
  const partner = profile.partner
  if (!partner || (partner.kind !== 'vendor' && partner.kind !== 'distributor' && partner.kind !== 'dealer')) return null
  const person = profile.user.name
  return {
    kind: partner.kind,
    // "Accounts at Secure Vision Distributors" already names the company: it is not said twice.
    line: [person, person.toLowerCase().includes(partner.name.toLowerCase()) ? '' : partner.name, `${partner.kind[0].toUpperCase()}${partner.kind.slice(1)} account`, partner.role?.name].filter(Boolean).join(' · '),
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
