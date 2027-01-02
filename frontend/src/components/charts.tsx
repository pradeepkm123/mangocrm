import type { ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis, LabelList, type XAxisTickContentProps } from 'recharts'
import { Empty } from '@/components/ui/misc'

/**
 * Single-series bar charts (magnitude): one validated hue (--series-1), thin bars with
 * 4px rounded data-ends, recessive grid, per-bar hover tooltip, and direct value labels
 * on horizontal bars. Text uses text tokens, never the series colour.
 */
/**
 * One bar. `title` replaces the label in the tooltip (e.g. "November 2026" for "Nov 26"), `detail`
 * adds a line under the value, and `to` makes the bar open that page (with a keyboard link too).
 */
export type Datum = { label: string; value: number; title?: string; detail?: string; to?: string }

function Tip({ active, payload, format }: { active?: boolean; payload?: { payload: Datum }[]; format: (v: number) => string }) {
  if (!active || !payload?.length) return null
  const d = payload[0].payload
  return (
    <div className="max-w-[16rem] rounded-xl border border-line bg-surface px-3 py-2 text-xs shadow-pop">
      <div className="font-bold text-fg">{d.title || d.label}</div>
      <div className="text-[13px] font-extrabold tabular-nums text-fg">{format(d.value)}</div>
      {d.detail && <div className="text-dim">{d.detail}</div>}
      {d.to && <div className="mt-1 font-bold text-accent">Click to open</div>}
    </div>
  )
}

/** recharts moves the hovered bar on the next frame but runs onClick at once; see `useOpen`. */
const NO_THROTTLE: never[] = []

/** Bars that open a page: click on the bar, or Tab to the matching link under the chart. */
function useOpen(data: Datum[], format: (v: number) => string) {
  const navigate = useNavigate()
  const any = data.some((d) => d.to)
  return {
    // A click anywhere in a bar's column opens the bar the tooltip shows (recharts' active tooltip index):
    // a bigger target than the thin bar, and always the one the person is looking at. Pointer moves are
    // handled at once here, or a quick click or a tap would read the bar hovered before it.
    chart: any
      ? {
          onClick: (state: unknown) => { const i = Number((state as { activeTooltipIndex?: number | string | null } | undefined)?.activeTooltipIndex); const to = Number.isInteger(i) ? data[i]?.to : undefined; if (to) navigate(to) },
          style: { cursor: 'pointer' },
          throttledEvents: NO_THROTTLE,
        }
      : {},
    links: any ? (
      <ul className="flex flex-wrap gap-1">
        {data.filter((d) => d.to && d.value).map((d) => (
          <li key={d.label}>
            <Link to={d.to!} className="sr-only rounded-lg px-2 py-1 text-xs font-bold text-accent focus:not-sr-only focus:inline-block focus:outline-none focus:ring-2 focus:ring-accent">
              {d.title || d.label}: {format(d.value)}
            </Link>
          </li>
        ))}
      </ul>
    ) : null,
  }
}

const axis = { fill: 'var(--faint)', fontSize: 11, fontWeight: 600 }

/** `format` labels the axis (may be short, e.g. ₹4.5L); `tipFormat` the exact value in the tooltip. */
export function ColumnChart({ data, format = String, tipFormat, height = 220, ariaLabel }: { data: Datum[]; format?: (v: number) => string; tipFormat?: (v: number) => string; height?: number; ariaLabel: string }) {
  const open = useOpen(data, tipFormat || format)
  if (!data.length || data.every((d) => !d.value)) return <Empty title="No data for this period" />
  return (
    <>
      <div role="img" aria-label={ariaLabel} style={{ height }}>
        <ResponsiveContainer>
          <BarChart data={data} margin={{ top: 8, right: 4, left: -12, bottom: 0 }} barCategoryGap="28%" {...open.chart}>
            <CartesianGrid vertical={false} stroke="var(--grid)" />
            <XAxis dataKey="label" tick={axis} axisLine={false} tickLine={false} interval="preserveStartEnd" />
            <YAxis tick={axis} axisLine={false} tickLine={false} tickFormatter={(v) => format(Number(v))} width={64} />
            <Tooltip content={<Tip format={tipFormat || format} />} cursor={{ fill: 'var(--hover)', opacity: 0.6 }} />
            <Bar dataKey="value" fill="var(--series-1)" radius={[4, 4, 0, 0]} maxBarSize={28} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      {open.links}
    </>
  )
}

export function HBarChart({ data, format = String, tipFormat, ariaLabel }: { data: Datum[]; format?: (v: number) => string; tipFormat?: (v: number) => string; ariaLabel: string }) {
  const open = useOpen(data, tipFormat || format)
  if (!data.length || data.every((d) => !d.value)) return <Empty title="No data for this period" />
  const height = Math.max(120, data.length * 34 + 16)
  return (
    <>
      <div role="img" aria-label={ariaLabel} style={{ height }}>
        <ResponsiveContainer>
          <BarChart data={data} layout="vertical" margin={{ top: 4, right: 48, left: 4, bottom: 4 }} barCategoryGap="30%" {...open.chart}>
            <XAxis type="number" hide />
            <YAxis type="category" dataKey="label" tick={{ ...axis, fill: 'var(--dim)' }} axisLine={false} tickLine={false} width={118} />
            <Tooltip content={<Tip format={tipFormat || format} />} cursor={{ fill: 'var(--hover)', opacity: 0.6 }} />
            <Bar dataKey="value" fill="var(--series-1)" radius={[0, 4, 4, 0]} maxBarSize={18}>
              <LabelList dataKey="value" position="right" formatter={(v: unknown) => format(Number(v))} style={{ fill: 'var(--dim)', fontSize: 11, fontWeight: 700 }} />
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      {open.links}
    </>
  )
}

// ---------------------------------------------------------------------------------------------
// Trends and part-to-whole. Colours come from the validated --series-* tokens in index.css,
// assigned in a fixed order per entity (never by rank). Lines are 2px, area fills a 10% wash,
// touching donut segments are separated by a 2px surface gap. Every chart has an accessible
// name, a hover / keyboard tooltip (recharts' accessibility layer) and a table for screen readers.
// ---------------------------------------------------------------------------------------------

export type SeriesDef = { key: string; label: string; color: string }
type TrendRow = { [k: string]: string | number }

/** At most six evenly spaced x labels, counted back from the last point so the latest day is always named. */
function evenTicks(data: TrendRow[], x: string) {
  const step = Math.max(1, Math.ceil(data.length / 6))
  return data.filter((_, i) => (data.length - 1 - i) % step === 0).map((d) => d[x])
}

/**
 * Visually hidden data table: the chart's screen-reader twin. A table ignores the 1px box of `sr-only`
 * and keeps its natural width, which made the page scroll sideways on a phone; so the table sits in a
 * hidden 1px box that clips it.
 */
export function SrTable({ caption, columns, rows }: { caption: string; columns: string[]; rows: (string | number)[][] }) {
  return (
    <div className="sr-only">
      <table>
        <caption>{caption}</caption>
        <thead>
          <tr>{columns.map((c) => <th key={c} scope="col">{c}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>{r.map((v, j) => (j === 0 ? <th key={j} scope="row">{v}</th> : <td key={j}>{v}</td>))}</tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Line keys (a short stroke per series) for charts with two or more lines. */
export function LineLegend({ series }: { series: SeriesDef[] }) {
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-semibold text-dim">
      {series.map((s) => (
        <li key={s.key} className="flex items-center gap-1.5">
          <span aria-hidden className="h-[3px] w-4 rounded-full" style={{ background: s.color }} />
          {s.label}
        </li>
      ))}
    </ul>
  )
}

type TipEntry = { payload?: TrendRow }
/** One tooltip for every series at the hovered x: values lead, names follow, keyed by a line stroke. */
function TrendTip({ active, payload, series, format, xLabel }: { active?: boolean; payload?: readonly TipEntry[]; series: SeriesDef[]; format: (v: number) => string; xLabel: (x: string) => string; x: string }) {
  const row = payload?.[0]?.payload
  if (!active || !row) return null
  return (
    <div className="rounded-xl border border-line bg-surface px-3 py-2 text-xs shadow-pop">
      <div className="mb-1 font-bold text-dim">{xLabel(String(row.__x))}</div>
      <ul className="space-y-0.5">
        {series.map((s) => (
          <li key={s.key} className="flex items-center gap-2">
            <span aria-hidden className="h-[3px] w-3 rounded-full" style={{ background: s.color }} />
            <b className="tabular-nums text-fg">{format(Number(row[s.key] || 0))}</b>
            <span className="text-dim">{s.label}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

const withX = (data: TrendRow[], x: string) => data.map((d) => ({ ...d, __x: d[x] }))

/** A tick that names its point on two lines, split at the first space (`Jan 2027` as `Jan` over `2027`): six of them sit side by side on a phone. */
function StackedTick({ x, y, payload, label }: Pick<XAxisTickContentProps, 'x' | 'y' | 'payload'> & { label: (v: string) => string }) {
  const [first, ...rest] = label(String(payload.value)).split(' ')
  return (
    <text x={x} y={y} textAnchor="middle" {...axis}>
      <tspan x={x} dy="0.71em">{first}</tspan>
      {rest.length > 0 && <> <tspan x={x} dy="1.2em">{rest.join(' ')}</tspan></>}
    </text>
  )
}

/**
 * Lines over time on one axis (e.g. tickets opened vs finished per day), with a legend above. `xLabel` names a point on the axis (keep it short);
 * `xStack` sets each name on two lines, split at its first space, for names that are too wide side by side on a phone (a month and its year);
 * `xTip` names it in the tooltip and the screen-reader table, where it may say more (the default is `xLabel`). The drawing is a picture (its
 * name is `ariaLabel`); a keyboard walks its points unless `keyboard` is false, for a page that gives the same figures as a table of its own.
 */
export function TrendLines({ data, x, series, xLabel = String, xStack = false, xTip = xLabel, format = String, axisFormat = format, height = 220, ariaLabel, caption, keyboard = true }: {
  data: TrendRow[]; x: string; series: SeriesDef[]; xLabel?: (x: string) => string; xStack?: boolean; xTip?: (x: string) => string; format?: (v: number) => string; axisFormat?: (v: number) => string; height?: number; ariaLabel: string; caption: string; keyboard?: boolean
}) {
  return (
    <div className="min-w-0">
      {series.length > 1 && <div className="mb-2"><LineLegend series={series} /></div>}
      <div role="img" aria-label={ariaLabel} style={{ height }}>
        <ResponsiveContainer>
          <LineChart data={withX(data, x)} margin={{ top: 8, right: 20, left: 0, bottom: 0 }} accessibilityLayer={keyboard}>
            <CartesianGrid vertical={false} stroke="var(--grid)" />
            <XAxis dataKey={x} tick={xStack ? (p: XAxisTickContentProps) => <StackedTick x={p.x} y={p.y} payload={p.payload} label={xLabel} /> : axis} height={xStack ? 42 : undefined} axisLine={false} tickLine={false} tickFormatter={(v) => xLabel(String(v))} ticks={evenTicks(data, x)} interval={0} tickMargin={6} />
            <YAxis tick={axis} axisLine={false} tickLine={false} allowDecimals={false} tickFormatter={(v) => axisFormat(Number(v))} width={52} />
            <Tooltip cursor={{ stroke: 'var(--faint)', strokeWidth: 1 }} content={(p) => <TrendTip active={p.active} payload={p.payload as readonly TipEntry[]} series={series} format={format} xLabel={xTip} x={x} />} />
            {series.map((s) => (
              <Line key={s.key} dataKey={s.key} name={s.label} type="linear" stroke={s.color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" dot={false}
                activeDot={{ r: 4, fill: s.color, stroke: 'var(--surface)', strokeWidth: 2 }} isAnimationActive={false} />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <SrTable caption={caption} columns={[x.charAt(0).toUpperCase() + x.slice(1), ...series.map((s) => s.label)]} rows={data.map((d) => [xTip(String(d[x])), ...series.map((s) => format(Number(d[s.key] || 0)))])} />
    </div>
  )
}

/** One series over time as a line with a 10% wash under it (e.g. money collected per day). */
export function TrendArea({ data, x, y, label, color = 'var(--series-1)', xLabel = String, format = String, axisFormat = format, height = 220, ariaLabel, caption }: {
  data: TrendRow[]; x: string; y: string; label: string; color?: string; xLabel?: (x: string) => string; format?: (v: number) => string; axisFormat?: (v: number) => string; height?: number; ariaLabel: string; caption: string
}) {
  const series = [{ key: y, label, color }]
  return (
    <div className="min-w-0">
      <div role="img" aria-label={ariaLabel} style={{ height }}>
        <ResponsiveContainer>
          <AreaChart data={withX(data, x)} margin={{ top: 8, right: 20, left: -4, bottom: 0 }}>
            <CartesianGrid vertical={false} stroke="var(--grid)" />
            <XAxis dataKey={x} tick={axis} axisLine={false} tickLine={false} tickFormatter={(v) => xLabel(String(v))} ticks={evenTicks(data, x)} interval={0} tickMargin={6} />
            <YAxis tick={axis} axisLine={false} tickLine={false} tickFormatter={(v) => axisFormat(Number(v))} width={56} />
            <Tooltip cursor={{ stroke: 'var(--faint)', strokeWidth: 1 }} content={(p) => <TrendTip active={p.active} payload={p.payload as readonly TipEntry[]} series={series} format={format} xLabel={xLabel} x={x} />} />
            <Area dataKey={y} name={label} type="linear" stroke={color} strokeWidth={2} fill={color} fillOpacity={0.1} dot={false}
              activeDot={{ r: 4, fill: color, stroke: 'var(--surface)', strokeWidth: 2 }} isAnimationActive={false} />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <SrTable caption={caption} columns={['Day', label]} rows={data.map((d) => [xLabel(String(d[x])), format(Number(d[y] || 0))])} />
    </div>
  )
}

export type Part = { key: string; label: string; value: number; color: string }

function PartTip({ active, payload, total }: { active?: boolean; payload?: readonly { payload?: Part }[]; total: number }) {
  const d = payload?.[0]?.payload
  if (!active || !d) return null
  return (
    <div className="rounded-xl border border-line bg-surface px-3 py-2 text-xs shadow-pop">
      <div className="flex items-center gap-2">
        <span aria-hidden className="h-2.5 w-2.5 rounded-[3px]" style={{ background: d.color }} />
        <b className="tabular-nums text-fg">{d.value}</b>
        <span className="text-dim">{d.label} · {total ? Math.round((d.value / total) * 100) : 0}%</span>
      </div>
    </div>
  )
}

/**
 * A whole split into a few parts: a ring with the total in the middle, beside a table of every
 * part with its swatch, count and share (the table is visible, so it is also the screen-reader view).
 */
export function DonutWithTable({ parts, center, centerLabel, ariaLabel, caption, size = 148, emptyTitle = 'Nothing to show yet', valueLabel = 'Count' }: {
  parts: Part[]; center: ReactNode; centerLabel: string; ariaLabel: string; caption: string; size?: number; emptyTitle?: string; valueLabel?: string
}) {
  const total = parts.reduce((a, p) => a + p.value, 0)
  if (!total) return <Empty title={emptyTitle} />
  const shown = parts.filter((p) => p.value > 0)
  const pct = (v: number) => `${Math.round((v / total) * 100)}%`
  return (
    <div className="flex flex-col items-center gap-5 sm:flex-row sm:items-center">
      <div className="relative shrink-0" style={{ width: size, height: size }} role="img" aria-label={ariaLabel}>
        <ResponsiveContainer>
          <PieChart>
            <Pie data={shown} dataKey="value" nameKey="label" innerRadius="68%" outerRadius="100%" startAngle={90} endAngle={-270} stroke="var(--surface)" strokeWidth={2} isAnimationActive={false}>
              {shown.map((p) => <Cell key={p.key} fill={p.color} />)}
            </Pie>
            <Tooltip wrapperStyle={{ zIndex: 20 }} content={(p) => <PartTip active={p.active} payload={p.payload as readonly { payload?: Part }[]} total={total} />} />
          </PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 grid place-items-center text-center" aria-hidden>
          <span>
            <b className="block text-[24px] font-extrabold leading-none tracking-tight">{center}</b>
            <small className="mt-0.5 block text-[11px] font-bold text-faint">{centerLabel}</small>
          </span>
        </div>
      </div>
      <table className="w-full min-w-0 text-[13px]">
        <caption className="sr-only">{caption}</caption>
        <thead className="sr-only">
          <tr><th scope="col">Part</th><th scope="col">{valueLabel}</th><th scope="col">Share</th></tr>
        </thead>
        <tbody>
          {parts.map((p) => (
            <tr key={p.key} className={p.value ? '' : 'text-faint'}>
              <th scope="row" className="py-1 pr-2 text-left font-semibold">
                <span className="flex min-w-0 items-center gap-2">
                  <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ background: p.color }} />
                  <span className="truncate">{p.label}</span>
                </span>
              </th>
              <td className="w-10 py-1 text-right font-bold tabular-nums">{p.value}</td>
              <td className="w-12 py-1 text-right text-xs tabular-nums text-dim">{pct(p.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
