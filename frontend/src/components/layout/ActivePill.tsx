import { motion } from 'motion/react'
import { cn } from '@/lib/utils'
import { springTab } from '@/lib/motion'

/** The mango pill behind the current entry. Shared layout: it slides from the old entry to the new one. */
export function ActivePill({ id, className }: { id: string; className?: string }) {
  return (
    <motion.span
      layoutId={id}
      transition={springTab}
      aria-hidden
      className={cn(
        'absolute inset-0 rounded-[inherit] bg-accent bg-[image:var(--accent-grad)] shadow-[inset_0_1px_0_rgba(255,255,255,0.3),0_8px_20px_color-mix(in_srgb,var(--accent)_32%,transparent)]',
        className,
      )}
    />
  )
}
