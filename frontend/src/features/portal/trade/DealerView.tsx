import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { get, qs } from '@/lib/api'
import { cn, fmtDate } from '@/lib/utils'
import { Dialog } from '@/components/ui/dialog'
import { Field, Input, Select } from '@/components/ui/form'
import { Empty, ErrorState, KV, Pagination, SkeletonRows } from '@/components/ui/misc'
import { Row, Table, Tile, WarrantyBadge, money, th, usePage, type List, type Warranty } from '../ui'
import { Figures, LevelBadge, SearchInput, levelText, useDebounced, type Level } from '../stock-bits'

/**
 * What a distributor sees of its own dealers (and nobody else does but the company): how much stock each holds, and the bills each makes to
 * its end customers. Another distributor's dealers are never here. Stock is quantities only; a bill is the dealer's invoice to its customer.
 */

// ------------------------------------------------------------------ a dealer's stock

export type StockFigures = { products: number; balance: number; available: number; incoming: number; low: number; out: number }
type StockItem = { productId: string; name: string; onHand: number; reserved: number; available: number; incoming: number; lowAt: number; ownLowAt: number; level: Level }

/** One dealer's balance and available stock, by product; a dealer that is out or low is flagged (the distributor is also told, in its notices). */
export function DealerStockDialog({ dealer, onOpenChange }: { dealer: { id: string; name: string } | null; onOpenChange: (o: boolean) => void }) {
  const r = useQuery({
    queryKey: ['portal', 'trade', 'dealer-stock', dealer?.id],
    queryFn: () => get<{ dealer: { id: string; name: string }; items: StockItem[]; totals: StockFigures }>(`/portal/trade/dealers/${dealer!.id}/stock`),
    enabled: !!dealer,
  })
  const t = r.data?.totals
  return (
    <Dialog open={!!dealer} onOpenChange={onOpenChange} className="max-w-4xl" title={`Stock of ${dealer?.name || ''}`} description="What this dealer holds now, and what it can still sell. You are told when a product of its runs low or out.">
      {r.error ? <ErrorState error={r.error} onRetry={r.refetch} /> : !r.data ? <SkeletonRows /> : (
        <div className="space-y-4">
          {t && <Figures items={[['Products', t.products], ['Out of stock', t.out, 'bad'], ['Running low', t.low, 'warn'], ['Balance', t.balance], ['Available', t.available], ['On the way', t.incoming]]} note="Balance is what the dealer holds, including units kept for a sale it has not handed over. Available is what it can sell now." />}
          {!r.data.items.length ? <Empty title="No stock with this dealer yet">Its stock shows here once you send it goods and it receives them.</Empty> : (
            <Table
              min={620}
              stack
              head={
                <tr>
                  <th className={th}>Product</th>
                  <th className={`${th} text-right`}>Balance</th>
                  <th className={`${th} text-right`}>Available</th>
                  <th className={`${th} text-right`}>On the way</th>
                  <th className={`${th} text-right`} title="The level the dealer set on its Stock page, or a fifth of the most it has held.">Low at</th>
                  <th className={th}>Status</th>
                </tr>
              }
            >
              {r.data.items.map((s) => (
                <tr key={s.productId} className="border-t border-line">
                  <td className={th}>
                    <b>{s.name}</b>
                    {s.reserved > 0 && <span className="block text-xs text-faint">{s.reserved} kept for sales</span>}
                  </td>
                  <td className={`${th} text-right tabular-nums`} data-label="Balance">{s.onHand}</td>
                  <td className={cn(th, 'text-right font-bold tabular-nums', levelText(s.level))} data-label="Available">{s.available}</td>
                  <td className={`${th} text-right tabular-nums text-dim`} data-label="On the way">{s.incoming || '—'}</td>
                  <td className={`${th} text-right tabular-nums text-dim`} data-label="Low at">{s.lowAt || '—'}</td>
                  <td className={th} data-label="Status"><LevelBadge level={s.level} showOk /></td>
                </tr>
              ))}
            </Table>
          )}
        </div>
      )}
    </Dialog>
  )
}

// ------------------------------------------------------------------ the bills of its dealers

type Line = { productId: string; name: string; qty: number; rate: number; gstRate: number; total: number; serials: string[] }
type Bill = {
  id: string; number: string; date: string; dealer: { id: string; name: string }; customer: { name: string; phone: string; email: string; address: string }
  total: number; taxable: number; tax: number; paid: number; mode: string; note: string; items: number; lines: Line[]; warranties: (Warranty & { serial: string; name: string })[]
}
type DealerChoice = { id: string; dealer: { id: string; name: string }; active: boolean }

/** The bills this distributor's dealers made to their customers: by dealer, search (bill no., customer, phone, serial number) and days. */
export function DealerBills() {
  const { page, setPage } = usePage()
  const [dealerId, setDealerId] = useState('')
  const [q, setQ] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const dq = useDebounced(q)
  const dealers = useQuery({ queryKey: ['portal', 'trade', 'dealers'], queryFn: () => get<{ items: DealerChoice[] }>('/portal/trade/dealers') })
  const r = useQuery({
    queryKey: ['portal', 'trade', 'dealer-retail', dealerId, dq, from, to, page],
    queryFn: () => get<List<Bill> & { summary: { bills: number; amount: number; paid: number } }>(`/portal/trade/dealer-retail${qs({ dealerId: dealerId || undefined, q: dq || undefined, from: from || undefined, to: to || undefined, page, limit: 25 })}`),
    placeholderData: keepPreviousData,
  })
  const s = r.data?.summary
  return (
    <>
      <p className="mb-3 text-[13px] text-dim">The bills your dealers make to their customers. Only you and the company see them: no other distributor does.</p>
      {s && (
        <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Tile label="Bills" value={s.bills.toLocaleString('en-IN')} />
          <Tile label="Billed" value={money(s.amount)} />
          <Tile label="Paid by customers" value={money(s.paid)} tone="ok" />
          <Tile label="Not paid yet" value={money(Math.max(0, s.amount - s.paid))} tone={s.amount > s.paid ? 'warn' : undefined} />
        </div>
      )}
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <Field label="Dealer">
          <Select value={dealerId} onChange={(e) => { setDealerId(e.target.value); setPage(1) }}>
            <option value="">All my dealers</option>
            {(dealers.data?.items || []).map((d) => (
              <option key={d.dealer.id} value={d.dealer.id}>{d.dealer.name}{d.active ? '' : ' (no longer mine)'}</option>
            ))}
          </Select>
        </Field>
        <Field label="From"><Input type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1) }} /></Field>
        <Field label="To"><Input type="date" value={to} onChange={(e) => { setTo(e.target.value); setPage(1) }} /></Field>
        <div className="flex min-w-56 flex-1">
          <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1) }} placeholder="Bill no., customer, phone or a serial number" />
        </div>
      </div>
      {r.error ? <ErrorState error={r.error} onRetry={r.refetch} /> : !r.data ? <SkeletonRows /> : !r.data.items.length ? (
        <Empty title="No bills from your dealers here">{dq || dealerId || from || to ? 'Nothing matches. Try another dealer, search or days.' : 'When a dealer bills a customer, the bill shows here.'}</Empty>
      ) : (
        <>
          <Table
            min={760}
            stack
            head={
              <tr>
                <th className={th}>Bill</th>
                <th className={th}>Dealer</th>
                <th className={th}>Customer</th>
                <th className={`${th} text-right`}>Items</th>
                <th className={`${th} text-right`}>Total</th>
                <th className={`${th} text-right`}>Paid</th>
              </tr>
            }
          >
            {r.data.items.map((b) => (
              <tr key={b.id} className="border-t border-line">
                <td className={th}>
                  <button type="button" className="font-bold hover:text-accent" onClick={() => setOpen(b.id)}>{b.number}</button>
                  <span className="block text-xs text-faint">{fmtDate(b.date)}</span>
                </td>
                <td className={th} data-label="Dealer">{b.dealer.name}</td>
                <td className={th} data-label="Customer">
                  {b.customer.name}
                  {b.customer.phone && <span className="block text-xs text-dim">{b.customer.phone}</span>}
                </td>
                <td className={`${th} text-right tabular-nums text-dim`} data-label="Items">{b.items}</td>
                <td className={`${th} text-right tabular-nums`} data-label="Total">{money(b.total)}</td>
                <td className={`${th} text-right tabular-nums ${b.paid < b.total ? 'font-bold text-warn' : 'text-dim'}`} data-label="Paid">{money(b.paid)}</td>
              </tr>
            ))}
          </Table>
          <Pagination page={page} pages={Math.ceil(r.data.total / r.data.limit)} total={r.data.total} onPage={setPage} />
        </>
      )}
      <DealerBillDialog id={open} onOpenChange={(o) => !o && setOpen(null)} />
    </>
  )
}

/** One bill of a dealer: its customer, the products with their serial numbers, the amounts and the warranty of each unit. */
function DealerBillDialog({ id, onOpenChange }: { id: string | null; onOpenChange: (o: boolean) => void }) {
  const r = useQuery({ queryKey: ['portal', 'trade', 'dealer-retail', 'one', id], queryFn: () => get<Bill>(`/portal/trade/dealer-retail/${id}`), enabled: !!id })
  const b = r.data
  return (
    <Dialog open={!!id} onOpenChange={onOpenChange} className="max-w-3xl" title={b ? `Bill ${b.number}` : 'Bill'} description={b ? `${b.dealer.name} billed ${b.customer.name} on ${fmtDate(b.date)}` : undefined}>
      {r.error ? <ErrorState error={r.error} onRetry={r.refetch} /> : !b ? <SkeletonRows /> : (
        <div className="space-y-4">
          <dl className="grid gap-4 sm:grid-cols-3">
            <KV k="Customer" v={b.customer.name} />
            <KV k="Phone" v={b.customer.phone} />
            <KV k="Email" v={b.customer.email} />
            <KV k="Address" v={b.customer.address} />
            <KV k="Paid by" v={b.mode} />
            <KV k="Note" v={b.note} />
          </dl>
          <Table
            min={480}
            head={
              <tr>
                <th className={th}>Item</th>
                <th className={`${th} text-right`}>Qty</th>
                <th className={`${th} text-right`}>Rate</th>
                <th className={`${th} text-right`}>Amount</th>
              </tr>
            }
          >
            {b.lines.map((l, i) => (
              <tr key={`${l.productId}:${i}`} className="border-t border-line align-top">
                <td className={th}>
                  <b>{l.name}</b>
                  {l.serials.length > 0 && <span className="mt-1 block font-mono text-[11.5px] text-dim">{l.serials.join(', ')}</span>}
                </td>
                <td className={`${th} text-right tabular-nums`}>{l.qty}</td>
                <td className={`${th} text-right tabular-nums`}>{money(l.rate)}</td>
                <td className={`${th} text-right font-semibold tabular-nums`}>{money(l.total)}</td>
              </tr>
            ))}
          </Table>
          <dl className="ml-auto max-w-xs space-y-1.5 text-[13.5px]">
            <Row k="Taxable value" v={b.taxable} />
            <Row k="GST" v={b.tax} />
            <div className="flex justify-between border-t border-line pt-2 text-base font-extrabold">
              <dt>Total</dt>
              <dd className="tabular-nums">{money(b.total)}</dd>
            </div>
            <Row k="Paid" v={b.paid} />
          </dl>
          {b.warranties.length > 0 && (
            <div>
              <h3 className="mb-1 text-[13px] font-bold text-dim">Warranty of each unit</h3>
              <ul className="divide-y divide-line">
                {b.warranties.map((w) => (
                  <li key={w.serial} className="flex flex-wrap items-center gap-3 py-2 text-[13.5px]">
                    <span className="font-mono text-[12.5px] font-bold">{w.serial}</span>
                    <span className="text-dim">{w.name}</span>
                    <span className="ml-auto"><WarrantyBadge w={w} /></span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </Dialog>
  )
}
