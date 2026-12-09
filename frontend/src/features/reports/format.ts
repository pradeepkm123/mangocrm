import { addDays, ymd } from '@/lib/utils'
import type { StaffRow } from './types'

export const csv = (rows: (string | number)[][]) =>
  rows.map((r) => r.map((c) => (/[",\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c)).join(',')).join('\r\n')

export type Preset = 'today' | 'week' | 'month' | 'last_month'
export const PRESETS: { key: Preset; label: string }[] = [
  { key: 'today', label: 'Today' },
  { key: 'week', label: 'This week' },
  { key: 'month', label: 'This month' },
  { key: 'last_month', label: 'Last month' },
]

/** India-time dates of a preset; weeks start on Monday. */
export function presetRange(p: Preset, today = ymd()): { from: string; to: string } {
  if (p === 'today') return { from: today, to: today }
  if (p === 'week') {
    const dow = new Date(`${today}T12:00:00Z`).getUTCDay()
    return { from: addDays(today, -((dow + 6) % 7)), to: today }
  }
  const first = `${today.slice(0, 7)}-01`
  if (p === 'month') return { from: first, to: today }
  const lastDay = addDays(first, -1)
  return { from: `${lastDay.slice(0, 7)}-01`, to: lastDay }
}

export const presetOf = (from: string, to: string, today = ymd()) =>
  PRESETS.find((p) => { const r = presetRange(p.key, today); return r.from === from && r.to === to })?.key

const day = (s: string, year = true) =>
  new Date(`${s}T12:00:00Z`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' })

/** "09 Dec 2026" or "01 Dec – 09 Dec 2026". */
export function rangeLabel(from: string, to: string) {
  if (from === to) return day(from)
  return `${day(from, from.slice(0, 4) !== to.slice(0, 4))} – ${day(to)}`
}

/** 'Wed, 09 Dec 2026' for a register day. */
export const fmtYmdLong = (s: string) =>
  new Date(`${s}T12:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })

/** "09 DEC 2026" for the day headings in a history. */
export const dayHeading = (s: string) => day(s).toUpperCase()

/** "14:05" → "02:05 pm". */
export function hm12(s?: string | null) {
  if (!s) return '—'
  const [h, m] = s.split(':').map(Number)
  return `${String(h % 12 || 12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`
}

/** The India-time clock of an instant: "09:42 am". */
export const clock = (d: string | Date) =>
  new Date(d).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true }).toLowerCase()

/** Half days come back as 0.5: show "2.5", never "2.5000001". */
export const num = (n?: number | null) => (n == null ? '0' : String(Math.round(n * 10) / 10))

export const plural = (n: number, one: string, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`

/** Cell classes of the person view's small tables. */
export const th = 'whitespace-nowrap py-2 pr-3 text-left text-[11px] font-bold uppercase tracking-wider text-faint'
export const td = 'whitespace-nowrap py-2 pr-3'

/** "01 Dec – 09 Dec 2026 · 12 leads · 3 quotations · 40 calls · 2 services done · 5 visits", from the figures the viewer may see. */
export function summaryLine(row: StaffRow, from: string, to: string) {
  const parts = [rangeLabel(from, to)]
  if (row.leads != null) parts.push(plural(row.leads, 'lead'))
  if (row.quotations) parts.push(plural(row.quotations.n, 'quotation'))
  if (row.calls) parts.push(plural(row.calls.n, 'call'))
  if (row.servicesDone != null) parts.push(`${plural(row.servicesDone, 'service')} done`)
  if (row.visits != null) parts.push(plural(row.visits, 'visit'))
  return parts.join(' · ')
}

/** Prints only the open dialog (see index.css, body.print-dialog). */
export function printDialog() {
  const done = () => { document.body.classList.remove('print-dialog'); window.removeEventListener('afterprint', done) }
  document.body.classList.add('print-dialog')
  window.addEventListener('afterprint', done)
  window.print()
}
