import { useEffect, useState } from 'react'
import { Search } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Input } from '@/components/ui/form'
import { Badge, Panel, type Tone } from '@/components/ui/misc'

/**
 * The small pieces of the stock pages, shared by a partner's own Stock page, a vendor's view of the company's stock of its products
 * and a distributor's view of its dealers' stock: where a stock stands (in stock, low, out), a row of figures and a search box.
 * Stock is only ever quantities here: prices and costs are never part of these pages.
 */
export type Level = 'out' | 'low' | 'ok'

export const LEVEL: Record<Level, [string, Tone]> = { out: ['Out of stock', 'bad'], low: ['Running low', 'warn'], ok: ['In stock', 'ok'] }

/** The level as a badge; an "in stock" one only when asked (most rows are, so it would only be noise). */
export const LevelBadge = ({ level, showOk = false }: { level: Level; showOk?: boolean }) => (level === 'ok' && !showOk ? null : <Badge tone={LEVEL[level][1]}>{LEVEL[level][0]}</Badge>)

/** The colour of a free quantity that is low or out. */
export const levelText = (level: Level) => (level === 'out' ? 'text-bad' : level === 'low' ? 'text-warn' : '')

export function useDebounced(v: string, ms = 300) {
  const [d, setD] = useState(v)
  useEffect(() => {
    const t = setTimeout(() => setD(v.trim()), ms)
    return () => clearTimeout(t)
  }, [v, ms])
  return d
}

export function SearchInput({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <div className="relative min-w-56 flex-1">
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
      <Input className="pl-9" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder} />
    </div>
  )
}

/** A row of figures in a panel: a name, a number, and (when it is a worry) a colour. A figure at zero that is a worry is left plain. */
export function Figures({ items, note, className }: { items: readonly (readonly [string, number, ('bad' | 'warn' | 'ok')?])[]; note?: string; className?: string }) {
  return (
    <Panel className={className}>
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
        {items.map(([k, v, tone]) => (
          <div key={k}>
            <dt className="text-xs font-bold uppercase tracking-wider text-faint">{k}</dt>
            <dd className={cn('text-[22px] font-extrabold tabular-nums', v > 0 && tone === 'bad' && 'text-bad', v > 0 && tone === 'warn' && 'text-warn', tone === 'ok' && 'text-ok')}>{v.toLocaleString('en-IN')}</dd>
          </div>
        ))}
      </dl>
      {note && <p className="mt-2 text-xs text-dim">{note}</p>}
    </Panel>
  )
}

/** "3 out · 2 low" of a stock's figures, as badges; nothing when all is well. */
export function Worries({ low, out }: { low: number; out: number }) {
  if (!low && !out) return null
  return (
    <span className="inline-flex flex-wrap gap-1">
      {out > 0 && <Badge tone="bad">{out} out</Badge>}
      {low > 0 && <Badge tone="warn">{low} low</Badge>}
    </span>
  )
}
