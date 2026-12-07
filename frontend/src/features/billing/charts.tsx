import { useState } from 'react'
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { inr, inrShort } from '@/lib/utils'
import { Segmented } from '@/components/ui/form'
import { Empty } from '@/components/ui/misc'

/**
 * Money over time for up to four series (sales, received, purchases, expenses).
 * Categorical slots 1–4 of the validated palette, stepped separately for the dark surface
 * (validated: adjacent CVD ΔE ≥ 11 in both modes). Light-mode slots 2–4 sit below 3:1 on
 * white, so the chart always offers a table view; identity is never colour alone
 * (legend with line keys + tooltip listing every series).
 */
export type SeriesKey = 'sales' | 'received' | 'purchases' | 'expenses'
const SLOT: Record<SeriesKey, number> = { sales: 1, received: 2, purchases: 3, expenses: 4 }
const LABEL: Record<SeriesKey, string> = { sales: 'Sales', received: 'Received', purchases: 'Purchases', expenses: 'Expenses' }
const colour = (k: SeriesKey) => `var(--bseries-${SLOT[k]})`

const PALETTE = '[--bseries-1:#257de0] [--bseries-2:#f47230] [--bseries-3:#00b894] [--bseries-4:#f2a600] [.dark_&]:[--bseries-1:#338ced] [.dark_&]:[--bseries-2:#e76624] [.dark_&]:[--bseries-3:#00a888] [.dark_&]:[--bseries-4:#d28e05]'

const monthLabel = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' })
const axis = { fill: 'var(--faint)', fontSize: 11, fontWeight: 600 }

type Row = { month: string } & Partial<Record<SeriesKey, number>>

function Tip({ active, payload, label, keys }: { active?: boolean; payload?: { payload: Row }[]; label?: string; keys: SeriesKey[] }) {
  if (!active || !payload?.length) return null
  const row = payload[0].payload
  return (
    <div className="min-w-40 rounded-xl border border-line bg-surface px-3 py-2 text-xs shadow-pop">
      <div className="mb-1 font-bold text-dim">{label}</div>
      {keys.map((k) => (
        <div key={k} className="flex items-center gap-2 py-0.5">
          <span className="h-0.5 w-3 rounded-full" style={{ background: colour(k) }} aria-hidden />
          <b className="tabular-nums text-fg">{inr(row[k] || 0)}</b>
          <span className="text-dim">{LABEL[k]}</span>
        </div>
      ))}
    </div>
  )
}

export function MoneySeries({ rows, keys, height = 260, title }: { rows: Row[]; keys: SeriesKey[]; height?: number; title: string }) {
  const [view, setView] = useState<'chart' | 'table'>('chart')
  const data = rows.map((r) => ({ ...r, label: monthLabel(r.month) }))
  const empty = !rows.length || rows.every((r) => keys.every((k) => !r[k]))
  return (
    <div className={PALETTE}>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <ul className="flex flex-1 flex-wrap gap-x-4 gap-y-1 text-xs font-semibold text-dim" aria-label="Legend">
          {keys.map((k) => (
            <li key={k} className="flex items-center gap-1.5">
              <span className="h-0.5 w-4 rounded-full" style={{ background: colour(k) }} aria-hidden />
              {LABEL[k]}
            </li>
          ))}
        </ul>
        <Segmented
          value={view}
          onChange={setView}
          options={[
            { value: 'chart', label: 'Chart' },
            { value: 'table', label: 'Table' },
          ]}
        />
      </div>
      {empty ? (
        <Empty title="No data for this period" />
      ) : view === 'chart' ? (
        <div role="img" aria-label={`${title}: ${keys.map((k) => LABEL[k]).join(', ')} by month`} style={{ height }}>
          <ResponsiveContainer>
            <LineChart data={data} margin={{ top: 8, right: 12, left: -8, bottom: 0 }}>
              <CartesianGrid vertical={false} stroke="var(--grid)" />
              <XAxis dataKey="label" tick={axis} axisLine={false} tickLine={false} interval="preserveStartEnd" />
              <YAxis tick={axis} axisLine={false} tickLine={false} tickFormatter={(v) => inrShort(Number(v))} width={64} />
              <Tooltip content={<Tip keys={keys} />} cursor={{ stroke: 'var(--faint)', strokeWidth: 1 }} />
              {keys.map((k) => (
                <Line
                  key={k}
                  type="monotone"
                  dataKey={k}
                  name={LABEL[k]}
                  stroke={colour(k)}
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  dot={false}
                  activeDot={{ r: 4.5, fill: colour(k), stroke: 'var(--surface)', strokeWidth: 2 }}
                  isAnimationActive={false}
                />
              ))}
            </LineChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[420px] text-[13px]">
            <caption className="sr-only">{title}</caption>
            <thead>
              <tr className="text-left text-[11px] font-bold uppercase tracking-wider text-faint">
                <th className="py-2">Month</th>
                {keys.map((k) => (
                  <th key={k} className="py-2 text-right">
                    {LABEL[k]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.map((r) => (
                <tr key={r.month} className="border-t border-line">
                  <td className="py-1.5 font-semibold">{r.label}</td>
                  {keys.map((k) => (
                    <td key={k} className="py-1.5 text-right tabular-nums">
                      {inr(r[k] || 0)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
