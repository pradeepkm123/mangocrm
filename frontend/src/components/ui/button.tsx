import { forwardRef, type ButtonHTMLAttributes } from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { Loader2 } from 'lucide-react'
import { cn } from '@/lib/utils'

const button = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap font-bold transition-colors disabled:opacity-50 disabled:pointer-events-none cursor-pointer select-none',
  {
    variants: {
      variant: {
        primary: 'bg-accent text-accent-fg hover:brightness-110 shadow-[0_8px_18px_color-mix(in_srgb,var(--accent)_30%,transparent)]',
        dark: 'bg-ink text-ink-fg hover:brightness-125 shadow-[0_8px_20px_rgba(23,23,60,0.2)]',
        secondary: 'bg-[color-mix(in_srgb,var(--accent)_10%,var(--surface))] text-fg hover:bg-[color-mix(in_srgb,var(--accent)_16%,var(--surface))]',
        ghost: 'text-dim hover:bg-hover hover:text-fg',
        danger: 'bg-bad text-white hover:brightness-110',
        soft: 'bg-tint text-accent hover:brightness-95',
      },
      size: { sm: 'h-8 px-3 text-xs rounded-[10px]', md: 'h-10 px-4 text-[13px] rounded-xl', lg: 'h-12 px-6 text-sm rounded-2xl', icon: 'h-10 w-10 rounded-xl' },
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
