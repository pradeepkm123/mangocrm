import { lazy, Suspense, useEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'
import { useAuth } from '@/store/auth'
import { allowed } from '@/components/layout/nav'
import { useTicketSheet } from './sheet-store'

const TicketSheet = lazy(() => import('./TicketSheet'))

/**
 * Mounts the service ticket quick-view panel once for signed-in people who may see service tickets
 * (App.tsx). The panel closes when the page changes, e.g. after "Open full page" or a link inside it.
 */
export function TicketSheetHost() {
  const id = useTicketSheet((s) => s.id)
  const focus = useTicketSheet((s) => s.focus)
  const close = useTicketSheet((s) => s.close)
  const may = useAuth((s) => allowed(s.profile, { perm: 'services.view', feature: 'service' }))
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
      {/* A new ticket (or "tap to assign" on the same one) starts the panel afresh. */}
      <TicketSheet key={`${id}:${focus || ''}`} id={id} focus={focus} onClose={close} />
    </Suspense>
  )
}
