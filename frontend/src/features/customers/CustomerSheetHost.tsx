import { lazy, Suspense, useEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'
import { useAuth } from '@/store/auth'
import { allowed } from '@/components/layout/nav'
import { useCustomerSheet } from './customer-sheet-store'

const CustomerSheet = lazy(() => import('./CustomerSheet'))

/**
 * Mounts the customer quick view once for signed-in people who may see customers (App.tsx).
 * The panel closes when the page changes, e.g. after "Open full page" or a link inside it.
 */
export function CustomerSheetHost() {
  const id = useCustomerSheet((s) => s.id)
  const close = useCustomerSheet((s) => s.close)
  const may = useAuth((s) => allowed(s.profile, { perm: 'customers.view' }))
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
      {/* Keyed by customer: another customer starts afresh, on top of any other open quick view. */}
      <CustomerSheet key={id} id={id} onClose={close} />
    </Suspense>
  )
}
