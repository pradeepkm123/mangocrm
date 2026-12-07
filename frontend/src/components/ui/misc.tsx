import type { ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Inbox } from 'lucide-react'
import { cn, initials } from '@/lib/utils'
import { Button } from './button'

export function Panel({ children, className, title, actions, pad = true }: { children: ReactNode; className?: string; title?: ReactNode; actions?: ReactNode; pad?: boolean }) {
  return (
    <section className={cn('rounded-panel border border-line bg-surface shadow-panel', pad && 'p-5', className)}>
      {(title || actions) && (
        <div className={cn('mb-4 flex flex-wrap items-center gap-2', !pad && 'px-5 pt-5')}>
          {title && <h3 className="flex-1 text-[15px] font-extrabold tracking-tight">{title}</h3>}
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
      className={cn('inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2 py-0.5 text-[11.5px] font-extrabold', !color && tones[tone], className)}
      style={color ? { background: `color-mix(in srgb, ${color} 14%, transparent)`, color } : undefined}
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
    <div className="rounded-panel border border-bad/30 bg-bad-d p-5 text-sm">
      <p className="font-bold text-bad">Could not load this data</p>
      <p className="mt-1 text-dim">{(error as Error)?.message || 'Unknown error'}</p>
      {onRetry && (
        <Button size="sm" variant="secondary" className="mt-3" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  )
}

const AV = ['#6d4aff', '#2fa38a', '#e07b2e', '#2f6fe4', '#d9363e', '#8a63d2', '#b07d0e']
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

/** Page heading: kicker, large title (last word emphasised), subtitle and actions. */
export function PageHeader({ kicker, title, subtitle, actions }: { kicker?: string; title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  const parts = title.split(' ')
  const last = parts.length > 1 ? parts.pop() : null
  return (
    <div className="mb-5 mt-2 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        {kicker && <div className="kick mb-0.5">{kicker}</div>}
        <h1 className="page-title text-[28px] font-extrabold leading-tight tracking-tight">
          {parts.join(' ')} {last && <em>{last}</em>}
        </h1>
        {subtitle && <p className="mt-1 text-[13.5px] text-dim">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}

export type StatTabItem = { key: string; label: string; value: ReactNode; color?: string }
export function StatTabs({ items, active, onSelect }: { items: StatTabItem[]; active?: string; onSelect: (k: string) => void }) {
  return (
    <div className="scrollbar-thin -mx-1 mb-4 flex gap-2.5 overflow-x-auto px-1 pb-1">
      {items.map((t) => (
        <button
          key={t.key}
          type="button"
          onClick={() => onSelect(t.key)}
          data-on={active === t.key}
          style={{ ['--c' as string]: t.color || 'var(--accent)' }}
          className="stat-tab min-w-[112px] shrink-0 rounded-[18px] border border-line bg-surface px-3.5 pb-3.5 pt-3 text-left transition hover:-translate-y-0.5"
        >
          <small className="block truncate text-[11.5px] font-bold text-dim">{t.label}</small>
          <b className="mt-0.5 block text-[22px] font-extrabold leading-tight tracking-tight">{t.value}</b>
        </button>
      ))}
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
      <dd className="mt-0.5 truncate text-[13.5px] font-semibold">{v || '—'}</dd>
    </div>
  )
}
