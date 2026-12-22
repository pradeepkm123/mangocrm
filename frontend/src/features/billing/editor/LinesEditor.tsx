import { useState, type ReactNode } from 'react'
import { PackageOpen, Trash2 } from 'lucide-react'
import type { LineItem } from '@/lib/types'
import { cn, inr } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input, Select, Textarea } from '@/components/ui/form'
import { GST_RATES, rupeeInput } from '../kit'
import type { BProduct } from '../types'
import { rowInvalid, type Row } from './form'

/**
 * Editable lines. A table on wide screens; on phones each line is a small card with labelled fields.
 * GST % is hidden for a bill of supply.
 */
export function LinesEditor({
  rows,
  lines,
  bos,
  showErrors,
  productOf,
  stockShort,
  focusKey,
  onChange,
  onRemove,
}: {
  rows: Row[]
  /** Preview of the filled lines, in the same order as the rows with a name. */
  lines: LineItem[]
  bos: boolean
  showErrors: boolean
  productOf: (r: Row) => BProduct | undefined
  /** Whether the row asks for more than is in stock (only when this document takes stock out). */
  stockShort: (r: Row, p?: BProduct) => boolean
  /** A line just added with "Type a line": its name box gets the focus. */
  focusKey?: number
  onChange: (key: number, p: Partial<Row>) => void
  onRemove: (key: number) => void
}) {
  // Lines whose description box is open (one with text in it always shows the box).
  const [described, setDescribed] = useState<Set<number>>(() => new Set())
  if (!rows.length)
    return (
      <div className="flex flex-col items-center rounded-2xl border border-dashed border-line px-6 py-10 text-center">
        <div className="mb-3 grid h-11 w-11 place-items-center rounded-2xl bg-tint text-accent">
          <PackageOpen className="h-5 w-5" />
        </div>
        <p className="font-extrabold">No products added yet</p>
        <p className="mt-1 max-w-sm text-[13px] text-dim">Search a product above and add it to the bill, or type a line for anything that is not in your product list.</p>
      </div>
    )
  const cols = bos ? 'lg:grid-cols-[minmax(0,1fr)_96px_80px_120px_80px_128px_40px]' : 'lg:grid-cols-[minmax(0,1fr)_96px_80px_120px_80px_88px_128px_40px]'
  const filled = rows.filter((r) => r.name.trim())
  return (
    <div>
      <div className={cn('hidden gap-2 border-b border-line pb-2 text-[11px] font-bold uppercase tracking-wider text-faint lg:grid', cols)}>
        <span>Item</span>
        <span>HSN/SAC</span>
        <span>Qty</span>
        <span>Rate (₹)</span>
        <span>Disc %</span>
        {!bos && <span>GST %</span>}
        <span className="text-right">Amount</span>
        <span />
      </div>
      <ul className="divide-y divide-line">
        {rows.map((r, i) => {
          const p = productOf(r)
          const short = stockShort(r, p)
          const line = r.name.trim() ? lines[filled.indexOf(r)] : undefined
          const bad = showErrors && !!r.name.trim() && rowInvalid(r)
          const n = i + 1
          return (
            <li key={r.key} className={cn('grid grid-cols-2 gap-2 py-3 sm:grid-cols-4', cols, 'lg:items-start')}>
              <div className="col-span-2 sm:col-span-4 lg:col-span-1">
                <div className="flex gap-2">
                  <Input value={r.name} autoFocus={r.key === focusKey} placeholder="Product or service" aria-label={`Item ${n}`} onChange={(e) => onChange(r.key, { name: e.target.value, ...(e.target.value.trim() ? {} : { productId: undefined }) })} />
                  <Button size="icon" variant="ghost" className="shrink-0 lg:hidden" onClick={() => onRemove(r.key)} aria-label={`Remove line ${n}`}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
                {p?.trackStock && (
                  <span className={cn('mt-1 block text-[11px]', short ? 'font-bold text-bad' : 'text-faint')}>
                    {p.stock} {p.unit} in stock{short ? ' — not enough' : ''}
                  </span>
                )}
                {r.description || described.has(r.key) ? (
                  <Textarea
                    className="mt-2 min-h-0 text-[13px]"
                    rows={Math.min(8, Math.max(2, r.description.split('\n').length))}
                    maxLength={2000}
                    value={r.description}
                    autoFocus={described.has(r.key) && !r.description}
                    placeholder="Serial numbers, warranty, model details — one per line"
                    aria-label={`Description of item ${n}`}
                    onChange={(e) => onChange(r.key, { description: e.target.value })}
                  />
                ) : (
                  <button type="button" className="mt-1 text-[12px] font-semibold text-accent hover:underline" onClick={() => setDescribed((s) => new Set(s).add(r.key))}>
                    + Description (serial numbers, warranty)
                  </button>
                )}
              </div>
              <Cell label="HSN/SAC">
                <Input value={r.hsn} maxLength={20} aria-label={`HSN or SAC of item ${n}`} onChange={(e) => onChange(r.key, { hsn: e.target.value })} />
              </Cell>
              <Cell label={`Qty${r.unit ? ` (${r.unit})` : ''}`}>
                <Input inputMode="decimal" value={r.qty} aria-label={`Quantity of item ${n}`} aria-invalid={(bad && !(Number(r.qty) > 0)) || short || undefined} onChange={(e) => onChange(r.key, { qty: e.target.value.replace(/[^0-9.]/g, '') })} />
              </Cell>
              <Cell label="Rate (₹)">
                <Input inputMode="decimal" value={r.unitPrice} aria-label={`Rate of item ${n}`} aria-invalid={(bad && r.unitPrice === '') || undefined} onChange={(e) => onChange(r.key, { unitPrice: rupeeInput(e.target.value) })} />
              </Cell>
              <Cell label="Disc %">
                <Input inputMode="decimal" value={r.discountPct} aria-label={`Discount % of item ${n}`} onChange={(e) => onChange(r.key, { discountPct: e.target.value.replace(/[^0-9.]/g, '') })} />
              </Cell>
              {!bos && (
                <Cell label="GST %">
                  <Select value={r.gstRate} aria-label={`GST rate of item ${n}`} onChange={(e) => onChange(r.key, { gstRate: e.target.value })}>
                    {GST_RATES.map((g) => (
                      <option key={g} value={g}>
                        {g}%
                      </option>
                    ))}
                  </Select>
                </Cell>
              )}
              <div className={cn('flex items-end justify-between gap-2 lg:block lg:text-right', bos ? 'col-span-2 sm:col-span-4 lg:col-span-1' : 'col-span-1 sm:col-span-3 lg:col-span-1')}>
                <span className="text-[11px] font-bold text-faint lg:hidden">Amount</span>
                <b className="tabular-nums lg:block lg:leading-10">{line ? inr(line.total, { decimals: true }) : '—'}</b>
              </div>
              <div className="hidden lg:block">
                <Button size="icon" variant="ghost" onClick={() => onRemove(r.key)} aria-label={`Remove line ${n}`}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function Cell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <span aria-hidden className="mb-1 block text-[11px] font-bold text-faint lg:hidden">
        {label}
      </span>
      {children}
    </div>
  )
}

/**
 * Under the lines: how many items and units are on the bill, and one-click "same GST for every line"
 * and "same discount for every line".
 */
export function LineTools({ rows, bos, onApplyAll }: { rows: Row[]; bos: boolean; onApplyAll: (p: Partial<Row>) => void }) {
  const [gst, setGst] = useState('18')
  const [disc, setDisc] = useState('')
  const filled = rows.filter((r) => r.name.trim())
  if (!filled.length) return null
  const qty = filled.reduce((a, r) => a + (Number(r.qty) || 0), 0)
  const pct = Number(disc)
  return (
    <div className="flex flex-wrap items-center gap-2 text-[13px]">
      <span className="font-semibold text-dim">
        {filled.length} item{filled.length === 1 ? '' : 's'} · qty {qty.toLocaleString('en-IN', { maximumFractionDigits: 3 })}
      </span>
      <span className="flex-1" />
      {!bos && (
        <span className="flex items-center gap-1.5">
          <Select value={gst} aria-label="GST rate for every line" className="h-8 w-20 text-xs" onChange={(e) => setGst(e.target.value)}>
            {GST_RATES.map((g) => (
              <option key={g} value={g}>
                {g}%
              </option>
            ))}
          </Select>
          <Button size="sm" variant="secondary" onClick={() => onApplyAll({ gstRate: gst })}>
            GST to all
          </Button>
        </span>
      )}
      <span className="flex items-center gap-1.5">
        <Input inputMode="decimal" value={disc} placeholder="Disc %" aria-label="Discount % for every line" className="h-8 w-20 text-xs" onChange={(e) => setDisc(e.target.value.replace(/[^0-9.]/g, '').slice(0, 5))} />
        <Button size="sm" variant="secondary" disabled={disc === '' || !(pct >= 0 && pct <= 100)} onClick={() => onApplyAll({ discountPct: pct ? String(pct) : '' })}>
          Discount to all
        </Button>
      </span>
    </div>
  )
}
