import { Navigate } from 'react-router-dom'
import { useAuth } from '@/store/auth'
import { portalName, portalWho } from '@/features/helper/who'
import { useHelperExit } from '@/features/helper/exit'
import { HelperPage } from '@/features/helper/HelperPage'
import { usePortalCan } from './ui'

/** /portal/helper: the Helper page of a vendor's, distributor's or dealer's login, opened by the Helper button in the portal. */
export default function PartnerHelperPage() {
  const profile = useAuth((s) => s.profile)
  const can = usePortalCan()
  const exit = useHelperExit('/portal')
  const who = profile ? portalWho(profile, can) : null
  if (!profile || !who) return <Navigate to="/portal" replace />
  return <HelperPage who={who} name={portalName(profile)} exit={exit} />
}
