import type { ReactNode } from 'react'
import * as T from '@radix-ui/react-tooltip'

/** Small dark label beside an icon-only control. Rendered in a portal so scrolling rails never clip it. */
export function Tip({ label, side = 'right', children }: { label: ReactNode; side?: 'top' | 'right' | 'bottom' | 'left'; children: ReactNode }) {
  return (
    <T.Root delayDuration={150}>
      <T.Trigger asChild>{children}</T.Trigger>
      <T.Portal>
        <T.Content side={side} sideOffset={10} className="z-[60] rounded-xl bg-ink/90 px-2.5 py-1.5 text-xs font-bold text-ink-fg shadow-float backdrop-blur-md">
          {label}
        </T.Content>
      </T.Portal>
    </T.Root>
  )
}

export const TipProvider = T.Provider
