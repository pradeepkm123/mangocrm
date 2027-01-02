import { useState, type ReactNode } from 'react'
import { Download, Printer } from 'lucide-react'
import { api } from '@/lib/api'
import { downloadBlob, ymd } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Select } from '@/components/ui/form'
import { errMsg } from '@/features/shared'
import { openPdf } from '@/features/billing/kit'
import { currentFy, fyLabel, periodDays, type LedgerPeriod } from './useLedgerSheet'
import type { LedgerStyle } from './types'

const MODES: { value: LedgerPeriod['mode']; label: string }[] = [
  { value: 'fy', label: 'Financial year' },
  { value: 'month', label: 'A month' },
  { value: 'range', label: 'From – To' },
  { value: 'all', label: 'All time' },
]

const monthName = (ym: string) => {
  const [y, m] = ym.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
}
/** This month and the 35 before it, newest first ('2026-12'), plus the one picked when it is older. */
function monthChoices(picked: string) {
  const [y, m] = ymd().split('-').map(Number)
  const out = Array.from({ length: 36 }, (_, i) => {
    const t = new Date(Date.UTC(y, m - 1 - i, 1))
    return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}`
  })
  return out.includes(picked) || !/^\d{4}-\d{2}$/.test(picked) ? out : [...out, picked]
}
const fyChoices = (picked: number) => {
  const now = currentFy()
  const out = Array.from({ length: 7 }, (_, i) => now - i)
  return out.includes(picked) ? out : [...out, picked].sort((a, b) => b - a)
}

/** What a period turns into when the person picks another kind of period: the days already on screen carry over where they can. */
function switchTo(mode: LedgerPeriod['mode'], from: LedgerPeriod): LedgerPeriod {
  if (mode === 'fy') return { mode, fy: from.mode === 'fy' ? from.fy : currentFy() }
  if (mode === 'month') return { mode, month: from.mode === 'month' ? from.month : ymd().slice(0, 7) }
  if (mode === 'range') {
    const days = from.mode === 'all' ? { from: `${currentFy()}-04-01`, to: ymd() } : periodDays(from)
    const to = days.to > ymd() ? ymd() : days.to
    return { mode, from: days.from > to ? to : days.from, to }
  }
  return { mode: 'all' }
}

async function saveFile(url: string, fallback: string) {
  const res = await api<Response>(url, { raw: true })
  const name = /filename="?([^";]+)/.exec(res.headers.get('content-disposition') || '')?.[1] || fallback
  downloadBlob(await res.blob(), name)
}

export interface LedgerToolbarProps {
  period: LedgerPeriod
  onPeriod: (p: LedgerPeriod) => void
  /** Staff only: with both, the Account | Tally switch is shown. A partner's or a vendor's ledger has one fixed layout. */
  style?: LedgerStyle
  onStyle?: (s: LedgerStyle) => void
  /** The server's PDF route for this very ledger and period (`ledgerPdfPath`). Print shows only when it is given. */
  printUrl?: string
  /** The same PDF as a download. Download shows only when it is given. */
  downloadUrl?: string
  /** The name to save under when the server names none. */
  fileName?: string
  /** A sheet is on its way: the controls stay, the buttons wait. */
  busy?: boolean
  /** Room for one more control of the page (for example the staff "Vendor's copy" switch). */
  children?: ReactNode
}

/** The controls over a ledger: layout (staff), the period, Print and Download. Nothing here calls a route that is not handed in. */
export function LedgerToolbar({ period, onPeriod, style, onStyle, printUrl, downloadUrl, fileName = 'Ledger.pdf', busy, children }: LedgerToolbarProps) {
  const [saving, setSaving] = useState(false)
  const range = period.mode === 'range' ? period : null
  const wrongWay = !!range && !!range.from && !!range.to && range.from > range.to
  return (
    <div className="flex flex-wrap items-end gap-3" role="group" aria-label="Ledger controls">
      {style && onStyle && (
        <Field label="Layout">
          <Segmented<LedgerStyle>
            label="Ledger layout"
            value={style}
            onChange={onStyle}
            options={[
              { value: 'account', label: 'Account' },
              { value: 'tally', label: 'Tally' },
            ]}
          />
        </Field>
      )}
      <Field label="Period" className="w-full min-[460px]:w-44">
        <Select value={period.mode} onChange={(e) => onPeriod(switchTo(e.target.value as LedgerPeriod['mode'], period))}>
          {MODES.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </Select>
      </Field>
      {period.mode === 'fy' && (
        <Field label="Financial year" className="w-full min-[460px]:w-48">
          <Select value={period.fy} onChange={(e) => onPeriod({ mode: 'fy', fy: Number(e.target.value) })}>
            {fyChoices(period.fy).map((y) => (
              <option key={y} value={y}>
                {fyLabel(y)}
                {y === currentFy() ? ' (this year)' : ''}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {period.mode === 'month' && (
        <Field label="Month" className="w-full min-[460px]:w-48">
          <Select value={period.month} onChange={(e) => onPeriod({ mode: 'month', month: e.target.value })}>
            {monthChoices(period.month).map((m) => (
              <option key={m} value={m}>
                {monthName(m)}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {range && (
        <>
          <Field label="From" className="w-[calc(50%-6px)] min-[460px]:w-40" error={wrongWay ? 'The start date is after the end date.' : undefined}>
            <Input type="date" value={range.from} max={range.to || undefined} onChange={(e) => onPeriod({ ...range, from: e.target.value })} />
          </Field>
          <Field label="To" className="w-[calc(50%-6px)] min-[460px]:w-40">
            <Input type="date" value={range.to} min={range.from || undefined} onChange={(e) => onPeriod({ ...range, to: e.target.value })} />
          </Field>
        </>
      )}
      {children}
      {(printUrl || downloadUrl) && (
        <div className="flex flex-wrap gap-2 min-[460px]:ml-auto">
          {printUrl && (
            <Button variant="secondary" disabled={busy} onClick={() => void openPdf(printUrl)} title="Opens the PDF to print, so the printed pages are the PDF’s pages">
              <Printer className="h-4 w-4" /> Print
            </Button>
          )}
          {downloadUrl && (
            <Button
              variant="secondary"
              disabled={busy}
              loading={saving}
              onClick={async () => {
                setSaving(true)
                try {
                  await saveFile(downloadUrl, fileName)
                } catch (e) {
                  errMsg(e)
                } finally {
                  setSaving(false)
                }
              }}
            >
              {!saving && <Download className="h-4 w-4" />} Download PDF
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
