import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { CalendarDays } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Input } from '@/components/ui/form'
import { RANGES, type Period } from './format'

/** The period as a pill: presets, or a custom range with two date boxes. */
export function RangePill({ value, onChange }: { value: Period; onChange: (p: Period) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative inline-flex items-center">
        <CalendarDays className="pointer-events-none absolute left-3.5 h-4 w-4 text-accent" aria-hidden />
        <select
          aria-label="Period"
          value={value.key}
          onChange={(e) => {
            const k = e.target.value
            const preset = RANGES.find((r) => r.key === k)
            onChange(preset ? { key: k, ...preset.range() } : { ...value, key: 'custom' })
          }}
          className="h-10 cursor-pointer appearance-none rounded-full border border-line bg-surface pl-10 pr-9 text-[13px] font-bold text-fg shadow-panel outline-none hover:bg-hover focus-visible:ring-4 focus-visible:ring-[var(--ring)]"
        >
          {RANGES.map((r) => (
            <option key={r.key} value={r.key}>
              {r.label}
            </option>
          ))}
          <option value="custom">Custom range</option>
        </select>
        <span className="pointer-events-none absolute right-3.5 text-[10px] text-faint" aria-hidden>
          ▼
        </span>
      </div>
      {value.key === 'custom' && (
        <>
          <Input type="date" aria-label="From" className="h-10 w-40 rounded-full" value={value.from} max={value.to} onChange={(e) => e.target.value && onChange({ ...value, from: e.target.value })} />
          <Input type="date" aria-label="To" className="h-10 w-40 rounded-full" value={value.to} min={value.from} onChange={(e) => e.target.value && onChange({ ...value, to: e.target.value })} />
        </>
      )}
    </div>
  )
}

// ---------------- Small pieces ----------------
/**
 * Change against the previous period. "New" when there was nothing before; colour says whether the
 * move is good (sales up) or bad (costs up), and the arrow and words carry it without colour.
 */
export function Delta({ cur, prev, goodUp = true, compact, className }: { cur: number; prev: number; goodUp?: boolean; compact?: boolean; className?: string }) {
  if (!prev && !cur) return <span className={cn('text-xs font-semibold text-faint', className)}>{compact ? '—' : 'No activity either period'}</span>
  if (!prev) return <span className={cn('rounded-full bg-tint px-2 py-0.5 text-[11px] font-bold text-accent', className)}>{compact ? 'New' : 'New this period'}</span>
  const pct = Math.round(((cur - prev) / Math.abs(prev)) * 1000) / 10
  const good = pct === 0 ? null : pct > 0 === goodUp
  return (
    <span className={cn('text-xs font-bold tabular-nums', good === null ? 'text-dim' : good ? 'text-ok' : 'text-bad', className)}>
      {pct > 0 ? '▲' : pct < 0 ? '▼' : '='} {Math.abs(pct)}%{compact ? <span className="sr-only"> vs previous</span> : <span className="font-semibold text-faint"> vs previous</span>}
    </span>
  )
}

/** A small figure inside a panel. */
export function Mini({ label, value, sub, tone }: { label: ReactNode; value: ReactNode; sub?: ReactNode; tone?: 'bad' | 'warn' | 'ok' }) {
  return (
    <div className="min-w-0 rounded-2xl bg-s2 px-3.5 py-3">
      <div className="truncate text-[11px] font-bold uppercase tracking-wider text-faint">{label}</div>
      <div className={cn('mt-0.5 truncate text-lg font-extrabold tabular-nums tracking-tight', tone === 'bad' && 'text-bad', tone === 'warn' && 'text-warn', tone === 'ok' && 'text-ok')}>{value}</div>
      {sub && <div className="truncate text-[11.5px] text-dim">{sub}</div>}
    </div>
  )
}

/** One ranked row with a thin share bar (single hue; the figures sit beside it, never in the bar). */
export function ShareRow({ rank, label, to, onOpen, value, share, sub }: { rank?: number; label: string; to?: string; /** opens a window instead of a page */ onOpen?: () => void; value: string; share: number; sub?: ReactNode }) {
  return (
    <li className="py-2">
      <div className="flex items-baseline gap-2 text-[13.5px]">
        {rank !== undefined && <span className="w-4 shrink-0 text-xs font-bold text-faint">{rank}</span>}
        {to ? (
          <Link to={to} className="min-w-0 flex-1 truncate font-semibold hover:text-accent">
            {label}
          </Link>
        ) : onOpen ? (
          <button type="button" onClick={onOpen} className="min-w-0 flex-1 truncate text-left font-semibold hover:text-accent">
            {label}
          </button>
        ) : (
          <span className="min-w-0 flex-1 truncate font-semibold">{label}</span>
        )}
        {sub && <span className="shrink-0 text-xs text-dim">{sub}</span>}
        <b className="shrink-0 tabular-nums">{value}</b>
      </div>
      <div className={cn('mt-1.5 flex items-center gap-2', rank !== undefined && 'pl-6')}>
        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-s2">
          <div className="h-full rounded-full bg-[var(--series-1)]" style={{ width: `${Math.max(0, Math.min(100, share))}%` }} />
        </div>
        <span className="w-11 shrink-0 text-right text-[11px] font-bold tabular-nums text-dim">{share}%</span>
      </div>
    </li>
  )
}

/** A link styled like the other panel actions. */
export const PanelLink = ({ to, children }: { to: string; children: ReactNode }) => (
  <Link to={to} className="text-xs font-bold text-accent hover:underline">
    {children}
  </Link>
)
