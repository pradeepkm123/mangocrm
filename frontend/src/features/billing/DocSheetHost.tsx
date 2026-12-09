import { lazy, Suspense, useEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'
import { useAuth } from '@/store/auth'
import { allowed } from '@/components/layout/nav'
import { useDocSheet } from './doc-sheet-store'

const DocSheet = lazy(() => import('./DocSheet'))

/**
 * Mounts the billing document quick view once for signed-in people who may see billing (App.tsx).
 * The panel closes when the page changes, e.g. after "Open full page", Edit or a link inside it.
 */
export function DocSheetHost() {
  const id = useDocSheet((s) => s.id)
  const close = useDocSheet((s) => s.close)
  const may = useAuth((s) => allowed(s.profile, { perm: 'billing.view', feature: 'billing' }))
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
      {/* Keyed by document: another document starts afresh, on top of any other open quick view. */}
      <DocSheet key={id} id={id} onClose={close} />
    </Suspense>
  )
}
