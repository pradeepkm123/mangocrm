import { SearchX } from 'lucide-react'
import { fmtDate, inr } from '@/lib/utils'
import { Badge, KV, Panel } from '@/components/ui/misc'
import { WARRANTY_STATE as STATE, groupText, monthsText, type WarrantyCheck } from './types'

const FROM = { record: 'as recorded in the inventory software', sale: 'from the sale to the customer', dispatch: 'from the dispatch date' } as const
const DOT: Record<string, string> = { inward: 'bg-faint', dispatch: 'bg-info', store: 'bg-accent', sale: 'bg-ok', replacement: 'bg-warn', service: 'bg-warn', rma: 'bg-bad' }

/** One unit's warranty, product, customer and history, from the inventory software. */
export function WarrantyResult({ r }: { r: WarrantyCheck }) {
  if (!r.found)
    return (
      <Panel>
        <div className="flex items-start gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-s2 text-dim" aria-hidden>
            <SearchX className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <b className="block">Not found in the inventory software</b>
            <p className="mt-0.5 text-[13px] text-dim">
              No unit with serial number or barcode <span className="font-mono">{r.code}</span> was taken in, dispatched or sold. Check the number on the unit’s label.
            </p>
          </div>
        </div>
      </Panel>
    )
  const w = r.warranty
  const s = STATE[w.state]
  const p = r.product
  return (
    <Panel>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[11.5px] font-bold uppercase tracking-wider text-faint">{p.brand || 'Product'}</div>
          <h3 className="mt-0.5 break-words text-[19px] font-extrabold tracking-tight">{p.model || 'Unknown model'}</h3>
          <p className="mt-0.5 text-[13px] text-dim">
            Serial <span className="font-mono">{r.code}</span>
            {groupText(p.subCategory, p.category) ? ` · ${groupText(p.subCategory, p.category)}` : ''}
          </p>
          {p.description && <p className="mt-1 line-clamp-2 text-[13px] text-dim">{p.description}</p>}
        </div>
        <div className="text-right">
          <Badge tone={s.tone} className="text-[12.5px]">
            {s.label}
          </Badge>
          {w.daysLeft != null && <p className="mt-1 text-xs text-dim">{w.daysLeft === 1 ? '1 day left' : `${w.daysLeft.toLocaleString('en-IN')} days left`}</p>}
        </div>
      </div>

      <dl className="mt-5 grid grid-cols-2 gap-4 md:grid-cols-4">
        <KV k="Warranty" v={monthsText(w.months)} />
        <KV k="Starts" v={w.start ? fmtDate(w.start) : 'Not yet'} />
        <KV k="Ends" v={w.end ? fmtDate(w.end) : null} />
        <KV k="Customer" v={r.customer?.name} />
        {r.customer?.phone !== undefined && <KV k="Phone" v={r.customer.phone} />}
        {r.dispatch && <KV k="Invoice" v={r.dispatch.invoice} />}
        {r.dispatch && <KV k="Dispatched" v={fmtDate(r.dispatch.date)} />}
        {r.dispatch?.store && <KV k="Store" v={r.dispatch.store} />}
        {r.dispatch?.price !== undefined && <KV k="Price" v={r.dispatch.price ? inr(r.dispatch.price) : null} />}
        {r.unit?.status && <KV k="Unit status" v={r.unit.status} />}
        {r.unit?.location && <KV k="Unit location" v={r.unit.location} />}
      </dl>
      {r.customer?.address && <p className="mt-3 text-[13px] text-dim">{r.customer.address}</p>}
      {w.start && w.from && <p className="mt-3 text-xs text-faint">The warranty runs {FROM[w.from]}.</p>}

      {r.events.length > 0 && (
        <section className="mt-5 border-t border-line pt-4">
          <h4 className="mb-3 text-[11px] font-bold uppercase tracking-wider text-faint">History</h4>
          <ol className="space-y-3">
            {r.events.map((e, i) => (
              <li key={`${e.at}-${i}`} className="flex gap-3">
                <span className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${DOT[e.kind] || 'bg-faint'}`} aria-hidden />
                <div className="min-w-0">
                  <b className="block text-[13.5px]">{e.title}</b>
                  <span className="block text-xs text-dim">
                    {fmtDate(e.at)}
                    {e.detail ? ` · ${e.detail}` : ''}
                  </span>
                </div>
              </li>
            ))}
          </ol>
        </section>
      )}
    </Panel>
  )
}
