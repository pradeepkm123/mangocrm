import { useState } from 'react'
import { Bar, BarChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { cn, inr } from '@/lib/utils'
import { Segmented } from '@/components/ui/form'
import { Empty, Panel } from '@/components/ui/misc'
import { Delta } from './bits'
import { per, plural, short, span, tick } from './format'
import type { Bucket, InsightsData, Metric, OverviewPoint } from './types'

const LABEL: Record<Metric, string> = { sales: 'Sales', purchases: 'Purchases', expenses: 'Expenses' }
const PREV: Record<Metric, 'prevSales' | 'prevPurchases' | 'prevExpenses'> = { sales: 'prevSales', purchases: 'prevPurchases', expenses: 'prevExpenses' }
const CUR = 'var(--series-1)'
const OLD = 'var(--ramp-wait)'
const axis = { fill: 'var(--faint)', fontSize: 11, fontWeight: 600 }

type Row = { key: string; label: string; cur: number; prev: number; p: OverviewPoint }

function Tip({ active, payload, metric, bucket }: { active?: boolean; payload?: { payload: Row }[]; metric: Metric; bucket: Bucket }) {
  if (!active || !payload?.length) return null
  const r = payload[0].payload
  return (
    <div className="min-w-48 rounded-xl border border-line bg-surface px-3 py-2 text-xs shadow-pop">
      <div className="mb-1 font-bold text-fg">{bucket === 'day' ? span(r.p.start, r.p.start) : span(r.p.start, r.p.end)}</div>
      <div className="flex items-center gap-2 py-0.5">
        <span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: CUR }} aria-hidden />
        <b className="tabular-nums text-fg">{inr(r.cur)}</b>
        <span className="text-dim">{LABEL[metric]}</span>
      </div>
      <div className="flex items-center gap-2 py-0.5">
        <span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: OLD }} aria-hidden />
        <b className="tabular-nums text-fg">{inr(r.prev)}</b>
        <span className="text-dim">{bucket === 'day' ? span(r.p.prevStart, r.p.prevStart) : span(r.p.prevStart, r.p.prevEnd)}</span>
      </div>
    </div>
  )
}

/** One headline figure of the period with its change against the previous period. */
function Figure({ label, cur, prev, goodUp = true, sub, active }: { label: string; cur: number; prev: number; goodUp?: boolean; sub: string; active?: boolean }) {
  return (
    <div className={cn('min-w-0 rounded-2xl border px-4 py-3', active ? 'border-[var(--ring)] bg-tint' : 'border-line bg-surface')}>
      <div className="truncate text-[11.5px] font-bold uppercase tracking-wider text-faint">{label}</div>
      <div className={cn('mt-0.5 truncate text-[22px] font-extrabold tabular-nums tracking-tight', cur < 0 && 'text-bad')}>{short(cur)}</div>
      <Delta cur={cur} prev={prev} goodUp={goodUp} />
      <div className="mt-0.5 truncate text-[11.5px] text-dim">{sub}</div>
    </div>
  )
}

/** Sales, purchases or expenses per day / week / month, each bar beside the same point of the previous period. */
export function OverviewPanel({ d }: { d: InsightsData }) {
  const o = d.overview
  const metrics: Metric[] = ['sales', ...(d.show.purchases ? (['purchases'] as const) : []), ...(d.show.expenses ? (['expenses'] as const) : [])]
  const [metric, setMetric] = useState<Metric>('sales')
  const [view, setView] = useState<'chart' | 'table'>('chart')
  const m = metrics.includes(metric) ? metric : 'sales'
  const rows: Row[] = o.series.map((p) => ({ key: p.key, label: tick(d.bucket, p.start), cur: p[m] ?? 0, prev: p[PREV[m]] ?? 0, p }))
  const total = o.totals[m] ?? 0
  const prevTotal = o.previous[m] ?? 0
  const avg = rows.length ? Math.round(total / rows.length) : 0
  const empty = rows.every((r) => !r.cur && !r.prev)
  const count = (k: 'invoices' | 'bills' | 'entries', one: string, many?: string) => plural(o.totals[k] ?? 0, one, many)
  return (
    <Panel
      title="Business overview"
      actions={
        metrics.length > 1 && (
          <Segmented label="Chart shows" value={m} onChange={setMetric} options={metrics.map((k) => ({ value: k, label: LABEL[k] }))} />
        )
      }
    >
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Figure label="Sales" cur={o.totals.sales} prev={o.previous.sales} sub={`${count('invoices', 'invoice')} · less credit notes`} active={m === 'sales'} />
        {d.show.purchases && <Figure label="Purchases" cur={o.totals.purchases ?? 0} prev={o.previous.purchases ?? 0} goodUp={false} sub={count('bills', 'bill')} active={m === 'purchases'} />}
        {d.show.expenses && <Figure label="Expenses" cur={o.totals.expenses ?? 0} prev={o.previous.expenses ?? 0} goodUp={false} sub={count('entries', 'entry', 'entries')} active={m === 'expenses'} />}
        {o.totals.net !== null && <Figure label="Net" cur={o.totals.net} prev={o.previous.net ?? 0} sub="Sales − purchases − expenses" />}
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <ul className="flex flex-1 flex-wrap gap-x-4 gap-y-1 text-xs font-semibold text-dim" aria-label="Legend">
          <li className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: CUR }} aria-hidden />
            {LABEL[m]}, {span(d.from, d.to)}
          </li>
          <li className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-[3px]" style={{ background: OLD }} aria-hidden />
            Previous period, {span(d.previous.from, d.previous.to)}
          </li>
          <li className="flex items-center gap-1.5">
            <span className="w-4 border-t-2 border-dashed border-[var(--dim)]" aria-hidden />
            Average {inr(avg)} a {per[d.bucket]}
          </li>
        </ul>
        <Segmented
          label="Show as"
          value={view}
          onChange={setView}
          options={[
            { value: 'chart', label: 'Chart' },
            { value: 'table', label: 'Table' },
          ]}
        />
      </div>

      {empty ? (
        <Empty title={`No ${LABEL[m].toLowerCase()} in either period`} />
      ) : view === 'chart' ? (
        <div className="mt-3" role="img" aria-label={`${LABEL[m]} per ${per[d.bucket]}: ${inr(total)} in this period against ${inr(prevTotal)} in the previous period`} style={{ height: 280 }}>
          <ResponsiveContainer>
            <BarChart data={rows} margin={{ top: 8, right: 8, left: -4, bottom: 0 }} barGap={2} barCategoryGap={rows.length > 20 ? '18%' : '26%'}>
              <CartesianGrid vertical={false} stroke="var(--grid)" />
              <XAxis dataKey="label" tick={axis} axisLine={false} tickLine={false} interval="preserveStartEnd" minTickGap={14} />
              <YAxis tick={axis} axisLine={false} tickLine={false} tickFormatter={(v) => short(Number(v))} width={64} />
              <Tooltip content={<Tip metric={m} bucket={d.bucket} />} cursor={{ fill: 'var(--hover)', opacity: 0.6 }} />
              <Bar dataKey="prev" name="Previous period" fill={OLD} radius={[3, 3, 0, 0]} maxBarSize={14} isAnimationActive={false} />
              <Bar dataKey="cur" name={LABEL[m]} fill={CUR} radius={[3, 3, 0, 0]} maxBarSize={14} isAnimationActive={false} />
              {avg !== 0 && <ReferenceLine y={avg} stroke="var(--dim)" strokeDasharray="4 4" strokeWidth={1} ifOverflow="extendDomain" />}
            </BarChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <div className="mt-3 max-h-96 overflow-auto">
          <table className="w-full min-w-[440px] text-[13px]">
            <caption className="sr-only">{`${LABEL[m]} per ${per[d.bucket]}, this period and the previous period`}</caption>
            <thead className="sticky top-0 bg-surface">
              <tr className="text-left text-[11px] font-bold uppercase tracking-wider text-faint">
                <th className="py-2">{d.bucket === 'day' ? 'Day' : d.bucket === 'week' ? 'Week' : 'Month'}</th>
                <th className="py-2 text-right">{LABEL[m]}</th>
                <th className="py-2 text-right">Previous period</th>
                <th className="py-2 text-right">Change</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} className="border-t border-line">
                  <td className="py-1.5 font-semibold">{d.bucket === 'day' ? span(r.p.start, r.p.start) : span(r.p.start, r.p.end)}</td>
                  <td className="py-1.5 text-right tabular-nums">{inr(r.cur)}</td>
                  <td className="py-1.5 text-right tabular-nums text-dim">{inr(r.prev)}</td>
                  <td className="py-1.5 text-right">
                    <Delta cur={r.cur} prev={r.prev} goodUp={m === 'sales'} compact />
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-line font-bold">
                <td className="py-2">Total</td>
                <td className="py-2 text-right tabular-nums">{inr(total)}</td>
                <td className="py-2 text-right tabular-nums text-dim">{inr(prevTotal)}</td>
                <td className="py-2 text-right">
                  <Delta cur={total} prev={prevTotal} goodUp={m === 'sales'} compact />
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      <p className="mt-2 text-xs text-faint">
        Amounts include GST. Sales are invoices less credit notes; drafts and cancelled documents are left out. Each bar sits beside the same {per[d.bucket]} of the previous period.
      </p>
    </Panel>
  )
}
