import { useEffect, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Award, Camera, Minus, Package, Plus, RotateCcw, Search, ShoppingCart, Trash2 } from 'lucide-react'
import { get, post, qs } from '@/lib/api'
import { cn } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Select, Textarea } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, PageHeader, Pagination, SkeletonRows } from '@/components/ui/misc'
import { CameraScan, cameraScans } from '@/features/billing/tabs/Receipts'
import type { OrderV } from '@/features/partners/trade'
import { Back, Can, money, usePage, usePortalCan } from '../ui'
import { usePortalCoupons } from './RewardCoupons'
import { unitPrice, useCartLines, useCarts, type Offer } from './cart'

/**
 * The first page of a distributor's or dealer's login: the products on sale, at its own prices, with a cart
 * that sends an order. Everything comes from /portal/trade/catalog, which never carries a purchase cost,
 * a vendor or another partner's price.
 */
type Product = {
  id: string; name: string; sku: string; unit: string; gstRate: number; brand: string; category: string; barcode: string
  available: number; points: number; photo: string | null; isNew: boolean; companyStock: 'in' | 'out' | null; prices: Offer[]
}
type Detail = Product & { hsn: string; description: string; specs: { name: string; value: string }[] }
type Catalog = { items: Product[]; categories: string[]; brands: string[]; total: number; limit: number }

const catalogue = (params: Record<string, unknown>) => ({
  queryKey: ['portal', 'trade', 'catalog', params],
  queryFn: () => get<Catalog>(`/portal/trade/catalog${qs(params)}`),
  placeholderData: keepPreviousData,
})
const useUser = () => useAuth((s) => s.profile?.user.id || '')

/** The lowest of the partner's own offers, for the card. */
const best = (p: Product) => p.prices.reduce<Offer | undefined>((a, o) => (o.price != null && (a?.price == null || o.price < a.price) ? o : a), undefined)

function useAdd() {
  const user = useUser()
  const add = useCarts((s) => s.add)
  return (p: Product, qty = 1) => {
    const ok = add(user, { id: p.id, name: p.name, unit: p.unit, gstRate: p.gstRate, qty, prices: p.prices })
    if (ok) toast.success(`${p.name} added to your cart`, { id: 'cart-add' })
    else toast.error('A cart holds up to 100 products. Send this order first.')
  }
}

function Picture({ src, className }: { src: string | null; className?: string }) {
  return src ? (
    <img src={src} alt="" loading="lazy" className={cn('w-full rounded-xl bg-white object-contain', className)} />
  ) : (
    <span className={cn('grid w-full place-items-center rounded-xl bg-s2 text-faint', className)}>
      <Package className="h-8 w-8" aria-hidden />
    </span>
  )
}

const Badges = ({ p }: { p: Product }) => (
  <span className="flex flex-wrap gap-1">
    {p.isNew && <Badge tone="info">New</Badge>}
    {p.points > 0 && <Badge tone="warn">Earn about {p.points.toLocaleString('en-IN')} pts</Badge>}
    {p.companyStock === 'out' && <Badge tone="bad">Out of stock</Badge>}
    {p.available > 0 && <Badge tone="ok">You have {p.available}</Badge>}
  </span>
)

function Card({ p }: { p: Product }) {
  const add = useAdd()
  const o = best(p)
  return (
    <li className="flex min-w-0 flex-col gap-2 rounded-panel border border-card-line bg-surface p-2.5 shadow-panel">
      <Link to={`/portal/products/${p.id}`} className="press flex min-w-0 flex-1 flex-col gap-1.5">
        <Picture src={p.photo} className="aspect-square" />
        <b className="line-clamp-2 text-[13.5px] leading-snug [overflow-wrap:anywhere]">{p.name}</b>
        <span className="truncate text-xs text-faint">{[p.brand, p.sku].filter(Boolean).join(' · ') || p.category}</span>
        <Badges p={p} />
        <span className="mt-auto">
          <span className="text-[16px] font-extrabold tabular-nums">{o ? money(o.price) : 'Ask for price'}</span>
          <span className="block text-[11px] text-faint">+ {p.gstRate}% GST{o?.from === 'distributor' ? ` · from ${o.supplier}` : ''}</span>
        </span>
      </Link>
      <Can perm="buying.manage">
        <Button size="sm" variant="secondary" onClick={() => add(p)} aria-label={`Add ${p.name} to cart`}>
          <Plus className="h-4 w-4" /> Add
        </Button>
      </Can>
    </li>
  )
}

const Grid = ({ items }: { items: Product[] }) => (
  <ul className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-6">
    {items.map((p) => (
      <Card key={p.id} p={p} />
    ))}
  </ul>
)

const chip = 'press shrink-0 whitespace-nowrap rounded-full border px-3.5 py-1.5 text-[12.5px] font-bold'

export function TradeShop() {
  const can = usePortalCan()
  const [sp, setSp] = useSearchParams()
  const { page, setPage } = usePage()
  const term = sp.get('q') || ''
  const category = sp.get('category') || ''
  const brand = sp.get('brand') || ''
  const fresh = sp.get('new') === '1'
  const [text, setText] = useState(term)
  const [camera, setCamera] = useState(false)
  const set = (k: string, v: string) =>
    setSp(
      (s) => {
        if (v) s.set(k, v)
        else s.delete(k)
        s.delete('page')
        return s
      },
      { replace: true },
    )
  useEffect(() => {
    if (text.trim() === term) return
    const t = window.setTimeout(() => set('q', text.trim()), 350)
    return () => window.clearTimeout(t)
  }, [text])
  const browsing = !term && !category && !brand && !fresh && page === 1
  const list = useQuery(catalogue({ q: term, category, brand, fresh: fresh ? '1' : '', page, limit: 24 }))
  const arrivals = useQuery({ ...catalogue({ fresh: '1', sort: 'new', limit: 6 }), enabled: browsing })
  const d = list.data
  return (
    <div className="page-in pb-16">
      <PageHeader
        kicker="Partner portal"
        title="Products"
        subtitle="Search, scan or browse, then send your order."
        actions={
          <>
            <Link to="/portal/buying?tab=orders" className="press inline-flex items-center gap-1.5 rounded-full border border-line px-3.5 py-2 text-[12.5px] font-bold">
              <RotateCcw className="h-4 w-4" /> My orders
            </Link>
            {can('rewards.view') && (
              <Link to="/portal/rewards" className="press inline-flex items-center gap-1.5 rounded-full border border-line px-3.5 py-2 text-[12.5px] font-bold">
                <Award className="h-4 w-4" /> Rewards, coupons and gifts
              </Link>
            )}
          </>
        }
      />
      <div className="mb-3 flex gap-2">
        <label className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
          <Input className="pl-9" type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Name, model, brand or barcode" aria-label="Search products" maxLength={100} />
        </label>
        {cameraScans() && (
          <Button variant="secondary" onClick={() => setCamera((c) => !c)} aria-label="Scan a barcode">
            <Camera className="h-4 w-4" /> <span className="max-sm:hidden">Scan</span>
          </Button>
        )}
      </div>
      {camera && (
        <div className="mb-3 max-w-md">
          <CameraScan onCode={(c) => { setText(c); set('q', c); setCamera(false) }} onClose={() => setCamera(false)} />
        </div>
      )}
      {d && (
        <div className="mb-4 flex gap-2 max-sm:flex-col-reverse sm:items-center">
          <div className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto pb-1 [scrollbar-width:thin]" role="group" aria-label="Categories">
            <button type="button" aria-pressed={fresh} onClick={() => set('new', fresh ? '' : '1')} className={cn(chip, fresh ? 'border-accent bg-accent text-accent-fg' : 'border-line')}>
              New arrivals
            </button>
            {d.categories.map((c) => (
              <button key={c} type="button" aria-pressed={category === c} onClick={() => set('category', category === c ? '' : c)} className={cn(chip, category === c ? 'border-accent bg-accent text-accent-fg' : 'border-line')}>
                {c}
              </button>
            ))}
          </div>
          {d.brands.length > 0 && (
            <Select className="shrink-0 sm:w-36" value={brand} onChange={(e) => set('brand', e.target.value)} aria-label="Brand">
              <option value="">All brands</option>
              {d.brands.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </Select>
          )}
        </div>
      )}
      {browsing && !!arrivals.data?.items.length && !!d && d.total > arrivals.data.items.length && (
        <section className="mb-6">
          <h2 className="mb-2 text-[15px] font-extrabold">New arrivals</h2>
          <Grid items={arrivals.data.items} />
          <h2 className="mt-6 text-[15px] font-extrabold">All products</h2>
        </section>
      )}
      {list.error ? (
        <ErrorState error={list.error} onRetry={list.refetch} />
      ) : !d ? (
        <SkeletonRows />
      ) : !d.items.length ? (
        <Empty title={browsing ? 'No products yet' : 'Nothing matches'}>{browsing ? 'Products appear here when the company adds them.' : 'Try another word, or clear the category and brand.'}</Empty>
      ) : (
        <>
          <Grid items={d.items} />
          <Pagination page={page} pages={Math.ceil(d.total / d.limit)} total={d.total} onPage={setPage} />
        </>
      )}
      <Cart />
    </div>
  )
}

export function TradeProductPage() {
  const { id = '' } = useParams()
  const add = useAdd()
  const [qty, setQty] = useState(1)
  const q = useQuery({ queryKey: ['portal', 'trade', 'catalog', 'one', id], queryFn: () => get<Detail>(`/portal/trade/catalog/${id}`) })
  const p = q.data
  return (
    <div className="page-in pb-16">
      <Back to="/portal">Products</Back>
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !p ? (
        <SkeletonRows />
      ) : (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,420px)_minmax(0,1fr)]">
          <Picture src={p.photo} className="aspect-square max-h-[420px]" />
          <div className="min-w-0 space-y-4">
            <div>
              <h1 className="text-[24px] font-extrabold leading-tight [overflow-wrap:anywhere]">{p.name}</h1>
              <p className="mt-1 text-[13px] text-dim">{[p.brand, p.category, p.sku && `Model ${p.sku}`, p.hsn && `HSN ${p.hsn}`].filter(Boolean).join(' · ')}</p>
              <div className="mt-2">
                <Badges p={p} />
              </div>
            </div>
            <ul className="grid gap-2 sm:grid-cols-2">
              {p.prices.map((o) => (
                <li key={o.from} className="rounded-panel border border-card-line bg-surface px-4 py-3 shadow-panel">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-faint [overflow-wrap:anywhere]">Your price from {o.supplier}</p>
                  <p className="text-[22px] font-extrabold tabular-nums">{o.price != null ? money(o.price) : 'Ask for price'}</p>
                  <p className="text-xs text-dim">per {p.unit}, + {p.gstRate}% GST</p>
                  {o.tiers.map((t) => (
                    <p key={t.minQty} className="text-xs font-semibold text-ok">
                      {t.minQty} or more: {money(t.price)} each
                    </p>
                  ))}
                </li>
              ))}
            </ul>
            <Can perm="buying.manage">
              <div className="flex flex-wrap items-center gap-3">
                <Stepper qty={qty} onChange={setQty} label={p.name} />
                <Button onClick={() => add(p, qty)}>
                  <ShoppingCart className="h-4 w-4" /> Add to cart
                </Button>
              </div>
            </Can>
            {p.description && (
              <section>
                <h2 className="text-[15px] font-extrabold">About this product</h2>
                <p className="mt-1 whitespace-pre-line text-[13.5px] text-dim [overflow-wrap:anywhere]">{p.description}</p>
              </section>
            )}
            {p.specs.length > 0 && (
              <section>
                <h2 className="mb-1 text-[15px] font-extrabold">Specifications</h2>
                <dl className="divide-y divide-line rounded-panel border border-card-line bg-surface px-4 shadow-panel">
                  {p.specs.map((s, i) => (
                    <div key={i} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-3 py-2 text-[13px] [overflow-wrap:anywhere]">
                      <dt className="text-dim">{s.name}</dt>
                      <dd className="font-semibold">{s.value}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            )}
          </div>
        </div>
      )}
      <Cart />
    </div>
  )
}

function Stepper({ qty, onChange, label }: { qty: number; onChange: (n: number) => void; label: string }) {
  const fit = (n: number) => onChange(Math.min(10_000, Math.max(1, Math.floor(n) || 1)))
  return (
    <span className="inline-flex items-center gap-1">
      <Button size="sm" variant="secondary" onClick={() => fit(qty - 1)} disabled={qty <= 1} aria-label={`One fewer of ${label}`}>
        <Minus className="h-4 w-4" />
      </Button>
      <Input className="w-20 text-center" type="number" inputMode="numeric" min={1} max={10000} value={qty} onChange={(e) => fit(Number(e.target.value))} aria-label={`Quantity of ${label}`} />
      <Button size="sm" variant="secondary" onClick={() => fit(qty + 1)} aria-label={`One more of ${label}`}>
        <Plus className="h-4 w-4" />
      </Button>
    </span>
  )
}

/** The cart button and its order sheet. A distributor orders from the company; a dealer may pick its distributor. */
function Cart() {
  const user = useUser()
  const lines = useCartLines(user)
  const { setQty, remove, clear } = useCarts()
  const can = usePortalCan()
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const [seller, setSeller] = useState('company')
  const [note, setNote] = useState('')
  const [coupon, setCoupon] = useState('')
  const sup = useQuery({ queryKey: ['portal', 'trade', 'suppliers'], queryFn: () => get<{ items: { id: string; name: string; assigned?: boolean }[] }>('/portal/trade/suppliers'), enabled: open })
  const mine = usePortalCoupons(open && can('rewards.view'))
  const sellers = (sup.data?.items || []).filter((x) => x.id === 'company' || x.assigned !== false)
  const from = seller === 'company' ? 'company' : 'distributor'
  const usable = (mine.data?.coupons || []).filter((c) => c.state === 'active' && !c.lockedTo && (seller === 'company' ? c.withCompany : !!c.withDistributor))
  const code = usable.some((c) => c.code === coupon) ? coupon : ''
  const priced = lines.map((l) => ({ ...l, unitAt: unitPrice(l.prices.find((o) => o.from === from), l.qty) }))
  const total = priced.reduce((a, l) => a + (l.unitAt || 0) * l.qty, 0)
  const unpriced = priced.some((l) => l.unitAt == null)
  const send = useMutation({
    mutationFn: () => post<OrderV>('/portal/trade/orders', { ...(seller !== 'company' ? { sellerId: seller } : {}), lines: lines.map((l) => ({ productId: l.id, qty: l.qty })), note: note || undefined, ...(code ? { couponCode: code } : {}) }),
    onSuccess: (o) => {
      toast.success(`Order ${o.number} sent to ${o.seller.name}`)
      clear(user)
      setNote('')
      setCoupon('')
      setOpen(false)
      qc.invalidateQueries({ queryKey: ['portal', 'trade'] })
    },
    onError: (e: unknown) => toast.error((e as Error).message),
  })
  if (!can('buying.manage') || !lines.length) return null
  return (
    <>
      <div className="no-print fixed bottom-[calc(84px+env(safe-area-inset-bottom))] right-3 z-30 md:bottom-5 md:right-6">
        <Button onClick={() => setOpen(true)}>
          <ShoppingCart className="h-4 w-4" /> Cart ({lines.length})
        </Button>
      </div>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        className="max-w-2xl"
        title="Your cart"
        description="Your supplier bills the order from its own stock, and you are told."
        footer={
          <>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Keep looking
            </Button>
            <Button loading={send.isPending} onClick={() => send.mutate()}>
              Send order
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {sellers.length > 1 && (
            <Field label="Order from">
              <Select value={seller} onChange={(e) => setSeller(e.target.value)}>
                {sellers.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <ul className="divide-y divide-line">
            {priced.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center gap-2 py-2">
                <span className="min-w-0 flex-[1_1_180px]">
                  <b className="block text-[13.5px] [overflow-wrap:anywhere]">{l.name}</b>
                  <span className="text-xs text-dim">{l.unitAt != null ? `${money(l.unitAt)} × ${l.qty} = ${money(l.unitAt * l.qty)}` : 'Priced by your supplier'}</span>
                </span>
                <Stepper qty={l.qty} onChange={(n) => setQty(user, l.id, n)} label={l.name} />
                <Button size="sm" variant="ghost" onClick={() => remove(user, l.id)} aria-label={`Remove ${l.name}`}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              </li>
            ))}
          </ul>
          <p className="flex justify-between text-[14px] font-extrabold">
            <span>Estimate before GST{unpriced ? ' (without unpriced items)' : ''}</span>
            <span className="tabular-nums">{money(total)}</span>
          </p>
          <p className="text-xs text-faint">The final amount, GST and any discount are on your supplier’s bill.</p>
          {usable.length > 0 && (
            <Field label="Coupon (optional)" hint="Your supplier applies it on the bill, where the prices give its discount (before GST).">
              <Select value={code} onChange={(e) => setCoupon(e.target.value)}>
                <option value="">No coupon</option>
                {usable.map((c) => (
                  <option key={c.id} value={c.code}>
                    {c.code} · {c.offer}
                    {c.minValue ? ` · on ${money(c.minValue)}+` : ''}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Field label="Note (optional)">
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="When you need it, delivery address, anything else" />
          </Field>
        </div>
      </Dialog>
    </>
  )
}
