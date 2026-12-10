import { useState } from 'react'
import { Link } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Printer } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { fmtYmd } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { cn } from '@/lib/utils'
import { DateRange, ExportButton, PRESETS, money, periodLabel, presetRange, type Range } from '../kit'
import type { Report, ReportColumn, ReportRow } from '../types'

const cell = (c: ReportColumn, v: unknown) => {
  if (v === null || v === undefined || v === '') return c.type === 'money' || c.type === 'num' ? '' : '—'
  if (c.type === 'money') return money(Number(v))
  if (c.type === 'num') return Number(v).toLocaleString('en-IN', { maximumFractionDigits: 3 })
  if (c.type === 'pct') return `${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`
  if (c.type === 'date') return fmtYmd(String(v))
  return String(v)
}
/** The periods accountants ask for most, one click each. */
const CHIPS = ['month', 'last_month', 'quarter', 'fy', 'last_fy'].map((k) => PRESETS.find((p) => p.key === k)!)

const right = (c: ReportColumn) => c.type === 'money' || c.type === 'num' || c.type === 'pct'

/** Sales, GST, HSN, profit, party, payment, stock, purchase, expense and P&L reports for any period. */
export default function ReportsTab() {
  const can = useCan()
  const org = useAuth((s) => s.profile?.tenant)
  const list = useQuery({ queryKey: ['billing', 'reports'], queryFn: () => get<{ key: string; title: string }[]>('/billing/reports') })
  const [key, setKey] = useState('')
  const [range, setRange] = useState<Range>(() => presetRange('month'))
  const active = key || list.data?.[0]?.key || ''
  const r = useQuery({
    queryKey: ['billing', 'report', active, range],
    queryFn: () => get<Report>(`/billing/reports/${active}${qs(range)}`),
    enabled: !!active,
    placeholderData: keepPreviousData,
  })
  if (list.error) return <ErrorState error={list.error} onRetry={list.refetch} />
  if (list.isLoading) return <SkeletonRows rows={4} />
  if (!list.data?.length) return <Empty title="No reports available">Your role cannot open any billing report.</Empty>
  const rep = r.data
  return (
    <div className="space-y-3">
      <div className="no-print space-y-3">
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Reports">
          {list.data.map((x) => (
            <button
              key={x.key}
              type="button"
              role="tab"
              aria-selected={active === x.key}
              onClick={() => setKey(x.key)}
              className={cn('rounded-xl border px-3 py-1.5 text-[12.5px] font-bold transition', active === x.key ? 'border-accent bg-tint text-accent' : 'border-line bg-surface text-dim hover:text-fg')}
            >
              {x.title}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Quick periods">
          {CHIPS.map((c) => {
            const r = c.range()
            const on = r.from === range.from && r.to === range.to
            return (
              <button
                key={c.key}
                type="button"
                aria-pressed={on}
                onClick={() => setRange(r)}
                className={cn('rounded-full border px-3 py-1 text-xs font-bold transition', on ? 'border-accent bg-accent text-white' : 'border-line bg-surface text-dim hover:text-fg')}
              >
                {c.label}
              </button>
            )
          })}
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <DateRange value={range} onChange={setRange} />
          <span className="flex-1" />
          <Button variant="secondary" onClick={() => window.print()} disabled={!rep}>
            <Printer className="h-4 w-4" /> Print
          </Button>
          {can('reports.export') && <ExportButton path={`/billing/reports/${active}${qs({ ...range, format: 'csv' })}`} filename={`${active}-${range.from}-to-${range.to}.csv`} label="Excel (CSV)" />}
        </div>
      </div>
      <Panel className="print:border-0 print:p-0 print:shadow-none">
        {r.error ? (
          <ErrorState error={r.error} onRetry={r.refetch} />
        ) : !rep ? (
          <SkeletonRows rows={6} />
        ) : (
          <div className={r.isFetching ? 'opacity-60 transition-opacity' : 'transition-opacity'}>
            <div className="mb-3">
              <p className="hidden text-sm font-bold print:block">{org?.settings?.legalName || org?.name}</p>
              <h2 className="text-lg font-extrabold tracking-tight">{rep.title}</h2>
              <p className="text-xs text-dim">{periodLabel(rep)}</p>
            </div>
            {!rep.rows.length ? (
              <Empty title="Nothing in this period" />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-[13px]" style={{ minWidth: Math.min(1100, rep.columns.length * 110) }}>
                  <thead>
                    <tr className="border-b border-line text-left text-[11px] font-bold uppercase tracking-wider text-faint">
                      {rep.columns.map((c) => (
                        <th key={c.key} className={cn('px-2 py-2', right(c) && 'text-right')}>
                          {c.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rep.rows.map((row: ReportRow, i) => (
                      <tr key={row.id ? `${row.id}-${i}` : i} className={cn('border-b border-line/60', row.bold && 'font-bold', row.muted && 'text-dim')}>
                        {rep.columns.map((c, ci) => (
                          <td key={c.key} className={cn('px-2 py-1.5', right(c) && 'text-right tabular-nums', ci === 0 && row.indent && 'pl-6')}>
                            {ci < 2 && row.link && c.type === 'text' && row[c.key] ? (
                              <Link to={row.link} className="text-accent hover:underline print:text-inherit">
                                {cell(c, row[c.key])}
                              </Link>
                            ) : (
                              cell(c, row[c.key])
                            )}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                  {rep.totals && (
                    <tfoot>
                      <tr className="border-t-2 border-line font-extrabold">
                        {rep.columns.map((c, ci) => (
                          <td key={c.key} className={cn('px-2 py-2', right(c) && 'text-right tabular-nums')}>
                            {ci === 0 ? 'Total' : rep.totals![c.key] !== undefined ? cell(c, rep.totals![c.key]) : ''}
                          </td>
                        ))}
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            )}
            {rep.notes && <p className="mt-3 text-xs text-faint">{rep.notes}</p>}
          </div>
        )}
      </Panel>
    </div>
  )
}
