import { useEffect, useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Search } from 'lucide-react'
import { get, patch, qs } from '@/lib/api'
import { cn, fmtDate, fmtYmd } from '@/lib/utils'
import { Input, Segmented } from '@/components/ui/form'
import { Badge, Empty, ErrorState, PageHeader, Pagination, SkeletonRows } from '@/components/ui/misc'
import { Table, WarrantyBadge, money, th, usePage, useTab, type List, type Warranty } from '../ui'

const TABS = ['stock', 'units', 'catalog'] as const
type StockRow = { productId: string; name: string; onHand: number; reserved: number; available: number; incoming: number; lowAt: number; low: boolean; serials: number }
type Unit = { serial: string; name: string; status: string; receivedAt: string | null; soldAt: string | null; warranty: Warranty; customer: string }
/** One supplier's price to this partner (phase H1): the company's, and a dealer's distributor's; tiers: lower prices from larger quantities. */
type Offer = { from: 'company' | 'distributor'; supplier: string; price: number; list: string | null; until: string | null; tiers: { minQty: number; price: number }[] }
type CatalogItem = { id: string; name: string; sku: string; hsn: string; unit: string; price: number; gstRate: number; brand: string; category: string; barcode: string; available: number; prices?: Offer[] }

const UNIT: Record<string, [string, 'ok' | 'warn' | 'info' | 'neutral' | 'bad']> = {
  in_stock: ['In stock', 'ok'],
  in_transit: ['On the way out', 'warn'],
  with_service: ['With service', 'info'],
  sold: ['Sold', 'neutral'],
  replaced: ['Replaced', 'neutral'],
  returned: ['Returned', 'neutral'],
}

function useDebounced(v: string, ms = 300) {
  const [d, setD] = useState(v)
  useEffect(() => {
    const t = setTimeout(() => setD(v.trim()), ms)
    return () => clearTimeout(t)
  }, [v, ms])
  return d
}

function SearchInput({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <div className="relative min-w-56 flex-1">
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
      <Input className="pl-9" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder} />
    </div>
  )
}

/** The partner's stock: quantities by product, its serial-numbered units, and the company's catalogue. */
export function TradeStock() {
  const [tab, setTab] = useTab(TABS, 'stock')
  return (
    <div className="page-in">
      <PageHeader kicker="Partner portal" title="Stock" subtitle="What you have, what is on the way, and each serial-numbered unit with its warranty." />
      <Segmented className="mb-4" label="Stock" value={tab} onChange={setTab} options={[{ value: 'stock', label: 'My stock' }, { value: 'units', label: 'Serial numbers' }, { value: 'catalog', label: 'Catalogue' }]} />
      {tab === 'stock' ? <StockList /> : tab === 'units' ? <Units /> : <Catalog />}
    </div>
  )
}

function LowAt({ row }: { row: StockRow }) {
  const qc = useQueryClient()
  const [v, setV] = useState(String(row.lowAt || ''))
  useEffect(() => setV(String(row.lowAt || '')), [row.lowAt])
  const m = useMutation({
    mutationFn: () => patch(`/portal/trade/stock/${row.productId}`, { lowAt: Number(v || 0) }),
    onSuccess: () => {
      toast.success(Number(v) ? `You will be told when ${row.name} is down to ${v}` : `No low-stock alert for ${row.name}`)
      qc.invalidateQueries({ queryKey: ['portal', 'trade'] })
    },
    onError: (e) => toast.error((e as Error).message),
  })
  return (
    <Input
      className="h-8 w-20 text-right"
      inputMode="numeric"
      value={v}
      placeholder="—"
      onChange={(e) => setV(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
      onBlur={() => Number(v || 0) !== row.lowAt && m.mutate()}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      aria-label={`Low-stock level of ${row.name}`}
    />
  )
}

function StockList() {
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<'all' | 'in' | 'low'>('all')
  const dq = useDebounced(q)
  const r = useQuery({ queryKey: ['portal', 'trade', 'stock', dq, filter], queryFn: () => get<{ items: StockRow[] }>(`/portal/trade/stock${qs({ q: dq || undefined, filter: filter === 'all' ? undefined : filter })}`), placeholderData: keepPreviousData })
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Segmented label="Show" value={filter} onChange={setFilter} options={[{ value: 'all', label: 'All' }, { value: 'in', label: 'In stock' }, { value: 'low', label: 'Running low' }]} />
        <SearchInput value={q} onChange={setQ} placeholder="Search a product" />
      </div>
      {r.error ? <ErrorState error={r.error} onRetry={r.refetch} /> : !r.data ? <SkeletonRows /> : !r.data.items.length ? <Empty title="No stock here">Stock comes in when you receive a shipment.</Empty> : (
        <Table
          min={720}
          head={
            <tr>
              <th className={th}>Product</th>
              <th className={`${th} text-right`}>In hand</th>
              <th className={`${th} text-right`}>Kept for sales</th>
              <th className={`${th} text-right`}>Available</th>
              <th className={`${th} text-right`}>On the way</th>
              <th className={`${th} text-right`}>Tell me at</th>
            </tr>
          }
        >
          {r.data.items.map((s) => (
            <tr key={s.productId} className="border-t border-line">
              <td className={th}>
                <b>{s.name}</b> {s.low && <Badge tone="warn">Low</Badge>}
                {s.serials > 0 && <span className="block text-xs text-faint">{s.serials} with serial numbers</span>}
              </td>
              <td className={`${th} text-right tabular-nums`}>{s.onHand}</td>
              <td className={`${th} text-right tabular-nums text-dim`}>{s.reserved || '—'}</td>
              <td className={cn(th, 'text-right font-bold tabular-nums', s.low && 'text-warn')}>{s.available}</td>
              <td className={`${th} text-right tabular-nums text-dim`}>{s.incoming || '—'}</td>
              <td className={`${th} text-right`}>
                <div className="flex justify-end">
                  <LowAt row={s} />
                </div>
              </td>
            </tr>
          ))}
        </Table>
      )}
    </>
  )
}

function Units() {
  const { page, setPage } = usePage()
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('')
  const dq = useDebounced(q)
  const r = useQuery({ queryKey: ['portal', 'trade', 'units', dq, status, page], queryFn: () => get<List<Unit>>(`/portal/trade/units${qs({ q: dq || undefined, status: status || undefined, page, limit: 50 })}`), placeholderData: keepPreviousData })
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Segmented label="Units" value={status || 'now'} onChange={(v) => { setStatus(v === 'now' ? '' : v); setPage(1) }} options={[{ value: 'now', label: 'With me' }, { value: 'in_stock', label: 'In stock' }, { value: 'sold', label: 'Sold' }, { value: 'with_service', label: 'With service' }]} />
        <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1) }} placeholder="Serial number starts with…" />
      </div>
      {r.error ? <ErrorState error={r.error} onRetry={r.refetch} /> : !r.data ? <SkeletonRows /> : !r.data.items.length ? <Empty title="No units here" /> : (
        <>
          <Table
            min={720}
            head={
              <tr>
                <th className={th}>Serial no.</th>
                <th className={th}>Product</th>
                <th className={th}>Status</th>
                <th className={th}>Received</th>
                <th className={th}>Warranty</th>
              </tr>
            }
          >
            {r.data.items.map((u) => (
              <tr key={u.serial} className="border-t border-line">
                <td className={`${th} font-mono text-[12.5px] font-bold`}>{u.serial}</td>
                <td className={th}>
                  {u.name}
                  {u.customer && <span className="block text-xs text-dim">Sold to {u.customer}</span>}
                </td>
                <td className={th}>
                  <Badge tone={UNIT[u.status]?.[1] || 'neutral'}>{UNIT[u.status]?.[0] || u.status}</Badge>
                </td>
                <td className={`${th} text-dim`}>{u.receivedAt ? fmtDate(u.receivedAt) : '—'}</td>
                <td className={th}>
                  <WarrantyBadge w={u.warranty} />
                </td>
              </tr>
            ))}
          </Table>
          <Pagination page={page} pages={Math.ceil(r.data.total / r.data.limit)} total={r.data.total} onPage={setPage} />
        </>
      )}
    </>
  )
}

/** The partner's own price from each supplier, with the list it comes from and its quantity slabs. */
function Offers({ offers }: { offers: Offer[] }) {
  if (!offers.length) return <span className="text-faint">—</span>
  const many = offers.length > 1
  return (
    <ul className="grid gap-1">
      {offers.map((o) => (
        <li key={o.from} className="text-[13px]">
          {many && <span className="text-xs text-dim">{o.from === 'company' ? 'From the company' : `From ${o.supplier}`}: </span>}
          <b className="tabular-nums">{money(o.price)}</b>
          {o.list && <span className="text-xs text-faint"> · {o.list}{o.until ? ` until ${fmtYmd(o.until)}` : ''}</span>}
          {o.tiers.length > 0 && <span className="block text-xs text-dim">{o.tiers.map((t) => `${t.minQty}+ at ${money(t.price)}`).join(' · ')}</span>}
        </li>
      ))}
    </ul>
  )
}

function Catalog() {
  const { page, setPage } = usePage()
  const [q, setQ] = useState('')
  const dq = useDebounced(q)
  const r = useQuery({ queryKey: ['portal', 'trade', 'catalog', dq, page], queryFn: () => get<List<CatalogItem>>(`/portal/trade/catalog${qs({ q: dq || undefined, page, limit: 50 })}`), placeholderData: keepPreviousData })
  return (
    <>
      <div className="mb-3 flex">
        <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1) }} placeholder="Search name, SKU, barcode, brand or category" />
      </div>
      {r.error ? <ErrorState error={r.error} onRetry={r.refetch} /> : !r.data ? <SkeletonRows /> : !r.data.items.length ? <Empty title="No product found" /> : (
        <>
          <Table
            min={820}
            stack
            head={
              <tr>
                <th className={th}>Product</th>
                <th className={th}>Brand / category</th>
                <th className={`${th} text-right`}>List price</th>
                <th className={th}>Your price</th>
                <th className={`${th} text-right`}>GST</th>
                <th className={`${th} text-right`}>With you</th>
              </tr>
            }
          >
            {r.data.items.map((p) => (
              <tr key={p.id} className="border-t border-line">
                <td className={th}>
                  <b>{p.name}</b>
                  <span className="block text-xs text-faint">{[p.sku, p.hsn && `HSN ${p.hsn}`].filter(Boolean).join(' · ')}</span>
                  {p.barcode && <span className="block text-xs text-faint">Barcode {p.barcode}</span>}
                </td>
                <td className={`${th} text-dim`} data-label="Brand / category">{[p.brand, p.category].filter(Boolean).join(' · ') || '—'}</td>
                <td className={`${th} text-right tabular-nums`} data-label="List price">{money(p.price)}</td>
                <td className={th} data-label="Your price"><Offers offers={p.prices || []} /></td>
                <td className={`${th} text-right tabular-nums`} data-label="GST">{p.gstRate}%</td>
                <td className={`${th} text-right tabular-nums ${p.available > 0 ? 'font-bold text-ok' : 'text-faint'}`} data-label="With you">{p.available}</td>
              </tr>
            ))}
          </Table>
          <Pagination page={page} pages={Math.ceil(r.data.total / r.data.limit)} total={r.data.total} onPage={setPage} />
        </>
      )}
    </>
  )
}
