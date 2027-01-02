import { forwardRef, type ButtonHTMLAttributes } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { Loader2 } from 'lucide-react'
import { cn } from '@/lib/utils'

const button = cva(
  'press inline-flex items-center justify-center gap-2 whitespace-nowrap font-bold disabled:opacity-50 disabled:pointer-events-none cursor-pointer select-none',
  {
    variants: {
      variant: {
        primary: 'bg-accent bg-[image:var(--accent-grad)] text-accent-fg hover:brightness-110 shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_8px_18px_color-mix(in_srgb,var(--accent)_30%,transparent)]',
        dark: 'bg-ink text-ink-fg hover:brightness-125 shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_8px_20px_rgba(30,20,10,0.2)]',
        secondary: 'bg-[color-mix(in_srgb,var(--accent)_9%,var(--surface))] text-fg ring-1 ring-inset ring-edge hover:bg-[color-mix(in_srgb,var(--accent)_15%,var(--surface))]',
        ghost: 'text-dim hover:bg-hover hover:text-fg',
        danger: 'bg-bad text-white hover:brightness-110',
        /** On a coloured banner: a white glass pill with navy text. */
        light: 'bg-white/95 text-[#17173c] shadow-[inset_0_1px_0_#fff,0_8px_20px_rgba(20,16,80,0.25)] hover:bg-white',
        soft: 'bg-tint text-accent hover:brightness-95',
      },
      size: { sm: 'h-9 px-3.5 text-xs rounded-full sm:h-8', md: 'h-10 px-4.5 text-[13px] rounded-full', lg: 'h-12 px-6 text-sm rounded-full', icon: 'h-10 w-10 rounded-full' },
    },
    defaultVariants: { variant: 'primary', size: 'md' },
  },
)

type Props = ButtonHTMLAttributes<HTMLButtonElement> & VariantProps<typeof button> & { loading?: boolean }

export const Button = forwardRef<HTMLButtonElement, Props>(({ className, variant, size, loading, children, disabled, type = 'button', ...p }, ref) => (
  <button ref={ref} type={type} className={cn(button({ variant, size }), className)} disabled={disabled || loading} {...p}>
    {loading && <Loader2 className="h-4 w-4 animate-spin" />}
    {children}
  </button>
))
Button.displayName = 'Button'

/** Button styling for links (an <a> must not wrap a <button>). */
export const buttonClass = button
