import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { get, qs } from '@/lib/api'
import { Field, Input, Select } from '@/components/ui/form'
import { Empty, ErrorState, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { SearchBox, Stat } from '@/features/billing/kit'
import { Table, money, th } from '@/features/portal/ui'
import type { Overview, WarehouseList } from './types'

const num = (n: number) => n.toLocaleString('en-IN')

/** The inventory (5.5): the company's stock by status, by brand, and by product in each warehouse. */
export default function OverviewTab() {
  const [warehouseId, setWarehouseId] = useState('')
  const [q, setQ] = useState('')
  const [brand, setBrand] = useState('')
  const [category, setCategory] = useState('')
  const [page, setPage] = useState(1)
  const list = useQuery({ queryKey: ['warehouses', 'list'], queryFn: () => get<WarehouseList>('/warehouses') })
  const r = useQuery({
    queryKey: ['warehouses', 'overview', warehouseId, q, brand, category, page],
    queryFn: () => get<Overview>(`/warehouses/overview${qs({ warehouseId: warehouseId || undefined, q: q || undefined, brand: brand.trim() || undefined, category: category.trim() || undefined, page, limit: 50 })}`),
    placeholderData: keepPreviousData,
  })
  const d = r.data
  const reset = (fn: () => void) => { fn(); setPage(1) }
  return (
    <div className="space-y-4">
      <Panel>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Warehouse" className="w-56">
            <Select value={warehouseId} onChange={(e) => reset(() => setWarehouseId(e.target.value))}>
              <option value="">All warehouses</option>
              {list.data?.items.map((w) => <option key={w.id} value={w.id}>{w.name}{w.status === 'inactive' ? ' (inactive)' : ''}</option>)}
            </Select>
          </Field>
          <Field label="Product" className="w-64"><SearchBox value={q} onChange={(v) => reset(() => setQ(v))} placeholder="Name, SKU or brand" /></Field>
          <Field label="Brand" className="w-40"><Input value={brand} onChange={(e) => reset(() => setBrand(e.target.value))} placeholder="Any brand" /></Field>
          <Field label="Category" className="w-40"><Input value={category} onChange={(e) => reset(() => setCategory(e.target.value))} placeholder="Any category" /></Field>
        </div>
      </Panel>

      {r.isError ? <ErrorState error={r.error} onRetry={() => r.refetch()} /> : !d ? <SkeletonRows rows={8} /> : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            {d.statuses.map((s) => <Stat key={s.key} label={s.label} value={num(s.qty)} sub={s.note} tone={s.key === 'missing' && s.qty ? 'bad' : s.key === 'quarantined' && s.qty ? 'warn' : undefined} />)}
          </div>
          <p className="text-xs text-dim">Stock value at purchase price: <b className="tabular-nums text-fg">{money(d.totals.value)}</b> for {num(d.totals.qty)} units. Under inspection, quarantined, damaged, returned and sold count serial-numbered units.</p>

          <Panel title="By product" pad={false}>
            <div className="p-4">
              {!d.items.length ? <Empty title="No stock here">Products that keep stock show here once they have some.</Empty> : (
                <Table min={560 + d.warehouses.length * 110} head={
                  <tr>
                    <th className={th}>Product</th>
                    {d.warehouses.map((w) => <th key={w.id} className={`${th} text-right`}>{w.name}</th>)}
                    {!warehouseId && <><th className={`${th} text-right`}>On the way</th><th className={`${th} text-right`}>Missing</th></>}
                    <th className={`${th} text-right`}>Total</th>
                    <th className={`${th} text-right`}>Value</th>
                  </tr>
                }>
                  {d.items.map((i) => (
                    <tr key={i.productId} className="border-t border-line">
                      <td className={th}>
                        <span className="font-semibold">{i.name}</span>
                        <span className="block text-xs text-dim">{[i.sku, i.brand, i.category].filter(Boolean).join(' · ')}</span>
                      </td>
                      {i.warehouses.map((x, k) => <td key={k} className={`${th} text-right tabular-nums ${x < 0 ? 'font-bold text-bad' : x ? '' : 'text-faint'}`}>{num(x)}</td>)}
                      {!warehouseId && <><td className={`${th} text-right tabular-nums ${i.transit ? '' : 'text-faint'}`}>{num(i.transit)}</td><td className={`${th} text-right tabular-nums ${i.missing ? 'font-bold text-bad' : 'text-faint'}`}>{num(i.missing)}</td></>}
                      <td className={`${th} text-right font-bold tabular-nums`}>{num(i.total)} <span className="text-xs font-normal text-dim">{i.unit}</span></td>
                      <td className={`${th} text-right tabular-nums`}>{money(i.value)}</td>
                    </tr>
                  ))}
                </Table>
              )}
              <Pagination page={d.page} pages={Math.ceil(d.total / d.limit)} total={d.total} onPage={setPage} />
              {d.items.some((i) => i.warehouses.some((x) => x < 0)) && <p className="mt-2 text-xs text-bad">A figure below zero: bills took more than that warehouse holds. Count it on a stock audit, or transfer stock to it.</p>}
            </div>
          </Panel>

          {d.brands.length > 0 && (
            <Panel title="By brand">
              <Table min={420} head={<tr><th className={th}>Brand</th><th className={`${th} text-right`}>Products</th><th className={`${th} text-right`}>Units</th><th className={`${th} text-right`}>Value</th></tr>}>
                {d.brands.map((b) => (
                  <tr key={b.brand} className="border-t border-line">
                    <td className={`${th} font-semibold`}>{b.brand}</td>
                    <td className={`${th} text-right tabular-nums`}>{num(b.products)}</td>
                    <td className={`${th} text-right tabular-nums`}>{num(b.qty)}</td>
                    <td className={`${th} text-right tabular-nums`}>{money(b.value)}</td>
                  </tr>
                ))}
              </Table>
            </Panel>
          )}
        </>
      )}
    </div>
  )
}
