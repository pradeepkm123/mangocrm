import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { PackageSearch } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { cn, inr } from '@/lib/utils'
import { Field, Select } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { SearchBox } from '../../billing/kit'
import { KEY, count, groupParts, type Product, type Products, type StockState, type Tile } from '../types'

const STATE: Record<StockState, { label: string; tone: 'ok' | 'warn' | 'bad' }> = { in: { label: 'In stock', tone: 'ok' }, low: { label: 'Low stock', tone: 'warn' }, out: { label: 'Out of stock', tone: 'bad' } }
type Filters = { q: string; category: string | null; state: '' | StockState; page: number }

/** A category tile that also filters the cards; pressed while its filter is on. */
function CategoryTile({ name, t, active, onClick }: { name: string; t: Tile; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'min-w-0 rounded-2xl border bg-surface p-4 text-left transition-colors hover:border-accent/50 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--ring)]',
        active ? 'border-accent bg-tint shadow-[0_8px_18px_color-mix(in_srgb,var(--accent)_16%,transparent)]' : 'border-line',
      )}
    >
      <div className="truncate text-[11.5px] font-bold uppercase tracking-wider text-faint">{name}</div>
      <div className="mt-1 truncate text-[22px] font-extrabold tabular-nums tracking-tight">{count(t.total)}</div>
      <div className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-dim">
        <span className="text-ok">In {t.inStock}</span>
        <span className="text-warn">Low {t.low}</span>
        <span className="text-bad">Out {t.out}</span>
      </div>
    </button>
  )
}

function ProductCard({ p }: { p: Product }) {
  const s = STATE[p.state]
  return (
    <article className="flex min-w-0 flex-col rounded-2xl border border-line bg-surface p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-[11.5px] font-bold uppercase tracking-wider text-faint">{p.brand || 'No brand'}</div>
          <h4 className="mt-0.5 break-words text-[15px] font-extrabold">{p.model || '—'}</h4>
        </div>
        <Badge tone={s.tone}>{s.label}</Badge>
      </div>
      {p.description && <p className="mt-1 line-clamp-2 text-[13px] text-dim">{p.description}</p>}
      <div className="mt-2 flex flex-wrap gap-1.5">
        {groupParts(p.subCategory, p.category).map((x) => (
          <Badge key={x}>{x}</Badge>
        ))}
        {p.spare && <Badge tone="info">Spare</Badge>}
        {p.accessory && <Badge tone="info">Accessory</Badge>}
        {p.disposed && <Badge tone="bad">Disposed</Badge>}
      </div>
      <dl className="mt-auto grid grid-cols-3 gap-2 border-t border-line pt-3 [&>div]:min-w-0">
        <div>
          <dt className="text-[11px] font-bold uppercase tracking-wider text-faint">Available</dt>
          <dd className="mt-0.5 truncate text-[13.5px] font-extrabold tabular-nums">
            {count(p.stock)} <span className="text-xs font-semibold text-faint">{p.unit}</span>
          </dd>
        </div>
        <div>
          <dt className="text-[11px] font-bold uppercase tracking-wider text-faint">Dealer price</dt>
          <dd className="mt-0.5 truncate text-[13.5px] font-extrabold tabular-nums">
            {p.dealerPrice ? inr(p.dealerPrice) : '—'}
            {p.mrp > 0 && p.mrp !== p.dealerPrice && (
              <s className="ml-1.5 text-xs font-semibold text-faint" aria-label={`MRP ${inr(p.mrp)}`}>
                {inr(p.mrp)}
              </s>
            )}
          </dd>
        </div>
        <div>
          <dt className="text-[11px] font-bold uppercase tracking-wider text-faint">Warranty</dt>
          <dd className="mt-0.5 truncate text-[13.5px] font-semibold">{p.warranty || '—'}</dd>
        </div>
      </dl>
    </article>
  )
}

/** The inventory software's products: category tiles with in / low / out counts, search and product cards. */
export default function ProductsTab() {
  const [f, setF] = useState<Filters>({ q: '', category: null, state: '', page: 1 })
  const set = (patch: Partial<Filters>) => setF((x) => ({ ...x, ...patch, page: patch.page ?? 1 }))
  const q = useQuery({
    queryKey: [KEY, 'products', f],
    queryFn: () => get<Products>(`/warehouse/products${qs({ q: f.q, category: f.category ?? undefined, state: f.state, page: f.page, limit: 24 })}`),
    placeholderData: keepPreviousData,
    retry: false,
  })
  const d = q.data
  const pages = d ? Math.max(1, Math.ceil(d.total / d.limit)) : 1
  const filtered = f.q || f.category !== null || f.state

  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!d) return <SkeletonRows rows={5} />
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
        <CategoryTile name="All products" t={d.all} active={f.category === null} onClick={() => set({ category: null })} />
        {d.categories.map((c) => {
          const key = c.name || '(none)'
          return <CategoryTile key={key} name={c.name || 'No category'} t={c} active={f.category === key} onClick={() => set({ category: f.category === key ? null : key })} />
        })}
      </div>
      <Panel>
        <div className="mb-4 flex flex-wrap items-end gap-2">
          <SearchBox value={f.q} onChange={(v) => set({ q: v })} placeholder="Search brand, model, category…" />
          <Field label="Stock" className="w-40">
            <Select value={f.state} onChange={(e) => set({ state: e.target.value as Filters['state'] })} aria-label="Stock">
              <option value="">All</option>
              <option value="in">In stock</option>
              <option value="low">Low stock</option>
              <option value="out">Out of stock</option>
            </Select>
          </Field>
        </div>
        {!d.items.length ? (
          <Empty title={filtered ? 'No product matches these filters' : 'No products in the inventory software'} icon={<PackageSearch className="h-6 w-6" />}>
            {filtered && (
              <button type="button" className="text-accent underline" onClick={() => setF({ q: '', category: null, state: '', page: 1 })}>
                Clear the filters
              </button>
            )}
          </Empty>
        ) : (
          <div className={cn('grid gap-3 sm:grid-cols-2 xl:grid-cols-3', q.isFetching && 'opacity-70')}>
            {d.items.map((p) => (
              <ProductCard key={p.id} p={p} />
            ))}
          </div>
        )}
        <Pagination page={d.page} pages={pages} total={d.total} onPage={(page) => set({ page })} />
      </Panel>
    </div>
  )
}
