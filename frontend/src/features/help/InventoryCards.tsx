import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, ChevronRight } from 'lucide-react'
import { useAuth } from '@/store/auth'
import { allowed } from '@/components/layout/nav'
import { Badge } from '@/components/ui/misc'
import { fmtDate, fmtYmd, inr } from '@/lib/utils'
import { WARRANTY_STATE, count, groupText, monthsText, type Dispatches, type StoreSales, type WarrantyCheck } from '../warehouse/types'
import type { PeriodKey, StoreFocus } from './match'
import { PERIOD_TEXT } from './periods'

/**
 * Mango's answers from the inventory software (Inventory Sales): its figures, and the warranty of one
 * unit. Read through the same API as the page, so the same permissions apply.
 */
export type InventoryFigures = {
  demo: boolean
  stock: { total: number; products: number; top: { name: string; stock: number }[] }
  today: Dispatches['totals']
  month: Dispatches['totals']
}

const plural = (n: number, one: string, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`
const dispatched = (t: Dispatches['totals']) =>
  t.invoices ? `${plural(t.invoices, 'invoice line')} · ${inr(t.value)} · ${plural(t.units, 'unit')} · ${plural(t.customers, 'customer')}` : 'Nothing dispatched'

type Row = { label: string; text: string; to: string }

function Rows({ rows, onNavigate }: { rows: Row[]; onNavigate: () => void }) {
  return (
    <ul className="mt-2 divide-y divide-line">
      {rows.map((r) => (
        <li key={r.label}>
          <Link to={r.to} onClick={onNavigate} className="-mx-2 flex items-center gap-2 rounded-xl px-2 py-1.5 hover:bg-hover" aria-label={`${r.label}: ${r.text}. Open`}>
            <span className="min-w-0 flex-1">
              <span className="block text-[12px] font-bold text-dim">{r.label}</span>
              <span className="block break-words">{r.text}</span>
            </span>
            <ChevronRight className="h-4 w-4 shrink-0 text-faint" aria-hidden />
          </Link>
        </li>
      ))}
    </ul>
  )
}

/** Stock now, and what was dispatched today and this month. */
export function InventoryCard({ data, at, onNavigate }: { data: InventoryFigures; at: string; onNavigate: () => void }) {
  const rows: Row[] = [
    { label: 'Stock, all warehouses', text: `${plural(data.stock.total, 'unit')} · ${plural(data.stock.products, 'product')}`, to: '/warehouse?tab=stock' },
    ...(data.stock.top.length ? [{ label: 'Most in stock', text: data.stock.top.map((g) => `${g.name} ${count(g.stock)}`).join(' · '), to: '/warehouse?tab=stock' }] : []),
    { label: 'Dispatched today', text: dispatched(data.today), to: '/warehouse?tab=dispatches' },
    { label: 'Dispatched this month', text: dispatched(data.month), to: '/warehouse?tab=dispatches' },
  ]
  return (
    <div className="min-w-0">
      <p className="font-extrabold">Inventory Sales</p>
      <p className="text-xs text-faint">
        {data.demo ? 'Sample inventory data' : 'From your inventory software'} · as of {at}
      </p>
      <Rows rows={rows} onNavigate={onNavigate} />
    </div>
  )
}

const rangeText = (from: string | null, to: string | null) => (from && to ? (from === to ? fmtYmd(from) : `${fmtYmd(from)} – ${fmtYmd(to)}`) : '')

/**
 * One store's sales report, or the products that move fastest there (sell most); with no store, the
 * whole company's dispatches.
 */
type Found = Extract<StoreSales, { found: true }>

export function StoreCard({ data, focus, period, demo, at, onNavigate }: { data: Found; focus: StoreFocus; period: PeriodKey; demo: boolean; at: string; onNavigate: () => void }) {
  const store = data.basis === 'store'
  const when = PERIOD_TEXT[period]
  // "this month", "today", but "in the last 30 days".
  const during = when.startsWith('the ') ? `in ${when}` : when
  const s = data.sales
  const salesTo = store ? '/warehouse?tab=reports&report=sales' : '/warehouse?tab=dispatches'
  const none = `No ${store ? 'store sales' : 'dispatches'} ${period === 'all' ? 'yet' : during}${data.last && period !== 'all' ? `; the last was on ${fmtDate(data.last)}` : ''}`
  const sold = s.entries ? `${plural(s.entries, store ? 'sale' : 'invoice line')} · ${plural(s.units, 'unit')} · ${inr(s.value)}` : none
  const product = (p: Found['top'][number]) => [p.brand, p.model].filter(Boolean).join(' ') || 'Unknown model'
  const title = focus === 'fast' ? (store ? `Moving fastest at ${data.store!.name}` : 'Moving fastest, all warehouses') : store ? data.store!.name : 'Company sales'
  const sub = [store ? 'Store sales' : 'Dispatches', period === 'all' ? 'all time' : `${when}${rangeText(data.from, data.to) && period !== 'today' && period !== 'yesterday' ? ` (${rangeText(data.from, data.to)})` : ''}`, demo ? 'Sample inventory data' : 'From your inventory software', `as of ${at}`]

  const rows: Row[] =
    focus === 'sales'
      ? [
          { label: store ? 'Sold at the store' : 'Dispatched', text: sold, to: salesTo },
          ...(data.received ? [{ label: 'Received at the store', text: data.received.entries ? `${plural(data.received.entries, 'receipt')} · ${plural(data.received.units, 'unit')}` : 'Nothing received', to: '/warehouse?tab=stock' }] : []),
          ...(data.dispatched ? [{ label: 'Dispatched to the store', text: data.dispatched.entries ? `${plural(data.dispatched.entries, 'invoice line')} · ${plural(data.dispatched.units, 'unit')} · ${inr(data.dispatched.value)}` : 'Nothing dispatched', to: '/warehouse?tab=dispatches' }] : []),
          ...(data.people.length ? [{ label: 'Top sales people', text: data.people.map((p) => `${p.name} ${inr(p.value)}`).join(' · '), to: salesTo }] : []),
          ...(data.top.length && !data.topAllTime ? [{ label: 'Sold most', text: data.top.slice(0, 3).map((p) => `${product(p)} ${count(p.units)}`).join(' · '), to: salesTo }] : []),
        ]
      : [{ label: `${store ? 'Sold' : 'Dispatched'} ${during}`, text: sold, to: salesTo }]

  return (
    <div className="min-w-0">
      <p className="break-words font-extrabold">{title}</p>
      <p className="text-xs text-faint">{sub.join(' · ')}</p>
      {focus === 'fast' &&
        (data.top.length ? (
          <>
            {data.topAllTime && (
              <p className="mt-2 text-[12.5px] text-dim">
                Nothing sold {during}. These sold most over all its {store ? 'store sales' : 'dispatches'}
                {data.first ? `, since ${fmtDate(data.first)}` : ''}:
              </p>
            )}
            <ol className="mt-2 space-y-1.5" aria-label="Products that sold most">
              {data.top.map((p, i) => (
                <li key={p.model} className="flex gap-2.5">
                  <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-tint text-[12px] font-extrabold text-accent" aria-hidden>
                    {i + 1}
                  </span>
                  <span className="min-w-0 flex-1">
                    <b className="block break-words">{product(p)}</b>
                    <span className="block text-[12px] text-dim">
                      {[groupText(p.subCategory, p.category), plural(p.units, 'unit'), inr(p.value)].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                </li>
              ))}
            </ol>
          </>
        ) : (
          <p className="mt-2">No {store ? 'store sales' : 'dispatches'} are recorded{store ? ' for this store' : ''} yet.</p>
        ))}
      <Rows rows={rows} onNavigate={onNavigate} />
    </div>
  )
}

function Line({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="flex gap-2 py-1">
      <dt className="w-20 shrink-0 text-[12px] font-bold text-dim">{k}</dt>
      <dd className="min-w-0 flex-1 break-words">{children}</dd>
    </div>
  )
}

/** One unit's warranty, with a way to its full history. */
export function WarrantyCard({ r, onNavigate }: { r: WarrantyCheck; onNavigate: () => void }) {
  const profile = useAuth((s) => s.profile)
  const page = allowed(profile, { perm: 'warehouse.view' })
  const to = page ? `/warehouse?tab=warranty&code=${encodeURIComponent(r.code)}` : '/warranty'
  const go = (
    <Link to={to} onClick={onNavigate} className="mt-3 inline-flex h-9 items-center gap-1.5 rounded-xl bg-accent px-3.5 text-[13px] font-bold text-accent-fg shadow-[0_8px_18px_color-mix(in_srgb,var(--accent)_30%,transparent)] hover:brightness-110">
      {page ? 'See its history in Inventory Sales' : 'Go to Warranty & Service'} <ArrowRight className="h-4 w-4" aria-hidden />
    </Link>
  )
  if (!r.found)
    return (
      <div className="min-w-0">
        <p className="font-extrabold">Not found in the inventory software</p>
        <p className="mt-1">
          No unit with serial number or barcode <span className="font-mono">{r.code}</span> was taken in, dispatched or sold. Check the number on the unit’s label.
        </p>
      </div>
    )
  const w = r.warranty
  const s = WARRANTY_STATE[w.state]
  const product = [r.product.brand, r.product.model].filter(Boolean).join(' ') || 'Unknown model'
  const group = groupText(r.product.subCategory, r.product.category)
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="break-words font-extrabold">{product}</p>
          <p className="text-xs text-faint">
            Serial <span className="font-mono">{r.code}</span>
            {group ? ` · ${group}` : ''}
          </p>
        </div>
        <Badge tone={s.tone}>{s.label}</Badge>
      </div>
      <dl className="mt-2 divide-y divide-line">
        <Line k="Warranty">
          {[monthsText(w.months), w.start ? `${fmtDate(w.start)} to ${w.end ? fmtDate(w.end) : '—'}` : 'Not started'].filter(Boolean).join(' · ')}
          {w.daysLeft != null ? ` · ${w.daysLeft === 1 ? '1 day left' : `${count(w.daysLeft)} days left`}` : ''}
        </Line>
        {r.customer?.name && <Line k="Sold to">{r.customer.name}</Line>}
        {r.dispatch?.invoice && (
          <Line k="Invoice">
            {r.dispatch.invoice}
            {r.dispatch.date ? ` · ${fmtDate(r.dispatch.date)}` : ''}
          </Line>
        )}
      </dl>
      {go}
    </div>
  )
}
