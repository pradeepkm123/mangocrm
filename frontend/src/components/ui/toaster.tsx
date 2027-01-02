import type { CSSProperties } from 'react'
import { Toaster } from 'sonner'
import { useSheetClearance } from './sheet-state'

/**
 * The app's toasts, top right, starting just below the top bar of the page (the bell, the search, the create button and the account menu stay in
 * reach while a toast shows; hovering a toast keeps it on screen, so one over the bell could not be waited out). A side sheet has its Close
 * button at the top right too, so while one is open the toasts start just below its header instead. On a phone as well as on a desktop; before
 * sign-in there is no top bar and they sit below the status bar (the inset is 0 in a browser tab).
 */
export function AppToaster() {
  const below = useSheetClearance()
  const top = below === null ? undefined : below + 8
  return (
    <Toaster
      position="top-right"
      offset={top === undefined ? undefined : { top }}
      mobileOffset={{ top: top === undefined ? 'calc(16px + env(safe-area-inset-top))' : top }}
      richColors
      // The toast's own rich colours for warning (3.1:1), error and information (4.35:1) are deepened to 4.5:1 or more on their tinted backgrounds.
      style={{ '--warning-text': 'hsl(31, 92%, 33%)', '--error-text': 'hsl(360, 100%, 38%)', '--info-text': 'hsl(210, 92%, 38%)' } as CSSProperties}
      closeButton
      toastOptions={{ className: 'glass-frosted', style: { fontFamily: 'inherit', borderRadius: 18 } }}
    />
  )
}
