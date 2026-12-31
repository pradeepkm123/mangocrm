import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight, Pencil, Wrench } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { cn, fmtDateTime, inr } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Badge, Empty, ErrorState, SkeletonRows } from '@/components/ui/misc'
import { Dialog } from '@/components/ui/dialog'
import { ProductForm } from './ProductForm'
import { useOpenSource } from './links'
import { isService, moveTitle, qtyText, signedQty, type MoveRow, type PriceInfo, type ProductDetail } from './lib'

const money = (p: number) => inr(p, { decimals: true })

function Tile({ label, value, children, tone }: { label: string; value: ReactNode; children?: ReactNode; tone?: 'bad' | 'ok' }) {
  return (
    <div className="min-w-0 rounded-2xl border border-line bg-surface p-3.5">
      <div className="text-[11px] font-bold uppercase tracking-wider text-faint">{label}</div>
      <div className={cn('mt-1 break-words text-[19px] font-extrabold tabular-nums tracking-tight', tone === 'bad' && 'text-bad', tone === 'ok' && 'text-ok')}>{value}</div>
      {children && <div className="mt-0.5 space-y-0.5 text-xs text-dim">{children}</div>}
    </div>
  )
}

function PriceTile({ label, p }: { label: string; p: PriceInfo }) {
  return (
    <Tile label={label} value={p.without ? `${money(p.withGst)}` : '—'}>
      {p.without ? (
        <>
          <span className="block break-words">
            {money(p.without)} without GST + GST {money(p.gst)}
          </span>
          <span className="block text-faint">Saved as {p.savedWithGst ? 'with' : 'without'} GST</span>
        </>
      ) : (
        <span className="block text-faint">Not set</span>
      )}
    </Tile>
  )
}

/**
 * Product window: prices with and without GST, GST, stock, sold in 30 days, margin, materials given to
 * engineers on service tickets and the stock history. Opened from the Products and Inventory tabs and
 * from the Overview's low-stock list.
 */
export function ProductDetailDialog({ productId, onClose }: { productId: string | null; onClose: () => void }) {
  const can = useCan()
  const { canOpen, open } = useOpenSource()
  const [moves, setMoves] = useState(25)
  const [editing, setEditing] = useState(false)
  const [shown, setShown] = useState(productId)
  if (shown !== productId) {
    // Another product: start again with the latest movements.
    setShown(productId)
    setMoves(25)
    setEditing(false)
  }
  const q = useQuery({
    queryKey: ['billing', 'product-detail', productId, moves],
    queryFn: () => get<ProductDetail>(`/billing/products/${productId}/detail${qs({ moves })}`),
    enabled: !!productId,
    placeholderData: (prev) => (prev?.product.id === productId ? prev : undefined),
  })
  const d = q.data
  const p = d?.product
  const service = p ? isService(p) : false
  const unit = p?.unit || ''
  const go = (l: NonNullable<MoveRow['link']>) => {
    onClose()
    open(l)
  }
  return (
    <>
      <Dialog
        open={!!productId && !editing}
        onOpenChange={(o) => !o && onClose()}
        className="max-w-3xl"
        title={
          <>
            <span className="block text-[11px] font-bold uppercase tracking-wider text-accent">
              {service ? 'Service' : 'Product'}
              {p?.category ? ` · ${p.category}` : ''}
            </span>
            {p?.name || 'Product'}
          </>
        }
        description={p ? [p.hsn ? `${service ? 'SAC' : 'HSN'} ${p.hsn}` : null, unit.toUpperCase() || null, p.sku ? `SKU ${p.sku}` : null, p.barcode ? `Barcode ${p.barcode}` : null, p.brand || null, p.active ? null : 'Inactive'].filter(Boolean).join(' · ') || undefined : undefined}
        footer={
          <>
            <Button variant="secondary" onClick={onClose}>
              Close
            </Button>
            {p && can('products.edit') && (
              <Button onClick={() => setEditing(true)}>
                <Pencil className="h-4 w-4" /> Edit
              </Button>
            )}
          </>
        }
      >
        {q.isLoading || !d || !p ? (
          q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : <SkeletonRows rows={6} />
        ) : (
          <div className="space-y-6">
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              <PriceTile label="Selling price" p={d.selling} />
              <PriceTile label="Purchase price" p={d.purchase} />
              <Tile label="GST" value={`${p.gstRate}%`}>
                <span className="block">{p.hsn ? `${service ? 'SAC' : 'HSN'} ${p.hsn}` : 'No HSN / SAC'}</span>
              </Tile>
              <Tile label="In stock" value={service ? '—' : p.trackStock ? `${qtyText(p.stock)} ${unit}` : 'Not tracked'} tone={p.trackStock && p.stock <= 0 ? 'bad' : undefined}>
                {service ? (
                  <span className="block">Service · no stock</span>
                ) : p.trackStock ? (
                  <span className="block">{p.stock <= 0 ? 'Out of stock' : `${p.stockState === 'low' ? 'Low · alert' : 'Alert'} at ${p.lowStockAt || 0} ${unit}`}</span>
                ) : null}
              </Tile>
              <Tile label="Sold (30 days)" value={`${qtyText(d.sold.qty)} ${unit}`}>
                <span className="block">
                  {d.sold.invoices ? `On ${d.sold.invoices} invoice${d.sold.invoices === 1 ? '' : 's'}` : 'No invoices'}
                  {d.sold.returned ? ` · ${qtyText(d.sold.returned)} returned` : ''}
                </span>
              </Tile>
              {d.margin && (
                <Tile label="Margin" value={money(d.margin.amount)} tone={d.margin.amount < 0 ? 'bad' : 'ok'}>
                  <span className="block">{d.margin.pctOnCost}% on cost (without GST)</span>
                </Tile>
              )}
            </div>

            {p.specs && p.specs.length > 0 && (
              <section aria-labelledby="pd-specs">
                <h3 id="pd-specs" className="mb-2 text-[13px] font-extrabold">
                  Specifications
                </h3>
                <dl className="grid gap-x-6 gap-y-1.5 rounded-2xl border border-line px-3.5 py-3 text-[13px] sm:grid-cols-2">
                  {p.specs.map((s) => (
                    <div key={s.name} className="flex min-w-0 items-baseline gap-2">
                      <dt className="shrink-0 text-dim">{s.name}</dt>
                      <dd className="min-w-0 break-words font-semibold">{s.value || 'Yes'}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            )}

            {!service && d.service && (
              <section aria-labelledby="pd-tickets">
                <h3 id="pd-tickets" className="mb-2 flex items-center gap-2 text-[13px] font-extrabold">
                  <Wrench className="h-4 w-4 text-accent" aria-hidden /> Used in service tickets
                </h3>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {(
                    [
                      ['Given to engineers', d.service.totals.given],
                      ['Used', d.service.totals.used],
                      ['Returned', d.service.totals.returned],
                      ['With engineers now', d.service.totals.withEngineers],
                    ] as const
                  ).map(([k, n]) => (
                    <div key={k} className="rounded-xl bg-s2 px-3 py-2">
                      <div className="text-[11px] font-semibold text-dim">{k}</div>
                      <div className="text-[15px] font-extrabold tabular-nums">
                        {qtyText(n)} <span className="text-xs font-semibold text-faint">{unit}</span>
                      </div>
                    </div>
                  ))}
                </div>
                {d.service.tickets.length ? (
                  <ul className="mt-2 divide-y divide-line rounded-2xl border border-line">
                    {d.service.tickets.map((t) => (
                      <li key={t.id}>
                        <button type="button" className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left hover:bg-hover" onClick={() => go({ kind: 'ticket', id: t.id })} aria-label={`Open ticket #${t.ticketNo}`}>
                          <span className="grid h-9 min-w-12 place-items-center rounded-xl bg-tint px-2 text-xs font-extrabold text-accent">#{t.ticketNo}</span>
                          <span className="min-w-0 flex-1">
                            <b className="block truncate text-[13px]">
                              {t.customer || 'Customer'}
                              {t.engineer ? <span className="font-semibold text-dim"> · {t.engineer}</span> : null}
                            </b>
                            <span className="block truncate text-xs text-dim">
                              Given {qtyText(t.given)} · used {qtyText(t.used)} · returned {qtyText(t.returned)} · {t.status}
                              {t.withEngineer ? <b className="text-warn"> · {qtyText(t.withEngineer)} with engineer</b> : null}
                            </span>
                          </span>
                          <ChevronRight className="h-4 w-4 shrink-0 text-faint" aria-hidden />
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-2 text-xs text-faint">{d.service.ticketCount ? '' : 'Not given to engineers on any ticket yet.'}</p>
                )}
                {d.service.hiddenTickets > 0 && <p className="mt-1.5 text-xs text-faint">{d.service.hiddenTickets} more ticket{d.service.hiddenTickets === 1 ? '' : 's'} outside the tickets you can see are counted in the totals.</p>}
              </section>
            )}

            {d.canSeeStock && !service && (
              <section aria-labelledby="pd-history">
                <h3 id="pd-history" className="mb-2 text-[13px] font-extrabold">
                  Stock history <span className="font-semibold text-faint">· {d.movesTotal}</span>
                </h3>
                {!d.moves.length ? (
                  <Empty title="No stock movements yet">{p.trackStock ? 'Purchases, sales and materials given to engineers will show here.' : 'Turn on “Track stock” to keep a stock history.'}</Empty>
                ) : (
                  <ul className="divide-y divide-line rounded-2xl border border-line">
                    {d.moves.map((m) => {
                      const link = canOpen(m.link) ? m.link : null
                      const body = (
                        <>
                          <Badge tone={m.qty > 0 ? 'ok' : 'bad'} className="min-w-14 justify-center tabular-nums">
                            {signedQty(m.qty)}
                          </Badge>
                          <span className="min-w-0 flex-1">
                            <b className="block truncate text-[13px]">{moveTitle(m)}</b>
                            <span className="block truncate text-xs text-dim">
                              {fmtDateTime(m.at)}
                              {m.by ? ` · by ${m.by.name}` : ''}
                              {m.note && m.note !== 'Opening stock' ? ` · ${m.note}` : ''}
                            </span>
                          </span>
                          <span className="shrink-0 text-right text-xs tabular-nums text-faint">
                            Balance <b className="text-dim">{qtyText(m.balance)}</b>
                          </span>
                          {link ? <ChevronRight className="h-4 w-4 shrink-0 text-faint" aria-hidden /> : <span className="w-4 shrink-0" />}
                        </>
                      )
                      return (
                        <li key={m.id}>
                          {link ? (
                            <button type="button" className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left hover:bg-hover" onClick={() => go(link)} aria-label={`Open ${moveTitle(m)}`}>
                              {body}
                            </button>
                          ) : (
                            <div className="flex items-center gap-3 px-3.5 py-2.5">{body}</div>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                )}
                {d.movesTotal > d.moves.length && (
                  <Button variant="ghost" size="sm" className="mt-2" loading={q.isFetching} onClick={() => setMoves(500)}>
                    Show all {d.movesTotal} movements
                  </Button>
                )}
              </section>
            )}
          </div>
        )}
      </Dialog>
      <ProductForm product={editing && p ? p : null} open={editing && !!p} onOpenChange={(o) => !o && setEditing(false)} />
    </>
  )
}
