import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { get, post, qs } from '@/lib/api'
import { fmtDateTime } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Select } from '@/components/ui/form'
import { Empty, ErrorState, PageHeader, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { Table, money, th } from '@/features/portal/ui'
import { ProductSearch, staffProducts, type Pick, type Quoted } from '@/features/partners/trade'
import { ListEditor, ListSummary } from './ListEditor'
import type { ListState, PartnerChoice, PriceList } from './types'

type Owner = 'company' | 'network' | ''
const LIMIT = 25

/**
 * Partner prices (/pricing, docs/CHANNEL_NETWORK_PLAN.md H1; the brief's 6.3): the company's price
 * lists for distributors, for dealers buying from it and for single partners, with quantity slabs and
 * campaigns, and the distributors' own dealer prices (seen, not changed). pricing.view sees them,
 * pricing.manage changes the company's. A price can be checked for any partner.
 */
export default function PricingPage() {
  const can = useCan()
  const [tab, setTab] = useState<'lists' | 'check'>('lists')
  const partners = useQuery({ queryKey: ['pricing', 'partners'], queryFn: () => get<{ items: PartnerChoice[] }>('/pricing/partners'), staleTime: 5 * 60_000 })
  return (
    <div className="page-in">
      <PageHeader
        kicker="Billing"
        title="Partner prices"
        subtitle="Prices for distributors, for dealers and for single partners, with quantity slabs and campaigns. A sale to a partner takes the lowest price that applies, and says which list it came from."
      />
      <Segmented label="Partner prices" className="mb-4" value={tab} onChange={setTab} options={[{ value: 'lists', label: 'Price lists' }, { value: 'check', label: 'Check a price' }]} />
      {tab === 'lists' ? <Lists partners={partners.data?.items || []} canManage={can('pricing.manage')} /> : <CheckPrice partners={partners.data?.items || []} />}
    </div>
  )
}

function Lists({ partners, canManage }: { partners: PartnerChoice[]; canManage: boolean }) {
  const [owner, setOwner] = useState<Owner>('company')
  const [state, setState] = useState<ListState | ''>('')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const [open, setOpen] = useState<{ id: string | null; readOnly: boolean } | null>(null)
  const r = useQuery({
    queryKey: ['pricing', 'lists', owner, state, q, page],
    queryFn: () => get<{ items: PriceList[]; total: number; page: number; limit: number }>(`/pricing/lists${qs({ owner: owner || undefined, state: state || undefined, q: q.trim() || undefined, page, limit: LIMIT })}`),
    placeholderData: keepPreviousData,
  })
  return (
    <>
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <Segmented<Owner> label="Whose" value={owner} onChange={(v) => { setOwner(v); setPage(1) }} options={[{ value: 'company', label: 'The company’s' }, { value: 'network', label: 'Distributors’ own' }, { value: '', label: 'All' }]} />
        <Field label="State" className="w-40">
          <Select value={state} onChange={(e) => { setState(e.target.value as ListState | ''); setPage(1) }}>
            <option value="">Any</option>
            <option value="on">In use</option>
            <option value="scheduled">Starts later</option>
            <option value="ended">Ended</option>
            <option value="off">Off</option>
          </Select>
        </Field>
        <Field label="Search" className="w-56"><Input value={q} onChange={(e) => { setQ(e.target.value); setPage(1) }} placeholder="List name" /></Field>
        <span className="flex-1" />
        {canManage && <Button onClick={() => setOpen({ id: null, readOnly: false })}><Plus className="h-4 w-4" />New price list</Button>}
      </div>
      <Panel pad={false}>
        {r.error ? <ErrorState error={r.error} onRetry={r.refetch} /> : !r.data ? <SkeletonRows /> : !r.data.items.length ? (
          <Empty title={owner === 'network' ? 'No distributor has its own prices yet' : 'No price list yet'}>
            {owner === 'network' ? 'Distributors add their dealer prices in their portal.' : 'Without a list, sales to partners take the product’s list price.'}
          </Empty>
        ) : (
          <Table
            min={720}
            head={<tr><th className={th}>List</th><th className={th}>Whose</th><th className={th}>Last changed</th><th className={th} /></tr>}
          >
            {r.data.items.map((l) => {
              const mine = !l.owner
              return (
                <tr key={l.id} className="border-t border-line">
                  <td className={th}><ListSummary l={l} /></td>
                  <td className={`${th} text-dim`}>{l.owner ? l.owner.name : 'The company'}</td>
                  <td className={`${th} text-xs text-dim`}>{fmtDateTime(l.updatedAt)}{l.updatedByName ? ` · ${l.updatedByName}` : ''}</td>
                  <td className={`${th} text-right`}>
                    <Button size="sm" variant="secondary" onClick={() => setOpen({ id: l.id, readOnly: !mine || !canManage })}>{mine && canManage ? 'Change' : 'Open'}</Button>
                  </td>
                </tr>
              )
            })}
          </Table>
        )}
      </Panel>
      {r.data && <Pagination page={r.data.page} pages={Math.ceil(r.data.total / r.data.limit) || 1} total={r.data.total} onPage={setPage} />}
      <ListEditor base="/pricing" id={open?.id || null} open={!!open} readOnly={open?.readOnly} onClose={() => setOpen(null)} partners={partners} search={staffProducts} />
    </>
  )
}

/** What a partner pays for a product and quantity: from the company, or from its distributor. */
function CheckPrice({ partners }: { partners: PartnerChoice[] }) {
  const [sellerId, setSellerId] = useState('')
  const [buyerId, setBuyerId] = useState('')
  const [product, setProduct] = useState<Pick | null>(null)
  const [qty, setQty] = useState('1')
  const distributors = partners.filter((p) => p.kind === 'distributor')
  const buyers = sellerId ? partners.filter((p) => p.kind === 'dealer') : partners
  const r = useQuery({
    queryKey: ['price-quote', 'check', sellerId, buyerId, product?.id, qty],
    queryFn: () => post<{ buyer: { name: string }; lines: Quoted[] }>('/pricing/quote', { ...(sellerId ? { sellerId } : {}), buyerId, lines: [{ productId: product!.id, qty: Math.max(1, Number(qty) || 1) }] }),
    enabled: !!buyerId && !!product,
    retry: false,
  })
  const line = r.data?.lines[0]
  return (
    <Panel>
      <div className="grid gap-3 md:grid-cols-2">
        <Field label="Seller">
          <Select value={sellerId} onChange={(e) => { setSellerId(e.target.value); setBuyerId('') }}>
            <option value="">The company</option>
            {distributors.map((d) => <option key={d.id} value={d.id}>{d.name} (its own dealer prices)</option>)}
          </Select>
        </Field>
        <Field label="Buyer">
          <Select value={buyerId} onChange={(e) => setBuyerId(e.target.value)}>
            <option value="">Choose…</option>
            {buyers.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.kind === 'distributor' ? 'Distributor' : 'Dealer'}</option>)}
          </Select>
        </Field>
        <Field label="Product">
          {product ? (
            <div className="flex items-center gap-2"><b className="truncate text-[13.5px]">{product.name}</b><Button size="sm" variant="ghost" onClick={() => setProduct(null)}>Change</Button></div>
          ) : <ProductSearch search={staffProducts} onPick={setProduct} />}
        </Field>
        <Field label="Quantity"><Input inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/[^0-9]/g, '').slice(0, 7))} /></Field>
      </div>
      <div className="mt-4 rounded-xl border border-line bg-s2 p-4 text-[13.5px]" aria-live="polite">
        {!buyerId || !product ? <p className="text-dim">Pick a buyer and a product.</p> : r.error ? <ErrorState error={r.error} /> : !line ? <SkeletonRows rows={1} /> : (
          <>
            <p><span className="text-dim">{r.data!.buyer.name} pays, before GST: </span><b className="text-lg tabular-nums">{money(line.price ?? line.listPrice)}</b> each</p>
            <p className="mt-1 text-xs text-dim">
              {line.list ? `From ${line.list.name}${line.list.kind === 'campaign' && line.list.to ? `, a campaign until ${line.list.to}` : ''}. List price ${money(line.listPrice)}.` : sellerId ? 'The distributor has no price for this: it types its own on the sale.' : 'No list applies: the product’s list price.'}
            </p>
          </>
        )}
      </div>
    </Panel>
  )
}
