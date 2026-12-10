import { ChevronLeft, ChevronRight } from 'lucide-react'
import { cn, inr } from '@/lib/utils'
import { money } from '../kit'
import type { ListMeta } from './config'

export type Pill = { label: string; value: number; tone?: 'ok' | 'warn' | 'bad' }

/**
 * Under a list: the server's totals of everything in view (not just this page) as pills, and the
 * pager "‹ 1 / N ›".
 */
export function ListFooter({ pills, meta, onPage }: { pills: Pill[]; meta?: ListMeta; onPage: (page: number) => void }) {
  if (!meta) return null
  const pages = Math.max(1, meta.pages)
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-1 pt-3">
      <div className="flex flex-wrap items-center gap-2" aria-label="Totals of the list">
        {pills.map((p) => (
          <span key={p.label} className="inline-flex h-8 items-center gap-2 rounded-xl border border-line bg-s2 px-3 text-[12.5px]" title={`${p.label}: ${money(p.value)}`}>
            <span className="font-bold text-dim">{p.label}</span>
            <b className={cn('tabular-nums', p.tone === 'ok' && 'text-ok', p.tone === 'warn' && 'text-warn', p.tone === 'bad' && 'text-bad')}>{inr(p.value)}</b>
          </span>
        ))}
      </div>
      <div className="flex items-center gap-2 text-[12.5px] text-dim">
        <span className="tabular-nums">
          {meta.total} record{meta.total === 1 ? '' : 's'}
        </span>
        <nav className="flex items-center gap-1" aria-label="Pages">
          <button
            type="button"
            className="grid h-8 w-8 place-items-center rounded-[10px] border border-line bg-surface text-dim transition hover:border-accent/40 hover:text-fg disabled:pointer-events-none disabled:opacity-40"
            disabled={meta.page <= 1}
            onClick={() => onPage(meta.page - 1)}
            aria-label="Previous page"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <span className="min-w-14 text-center font-bold tabular-nums text-fg" aria-live="polite">
            {meta.page} / {pages}
          </span>
          <button
            type="button"
            className="grid h-8 w-8 place-items-center rounded-[10px] border border-line bg-surface text-dim transition hover:border-accent/40 hover:text-fg disabled:pointer-events-none disabled:opacity-40"
            disabled={meta.page >= pages}
            onClick={() => onPage(meta.page + 1)}
            aria-label="Next page"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </nav>
      </div>
    </div>
  )
}
