import { useEffect, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { ChevronDown, ChevronRight, X } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { cn, fmtDate } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Select } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { DateRange, Stat, presetRange, type Range } from '@/features/billing/kit'
import { StateBadge, Table, money, th } from '@/features/portal/ui'
import { LevelBadge, levelText, type Level } from '@/features/portal/stock-bits'
import { ProductSearch, staffProducts, type Pick } from './trade'

/**
 * Partners › Downstream sales (docs/CHANNEL_NETWORK_PLAN.md H2; the brief's 9.5): for a period and a
 * product, brand or category, the goods from the company to each distributor and dealer, from each
 * distributor to its dealers, from each dealer to end customers, and what each holds now. Every
 * figure opens the bills, retail bills or stock behind it. Only what is recorded in MangoFlo.
 */
type Flow = { qty: number; value: number; bills: number; inTransit?: number }
const billsOf = (n: number) => `${n} bill${n === 1 ? '' : 's'}`
type Holds = { onHand: number; reserved: number; incoming: number }
/** returnedTo… are goods sent back; shortFrom… goods that did not arrive and were credited (J3): neither is in the stock held. */
type DealerRow = { id: string; name: string; code: string; status: string | null; fromDistributor: Flow | null; returnedToDistributor: number; shortFromDistributor: number; fromCompany: Flow; shortFromCompany: number; toCustomers: Flow; holds: Holds }
type DistRow = { id: string; name: string; code: string; status: string; fromCompany: Flow; returnedToCompany: number; shortFromCompany: number; toDealers: Flow; holds: Holds; dealers: DealerRow[] }
type Downstream = {
  period: { from: string; to: string }
  totals: { soldToDistributors: Flow; soldToDealersDirect: Flow; distributorsToDealers: Flow; dealersToCustomers: Flow; atDistributors: number; atDealers: number; inTransit: number }
  distributors: DistRow[]; direct: DealerRow[]; choices: { id: string; name: string }[]; note: string
}
type ProductRow = { productId: string; name: string; toDistributors: number; toDealersDirect: number; distributorsToDealers: number; toCustomers: number; value: number }
type BillLine = { productId: string; name: string; qty: number; rate: number; discount: number; taxable: number; total: number; serials: string[]; priceList?: string | null }
type Bill = { id: string; number: string; date: string; state: string; lines: BillLine[]; totals: { grandTotal: number }; coupon: { code: string; discount: number } | null; paid: number; credited: number; due: number }
type Retail = { id: string; number: string; date: string; customer: { name: string; phone: string }; lines: BillLine[]; totals: { grandTotal: number }; paid: number; mode: string; due: number }
type StockRow = { productId: string; name: string; onHand: number; reserved: number; available: number; incoming: number; serials: string[]; lowAt: number; level: Level }

type Scope = 'all' | 'product' | 'brand' | 'category'
type Open =
  | { kind: 'bills'; sellerId: string; buyerId: string; title: string }
  | { kind: 'retail'; dealerId: string; title: string }
  | { kind: 'stock'; partnerId: string; title: string }

const num = (n: number) => n.toLocaleString('en-IN')
const units = (n: number) => `${num(n)} unit${n === 1 ? '' : 's'}`

export default function Downstream() {
  const can = useCan()
  const [range, setRange] = useState<Range>(() => presetRange('fy'))
  const [distributorId, setDistributorId] = useState('')
  const [scope, setScope] = useState<Scope>('all')
  const [product, setProduct] = useState<Pick | null>(null)
  const [text, setText] = useState('')
  const [deb, setDeb] = useState('')
  const [active, setActive] = useState(false)
  const [open, setOpen] = useState<Open | null>(null)
  useEffect(() => {
    const t = setTimeout(() => setDeb(text.trim()), 300)
    return () => clearTimeout(t)
  }, [text])
  const facets = useQuery({ queryKey: ['billing', 'product-facets', 'names'], queryFn: () => get<{ categoryNames: string[] }>('/billing/products/facets'), enabled: scope === 'category' && can('products.view'), staleTime: 60_000 })

  const filter = {
    from: range.from, to: range.to,
    productId: scope === 'product' ? product?.id : undefined,
    brand: scope === 'brand' && deb ? deb : undefined,
    category: scope === 'category' && deb ? deb : undefined,
  }
  const main = useQuery({
    queryKey: ['partners', 'downstream', filter, distributorId, active],
    queryFn: () => get<Downstream>(`/partners/downstream${qs({ ...filter, distributorId: distributorId || undefined, active: active ? '1' : undefined })}`),
    placeholderData: keepPreviousData,
  })
  const products = useQuery({
    queryKey: ['partners', 'downstream', 'products', filter, distributorId],
    queryFn: () => get<{ items: ProductRow[] }>(`/partners/downstream/products${qs({ ...filter, distributorId: distributorId || undefined })}`),
    placeholderData: keepPreviousData,
  })
  const d = main.data
  const t = d?.totals

  return (
    <div className="space-y-4">
      <Panel>
        <div className="flex flex-wrap items-end gap-3">
          <DateRange value={range} onChange={setRange} />
          <Field label="Distributor" className="w-56">
            <Select value={distributorId} onChange={(e) => setDistributorId(e.target.value)}>
              <option value="">All distributors</option>
              {d?.choices.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
          <Field label="Goods">
            <Segmented<Scope> label="Goods" value={scope} onChange={(v) => { setScope(v); setText(''); setDeb('') }} options={[{ value: 'all', label: 'All' }, { value: 'product', label: 'Product' }, { value: 'brand', label: 'Brand' }, { value: 'category', label: 'Category' }]} />
          </Field>
          {scope === 'product' && (
            product ? (
              <Field label="Product">
                <span className="inline-flex h-10 items-center gap-2 rounded-xl border border-line bg-s2 px-3 text-sm font-semibold">
                  {product.name}
                  <button type="button" aria-label="Clear the product" onClick={() => setProduct(null)} className="text-faint hover:text-bad"><X className="h-4 w-4" /></button>
                </span>
              </Field>
            ) : (
              <Field label="Product" className="w-72"><ProductSearch search={staffProducts} onPick={setProduct} /></Field>
            )
          )}
          {scope === 'brand' && <Field label="Brand" className="w-48"><Input value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. Leo" /></Field>}
          {scope === 'category' && (
            facets.data?.categoryNames.length ? (
              <Field label="Category" className="w-52">
                <Select value={text} onChange={(e) => { setText(e.target.value); setDeb(e.target.value) }}>
                  <option value="">Any category</option>
                  {facets.data.categoryNames.map((c) => <option key={c} value={c}>{c}</option>)}
                </Select>
              </Field>
            ) : <Field label="Category" className="w-48"><Input value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. Cameras" /></Field>
          )}
          <Checkbox label="Only distributors with movement" checked={active} onChange={setActive} className="h-10" />
        </div>
      </Panel>

      {main.isError ? <ErrorState error={main.error} onRetry={() => main.refetch()} /> : !d || !t ? <SkeletonRows rows={8} /> : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Company → distributors" value={units(t.soldToDistributors.qty)} sub={`${money(t.soldToDistributors.value)} · ${billsOf(t.soldToDistributors.bills)}`} />
            <Stat label="Company → dealers" value={units(t.soldToDealersDirect.qty)} sub={`${money(t.soldToDealersDirect.value)} · ${billsOf(t.soldToDealersDirect.bills)}`} />
            <Stat label="Distributors → dealers" value={units(t.distributorsToDealers.qty)} sub={`${money(t.distributorsToDealers.value)} · ${billsOf(t.distributorsToDealers.bills)}`} />
            <Stat label="Dealers → end customers" value={units(t.dealersToCustomers.qty)} sub={`${money(t.dealersToCustomers.value)} · ${billsOf(t.dealersToCustomers.bills)}`} />
            <Stat label="Held by distributors" value={units(t.atDistributors)} sub="On hand now" />
            <Stat label="Held by dealers" value={units(t.atDealers)} sub="On hand now" />
            <Stat label="On the way" value={units(t.inTransit)} sub="Dispatched, not received" tone={t.inTransit ? 'warn' : undefined} />
          </div>
          <p className="text-xs text-dim">{d.note} Values are before GST. Sales packed but not dispatched are not counted.</p>

          <Panel title="Distributors and their dealers" pad={false}>
            {!d.distributors.length ? <Empty title="No distributors" /> : (
              <ul className="divide-y divide-line">
                {d.distributors.map((x) => <DistributorBlock key={x.id} d={x} onOpen={setOpen} defaultOpen={d.distributors.length === 1} />)}
              </ul>
            )}
          </Panel>

          {d.direct.length > 0 && (
            <Panel title="Dealers buying from the company only">
              <DealerTable rows={d.direct} distributorId={null} onOpen={setOpen} />
            </Panel>
          )}

          <Panel title="By product">
            {products.isError ? <ErrorState error={products.error} onRetry={() => products.refetch()} /> : !products.data ? <SkeletonRows rows={4} /> : !products.data.items.length ? <Empty title="No sales in this period" /> : (
              <Table min={720} head={<tr><th className={th}>Product</th><th className={`${th} text-right`}>To distributors</th><th className={`${th} text-right`}>To dealers (company)</th><th className={`${th} text-right`}>Distributors to dealers</th><th className={`${th} text-right`}>To end customers</th><th className={`${th} text-right`}>Company sales to distributors</th></tr>}>
                {products.data.items.map((p) => (
                  <tr key={p.productId} className="border-t border-line">
                    <td className={`${th} font-semibold`}>{p.name}</td>
                    <td className={`${th} text-right tabular-nums`}>{num(p.toDistributors)}</td>
                    <td className={`${th} text-right tabular-nums`}>{num(p.toDealersDirect)}</td>
                    <td className={`${th} text-right tabular-nums`}>{num(p.distributorsToDealers)}</td>
                    <td className={`${th} text-right tabular-nums`}>{num(p.toCustomers)}</td>
                    <td className={`${th} text-right tabular-nums`}>{money(p.value)}</td>
                  </tr>
                ))}
              </Table>
            )}
          </Panel>
        </>
      )}
      <Drill open={open} filter={filter} onClose={() => setOpen(null)} />
    </div>
  )
}

/** A figure that opens what is behind it (nothing to open when it is zero). */
function Figure({ f, onClick, label }: { f: Flow; onClick: () => void; label: string }) {
  if (!f.qty) return <span className="text-faint">—</span>
  return (
    <button type="button" onClick={onClick} className="text-right hover:text-accent" aria-label={label}>
      <span className="block font-bold tabular-nums">{units(f.qty)}</span>
      <span className="block text-xs text-dim">{money(f.value)} · {billsOf(f.bills)}{f.inTransit ? ` · ${num(f.inTransit)} on the way` : ''}</span>
    </button>
  )
}
function Held({ h, onClick, name }: { h: Holds; onClick: () => void; name: string }) {
  if (!h.onHand && !h.incoming) return <span className="text-faint">—</span>
  return (
    <button type="button" onClick={onClick} className="text-right hover:text-accent" aria-label={`Stock held by ${name}`}>
      <span className="block font-bold tabular-nums">{units(h.onHand)}</span>
      {(h.reserved > 0 || h.incoming > 0) && <span className="block text-xs text-dim">{[h.reserved && `${num(h.reserved)} kept for sales`, h.incoming && `${num(h.incoming)} coming`].filter(Boolean).join(' · ')}</span>}
    </button>
  )
}

function DistributorBlock({ d, onOpen, defaultOpen }: { d: DistRow; onOpen: (o: Open) => void; defaultOpen: boolean }) {
  const [shown, setShown] = useState(defaultOpen)
  return (
    <li>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 px-5 py-4">
        <button type="button" onClick={() => setShown((s) => !s)} className="flex min-w-[14rem] flex-1 items-center gap-2 text-left" aria-expanded={shown}>
          {shown ? <ChevronDown className="h-4 w-4 text-faint" /> : <ChevronRight className="h-4 w-4 text-faint" />}
          <span>
            <span className="block font-bold">{d.name} {d.status === 'disabled' && <Badge tone="neutral">Disabled</Badge>}</span>
            <span className="block text-xs text-dim">{[d.code, `${d.dealers.length} dealer${d.dealers.length === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}</span>
          </span>
        </button>
        <Col label="Bought from the company"><Figure f={d.fromCompany} label={`Company sales to ${d.name}`} onClick={() => onOpen({ kind: 'bills', sellerId: 'company', buyerId: d.id, title: `The company to ${d.name}` })} /></Col>
        <Col label="Sold to its dealers">
          {d.toDealers.qty ? (
            <span className="block text-right">
              <span className="block font-bold tabular-nums">{units(d.toDealers.qty)}</span>
              <span className="block text-xs text-dim">{money(d.toDealers.value)} · {billsOf(d.toDealers.bills)}</span>
            </span>
          ) : (
            <span className="text-faint">—</span>
          )}
        </Col>
        <Col label="Holds now"><Held h={d.holds} name={d.name} onClick={() => onOpen({ kind: 'stock', partnerId: d.id, title: `${d.name}: stock` })} /></Col>
      </div>
      {shown && (
        <div className="px-5 pb-5">
          {d.returnedToCompany > 0 && <p className="mb-2 text-xs text-dim">{units(d.returnedToCompany)} returned to the company in this period.</p>}
          {d.shortFromCompany > 0 && <p className="mb-2 text-xs text-dim">{units(d.shortFromCompany)} bought from the company did not arrive and were credited in this period.</p>}
          {d.dealers.length ? <DealerTable rows={d.dealers} distributorId={d.id} distributorName={d.name} onOpen={onOpen} /> : <p className="text-sm text-dim">No dealers under {d.name}.</p>}
        </div>
      )}
    </li>
  )
}
const Col = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div className="w-44 text-right">
    <p className="text-[11px] font-bold uppercase tracking-wider text-faint">{label}</p>
    <div className="mt-0.5 flex justify-end">{children}</div>
  </div>
)

function DealerTable({ rows, distributorId, distributorName, onOpen }: { rows: DealerRow[]; distributorId: string | null; distributorName?: string; onOpen: (o: Open) => void }) {
  return (
    <Table min={760} head={<tr><th className={th}>Dealer</th>{distributorId && <th className={`${th} text-right`}>From {distributorName}</th>}<th className={`${th} text-right`}>From the company</th><th className={`${th} text-right`}>To end customers</th><th className={`${th} text-right`}>Holds now</th></tr>}>
      {rows.map((r) => (
        <tr key={r.id} className="border-t border-line align-top">
          <td className={th}>
            <span className="font-semibold">{r.name}</span> {r.status === 'disabled' && <Badge tone="neutral">Disabled</Badge>}
            {r.code && <span className="block text-xs text-dim">{r.code}</span>}
            {r.returnedToDistributor > 0 && <span className="block text-xs text-dim">{units(r.returnedToDistributor)} returned</span>}
            {r.shortFromDistributor > 0 && <span className="block text-xs text-dim">{units(r.shortFromDistributor)} short from {distributorName || 'its distributor'}, credited</span>}
            {r.shortFromCompany > 0 && <span className="block text-xs text-dim">{units(r.shortFromCompany)} short from the company, credited</span>}
          </td>
          {distributorId && r.fromDistributor && <td className={`${th} text-right`}><Figure f={r.fromDistributor} label={`${distributorName} to ${r.name}`} onClick={() => onOpen({ kind: 'bills', sellerId: distributorId, buyerId: r.id, title: `${distributorName} to ${r.name}` })} /></td>}
          <td className={`${th} text-right`}><Figure f={r.fromCompany} label={`Company sales to ${r.name}`} onClick={() => onOpen({ kind: 'bills', sellerId: 'company', buyerId: r.id, title: `The company to ${r.name}` })} /></td>
          <td className={`${th} text-right`}><Figure f={r.toCustomers} label={`${r.name}'s sales to end customers`} onClick={() => onOpen({ kind: 'retail', dealerId: r.id, title: `${r.name} to end customers` })} /></td>
          <td className={`${th} text-right`}><Held h={r.holds} name={r.name} onClick={() => onOpen({ kind: 'stock', partnerId: r.id, title: `${r.name}: stock` })} /></td>
        </tr>
      ))}
    </Table>
  )
}

type Filter = { from: string; to: string; productId?: string; brand?: string; category?: string }

/** The bills, retail bills or stock behind a figure. */
function Drill({ open, filter, onClose }: { open: Open | null; filter: Filter; onClose: () => void }) {
  const scope = { productId: filter.productId, brand: filter.brand, category: filter.category }
  const path = !open ? '' : open.kind === 'bills'
    ? `/partners/downstream/bills${qs({ ...filter, sellerId: open.sellerId, buyerId: open.buyerId })}`
    : open.kind === 'retail' ? `/partners/downstream/retail${qs({ ...filter, dealerId: open.dealerId })}`
      : `/partners/downstream/stock/${open.partnerId}${qs(scope)}`
  const r = useQuery({ queryKey: ['partners', 'downstream', 'drill', path], queryFn: () => get<{ items: (Bill | Retail | StockRow)[] }>(path), enabled: !!open })
  return (
    <Dialog open={!!open} onOpenChange={(o) => !o && onClose()} title={open?.title || ''} description={open?.kind === 'stock' ? 'What it holds now, with the serial numbers in its stock.' : `${fmtDate(`${filter.from}T12:00:00+05:30`)} – ${fmtDate(`${filter.to}T12:00:00+05:30`)}`} className="max-w-3xl"
      footer={<Button variant="secondary" onClick={onClose}>Close</Button>}>
      {r.isError ? <ErrorState error={r.error} onRetry={() => r.refetch()} /> : !r.data ? <SkeletonRows rows={4} /> : !r.data.items.length ? <Empty title="Nothing here" /> : (
        <div className="max-h-[60vh] space-y-3 overflow-y-auto">
          {open?.kind === 'stock' ? <StockList rows={r.data.items as StockRow[]} /> : open?.kind === 'retail' ? (r.data.items as Retail[]).map((x) => <BillCard key={x.id} number={x.number} date={x.date} who={[x.customer.name, x.customer.phone].filter(Boolean).join(' · ')} lines={x.lines} total={x.totals.grandTotal} money={`Paid ${money(x.paid)} by ${x.mode}${x.due ? ` · ${money(x.due)} due` : ''}`} />) : (r.data.items as Bill[]).map((x) => (
            <BillCard key={x.id} number={x.number} date={x.date} state={x.state} lines={x.lines} total={x.totals.grandTotal} coupon={x.coupon}
              money={[`Paid ${money(x.paid)}`, x.credited ? `credited ${money(x.credited)}` : '', x.due ? `${money(x.due)} due` : 'settled'].filter(Boolean).join(' · ')} />
          ))}
        </div>
      )}
    </Dialog>
  )
}

function BillCard({ number, date, state, who, lines, total, coupon, money: paid }: { number: string; date: string; state?: string; who?: string; lines: BillLine[]; total: number; coupon?: { code: string; discount: number } | null; money: string }) {
  return (
    <div className="rounded-xl border border-line p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-bold">{number}</span>
        <span className="text-xs text-dim">{fmtDate(date)}</span>
        {state && <StateBadge s={state} />}
        {who && <span className="text-xs text-dim">{who}</span>}
        <span className="flex-1" />
        <span className="font-bold tabular-nums">{money(total)}</span>
      </div>
      <ul className="mt-2 space-y-1 text-[13px]">
        {lines.map((l, i) => (
          <li key={`${l.productId}-${i}`} className="flex flex-wrap gap-x-3">
            <span className="min-w-[12rem] flex-1">{l.name}{l.priceList && <span className="text-xs text-dim"> · {l.priceList}</span>}</span>
            <span className="tabular-nums">{num(l.qty)} × {money(l.rate)}{l.discount ? ` − ${money(l.discount)}` : ''}</span>
            <span className="w-28 text-right tabular-nums">{money(l.taxable)}</span>
            {l.serials.length > 0 && <span className="w-full text-xs text-dim">Serials: {l.serials.join(', ')}</span>}
          </li>
        ))}
      </ul>
      <p className={cn('mt-2 text-xs text-dim')}>{paid}{coupon ? ` · coupon ${coupon.code} (−${money(coupon.discount)})` : ''} · line values before GST</p>
    </div>
  )
}

function StockList({ rows }: { rows: StockRow[] }) {
  return (
    <Table min={520} head={<tr><th className={th}>Product</th><th className={`${th} text-right`}>Balance</th><th className={`${th} text-right`}>Kept for sales</th><th className={`${th} text-right`}>Available</th><th className={`${th} text-right`}>Coming</th><th className={th}>Status</th></tr>}>
      {rows.map((s) => (
        <tr key={s.productId} className="border-t border-line align-top">
          <td className={th}>
            <span className="font-semibold">{s.name}</span>
            {s.serials.length > 0 && <span className="block text-xs text-dim">{s.serials.slice(0, 30).join(', ')}{s.serials.length > 30 ? ` and ${s.serials.length - 30} more` : ''}</span>}
          </td>
          <td className={`${th} text-right tabular-nums`}>{num(s.onHand)}</td>
          <td className={`${th} text-right tabular-nums`}>{num(s.reserved)}</td>
          <td className={cn(th, 'text-right font-bold tabular-nums', levelText(s.level))}>{num(s.available)}</td>
          <td className={`${th} text-right tabular-nums`}>{num(s.incoming)}</td>
          <td className={th}><LevelBadge level={s.level} showOk /></td>
        </tr>
      ))}
    </Table>
  )
}
