import { createContext, useContext, useEffect, useId, useSyncExternalStore } from 'react'

/** What a <Sheet> lets the things inside it say to it (see useSheetDirty, and <SheetCloseButton> in ui/dialog.tsx). */
export type SheetCtxValue = { mark: (key: string, dirty: boolean) => void; requestClose: () => void }
export const SheetCtx = createContext<SheetCtxValue | null>(null)

/**
 * A form inside a <Sheet> tells the sheet that it holds something typed and not yet saved: while it does, Escape, a click outside and the
 * Close button ask "Throw away what you wrote?" instead of closing. Call it in the component that owns the fields, with true while
 * they differ from what is saved. Outside a sheet it does nothing.
 */
export function useSheetDirty(dirty: boolean) {
  const mark = useContext(SheetCtx)?.mark
  const key = useId()
  useEffect(() => {
    mark?.(key, dirty)
    return () => mark?.(key, false)
  }, [mark, key, dirty])
}

// Where the header of an open side sheet, or the top bar of the page, ends on the screen: toasts start below the lower of the two, so they never cover
// a sheet's Close button or the bell, the search and the account menu of the top bar (see ui/toaster.tsx and the <header> of layout/AppShell.tsx).
const sheetHeaders = new Set<HTMLElement>()
const clearanceListeners = new Set<() => void>()
let sheetClearance: number | null = null
function measureSheets() {
  let bottom = 0
  sheetHeaders.forEach((h) => {
    bottom = Math.max(bottom, h.getBoundingClientRect().bottom)
  })
  const next = sheetHeaders.size ? Math.ceil(bottom) : null
  if (next === sheetClearance) return
  sheetClearance = next
  clearanceListeners.forEach((l) => l())
}
/** The pixels from the top of the screen to the bottom of the lowest header (an open side sheet's, or the page's top bar), or null when none is on screen (the sign-in page). */
export const useSheetClearance = () =>
  useSyncExternalStore(
    (l) => {
      clearanceListeners.add(l)
      return () => void clearanceListeners.delete(l)
    },
    () => sheetClearance,
    () => null,
  )
export const watchSheetHeader = (el: HTMLElement | null) => {
  if (!el) return
  sheetHeaders.add(el)
  measureSheets()
  const ro = new ResizeObserver(measureSheets)
  ro.observe(el)
  window.addEventListener('resize', measureSheets)
  return () => {
    sheetHeaders.delete(el)
    ro.disconnect()
    window.removeEventListener('resize', measureSheets)
    measureSheets()
  }
}
