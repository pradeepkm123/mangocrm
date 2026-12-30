import { useEffect, useId, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { api, get, qs } from '@/lib/api'
import type { Page } from '@/lib/types'
import { useCan } from '@/store/auth'
import { Checkbox, Field, Input, Segmented } from '@/components/ui/form'
import type { BProduct } from '@/features/billing/types'
import type { Member, Scope, ScopeView, Settings, Stage } from './types'

export const useRewardSettings = () => useQuery({ queryKey: ['rewards', 'settings'], queryFn: () => get<Settings>('/rewards/settings'), staleTime: 30_000 })

/** A rule's or campaign's products, in words. */
export function scopeLine(x: ScopeView) {
  const on = x.scope === 'all' ? 'Every product' : x.scope === 'product' ? x.products.map((p) => p.name).join(', ') : `${x.scope === 'brand' ? 'Brand' : 'Category'} ${x.values.join(', ')}`
  const extra = [x.serialOnly && 'serial-numbered units only', x.minQty > 1 && `${x.minQty}+ units a line`].filter(Boolean)
  return extra.length ? `${on} · ${extra.join(' · ')}` : on
}

/** The product side of a rule or campaign, as the form holds it. */
export type ScopeForm = { scope: Scope; values: string; products: { id: string; name: string }[]; serialOnly: boolean; minQty: string }
export const scopeForm = (x?: ScopeView): ScopeForm => ({
  scope: x?.scope || 'all', values: (x?.values || []).join(', '), products: x?.products || [], serialOnly: x?.serialOnly || false, minQty: String(x?.minQty || 1),
})
export const scopeBody = (f: ScopeForm) => ({
  scope: f.scope,
  values: ['brand', 'category'].includes(f.scope) ? f.values.split(',').map((v) => v.trim()).filter(Boolean) : [],
  productIds: f.scope === 'product' ? f.products.map((p) => p.id) : [],
  serialOnly: f.serialOnly,
  minQty: Math.max(1, Number(f.minQty) || 1),
})
export const scopeReady = (f: ScopeForm) => (f.scope !== 'product' || f.products.length > 0) && (!['brand', 'category'].includes(f.scope) || f.values.trim().length > 0)

export function ScopeFields({ f, set, disabled }: { f: ScopeForm; set: (p: Partial<ScopeForm>) => void; disabled?: boolean }) {
  const can = useCan()
  const uid = useId()
  // Category names come from the product list (only with products.view; typed by hand otherwise).
  const facets = useQuery({ queryKey: ['billing', 'product-facets', 'names'], queryFn: () => get<{ categoryNames: string[] }>('/billing/products/facets'), enabled: f.scope === 'category' && can('products.view'), staleTime: 60_000 })
  return (
    <div className="grid gap-3">
      <Field label="Products">
        <Segmented
          label="Products"
          value={f.scope}
          onChange={(scope) => !disabled && set({ scope })}
          options={[{ value: 'all', label: 'All' }, { value: 'category', label: 'Category' }, { value: 'brand', label: 'Brand' }, { value: 'product', label: 'Chosen products' }].map((o) => ({ ...o, value: o.value as Scope, disabled }))}
        />
      </Field>
      {(f.scope === 'category' || f.scope === 'brand') && (
        <Field label={f.scope === 'brand' ? 'Brands' : 'Categories'} hint="Separate several with commas. They are matched without regard to capitals.">
          <Input value={f.values} onChange={(e) => set({ values: e.target.value })} disabled={disabled} list={f.scope === 'category' ? `${uid}-cats` : undefined} placeholder={f.scope === 'brand' ? 'Lumen, Wirex' : 'Camera 4MP'} />
          {f.scope === 'category' && <datalist id={`${uid}-cats`}>{(facets.data?.categoryNames || []).map((c) => <option key={c} value={c} />)}</datalist>}
        </Field>
      )}
      {f.scope === 'product' && <ProductsPick value={f.products} onChange={(products) => set({ products })} disabled={disabled} />}
      <div className="flex flex-wrap items-end gap-4">
        <Field label="Least units in a line" className="w-44">
          <Input type="number" min={1} value={f.minQty} onChange={(e) => set({ minQty: e.target.value })} disabled={disabled} />
        </Field>
        <Checkbox checked={f.serialOnly} onChange={(serialOnly) => !disabled && set({ serialOnly })} label="Only units with a serial number" className="pb-2.5" />
      </div>
    </div>
  )
}

/** Choose several products (or, `single`, one) by name or SKU. */
export function ProductsPick({ value, onChange, disabled, single, label = 'Chosen products' }: { value: { id: string; name: string }[]; onChange: (v: { id: string; name: string }[]) => void; disabled?: boolean; single?: boolean; label?: string }) {
  const [q, setQ] = useState('')
  const dq = useDebounced(q)
  const found = useQuery({
    queryKey: ['products', 'search', dq],
    queryFn: () => api<Page<BProduct>>(`/products${qs({ active: 'true', q: dq || undefined, limit: 20 })}`),
    enabled: dq.length > 0 && !disabled,
    staleTime: 30_000,
  })
  const list = (found.data?.data || []).filter((p) => !value.some((v) => v.id === p.id))
  const full = single && value.length > 0
  return (
    <Field label={label}>
      {value.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {value.map((p) => (
            <span key={p.id} className="inline-flex items-center gap-1 rounded-lg bg-s2 py-1 pl-2.5 pr-1 text-[12.5px] font-semibold">
              {p.name}
              {!disabled && <button type="button" aria-label={`Remove ${p.name}`} className="rounded p-0.5 text-faint hover:text-bad" onClick={() => onChange(value.filter((v) => v.id !== p.id))}><X className="h-3.5 w-3.5" /></button>}
            </span>
          ))}
        </div>
      )}
      {!disabled && !full && <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search a product by name or SKU" aria-label={`${label}: search a product`} />}
      {dq && !disabled && !full && (
        <ul className="mt-1.5 max-h-48 overflow-y-auto rounded-xl border border-line">
          {found.isFetching && !list.length && <li className="px-3 py-2 text-xs text-faint">Searching…</li>}
          {!found.isFetching && !list.length && <li className="px-3 py-2 text-xs text-faint">{found.error ? (found.error as Error).message : 'No other product matches'}</li>}
          {list.map((p) => (
            <li key={p.id}>
              <button type="button" className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-[13px] hover:bg-hover" onClick={() => { onChange([...value, { id: p.id, name: p.name }]); setQ('') }}>
                <span className="truncate">{p.name}</span>
                <span className="shrink-0 text-xs text-faint">{[p.brand, p.category].filter(Boolean).join(' · ')}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Field>
  )
}

/** Choose distributors or dealers from the rewards members. */
export function PartnerPick({ value, onChange, kind, multi, label }: { value: { id: string; name: string }[]; onChange: (v: { id: string; name: string }[]) => void; kind?: Stage; multi?: boolean; label: string }) {
  const [q, setQ] = useState('')
  const dq = useDebounced(q)
  const found = useQuery({
    queryKey: ['rewards', 'members', 'pick', kind || '', dq],
    queryFn: () => get<{ items: Member[] }>(`/rewards/members${qs({ q: dq || undefined, kind, limit: 20 })}`),
    enabled: dq.length > 0,
    staleTime: 30_000,
  })
  const list = (found.data?.items || []).filter((p) => !value.some((v) => v.id === p.id))
  const full = !multi && value.length > 0
  return (
    <Field label={label}>
      {value.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {value.map((p) => (
            <span key={p.id} className="inline-flex items-center gap-1 rounded-lg bg-s2 py-1 pl-2.5 pr-1 text-[12.5px] font-semibold">
              {p.name}
              <button type="button" aria-label={`Remove ${p.name}`} className="rounded p-0.5 text-faint hover:text-bad" onClick={() => onChange(value.filter((v) => v.id !== p.id))}><X className="h-3.5 w-3.5" /></button>
            </span>
          ))}
        </div>
      )}
      {!full && <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={kind === 'distributor' ? 'Search a distributor' : 'Search a distributor or dealer'} aria-label={label} />}
      {dq && !full && (
        <ul className="mt-1.5 max-h-48 overflow-y-auto rounded-xl border border-line">
          {found.isFetching && !list.length && <li className="px-3 py-2 text-xs text-faint">Searching…</li>}
          {!found.isFetching && !list.length && <li className="px-3 py-2 text-xs text-faint">{found.error ? (found.error as Error).message : 'No other partner matches'}</li>}
          {list.map((p) => (
            <li key={p.id}>
              <button type="button" className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-[13px] hover:bg-hover" onClick={() => { onChange(multi ? [...value, { id: p.id, name: p.name }] : [{ id: p.id, name: p.name }]); setQ('') }}>
                <span className="truncate">{p.name}</span>
                <span className="shrink-0 text-xs capitalize text-faint">{p.kind}{p.code ? ` · ${p.code}` : ''}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Field>
  )
}

export function useDebounced(v: string, ms = 250) {
  const [d, setD] = useState(v.trim())
  useEffect(() => {
    const t = setTimeout(() => setD(v.trim()), ms)
    return () => clearTimeout(t)
  }, [v, ms])
  return d
}

/** Today in India, as YYYY-MM-DD (the server's day for campaigns). */
export const todayIst = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10)

/** Which products a coupon or a target counts: all, categories, brands or chosen products. */
export type ProductScope = { scope: Scope; values: string; products: { id: string; name: string }[] }
export function ProductScopeFields({ f, set, disabled }: { f: ProductScope; set: (p: Partial<ProductScope>) => void; disabled?: boolean }) {
  return (
    <>
      <Field label="On">
        <Segmented
          label="On"
          value={f.scope}
          onChange={(scope) => !disabled && set({ scope })}
          options={[{ value: 'all', label: 'All products' }, { value: 'category', label: 'Category' }, { value: 'brand', label: 'Brand' }, { value: 'product', label: 'Chosen products' }].map((o) => ({ ...o, value: o.value as Scope, disabled }))}
        />
      </Field>
      {(f.scope === 'category' || f.scope === 'brand') && (
        <Field label={f.scope === 'brand' ? 'Brands' : 'Categories'} hint="Separate several with commas.">
          <Input value={f.values} onChange={(e) => set({ values: e.target.value })} disabled={disabled} placeholder={f.scope === 'brand' ? 'Lumen, Wirex' : 'Camera 4MP'} />
        </Field>
      )}
      {f.scope === 'product' && <ProductsPick value={f.products} onChange={(products) => set({ products })} disabled={disabled} />}
    </>
  )
}
export const productScopeReady = (f: ProductScope) => (f.scope !== 'product' || f.products.length > 0) && (!['brand', 'category'].includes(f.scope) || f.values.trim().length > 0)
export const productScopeBody = (f: ProductScope) => ({
  scope: f.scope,
  values: ['brand', 'category'].includes(f.scope) ? f.values.split(',').map((v) => v.trim()).filter(Boolean) : [],
  productIds: f.scope === 'product' ? f.products.map((p) => p.id) : [],
})
