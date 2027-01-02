import { useEffect, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Award, Camera, ChevronLeft, ChevronRight, Copy, Minus, MessageCircleQuestion, Plus, RotateCcw, Search, Share2, ShoppingCart, Star, Trash2 } from 'lucide-react'
import { api, get, post, qs } from '@/lib/api'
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
import { Carousel, Nothing, Picture, Tabs, aboutTabs, type About } from './product-bits'

/**
 * The first page of a distributor's or dealer's login: the products on sale, at its own prices, with a cart
 * that sends an order. Everything comes from /portal/trade/catalog, which never carries a purchase cost,
 * a vendor or another partner's price.
 */
type Product = {
  id: string; name: string; sku: string; unit: string; gstRate: number; brand: string; category: string; series: string; barcode: string
  available: number; points: number; photo: string | null; isNew: boolean; companyStock: 'in' | 'out' | null; prices: Offer[]
}
type Detail = Product & About & { hsn: string; accessories: Product[]; previousId: string | null; nextId: string | null; favourite: boolean; favourites: number; share: string }
type Shelves = { categories: string[]; shelves: { series: string; total: number; items: Product[] }[] }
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

/** The categories, down the left. */
function Rail({ categories, on, pick }: { categories: string[]; on: string; pick: (c: string) => void }) {
  return (
    <nav aria-label="Categories" className="sticky top-2 max-h-[72vh] w-[92px] shrink-0 self-start overflow-y-auto rounded-2xl bg-s2 py-1 [scrollbar-width:none] sm:w-[150px] [&::-webkit-scrollbar]:hidden">
      {['', ...categories].map((c) => (
        <button
          key={c}
          type="button"
          aria-pressed={on === c}
          onClick={() => pick(c)}
          className={cn('press block w-full rounded-xl px-2.5 py-3 text-left text-[12px] font-bold leading-snug [overflow-wrap:anywhere] sm:text-[13px]', on === c ? 'bg-surface text-accent shadow-panel' : 'text-dim hover:bg-hover')}
        >
          {c || 'All'}
        </button>
      ))}
    </nav>
  )
}

/** One series: its products side by side, and all of them behind its name. */
function Shelf({ series, total, items, open }: { series: string; total: number; items: Product[]; open: () => void }) {
  return (
    <section className="mb-5">
      <button type="button" onClick={open} className="press mb-2 flex items-center gap-1 text-[15px] font-extrabold" aria-label={`See all ${total} in ${series}`}>
        {series} <ChevronRight className="h-4 w-4" aria-hidden />
      </button>
      <ul className="flex gap-2.5 overflow-x-auto pb-2 [scrollbar-width:thin]">
        {items.map((p) => {
          const o = best(p)
          return (
            <li key={p.id} className="w-[128px] shrink-0 sm:w-[160px]">
              <Link to={`/portal/products/${p.id}`} className="press block rounded-panel border border-card-line bg-surface p-2 shadow-panel">
                <Picture src={p.photo} className="aspect-square" />
                <b className="mt-1.5 block truncate text-[12.5px]" title={p.name}>
                  {p.name}
                </b>
                <span className="block text-[13px] font-extrabold tabular-nums">{o ? money(o.price) : 'Ask for price'}</span>
              </Link>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

export function TradeShop() {
  const can = usePortalCan()
  const [sp, setSp] = useSearchParams()
  const { page, setPage } = usePage()
  const term = sp.get('q') || ''
  const category = sp.get('category') || ''
  const brand = sp.get('brand') || ''
  const series = sp.get('series') || ''
  const fresh = sp.get('new') === '1'
  const fav = sp.get('fav') === '1'
  const [text, setText] = useState(term)
  const [camera, setCamera] = useState(false)
  const box = useRef<HTMLInputElement>(null)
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
  // The Scan button of the phone's bar lands here.
  const scan = sp.get('scan') === '1'
  useEffect(() => {
    if (!scan) return
    if (cameraScans()) setCamera(true)
    else {
      toast.info('This browser cannot scan. Type the barcode or the model number.', { id: 'no-scan' })
      box.current?.focus()
    }
    set('scan', '')
  }, [scan])
  // Shelves while browsing; a flat list once something narrower is asked for.
  const shelved = !term && !brand && !series && !fresh && !fav
  const shelves = useQuery({
    queryKey: ['portal', 'trade', 'catalog', 'shelves', category],
    queryFn: () => get<Shelves>(`/portal/trade/shelves${qs({ category })}`),
    enabled: shelved,
    placeholderData: keepPreviousData,
  })
  const list = useQuery({ ...catalogue({ q: term, category, brand, series, fresh: fresh ? '1' : '', fav: fav ? '1' : '', page, limit: 24 }), enabled: !shelved })
  const arrivals = useQuery({ ...catalogue({ fresh: '1', sort: 'new', limit: 10 }), enabled: shelved && !category })
  const categories = (shelved ? shelves.data?.categories : list.data?.categories) || shelves.data?.categories || []
  const error = shelved ? shelves.error : list.error
  const d = list.data
  return (
    <div className="page-in pb-16">
      <PageHeader
        kicker="Partner portal"
        title="Products"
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
        {cameraScans() && (
          <Button variant="secondary" onClick={() => setCamera((c) => !c)} aria-label="Scan a barcode">
            <Camera className="h-4 w-4" /> <span className="max-sm:hidden">Scan</span>
          </Button>
        )}
        <label className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
          <Input ref={box} className="pl-9" type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Product name, model or barcode" aria-label="Search products" maxLength={100} />
        </label>
        {can('messages.view') && (
          <Link to="/portal/messages" className="press grid w-11 shrink-0 place-items-center rounded-xl border border-line" aria-label="Ask a question">
            <MessageCircleQuestion className="h-5 w-5" aria-hidden />
          </Link>
        )}
      </div>
      {camera && (
        <div className="mb-3 max-w-md">
          <CameraScan onCode={(c) => { setText(c); set('q', c); setCamera(false) }} onClose={() => setCamera(false)} />
        </div>
      )}
      <div className="mb-3 flex gap-1.5">
        <button type="button" aria-pressed={fresh} onClick={() => set('new', fresh ? '' : '1')} className={cn(chip, fresh ? 'border-accent bg-accent text-accent-fg' : 'border-line')}>
          New arrivals
        </button>
        <button type="button" aria-pressed={fav} onClick={() => set('fav', fav ? '' : '1')} className={cn(chip, fav ? 'border-accent bg-accent text-accent-fg' : 'border-line')}>
          Favourites
        </button>
        {(series || brand) && (
          <button type="button" onClick={() => setSp(category ? { category } : {}, { replace: true })} className={cn(chip, 'border-accent bg-accent text-accent-fg')}>
            {series || brand} ✕
          </button>
        )}
      </div>
      <div className="flex gap-2.5">
        <Rail categories={categories} on={category} pick={(c) => { setText(''); setSp(c ? { category: c } : {}, { replace: true }) }} />
        <div className="min-w-0 flex-1">
          {error ? (
            <ErrorState error={error} onRetry={shelved ? shelves.refetch : list.refetch} />
          ) : shelved ? (
            !shelves.data ? (
              <SkeletonRows />
            ) : !shelves.data.shelves.length ? (
              <Empty title="No products yet">Products appear here when the company adds them.</Empty>
            ) : (
              <>
                {!category && !!arrivals.data?.items.length && <Shelf series="New arrivals" total={arrivals.data.total} items={arrivals.data.items} open={() => set('new', '1')} />}
                {shelves.data.shelves.map((s) => (
                  <Shelf key={s.series} {...s} open={() => set('series', s.series)} />
                ))}
              </>
            )
          ) : !d ? (
            <SkeletonRows />
          ) : !d.items.length ? (
            <Empty title="Nothing matches">{fav ? 'Press the star on a product to keep it here.' : 'Try another word or category.'}</Empty>
          ) : (
            <>
              <Grid items={d.items} />
              <Pagination page={page} pages={Math.ceil(d.total / d.limit)} total={d.total} onPage={setPage} />
            </>
          )}
        </div>
      </div>
      <Cart />
    </div>
  )
}

/** The link anyone can open: the product without a price or stock. */
function ShareDialog({ token, name, open, onOpenChange }: { token: string; name: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const url = `${window.location.origin}/p/${token}`
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      toast.success('Link copied')
    } catch {
      toast.error('Could not copy. Select the link and copy it.')
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Sharing link" description="Anyone with this link sees the product, without your price or stock.">
      <div className="flex gap-2">
        <Input readOnly value={url} onFocus={(e) => e.currentTarget.select()} aria-label="Sharing link" />
        <Button variant="secondary" onClick={copy} aria-label="Copy the link">
          <Copy className="h-4 w-4" />
        </Button>
      </div>
      {!!navigator.share && (
        <Button className="mt-3" onClick={() => void navigator.share({ title: name, url }).catch(() => {})}>
          <Share2 className="h-4 w-4" /> Share
        </Button>
      )}
    </Dialog>
  )
}

const round = 'press grid h-11 w-11 shrink-0 place-items-center rounded-full border border-line'

export function TradeProductPage() {
  const { id = '' } = useParams()
  const add = useAdd()
  const qc = useQueryClient()
  const [qty, setQty] = useState(1)
  const [sharing, setSharing] = useState(false)
  useEffect(() => setQty(1), [id])
  const key = ['portal', 'trade', 'catalog', 'one', id]
  const q = useQuery({ queryKey: key, queryFn: () => get<Detail>(`/portal/trade/catalog/${id}`) })
  const p = q.data
  const star = useMutation({
    mutationFn: async (on: boolean) => (await api<{ data: { favourite: boolean; favourites: number } }>(`/portal/trade/catalog/${id}/favourite`, { method: on ? 'POST' : 'DELETE' })).data,
    onSuccess: (r) => {
      qc.setQueryData<Detail>(key, (old) => old && { ...old, ...r })
      void qc.invalidateQueries({ queryKey: ['portal', 'trade', 'catalog'], predicate: (x) => x.queryKey[3] !== 'one' })
    },
    onError: (e: unknown) => toast.error((e as Error).message),
  })
  const arrow = (to: string | null, label: string, Icon: typeof ChevronLeft) =>
    to ? (
      <Link to={`/portal/products/${to}`} replace className={round} aria-label={label}>
        <Icon className="h-5 w-5" aria-hidden />
      </Link>
    ) : (
      <span className={cn(round, 'opacity-30')} aria-hidden>
        <Icon className="h-5 w-5" />
      </span>
    )
  return (
    <div className="page-in pb-16">
      <Back to="/portal">Products</Back>
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !p ? (
        <SkeletonRows />
      ) : (
        <div key={p.id} className="mx-auto max-w-3xl space-y-4">
          <Carousel photos={p.photos} name={p.name} />
          <div className="flex items-start justify-end gap-2">
            <span className="text-center">
              <button type="button" aria-pressed={p.favourite} aria-label={p.favourite ? 'Remove from favourites' : 'Add to favourites'} disabled={star.isPending} onClick={() => star.mutate(!p.favourite)} className={cn(round, p.favourite && 'border-accent bg-accent text-accent-fg')}>
                <Star className={cn('h-5 w-5', p.favourite && 'fill-current')} aria-hidden />
              </button>
              <span className="block text-[11px] text-faint">{p.favourites}</span>
            </span>
            <button type="button" aria-label="Share" onClick={() => setSharing(true)} className={round}>
              <Share2 className="h-5 w-5" aria-hidden />
            </button>
          </div>
          <div className="flex items-center gap-2">
            {arrow(p.previousId, 'Previous product', ChevronLeft)}
            <h1 className="min-w-0 flex-1 text-center text-[22px] font-extrabold leading-tight [overflow-wrap:anywhere]">{p.name}</h1>
            {arrow(p.nextId, 'Next product', ChevronRight)}
          </div>
          <div className="text-center">
            <p className="text-[13px] text-dim">{[p.brand, p.category, p.sku && `Model ${p.sku}`, p.hsn && `HSN ${p.hsn}`].filter(Boolean).join(' · ')}</p>
            <div className="mt-2 flex justify-center">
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
            <div className="flex flex-wrap items-center justify-center gap-3">
              <Stepper qty={qty} onChange={setQty} label={p.name} />
              <Button onClick={() => add(p, qty)}>
                <ShoppingCart className="h-4 w-4" /> Add to cart
              </Button>
            </div>
          </Can>
          <Tabs tabs={aboutTabs(p, p.accessories.length ? <Grid items={p.accessories} /> : <Nothing />)} />
          <ShareDialog token={p.share} name={p.name} open={sharing} onOpenChange={setSharing} />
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
