import { useAuth } from '@/store/auth'
import { usePortalCan } from '@/features/portal/ui'
import { HelperHost } from './Helper'
import { customerWho, portalWho, staffWho } from './who'

/** Staff shell: mounts the Helper's button for the signed-in staff login. */
export function StaffHelper() {
  const profile = useAuth((s) => s.profile)
  if (!profile) return null
  return <HelperHost who={staffWho(profile)} />
}

/** Partner portal shell: a vendor's, distributor's or dealer's login. */
export function PortalHelper() {
  const profile = useAuth((s) => s.profile)
  const can = usePortalCan()
  const who = profile ? portalWho(profile, can) : null
  return who ? <HelperHost who={who} /> : null
}

/** "My pages" of a company, for its end customers: signed in or not (the page also explains how to sign in). */
export function CustomerHelper({ company, base }: { company: string; base: string }) {
  return <HelperHost who={customerWho(company, base)} />
}
