import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Inbox } from 'lucide-react'
import { cn, initials } from '@/lib/utils'
import { Button } from './button'

export function Panel({ children, className, title, actions, pad = true }: { children: ReactNode; className?: string; title?: ReactNode; actions?: ReactNode; pad?: boolean }) {
  return (
    <section className={cn('rounded-panel border border-card-line bg-surface shadow-panel', pad && 'p-5 md:p-6', className)}>
      {(title || actions) && (
        <div className={cn('mb-4 flex flex-wrap items-center gap-2', !pad && 'px-5 pt-5 md:px-6 md:pt-6')}>
          {title && <h3 className="flex-1 text-[17px] font-extrabold tracking-tight">{title}</h3>}
          {actions}
        </div>
      )}
      {children}
    </section>
  )
}

const tones = {
  neutral: 'bg-s2 text-dim',
  ok: 'bg-ok-d text-ok',
  bad: 'bg-bad-d text-bad',
  warn: 'bg-warn-d text-warn',
  info: 'bg-info-d text-info',
  accent: 'bg-tint text-accent',
}
export type Tone = keyof typeof tones
export function Badge({ children, tone = 'neutral', className, color }: { children: ReactNode; tone?: Tone; className?: string; color?: string }) {
  return (
    <span
      className={cn('inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2.5 py-0.5 text-[11.5px] font-bold', !color && tones[tone], className)}
      // The words are the colour mixed with the text colour (deeper on light, paler on dark): a plain orange or green is under 3:1 on its own tint.
      style={color ? { background: `color-mix(in srgb, ${color} 14%, transparent)`, color: `color-mix(in srgb, ${color} 60%, var(--text))` } : undefined}
    >
      {children}
    </span>
  )
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn('animate-pulse rounded-xl bg-s2', className)} />
}

export function SkeletonRows({ rows = 6 }: { rows?: number }) {
  return (
    <div className="space-y-2" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} className="h-12" />
      ))}
    </div>
  )
}

export function Empty({ title, children, icon, action }: { title: string; children?: ReactNode; icon?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      <div className="mb-3 grid h-12 w-12 place-items-center rounded-2xl bg-tint text-accent">{icon || <Inbox className="h-6 w-6" />}</div>
      <p className="font-extrabold">{title}</p>
      {children && <p className="mt-1 max-w-sm text-[13px] text-dim">{children}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return (
    <div role="alert" className="rounded-panel border border-bad/30 bg-bad-d p-5 text-sm">
      <p className="font-bold text-bad">Could not load this data</p>
      <p className="mt-1 text-dim">{(error as Error)?.message || 'Unknown error'}</p>
      {onRetry && (
        // 44 px on a phone: a finger's target.
        <Button size="sm" variant="secondary" className="mt-3 max-sm:min-h-11" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  )
}

// Every colour keeps white initials at 4.5:1 or more.
const AV = ['#6d4aff', '#26826e', '#af6024', '#2f6fe4', '#d9363e', '#8660cc', '#996d0c']
export function Avatar({ name, size = 'md', className, src }: { name?: string; size?: 'sm' | 'md' | 'lg'; className?: string; src?: string | null }) {
  const c = AV[(name || '').split('').reduce((a, ch) => a + ch.charCodeAt(0), 0) % AV.length]
  const dim = size === 'sm' ? 'h-7 w-7' : size === 'lg' ? 'h-14 w-14' : 'h-10 w-10'
  if (src) return <img src={src} alt="" aria-hidden className={cn('shrink-0 rounded-full object-cover', dim, className)} />
  return (
    <div
      className={cn('grid shrink-0 place-items-center rounded-full font-extrabold text-white', size === 'sm' ? 'h-7 w-7 text-[10px]' : size === 'lg' ? 'h-14 w-14 text-lg' : 'h-10 w-10 text-xs', className)}
      style={{ background: c }}
      aria-hidden
    >
      {initials(name)}
    </div>
  )
}

/** Page heading: a quiet kicker, a large navy title, subtitle and actions. */
export function PageHeader({ kicker, title, subtitle, actions }: { kicker?: string; title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-6 mt-2 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        {kicker && <div className="kick mb-1">{kicker}</div>}
        <h1 className="page-title break-words text-[27px] font-extrabold leading-[1.15] tracking-tight md:text-[32px]">{title}</h1>
        {subtitle && <p className="mt-1.5 break-words text-[14px] text-dim">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}

export type StatTabItem = { key: string; label: string; value: ReactNode; color?: string }
export function StatTabs({ items, active, onSelect }: { items: StatTabItem[]; active?: string; onSelect: (k: string) => void }) {
  const few = items.length <= 3
  return (
    <div
      className={cn(
        'mb-5 grid gap-3',
        few
          ? 'grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5'
          : 'grid-cols-2 sm:grid-cols-[repeat(auto-fit,minmax(145px,1fr))]',
      )}
    >
      {items.map((t) => (
        <button
          key={t.key}
          type="button"
          onClick={() => onSelect(t.key)}
          data-on={active === t.key}
          style={{ ['--c' as string]: t.color || 'var(--accent)' }}
          className="stat-tab flex min-w-0 flex-col justify-between rounded-[20px] border border-line/80 bg-surface px-4 py-3.5 text-left shadow-panel transition hover:-translate-y-0.5 hover:border-line"
        >
          <small className="flex items-center gap-2 truncate text-[12px] font-bold text-dim">
            <span className="dot h-2 w-2 shrink-0 rounded-full" />
            <span className="truncate">{t.label}</span>
          </small>
          <b className="mt-2 block text-[24px] font-extrabold leading-none tracking-tight text-fg">{t.value}</b>
        </button>
      ))}
    </div>
  )
}

/** Horizontally scrollable strip with left/right arrows instead of a visible scrollbar. */
export function ScrollRow({
  children,
  className,
  innerClassName,
  step = 180,
}: {
  children: ReactNode
  className?: string
  innerClassName?: string
  step?: number
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [canLeft, setCanLeft] = useState(false)
  const [canRight, setCanRight] = useState(false)

  const sync = useCallback(() => {
    const el = ref.current
    if (!el) return
    setCanLeft(el.scrollLeft > 4)
    setCanRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4)
  }, [])

  useEffect(() => {
    sync()
    const el = ref.current
    const ro = el && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(sync) : null
    if (el && ro) ro.observe(el)
    window.addEventListener('resize', sync)
    return () => {
      ro?.disconnect()
      window.removeEventListener('resize', sync)
    }
  }, [sync, children])

  const scroll = (dir: -1 | 1) => ref.current?.scrollBy({ left: dir * step, behavior: 'smooth' })
  const hasOverflow = canLeft || canRight

  return (
    <div className={cn('flex items-center gap-1.5', className)}>
      {hasOverflow && (
        <button
          type="button"
          onClick={() => scroll(-1)}
          disabled={!canLeft}
          aria-label="Scroll left"
          className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-line bg-surface text-dim transition hover:border-accent/40 hover:text-fg disabled:pointer-events-none disabled:opacity-30 sm:h-8 sm:w-7"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
      )}
      <div
        ref={ref}
        onScroll={sync}
        className={cn('min-w-0 flex-1 overflow-x-auto scroll-smooth [scrollbar-width:none] [&::-webkit-scrollbar]:hidden', innerClassName)}
      >
        {children}
      </div>
      {hasOverflow && (
        <button
          type="button"
          onClick={() => scroll(1)}
          disabled={!canRight}
          aria-label="Scroll right"
          className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-line bg-surface text-dim transition hover:border-accent/40 hover:text-fg disabled:pointer-events-none disabled:opacity-30 sm:h-8 sm:w-7"
        >
          <ChevronRight className="h-4 w-4" />
        </button>
      )}
    </div>
  )
}

export function Pagination({ page, pages, total, onPage }: { page: number; pages: number; total: number; onPage: (p: number) => void }) {
  if (pages <= 1) return <p className="px-1 pt-3 text-xs text-faint">{total} record{total === 1 ? '' : 's'}</p>
  return (
    <div className="flex items-center justify-between gap-2 px-1 pt-3 text-xs text-dim">
      <span>
        {total} records · page {page} of {pages}
      </span>
      <div className="flex gap-1">
        <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page">
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <Button size="sm" variant="secondary" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Next page">
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>
    </div>
  )
}

export function KV({ k, v }: { k: ReactNode; v: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-bold uppercase tracking-wider text-faint">{k}</dt>
      <dd className="mt-0.5 break-words text-[13.5px] font-semibold">{v || '—'}</dd>
    </div>
  )
}
