import { useState, type FormEvent } from 'react'
import * as Pop from '@radix-ui/react-popover'
import { SlidersHorizontal, X } from 'lucide-react'
import { fmtYmd, inr } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Input, Select } from '@/components/ui/form'
import { rupeeInput } from '../kit'
import { DELIVERY_OPTIONS } from './config'
import { NO_FILTERS, PANEL_KEYS, type PanelFilters } from './useListState'

/**
 * The Filter button and its panel: amount from / to, status, bill number, customer (or vendor),
 * dates and, on invoices and challans, how the goods went out. "Apply filter" sets them all at once.
 */
export function FilterPanel({ value, onApply, statuses, party, withDelivery, count }: { value: PanelFilters; onApply: (f: PanelFilters) => void; statuses: string[]; party: 'Customer' | 'Vendor'; withDelivery?: boolean; count: number }) {
  const [open, setOpen] = useState(false)
  const [f, setF] = useState<PanelFilters>(value)
  const put = (k: keyof PanelFilters, v: string) => setF((x) => ({ ...x, [k]: v }))
  const badAmount = !!(f.amountMin && f.amountMax && Number(f.amountMin) > Number(f.amountMax))
  const badDates = !!(f.from && f.to && f.from > f.to)
  const apply = (e?: FormEvent) => {
    e?.preventDefault()
    if (badAmount || badDates) return
    onApply(Object.fromEntries(PANEL_KEYS.map((k) => [k, f[k].trim()])) as PanelFilters)
    setOpen(false)
  }
  return (
    <Pop.Root
      open={open}
      onOpenChange={(o) => {
        if (o) setF(value)
        setOpen(o)
      }}
    >
      <Pop.Trigger asChild>
        <Button variant={count ? 'soft' : 'secondary'} aria-label={count ? `Filter, ${count} on` : 'Filter'}>
          <SlidersHorizontal className="h-4 w-4" /> Filter
          {count > 0 && <span className="grid h-5 min-w-5 place-items-center rounded-md bg-accent px-1 text-[11px] text-accent-fg">{count}</span>}
        </Button>
      </Pop.Trigger>
      <Pop.Portal>
        <Pop.Content align="end" sideOffset={8} collisionPadding={12} className="z-50 max-h-[var(--radix-popover-content-available-height)] w-[min(26rem,calc(100vw-24px))] overflow-y-auto rounded-2xl border border-line bg-surface p-4 shadow-pop" aria-label="Filter the list">
          <form onSubmit={apply} className="grid grid-cols-2 gap-3">
            <p className="col-span-2 text-[15px] font-extrabold">Filter</p>
            <Field label="Amount from (₹)" error={badAmount ? 'More than “to”' : undefined}>
              <Input inputMode="decimal" value={f.amountMin} onChange={(e) => put('amountMin', rupeeInput(e.target.value))} placeholder="0" />
            </Field>
            <Field label="Amount to (₹)">
              <Input inputMode="decimal" value={f.amountMax} onChange={(e) => put('amountMax', rupeeInput(e.target.value))} placeholder="Any" />
            </Field>
            <Field label="Status">
              <Select value={f.status} onChange={(e) => put('status', e.target.value)}>
                <option value="">Any status</option>
                {statuses.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </Select>
            </Field>
            <Field label="Bill #">
              <Input value={f.number} onChange={(e) => put('number', e.target.value)} maxLength={60} placeholder="Number or part of it" />
            </Field>
            <Field label={party} className="col-span-2">
              <Input value={f.party} onChange={(e) => put('party', e.target.value)} maxLength={100} placeholder="Name or phone" />
            </Field>
            <Field label="Date from" error={badDates ? 'After “Date to”' : undefined}>
              <Input type="date" value={f.from} onChange={(e) => put('from', e.target.value)} />
            </Field>
            <Field label="Date to">
              <Input type="date" value={f.to} onChange={(e) => put('to', e.target.value)} />
            </Field>
            {withDelivery && (
              <Field label="Delivery" className="col-span-2" hint="From the delivery details: a vehicle or driver means by transport.">
                <Select value={f.delivery} onChange={(e) => put('delivery', e.target.value)}>
                  {DELIVERY_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <div className="col-span-2 mt-1 flex justify-end gap-2">
              <Button
                variant="ghost"
                onClick={() => {
                  setF(NO_FILTERS)
                  onApply(NO_FILTERS)
                  setOpen(false)
                }}
              >
                Clear
              </Button>
              <Button type="submit" disabled={badAmount || badDates}>
                Apply filter
              </Button>
            </div>
          </form>
        </Pop.Content>
      </Pop.Portal>
    </Pop.Root>
  )
}

/** What the filter panel is narrowing by, as chips that each take one filter off. */
export function FilterChips({ value, onChange, party }: { value: PanelFilters; onChange: (patch: Partial<PanelFilters>) => void; party: 'Customer' | 'Vendor' }) {
  const rupees = (v: string) => inr(Math.round(Number(v) * 100))
  const chips: { key: string; label: string; clear: Partial<PanelFilters> }[] = []
  if (value.amountMin || value.amountMax)
    chips.push({
      key: 'amount',
      label: value.amountMin && value.amountMax ? `${rupees(value.amountMin)} – ${rupees(value.amountMax)}` : value.amountMin ? `From ${rupees(value.amountMin)}` : `Up to ${rupees(value.amountMax)}`,
      clear: { amountMin: '', amountMax: '' },
    })
  if (value.status) chips.push({ key: 'status', label: value.status, clear: { status: '' } })
  if (value.number) chips.push({ key: 'number', label: `Bill # ${value.number}`, clear: { number: '' } })
  if (value.party) chips.push({ key: 'party', label: `${party}: ${value.party}`, clear: { party: '' } })
  if (value.from || value.to)
    chips.push({
      key: 'dates',
      label: value.from && value.to ? `${fmtYmd(value.from)} – ${fmtYmd(value.to)}` : value.from ? `From ${fmtYmd(value.from)}` : `Up to ${fmtYmd(value.to)}`,
      clear: { from: '', to: '' },
    })
  if (value.delivery) chips.push({ key: 'delivery', label: DELIVERY_OPTIONS.find((o) => o.value === value.delivery)?.label || value.delivery, clear: { delivery: '' } })
  if (!chips.length) return null
  return (
    <div className="mb-3 flex flex-wrap items-center gap-1.5" aria-label="Filters on">
      {chips.map((c) => (
        <button
          key={c.key}
          type="button"
          onClick={() => onChange(c.clear)}
          className="inline-flex h-7 items-center gap-1 rounded-lg bg-tint px-2.5 text-[12px] font-bold text-accent hover:brightness-95"
          aria-label={`Remove filter ${c.label}`}
        >
          {c.label} <X className="h-3.5 w-3.5" />
        </button>
      ))}
      {chips.length > 1 && (
        <button type="button" onClick={() => onChange(NO_FILTERS)} className="h-7 px-2 text-[12px] font-bold text-dim hover:text-fg">
          Clear all
        </button>
      )}
    </div>
  )
}
