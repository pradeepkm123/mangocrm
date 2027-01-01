import { useAuth } from '@/store/auth'
import { usePortalCan } from '@/features/portal/ui'
import { HelperHost, type HelperWho } from './Helper'
import { staffWho } from './who'

/** Staff shell: mounts the Helper's button for the signed-in staff login. */
export function StaffHelper() {
  const profile = useAuth((s) => s.profile)
  if (!profile) return null
  return <HelperHost who={staffWho(profile)} />
}

/** Partner portal shell: a vendor's, distributor's or dealer's login. A stage opens when the login's partner role allows its page. */
export function PortalHelper() {
  const profile = useAuth((s) => s.profile)
  const can = usePortalCan()
  const partner = profile?.partner
  if (!profile || !partner || (partner.kind !== 'vendor' && partner.kind !== 'distributor' && partner.kind !== 'dealer')) return null
  const who: HelperWho = {
    kind: partner.kind,
    line: [profile.user.name, partner.name, partner.role?.name].filter(Boolean).join(' · '),
    canOpen: (s) => !s.needs || can(s.needs),
    href: (s) => s.to ?? null,
    floating: 'phone',
  }
  return <HelperHost who={who} />
}

/** "My pages" of a company, for its end customers: signed in or not (the page also explains how to sign in). */
export function CustomerHelper({ company, base }: { company: string; base: string }) {
  const who: HelperWho = {
    kind: 'customer',
    line: `${company} · customer`,
    canOpen: () => true,
    href: (s) => (s.to === undefined ? null : s.to ? `${base}/${s.to}` : base),
    floating: 'always',
  }
  return <HelperHost who={who} />
}
