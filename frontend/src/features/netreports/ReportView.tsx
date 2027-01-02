import { Link } from 'react-router-dom'
import { Printer } from 'lucide-react'
import { fmtDate, fmtYmd } from '@/lib/utils'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { ExportButton, Stat, money, PRESETS, presetRange, DateRange, type Range } from '@/features/billing/kit'

/**
 * One network report on screen (docs/CHANNEL_NETWORK_PLAN.md H4): headline figures, the table with
 * its section headings, subtotals and indented rows, any second table, and the notes. Used by the
 * staff Reports centre and by a partner's Reports page; printed with the browser's print.
 */
export type ColType = 'text' | 'money' | 'num' | 'pct' | 'date'
export type Column = { key: string; label: string; type: ColType }
export type Row = Record<string, unknown> & { id?: string; link?: string; bold?: boolean; indent?: boolean; muted?: boolean; section?: boolean }
export type Table = { title: string; columns: Column[]; rows: Row[]; totals: Record<string, unknown> | null }
export type Card = { label: string; value: number; type: ColType }
export type NetReport = {
  key: string; title: string; from: string | null; to: string; asOf: boolean; filters: string[]
  columns: Column[]; rows: Row[]; totals: Record<string, unknown> | null
  more?: Table[]; cards?: Card[]; scope?: string; notes?: string
}
export type Filter = 'date' | 'partner' | 'vendor' | 'product' | 'serial' | 'entry'

export const cell = (type: ColType, v: unknown) => {
  if (v === null || v === undefined || v === '') return type === 'money' || type === 'num' || type === 'pct' ? '' : '—'
  if (type === 'money') return money(Number(v))
  if (type === 'num') return Number(v).toLocaleString('en-IN', { maximumFractionDigits: 1 })
  if (type === 'pct') return `${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`
  // A day of another year shows its year (points that lapse next year, say); this year's days stay short.
  if (type === 'date') return String(v).startsWith(String(new Date().getFullYear())) ? fmtYmd(String(v)) : fmtDate(String(v))
  return String(v)
}
const right = (c: Column) => c.type === 'money' || c.type === 'num' || c.type === 'pct'

/** The periods asked for most, one click each. */
const CHIPS = ['month', 'last_month', 'quarter', 'fy', 'last_fy'].map((k) => PRESETS.find((p) => p.key === k)!).filter(Boolean)
export const startRange = () => presetRange('month')

export function PeriodPicker({ value, onChange }: { value: Range; onChange: (r: Range) => void }) {
  return (
    <div className="flex flex-wrap items-end gap-2">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Quick periods">
        {CHIPS.map((c) => {
          const r = c.range()
          const on = r.from === value.from && r.to === value.to
          return (
            <button
              key={c.key}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(r)}
              className={cn('rounded-full border px-3 py-1 text-xs font-bold transition', on ? 'border-accent bg-accent text-white' : 'border-line bg-surface text-dim hover:text-fg')}
            >
              {c.label}
            </button>
          )
        })}
      </div>
      <DateRange value={value} onChange={onChange} />
    </div>
  )
}

/** Print, and the CSV and Excel files (path is the report's URL with its filters, without format). */
export function ReportActions({ path, name, canExport, disabled }: { path: string; name: string; canExport: boolean; disabled?: boolean }) {
  const join = path.includes('?') ? '&' : '?'
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="secondary" onClick={() => window.print()} disabled={disabled}>
        <Printer className="h-4 w-4" /> Print
      </Button>
      {canExport && (
        <>
          <ExportButton path={`${path}${join}format=csv`} filename={`${name}.csv`} label="CSV" />
          <ExportButton path={`${path}${join}format=xlsx`} filename={`${name}.xlsx`} label="Excel" />
        </>
      )}
    </div>
  )
}

function DataTable({ table, minCols }: { table: Omit<Table, 'title'>; minCols?: number }) {
  const cols = table.columns
  // A row's link is on its first text column (a date column may come first).
  const linkAt = cols.findIndex((c) => c.type === 'text')
  if (!table.rows.length) return <Empty title="Nothing to show">Nothing matches this period and these filters.</Empty>
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[13px]" style={{ minWidth: Math.min(1100, (minCols ?? cols.length) * 105) }}>
        <thead>
          <tr className="border-b border-line text-left text-[11px] font-bold uppercase tracking-wider text-faint">
            {cols.map((c) => (
              <th key={c.key} scope="col" className={cn('px-2 py-2', right(c) && 'text-right')}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, i) =>
            row.section ? (
              <tr key={`s-${i}`} className="border-b border-line">
                <th colSpan={cols.length} scope="colgroup" className="bg-s2 px-2 pb-1.5 pt-3 text-left text-[11.5px] font-extrabold uppercase tracking-wider text-dim">
                  {String(row[cols[0].key] ?? '')}
                </th>
              </tr>
            ) : (
              <tr key={row.id ? `${row.id}-${i}` : i} className={cn('border-b border-line/60', row.bold && 'bg-s2/50 font-bold', row.muted && 'text-dim')}>
                {cols.map((c, ci) => (
                  <td key={c.key} className={cn('px-2 py-1.5', right(c) && 'text-right tabular-nums', c.type === 'date' && 'whitespace-nowrap', ci === 0 && row.indent && 'pl-7 text-dim')}>
                    {ci === linkAt && row.link ? (
                      <Link to={row.link} className="text-accent hover:underline print:text-inherit">
                        {cell(c.type, row[c.key])}
                      </Link>
                    ) : (
                      cell(c.type, row[c.key])
                    )}
                  </td>
                ))}
              </tr>
            ),
          )}
        </tbody>
        {table.totals && (
          <tfoot>
            <tr className="border-t-2 border-line font-extrabold">
              {cols.map((c, ci) => (
                <td key={c.key} className={cn('px-2 py-2', right(c) && 'text-right tabular-nums')}>
                  {ci === 0 ? 'Total' : table.totals![c.key] !== undefined ? cell(c.type, table.totals![c.key]) : ''}
                </td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  )
}

export function ReportView({ report, error, onRetry, fetching, org }: { report?: NetReport; error?: unknown; onRetry?: () => void; fetching?: boolean; org?: string }) {
  if (error) return <Panel><ErrorState error={error} onRetry={onRetry} /></Panel>
  if (!report) return <Panel><SkeletonRows rows={6} /></Panel>
  const when = report.asOf ? `As of ${fmtDate(`${report.to}T12:00:00+05:30`)}` : `${fmtDate(`${report.from}T12:00:00+05:30`)} – ${fmtDate(`${report.to}T12:00:00+05:30`)}`
  return (
    <div className={cn('space-y-3', fetching ? 'opacity-60 transition-opacity' : 'transition-opacity')} aria-busy={fetching || undefined}>
      {!!report.cards?.length && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {report.cards.map((c) => (
            <Stat key={c.label} label={c.label} value={cell(c.type, c.value) || '0'} />
          ))}
        </div>
      )}
      <Panel className="print:border-0 print:p-0 print:shadow-none">
        <div className="mb-3">
          {org && <p className="hidden text-sm font-bold print:block">{org}</p>}
          <h2 className="text-lg font-extrabold tracking-tight">{report.title}</h2>
          <p className="text-xs text-dim">
            {when}
            {report.scope ? ` · ${report.scope}` : ''}
          </p>
        </div>
        <DataTable table={report} />
        {report.notes && <p className="mt-3 text-xs text-faint">{report.notes}</p>}
      </Panel>
      {report.more?.map((t) => (
        <Panel key={t.title} title={t.title} className="print:break-before-auto print:border-0 print:p-0 print:shadow-none">
          <DataTable table={t} />
        </Panel>
      ))}
    </div>
  )
}
