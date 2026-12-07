import type { LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'

/**
 * Line-drawing style illustration built from icons: a large symbol on a tinted card, a card
 * behind it, and two small badges. Lines use --art (navy in light mode, pale violet in dark).
 */
export function LineArt({ icon: I, a: A, b: B, className }: { icon: LucideIcon; a: LucideIcon; b: LucideIcon; className?: string }) {
  return (
    <div className={cn('relative h-[104px] w-[132px]', className)} aria-hidden>
      <div className="absolute left-3 top-4 h-[78px] w-[96px] -rotate-6 rounded-2xl border-2 border-[var(--art)] bg-surface shadow-[4px_4px_0_var(--art)]" />
      <div className="absolute left-7 top-1 grid h-[84px] w-[96px] place-items-center rounded-2xl border-2 border-[var(--art)] bg-[color-mix(in_srgb,var(--accent)_14%,var(--surface))]">
        <I className="h-10 w-10 text-[var(--art)]" strokeWidth={1.6} />
      </div>
      <span className="absolute right-0 top-0 grid h-8 w-8 place-items-center rounded-xl border-2 border-[var(--art)] bg-accent text-white"><A className="h-4 w-4" strokeWidth={2} /></span>
      <span className="absolute bottom-0 right-3 grid h-7 w-10 place-items-center rounded-lg border-2 border-[var(--art)] bg-surface"><B className="h-3.5 w-3.5 text-[var(--art)]" strokeWidth={2} /></span>
    </div>
  )
}
