import { LayoutGroup } from 'motion/react'
import { Moon, Sun } from 'lucide-react'
import { cn } from '@/lib/utils'
import { isDark, useUi } from '@/store/ui'
import { Tip } from '@/components/ui/tooltip'
import { ActivePill } from './ActivePill'

/**
 * Light / Dark capsule (System stays available in the account menu). The thumb slides between the two.
 * The staff top bar shows it from the large breakpoint up; the partner portal's top bar passes `className="flex"`
 * to show it at every size.
 */
export function ThemeSwitch({ className }: { className?: string }) {
  const { theme, setTheme } = useUi()
  const dark = isDark(theme)
  return (
    <LayoutGroup id="theme">
      <div className={cn('shrink-0 rounded-full bg-[color-mix(in_srgb,var(--text)_6%,transparent)] p-1', 'hidden lg:flex', className)} role="radiogroup" aria-label="Theme">
        {([['light', Sun, 'Light'], ['dark', Moon, 'Dark']] as const).map(([k, I, l]) => {
          const on = k === 'dark' ? dark : !dark
          return (
            <Tip key={k} label={`${l} theme`}>
              <button role="radio" aria-checked={on} aria-label={l} onClick={() => setTheme(k)} className={cn('press relative isolate grid h-8 w-9 place-items-center rounded-full', on ? 'text-accent-fg' : 'text-dim hover:text-fg')}>
                {on && <ActivePill id="theme-pill" />}
                <I className="relative z-[1] h-4 w-4" />
              </button>
            </Tip>
          )
        })}
      </div>
    </LayoutGroup>
  )
}
