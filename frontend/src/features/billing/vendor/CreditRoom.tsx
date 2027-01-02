import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowUpCircle, Banknote } from 'lucide-react'
import { get } from '@/lib/api'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/misc'
import { money, refreshBilling } from '../kit'
import { AskCreditDialog, CreditMeter, type CreditAccount } from '../party/VendorCredit'
import type { useCreditGate } from './creditGate'

/**
 * The vendor's credit limit where an order or a bill is made (backend modules/procure/credit.js): the limit, what is owed and
 * ordered on credit, what is left, and what this order would make of it. The limit binds: an order on credit past it is refused
 * by the server with the amounts (code CREDIT_LIMIT), and this card then offers the two ways out: pay in full instead, or ask the
 * vendor for a higher limit. Every figure comes from the server.
 */

type Gate = ReturnType<typeof useCreditGate>

/** `adding`: what this order or bill takes, in paise (0 while it is not worked out). `onPayInFull`: switches the order to payment in full (orders only). */
export function CreditRoom({ vendorId, terms, adding, gate, onPayInFull }: { vendorId: string; terms: string; adding: number; gate: Gate; onPayInFull?: () => void }) {
  const can = useCan()
  const qc = useQueryClient()
  const [asking, setAsking] = useState(false)
  const q = useQuery({ queryKey: ['billing', 'vendor-credit', vendorId], queryFn: () => get<CreditAccount>(`/procure/vendors/${vendorId}/credit`), enabled: Boolean(vendorId) && can('vendors.view') })
  const c = q.data
  // The server's refusal is shown while it is still about this vendor and this amount (the screen's own total can differ by a paise or two
  // in rounding); once either changes, the figures are read fresh.
  // It is also dropped once the fresh figures show a different limit (the vendor answered a request while this screen was open).
  const r = gate.refused && gate.refused.vendorId === vendorId && Math.abs(gate.refused.adding - adding) <= 100 && (!c || c.limit === gate.refused.limit) ? gate.refused : null
  // The refusal answers the button just pressed, which is always in view; this card may not be (on a phone the form is a page
  // or two long), so it is brought into view: nothing else (no toast) tells the person why the order was not sent.
  const refusal = useRef<HTMLDivElement>(null)
  useEffect(() => { if (r) refusal.current?.scrollIntoView?.({ block: 'nearest' }) }, [r])
  if (!vendorId) return null
  const credit = terms === 'credit'
  const projected = c && credit ? c.after + adding : null
  const over = Boolean(c && c.limit && projected != null && adding > 0 && projected > c.limit)
  if (!c && !r) return null
  // The card's own figures: the refusal's (what the server counted), else what the screen reads now.
  // A request asked or withdrawn since the refusal shows at once: the fresh figures, when they are in, say whether one is waiting.
  const waiting = c ? (c.pendingRequest ? { number: c.pendingRequest.number, requestedLimit: c.pendingRequest.requestedLimit } : null) : r?.requestWaiting ?? null
  const card = r
    ? { name: r.vendorName, limit: r.limit, isDefault: r.isDefault, used: r.used, room: r.room, short: r.short, canAsk: r.canAsk, waiting }
    : c && over
      ? { name: c.vendorName, limit: c.limit, isDefault: c.isDefault, used: c.after, room: Math.max(0, c.limit - c.after), short: (projected as number) - c.limit, canAsk: c.portal, waiting }
      : null
  const name = c?.vendorName || r?.vendorName || 'the vendor'
  return (
    <section aria-label={`Credit from ${name}`} className="grid gap-2 rounded-[18px] border border-card-line p-3 text-[13px]">
      {c && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <b className="text-[13.5px]">Credit from {c.vendorName}</b>
            {c.isDefault && <Badge tone="neutral">The company's default limit</Badge>}
            {!c.limit && <Badge tone="neutral">No limit</Badge>}
          </div>
          {c.limit > 0 && (
            <>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-4">
                <div><dt className="text-[11px] font-bold uppercase tracking-wider text-faint">Limit</dt><dd className="font-extrabold tabular-nums">{money(c.limit)}</dd></div>
                <div><dt className="text-[11px] font-bold uppercase tracking-wider text-faint">Owed and on order</dt><dd className="font-extrabold tabular-nums">{money(c.after)}</dd></div>
                <div><dt className="text-[11px] font-bold uppercase tracking-wider text-faint">Available</dt><dd className="font-extrabold tabular-nums">{money(c.available ?? 0)}</dd></div>
                {credit && adding > 0 && (
                  <div><dt className="text-[11px] font-bold uppercase tracking-wider text-faint">After this order</dt><dd className={over ? 'font-extrabold tabular-nums text-bad' : 'font-extrabold tabular-nums'}>{money(c.after + adding)}</dd></div>
                )}
              </dl>
              <CreditMeter c={{ limit: c.limit, used: c.used, committed: c.committed + (credit ? adding : 0), after: c.after + (credit ? adding : 0), over: over || c.over, near: !over && (c.after + (credit ? adding : 0)) * 100 >= c.limit * 80 }} />
            </>
          )}
          {!credit && c.limit > 0 && <p className="text-xs text-dim">Paid in full: this is not counted against {c.vendorName}'s credit limit.</p>}
        </>
      )}
      {card && (
        <div ref={refusal} role="alert" className="grid gap-2 rounded-xl border border-bad/40 bg-bad/5 p-3">
          {r ? (
            <p className="font-bold text-bad">{r.message}</p>
          ) : (
            <>
              <p className="font-bold text-bad">This would take what you owe {card.name} past {card.isDefault ? 'the company\'s default limit' : 'its limit'} of {money(card.limit)}.</p>
              <p className="text-dim">Owed and ordered on credit {money(card.used)}; this one {money(adding)}; room left {money(card.room)}: {money(card.short)} too much. It will be refused.</p>
            </>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {onPayInFull && (
              <Button size="sm" variant="secondary" onClick={() => { gate.clear(); onPayInFull() }}>
                <Banknote className="h-4 w-4" /> Pay in full instead
              </Button>
            )}
            {card.canAsk && !card.waiting && can('vendors.edit') && (
              <Button size="sm" onClick={() => setAsking(true)}>
                <ArrowUpCircle className="h-4 w-4" /> Ask {card.name} for a higher limit
              </Button>
            )}
            {card.waiting && <Badge tone="warn">Waiting for {card.name} to answer {card.waiting.number}: {money(card.waiting.requestedLimit)} asked</Badge>}
          </div>
          {!card.canAsk && <p className="text-xs text-dim">{card.name} has no portal login, so its limit is changed on its page (Vendors › {card.name} › Edit).</p>}
          {!onPayInFull && <p className="text-xs text-dim">Or pay part of what you owe {card.name} first, to make room.</p>}
        </div>
      )}
      <AskCreditDialog
        key={card ? `${card.limit}:${card.room}:${card.short}` : 'none'}
        open={asking}
        c={{ vendorId, vendorName: card?.name || name, limit: card?.limit || 0, used: card?.used || 0 }}
        initial={card ? { additional: String(Math.ceil(card.short / 100)), reason: `I need room for a purchase order of ${money(adding)}: ${money(card.room)} is left of the ${money(card.limit)} limit.` } : undefined}
        onClose={() => setAsking(false)}
        onDone={() => refreshBilling(qc)}
      />
    </section>
  )
}
