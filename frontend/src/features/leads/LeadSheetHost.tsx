import { lazy, Suspense, useEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'
import { useAuth } from '@/store/auth'
import { allowed } from '@/components/layout/nav'
import { useLeadSheet } from './sheet-store'

const LeadSheet = lazy(() => import('./LeadSheet'))

/**
 * Mounts the lead quick-view panel once for signed-in people who may see leads (App.tsx).
 * The panel closes when the page changes, e.g. after "Open full page" or a link inside it.
 */
export function LeadSheetHost() {
  const id = useLeadSheet((s) => s.id)
  const close = useLeadSheet((s) => s.close)
  const may = useAuth((s) => allowed(s.profile, { perm: 'leads.view', feature: 'leads' }))
  const { pathname } = useLocation()
  const first = useRef(pathname)
  useEffect(() => {
    if (pathname !== first.current) {
      first.current = pathname
      close()
    }
  }, [pathname, close])
  if (!may || !id) return null
  return (
    <Suspense fallback={null}>
      <LeadSheet id={id} onClose={close} />
    </Suspense>
  )
}
