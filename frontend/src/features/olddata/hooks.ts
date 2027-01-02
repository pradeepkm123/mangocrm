import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * Takes focus back to the control that opened a panel or a window once it is gone; when that control is gone too (a row that left its
 * list), to the fallback, so a keyboard user is never dropped on the page body. The shared dialog does not do this for a window that no
 * trigger opened (it sends focus to a trigger it does not have), so each window of this feature asks for it. Focus is only moved when it
 * was left on the page body or on a frame: if the person has already gone somewhere else, it stays there.
 */
export function useReturnFocus(fallback?: () => HTMLElement | null) {
  const [opener] = useState(() => (document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null))
  const mounted = useRef(false)
  const back = useRef(fallback)
  useEffect(() => {
    back.current = fallback
  })
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      setTimeout(() => {
        if (mounted.current) return
        // (A panel that is still open keeps its own frame focused when a window on top of it goes: that is not a choice of the person.)
        const at = document.activeElement
        if (at && at !== document.body && !at.matches('[role="dialog"]')) return
        const el = opener?.isConnected && !(opener as HTMLButtonElement).disabled ? opener : back.current?.()
        el?.focus()
      }, 0)
    }
  }, [opener])
}

/** A heading (or any element) that can be given focus after the control that was pressed is gone. */
export function useFocusTarget<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const focus = useCallback(() => {
    // After the repaint: the control that was pressed may be removed by the same update. A window on top that is still closing keeps focus
    // trapped inside itself (focus sent elsewhere is sent straight back), so it is waited for: a few frames at most on a slow screen.
    let tries = 0
    const go = () => {
      const inWindow = document.activeElement?.closest('[role="dialog"]')
      if (inWindow && inWindow !== ref.current?.closest('[role="dialog"]') && tries++ < 20) return void requestAnimationFrame(go)
      ref.current?.focus()
    }
    requestAnimationFrame(go)
  }, [])
  return { ref, focus }
}

/** The heading of whichever tab of the page is drawn (only one is at a time): where focus goes when the control that was pressed has left the page. */
export const pageHeading = () => ['od-inbox-heading', 'od-records-heading', 'od-archive-heading'].map((id) => document.getElementById(id)).find(Boolean) ?? null
