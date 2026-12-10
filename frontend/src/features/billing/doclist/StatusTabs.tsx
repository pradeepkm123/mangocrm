import { cn } from '@/lib/utils'
import type { TabDef } from './config'

/**
 * Status tabs above a list, each with its live count (the server counts them over the same search,
 * period and filters). Overdue is shown in red while it has anything in it.
 */
export function StatusTabs({ tabs, value, counts, onChange, label }: { tabs: TabDef[]; value: string; counts?: Record<string, number>; onChange: (key: string) => void; label: string }) {
  return (
    <div role="tablist" aria-label={label} className="scrollbar-thin -mx-1 mb-3 flex gap-1.5 overflow-x-auto px-1 pb-1">
      {tabs.map((t) => {
        const on = t.key === value
        const n = counts?.[t.key]
        const alarm = t.key === 'overdue' && !!n
        return (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={on}
            onClick={() => onChange(t.key)}
            className={cn(
              'inline-flex h-9 shrink-0 items-center gap-2 rounded-xl border px-3.5 text-[13px] font-bold transition-colors',
              on ? 'border-accent bg-accent text-accent-fg shadow-[0_6px_14px_color-mix(in_srgb,var(--accent)_25%,transparent)]' : 'border-line bg-surface text-dim hover:border-accent/40 hover:text-fg',
            )}
          >
            {t.label}
            <span
              className={cn(
                'min-w-6 rounded-md px-1.5 py-px text-center text-[11.5px] tabular-nums',
                on ? 'bg-white/20 text-accent-fg' : alarm ? 'bg-bad-d text-bad' : 'bg-s2 text-dim',
              )}
            >
              {n ?? '–'}
            </span>
          </button>
        )
      })}
    </div>
  )
}
