import { addDays, inrShort, ymd } from '@/lib/utils'
import { presetRange, type Range } from '../kit'
import type { Bucket } from './types'

// ---------------- Formatting ----------------
const TZ = 'Asia/Kolkata'
const at = (d: string) => new Date(`${d}T12:00:00+05:30`)
/** A day, e.g. "2 Jun" (opts change the parts shown). */
export const day = (d: string, opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' }) => at(d).toLocaleDateString('en-IN', { timeZone: TZ, ...opts })
/** "1 – 7 Jun 2026", "28 May – 3 Jun 2026" or one day. */
export function span(a: string, b: string) {
  if (a === b) return day(a, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
  const sameYear = a.slice(0, 4) === b.slice(0, 4)
  const sameMonth = sameYear && a.slice(0, 7) === b.slice(0, 7)
  const left = sameMonth ? day(a, { day: 'numeric' }) : day(a, sameYear ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' })
  return `${left} – ${day(b, { day: 'numeric', month: 'short', year: 'numeric' })}`
}
/** Axis label of one chart bucket. */
export const tick = (bucket: Bucket, start: string) => (bucket === 'month' ? day(start, { month: 'short', year: '2-digit' }) : day(start))
export const per: Record<Bucket, string> = { day: 'day', week: 'week', month: 'month' }
/** Compact rupees that keep a minus sign. */
export const short = (p: number) => (p < 0 ? `−${inrShort(-p)}` : inrShort(p))
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-IN')} ${n === 1 ? one : many}`

// ---------------- Period ----------------
export const RANGES: { key: string; label: string; range: () => Range }[] = [
  { key: '7d', label: 'Last 7 days', range: () => ({ from: addDays(ymd(), -6), to: ymd() }) },
  { key: '30d', label: 'Last 30 days', range: () => presetRange('30d') },
  { key: 'month', label: 'This month', range: () => presetRange('month') },
  { key: 'last_month', label: 'Last month', range: () => presetRange('last_month') },
  { key: 'quarter', label: 'This quarter', range: () => presetRange('quarter') },
  { key: '12m', label: 'Last 12 months', range: () => presetRange('12m') },
  { key: 'fy', label: 'This financial year', range: () => presetRange('fy') },
  { key: 'last_fy', label: 'Last financial year', range: () => presetRange('last_fy') },
]
export type Period = Range & { key: string }
