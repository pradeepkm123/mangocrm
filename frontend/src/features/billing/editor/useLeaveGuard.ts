import { useCallback, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'

/**
 * Keeps unsaved work from being lost when the user leaves the page.
 *
 * While `dirty`:
 * - the browser's back button lands on a copy of this page (a "trap" history entry) and `onBlocked` is asked instead;
 * - clicks on links inside the app are stopped (capture phase, before the router sees them) and `onBlocked` is asked;
 * - refreshing or closing the tab shows the browser's own "leave site?" prompt.
 *
 * `onBlocked(proceed)` should ask the user; calling `proceed()` carries out the original navigation.
 * Use `leave(go)` for the page's own exits (back arrow, Cancel, after saving): it asks when dirty (unless `force`)
 * and always removes the trap entry first, so the history stays as it was.
 *
 * Navigations started from code elsewhere (menus that call navigate()) are not intercepted.
 */
export function useLeaveGuard(dirty: boolean, onBlocked: (proceed: () => void) => void) {
  const navigate = useNavigate()
  const latest = useRef({ dirty, onBlocked, navigate })
  /** A trap entry is on top of the history stack. */
  const trapped = useRef(false)
  /** Runs once our own history.back() (removing the trap) has landed. */
  const pending = useRef<(() => void) | null>(null)
  const pageUrl = useRef('')

  useEffect(() => {
    latest.current = { dirty, onBlocked, navigate }
  })

  const pushTrap = useCallback(() => {
    pageUrl.current = window.location.href
    window.history.pushState(window.history.state, '', window.location.href)
    trapped.current = true
  }, [])

  /** Removes the trap entry (if any), then runs `go`. */
  const release = useCallback((go: () => void) => {
    if (!trapped.current) return go()
    trapped.current = false
    pending.current = go
    window.history.back()
  }, [])

  useEffect(() => {
    if (dirty && !trapped.current) pushTrap()
  }, [dirty, pushTrap])

  useEffect(() => {
    const onPop = () => {
      if (pending.current) {
        const go = pending.current
        pending.current = null
        go()
        return
      }
      if (!trapped.current) return
      trapped.current = false
      // Jumped further than our own page (history menu): nothing left to stop.
      if (window.location.href !== pageUrl.current) return
      if (!latest.current.dirty) {
        window.history.back() // the changes were undone meanwhile: finish the user's back step
        return
      }
      pushTrap()
      latest.current.onBlocked(() => release(() => window.history.back()))
    }
    const onClick = (e: MouseEvent) => {
      if (!latest.current.dirty || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
      if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download')) return
      const url = new URL(a.href, window.location.href)
      if (url.origin !== window.location.origin) return
      if (url.pathname === window.location.pathname && url.search === window.location.search) return
      e.preventDefault()
      e.stopPropagation()
      const to = url.pathname + url.search + url.hash
      latest.current.onBlocked(() => release(() => latest.current.navigate(to)))
    }
    const onUnload = (e: BeforeUnloadEvent) => {
      if (!latest.current.dirty) return
      e.preventDefault()
      e.returnValue = '' // older browsers need a value to show the prompt
    }
    window.addEventListener('popstate', onPop)
    document.addEventListener('click', onClick, true)
    window.addEventListener('beforeunload', onUnload)
    return () => {
      window.removeEventListener('popstate', onPop)
      document.removeEventListener('click', onClick, true)
      window.removeEventListener('beforeunload', onUnload)
    }
  }, [pushTrap, release])

  const leave = useCallback(
    (go: () => void, opts: { force?: boolean } = {}) => {
      if (latest.current.dirty && !opts.force) latest.current.onBlocked(() => release(go))
      else release(go)
    },
    [release],
  )
  return { leave }
}
