import { useCallback, useEffect, useRef, type RefObject } from 'react'
import { api } from '@/lib/api'
import { downloadBlob, fmtDate, inr } from '@/lib/utils'
import type { Cell, ColumnDef, FilterDef } from './types'

// ---------- Words ----------

/** "averageNoticeDays" as "Average notice days"; "not_acknowledged" as "Not acknowledged". */
export function humanise(name: string) {
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').toLowerCase().trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** A day (`YYYY-MM-DD`) in words. */
export const fmtDay = (d: string) => fmtDate(`${d}T12:00:00Z`)
const DAY = /^\d{4}-\d{2}-\d{2}$/

/** A number as the server sent it, with Indian digit grouping (no rounding beyond the two places a rate or an average has). */
export const numText = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 })
/** A money column is one whose heading says Rs: its cells are rupees (the server has already divided the paise), shown with two places. */
export const isMoney = (c: ColumnDef) => c.type === 'number' && /\bRs\b/.test(c.label)
const moneyText = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** One cell of a report as it is shown: exactly what the server sent, with grouping, Yes/No and a readable day. Nothing is worked out. */
export function cellText(col: ColumnDef, v: Cell): string {
  if (v === null || v === undefined || v === '') return '—'
  if (typeof v === 'boolean') return v ? 'Yes' : 'No'
  if (col.type === 'bool') return v ? 'Yes' : 'No'
  if (typeof v === 'number') return isMoney(col) ? moneyText(v) : numText(v)
  return DAY.test(v) ? fmtDay(v) : String(v)
}

/** Paise as rupees with Indian grouping: the one piece of arithmetic a figure of a report gets (the totals of the settlement and book value reports). */
export const paiseText = (paise: number) => inr(paise, { decimals: true })

/** The reports whose export is recorded with no count of rows (a count would tell another reader that records exist which they may not read). */
export const NO_COUNT = new Set(['feedback', 'grievances', 'resignations', 'exit_clearance', 'settlements', 'asset_damage'])

// ---------- Filters ----------

export type Values = Record<string, string>

/** What is sent: the filters that have a value, nothing else. */
export const clean = (v: Values): Values => Object.fromEntries(Object.entries(v).filter(([, x]) => x !== ''))

const isRealDay = (s: string) => DAY.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s

/**
 * The checks the server makes, made first so the words come at once beside the field. The server still decides: its own 422 is shown
 * beside the same field if it finds something this did not.
 */
export function problems(defs: FilterDef[], v: Values): Record<string, string> {
  const out: Record<string, string> = {}
  for (const f of defs) {
    const x = v[f.key]
    if (!x) continue
    if (f.type === 'date' && !isRealDay(x)) out[f.key] = 'Enter a real date'
    else if (f.type === 'id' && !/^[a-f0-9]{24}$/i.test(x)) out[f.key] = 'Choose one from the list'
    else if (f.type === 'int' && !(/^\d{1,6}$/.test(x) && Number(x) >= f.min && Number(x) <= f.max)) out[f.key] = `Use a whole number from ${f.min} to ${f.max}`
    else if (f.type === 'enum' && !f.options.some((o) => o.key === x)) out[f.key] = 'Choose one of the listed values'
    else if (f.type === 'bool' && x !== 'true' && x !== 'false') out[f.key] = 'Choose yes or no'
  }
  if (v.from && v.to && !out.from && !out.to && v.from > v.to) out.to = 'The end date is before the start date'
  return out
}

// ---------- One press is one request ----------

/**
 * Sends an action once however fast the button is pressed: a press that comes before the first one is answered is dropped (a busy state
 * shows only after a repaint, and a quick double press would send two requests, two audited exports).
 */
export function useSingle<V>(run: (v: V) => Promise<unknown>) {
  const sent = useRef(false)
  return useCallback((v: V) => {
    if (sent.current) return
    sent.current = true
    // The failure is shown by the caller; here it only has to end the wait.
    run(v).catch(() => undefined).finally(() => { sent.current = false })
  }, [run])
}

// ---------- The CSV ----------

export type Downloaded = { name: string; rows: number | null; truncated: boolean }

/**
 * Downloads a report as the file the server builds (a straight download, never kept): the server says in its headers how many rows
 * the file holds and whether it stopped at its limit. A refusal comes back as the server's own words.
 */
export async function downloadReport(path: string, fallbackName: string): Promise<Downloaded> {
  const res = await api<Response>(path, { raw: true })
  const blob = await res.blob()
  const said = Number(res.headers.get('X-Row-Count'))
  const name = /filename="?([^";]+)"?/i.exec(res.headers.get('Content-Disposition') || '')?.[1]
  downloadBlob(blob, name ? decodeURIComponent(name) : fallbackName)
  return { name: name || fallbackName, rows: res.headers.has('X-Row-Count') && Number.isFinite(said) ? said : null, truncated: res.headers.get('X-Truncated') === 'true' }
}

/** "The file holds the first 5,000 rows": the count is the server's own (its header), said in words. */
export const truncatedText = (rows: number | null, fallback: number) => `The file holds the first ${numText(rows ?? fallback)} ${(rows ?? fallback) === 1 ? 'row' : 'rows'} of this report. More rows match: narrow the filters and export again for the rest.`

// ---------- Focus ----------

/**
 * A control that is switched off while it works (Run, Download) takes keyboard focus with it: the page falls back to the top. When the
 * work ends and focus is still lost, this gives it back to `target`.
 */
export function useRefocus(busy: boolean, target: RefObject<HTMLElement | null>) {
  const was = useRef(false)
  useEffect(() => {
    if (busy) {
      was.current = true
      return
    }
    if (!was.current) return
    was.current = false
    const a = document.activeElement
    if (!a || a === document.body) target.current?.focus()
  }, [busy, target])
}

/** The same two lists of filters, whatever order they were filled in. */
export const sameValues = (a: Values, b: Values) => {
  const ka = Object.keys(a).sort()
  const kb = Object.keys(b).sort()
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && a[k] === b[k])
}
