import { useCallback, useLayoutEffect, useRef } from 'react'

/**
 * A dialog that is opened by a button, without being that button's own Radix trigger, loses the keyboard's place when it closes: the focus
 * falls to the page. This remembers what had the focus when the dialog opened and gives it back when the dialog closes (Escape, Cancel or
 * done), so a person using the keyboard carries on from the button they pressed. Pass the result as the dialog's `onCloseAutoFocus`.
 * It does nothing when that element is gone from the page by then (a row that was replaced): Radix then does what it did before.
 */
export function useOpenerFocus(open: boolean) {
  const from = useRef<HTMLElement | null>(null)
  // In a layout effect, before the dialog's own content is mounted and moves the focus inside it.
  useLayoutEffect(() => {
    if (open) from.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null
  }, [open])
  return useCallback((e: Event) => {
    const el = from.current
    if (!el?.isConnected) return
    e.preventDefault()
    el.focus()
  }, [])
}
