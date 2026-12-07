import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis, LabelList } from 'recharts'
import { Empty } from '@/components/ui/misc'

/**
 * Single-series bar charts (magnitude): one validated hue (--series-1), thin bars with
 * 4px rounded data-ends, recessive grid, per-bar hover tooltip, and direct value labels
 * on horizontal bars. Text uses text tokens, never the series colour.
 */
type Datum = { label: string; value: number }

function Tip({ active, payload, format }: { active?: boolean; payload?: { payload: Datum }[]; format: (v: number) => string }) {
  if (!active || !payload?.length) return null
  const d = payload[0].payload
  return (
    <div className="rounded-xl border border-line bg-surface px-3 py-2 text-xs shadow-pop">
      <div className="font-bold text-fg">{d.label}</div>
      <div className="text-dim">{format(d.value)}</div>
    </div>
  )
}

const axis = { fill: 'var(--faint)', fontSize: 11, fontWeight: 600 }

export function ColumnChart({ data, format = String, height = 220, ariaLabel }: { data: Datum[]; format?: (v: number) => string; height?: number; ariaLabel: string }) {
  if (!data.length || data.every((d) => !d.value)) return <Empty title="No data for this period" />
  return (
    <div role="img" aria-label={ariaLabel} style={{ height }}>
      <ResponsiveContainer>
        <BarChart data={data} margin={{ top: 8, right: 4, left: -12, bottom: 0 }} barCategoryGap="28%">
          <CartesianGrid vertical={false} stroke="var(--grid)" />
          <XAxis dataKey="label" tick={axis} axisLine={false} tickLine={false} interval="preserveStartEnd" />
          <YAxis tick={axis} axisLine={false} tickLine={false} tickFormatter={(v) => format(Number(v))} width={64} />
          <Tooltip content={<Tip format={format} />} cursor={{ fill: 'var(--hover)', opacity: 0.6 }} />
          <Bar dataKey="value" fill="var(--series-1)" radius={[4, 4, 0, 0]} maxBarSize={28} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
}

export function HBarChart({ data, format = String, ariaLabel }: { data: Datum[]; format?: (v: number) => string; ariaLabel: string }) {
  if (!data.length || data.every((d) => !d.value)) return <Empty title="No data for this period" />
  const height = Math.max(120, data.length * 34 + 16)
  return (
    <div role="img" aria-label={ariaLabel} style={{ height }}>
      <ResponsiveContainer>
        <BarChart data={data} layout="vertical" margin={{ top: 4, right: 48, left: 4, bottom: 4 }} barCategoryGap="30%">
          <XAxis type="number" hide />
          <YAxis type="category" dataKey="label" tick={{ ...axis, fill: 'var(--dim)' }} axisLine={false} tickLine={false} width={118} />
          <Tooltip content={<Tip format={format} />} cursor={{ fill: 'var(--hover)', opacity: 0.6 }} />
          <Bar dataKey="value" fill="var(--series-1)" radius={[0, 4, 4, 0]} maxBarSize={18}>
            <LabelList dataKey="value" position="right" formatter={(v: unknown) => format(Number(v))} style={{ fill: 'var(--dim)', fontSize: 11, fontWeight: 700 }} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
}
