import type { RefObject } from 'react'
import { cn } from '@/lib/utils'
import type { ColumnDef, Row } from './types'
import { cellText, isMoney } from './util'

/**
 * A report's rows, in exactly the columns the server sends (a column is never added, hidden or worked out here). The table scrolls
 * inside its own labelled region, which a keyboard reaches with Tab and moves with the arrow keys, so a wide report never scrolls the page
 * sideways on a phone. The first column stays in view while the others scroll.
 */
export function ReportTable({ title, columns, rows, estimate, faded, regionRef }: { title: string; columns: ColumnDef[]; rows: Row[]; estimate: boolean; faded?: boolean; regionRef?: RefObject<HTMLDivElement | null> }) {
  return (
    <div
      ref={regionRef}
      role="region"
      aria-label={`${title}: the rows of the report`}
      // A region that scrolls must be reachable from the keyboard.
      tabIndex={0}
      className={cn('max-h-[70vh] max-w-full overflow-auto rounded-2xl border border-line bg-surface scrollbar-thin', faded && 'opacity-60')}
    >
      <table className="w-full border-collapse text-left text-[13px]">
        <caption className="sr-only">{estimate ? `${title}. Estimate: every figure is a planning estimate.` : title}</caption>
        <thead className="sticky top-0 z-10 bg-s2">
          <tr>
            {columns.map((c, i) => (
              <th
                key={`${c.key}-${i}`}
                scope="col"
                className={cn(
                  'max-w-64 px-3 py-2.5 align-bottom text-[11.5px] font-extrabold leading-snug text-faint break-words',
                  c.type === 'number' ? 'min-w-28 text-right' : 'min-w-36',
                  i === 0 && 'sticky left-0 z-20 bg-s2',
                )}
              >
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => (
            <tr key={ri} className="border-t border-line hover:bg-hover/50">
              {columns.map((c, i) => {
                const text = cellText(c, r[c.key])
                const number = c.type === 'number'
                const cellClass = cn('max-w-80 px-3 py-2.5 align-top break-words', !number && (text.length > 60 ? 'min-w-72' : 'min-w-36'), number && 'min-w-28 text-right tabular-nums', isMoney(c) && 'whitespace-nowrap', text === '—' && 'text-faint')
                return i === 0 ? (
                  <th key={`${c.key}-${i}`} scope="row" className={cn(cellClass, 'sticky left-0 z-[1] bg-surface font-semibold')}>{text}</th>
                ) : (
                  <td key={`${c.key}-${i}`} className={cellClass}>{text}</td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
