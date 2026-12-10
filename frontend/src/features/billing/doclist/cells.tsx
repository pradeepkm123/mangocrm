import { CalendarRange, Truck, UserCheck } from 'lucide-react'
import { fmtDate, fmtDateTime, inr, ymd } from '@/lib/utils'
import { Select } from '@/components/ui/form'
import { PERIODS, lateness, type PeriodKey } from './config'

const TZ = 'Asia/Kolkata'
const weekday = (d: string) => new Date(d).toLocaleDateString('en-IN', { timeZone: TZ, weekday: 'short' })
const clock = (d: string) => new Date(d).toLocaleTimeString('en-IN', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true })

/** The bill date, and under it the weekday and the time it was entered (or the day, when entered on another day). */
export function DateCell({ date, createdAt }: { date: string; createdAt?: string }) {
  const sameDay = !!createdAt && ymd(new Date(createdAt)) === ymd(new Date(date))
  return (
    <div className="whitespace-nowrap" title={createdAt ? `Entered ${fmtDateTime(createdAt)}` : undefined}>
      <span className="block">{fmtDate(date)}</span>
      <span className="block text-xs text-faint">
        {weekday(date)}
        {createdAt && (sameDay ? ` · ${clock(createdAt)}` : ` · entered ${fmtDate(createdAt)}`)}
      </span>
    </div>
  )
}

/** The number, and under it who made it and how it was delivered. */
export function NumberCell({ number, sub, by, delivery }: { number: string; sub?: string; by?: string | null; delivery?: 'transport' | 'collected' | null }) {
  return (
    <div className="min-w-0">
      <b className="block whitespace-nowrap">{number}</b>
      {sub && <span className="block truncate text-xs text-dim">{sub}</span>}
      {(by || delivery) && (
        <span className="flex items-center gap-1 whitespace-nowrap text-xs text-faint">
          {by && <>by {by}</>}
          {by && delivery && <span aria-hidden>·</span>}
          {delivery === 'transport' && (
            <span className="inline-flex items-center gap-1 font-semibold text-info">
              <Truck className="h-3.5 w-3.5" aria-hidden /> Transport
            </span>
          )}
          {delivery === 'collected' && (
            <span className="inline-flex items-center gap-1 font-semibold text-ok">
              <UserCheck className="h-3.5 w-3.5" aria-hidden /> Collected
            </span>
          )}
        </span>
      )}
    </div>
  )
}

/** Customer or vendor name with the phone under it. */
export function PartyCell({ name, phone, extra }: { name?: string; phone?: string; extra?: string }) {
  return (
    <div className="min-w-0 max-w-64">
      <b className="block truncate">{name || '—'}</b>
      <span className="block truncate text-xs text-dim">{[phone, extra].filter(Boolean).join(' · ') || '—'}</span>
    </div>
  )
}

/** The amount, and what is still to be paid on it. */
export function AmountCell({ total, due }: { total: number; due?: number }) {
  return (
    <div className="whitespace-nowrap text-right">
      <b className="block tabular-nums">{inr(total)}</b>
      {!!due && due > 0 && <span className="block text-xs font-semibold tabular-nums text-warn">{inr(due)} due</span>}
    </div>
  )
}

/** Under the status of something still to be paid: how late it is, or when it is due. */
export function DueNote({ due }: { due?: string | null }) {
  if (!due) return null
  const { late, days } = lateness(due)
  if (!late) return <span className="mt-0.5 block text-xs text-faint">Due {fmtDate(due)}</span>
  return <span className="mt-0.5 block text-xs font-semibold text-bad">{days ? `${days} day${days === 1 ? '' : 's'} overdue` : 'Overdue · due today'}</span>
}

/** The period select of a list's toolbar; shows "Custom dates" while the filter panel's dates are on. */
export function PeriodSelect({ value, custom, onChange }: { value: PeriodKey; custom: boolean; onChange: (k: PeriodKey) => void }) {
  return (
    <div className="relative w-40">
      <CalendarRange className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
      <Select aria-label="Period" className="pl-9" value={custom ? 'custom' : value} onChange={(e) => onChange(e.target.value as PeriodKey)}>
        {custom && <option value="custom">Custom dates</option>}
        {PERIODS.map((p) => (
          <option key={p.key} value={p.key}>
            {p.label}
          </option>
        ))}
      </Select>
    </div>
  )
}
