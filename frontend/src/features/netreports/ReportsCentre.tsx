import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { cn } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Field, Input, Segmented, Select } from '@/components/ui/form'
import { Empty, ErrorState, PageHeader, Panel, SkeletonRows } from '@/components/ui/misc'
import type { Range } from '@/features/billing/kit'
import { ProductSearch, staffProducts, type Pick } from '@/features/partners/trade'
import { ENTRY_LABEL, type EntryKind } from '@/features/rewards/types'
import { PeriodPicker, ReportActions, ReportView, startRange, type Filter, type NetReport } from './ReportView'

/**
 * The reports centre (docs/CHANNEL_NETWORK_PLAN.md H4; the brief's 18): the company's twenty-seven reports
 * on its whole network, those this person may open, grouped by what they are about. Each takes the
 * filters it uses (period, partner, vendor, product, brand or category, serial number), prints, and
 * exports as CSV or Excel to those with reports.export.
 */
type Def = { key: string; title: string; group: string; filters: Filter[]; partnerKinds: string[] }
type Choices = {
  partners: { id: string; name: string; code: string; kind: 'distributor' | 'dealer'; active: boolean }[]
  vendors: { id: string; name: string }[]
  brands: string[]
  categories: string[]
}
type Goods = 'all' | 'product' | 'brand' | 'category'

export default function ReportsCentre() {
  const can = useCan()
  const org = useAuth((s) => s.profile?.tenant)
  const [params, setParams] = useSearchParams()
  const list = useQuery({ queryKey: ['network-reports'], queryFn: () => get<Def[]>('/network-reports') })
  const choices = useQuery({ queryKey: ['network-reports', 'choices'], queryFn: () => get<Choices>('/network-reports/choices'), staleTime: 60_000 })
  const active = list.data?.find((d) => d.key === params.get('r')) || list.data?.[0]
  const has = (f: Filter) => !!active?.filters.includes(f)

  const [range, setRange] = useState<Range>(startRange)
  const [partnerId, setPartnerId] = useState('')
  const [vendorId, setVendorId] = useState('')
  const [goods, setGoods] = useState<Goods>('all')
  const [product, setProduct] = useState<Pick | null>(null)
  const [brand, setBrand] = useState('')
  const [category, setCategory] = useState('')
  const [entry, setEntry] = useState<'' | EntryKind>('')
  const [serial, setSerial] = useState('')
  const [serialDeb, setSerialDeb] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setSerialDeb(serial.trim()), 300)
    return () => clearTimeout(t)
  }, [serial])

  // A partner of a kind this report does not take is dropped, not sent.
  const partners = useMemo(() => (choices.data?.partners || []).filter((p) => active?.partnerKinds.includes(p.kind)), [choices.data, active])
  const partner = partners.some((p) => p.id === partnerId) ? partnerId : ''
  const query = active && {
    ...(has('date') ? range : {}),
    partnerId: has('partner') && partner ? partner : undefined,
    vendorId: has('vendor') && vendorId ? vendorId : undefined,
    productId: has('product') && goods === 'product' ? product?.id : undefined,
    brand: has('product') && goods === 'brand' && brand ? brand : undefined,
    category: has('product') && goods === 'category' && category ? category : undefined,
    serial: has('serial') && serialDeb ? serialDeb : undefined,
    entry: has('entry') && entry ? entry : undefined,
  }
  const path = active ? `/network-reports/${active.key}${qs(query || {})}` : ''
  const rep = useQuery({ queryKey: ['network-reports', 'run', path], queryFn: () => get<NetReport>(path), enabled: !!active, placeholderData: keepPreviousData })

  if (list.error) return <ErrorState error={list.error} onRetry={list.refetch} />
  if (list.isLoading) return <SkeletonRows rows={5} />
  if (!list.data?.length) return <Empty title="No reports available">Your role cannot open any of the network reports.</Empty>
  const groups = [...new Set(list.data.map((d) => d.group))]
  const pick = (key: string) => setParams((p) => { p.set('r', key); return p }, { replace: true })
  const report = rep.data?.key === active?.key ? rep.data : undefined

  return (
    <div className="space-y-4">
      <PageHeader kicker="Partners" title="Reports centre" subtitle="The whole network: buying and selling at every level, stock, money, problems and rewards." />
      <div className="no-print space-y-3">
        <div className="grid gap-3 lg:grid-cols-5">
          {groups.map((g) => (
            <div key={g} className="min-w-0">
              <div className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-dim">{g}</div>
              <div className="flex flex-wrap gap-1.5" role="tablist" aria-label={g}>
                {list.data.filter((d) => d.group === g).map((d) => (
                  <button
                    key={d.key}
                    type="button"
                    role="tab"
                    aria-selected={active?.key === d.key}
                    onClick={() => pick(d.key)}
                    className={cn('rounded-xl border px-2.5 py-1.5 text-left text-[12.5px] font-bold transition', active?.key === d.key ? 'border-accent bg-tint text-accent' : 'border-line bg-surface text-dim hover:text-fg')}
                  >
                    {d.title}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
        <Panel>
          <div className="flex flex-wrap items-end gap-3">
            {has('date') && <PeriodPicker value={range} onChange={setRange} />}
            {has('partner') && (
              <Field label="Partner" className="w-60">
                <Select value={partner} onChange={(e) => setPartnerId(e.target.value)}>
                  <option value="">Every {active!.partnerKinds.length === 1 ? active!.partnerKinds[0] : 'partner'}</option>
                  {partners.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                      {p.code ? ` (${p.code})` : ''}
                      {active!.partnerKinds.length > 1 ? ` · ${p.kind}` : ''}
                      {p.active ? '' : ' · disabled'}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            {has('vendor') && (
              <Field label="Vendor" className="w-56">
                <Select value={vendorId} onChange={(e) => setVendorId(e.target.value)}>
                  <option value="">Every vendor</option>
                  {choices.data?.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
                </Select>
              </Field>
            )}
            {has('product') && (
              <>
                <Field label="Goods">
                  <Segmented<Goods>
                    label="Goods"
                    value={goods}
                    onChange={setGoods}
                    options={[{ value: 'all', label: 'All' }, ...(can('products.view') ? [{ value: 'product' as const, label: 'Product' }] : []), { value: 'brand', label: 'Brand' }, { value: 'category', label: 'Category' }]}
                  />
                </Field>
                {goods === 'product' && (product ? (
                  <Field label="Product">
                    <span className="inline-flex h-10 items-center gap-2 rounded-xl border border-line bg-s2 px-3 text-sm font-semibold">
                      {product.name}
                      <button type="button" aria-label="Clear the product" onClick={() => setProduct(null)} className="text-faint hover:text-bad"><X className="h-4 w-4" /></button>
                    </span>
                  </Field>
                ) : (
                  <Field label="Product" className="w-72"><ProductSearch search={staffProducts} onPick={setProduct} /></Field>
                ))}
                {goods === 'brand' && (
                  <Field label="Brand" className="w-48">
                    <Select value={brand} onChange={(e) => setBrand(e.target.value)}>
                      <option value="">Any brand</option>
                      {choices.data?.brands.map((b) => <option key={b} value={b}>{b}</option>)}
                    </Select>
                  </Field>
                )}
                {goods === 'category' && (
                  <Field label="Category" className="w-48">
                    <Select value={category} onChange={(e) => setCategory(e.target.value)}>
                      <option value="">Any category</option>
                      {choices.data?.categories.map((c) => <option key={c} value={c}>{c}</option>)}
                    </Select>
                  </Field>
                )}
              </>
            )}
            {has('serial') && (
              <Field label="Serial number" className="w-48">
                <Input value={serial} onChange={(e) => setSerial(e.target.value)} placeholder="Part of a serial" />
              </Field>
            )}
            {has('entry') && (
              <Field label="Kind of entry" className="w-48">
                <Select value={entry} onChange={(e) => setEntry(e.target.value as '' | EntryKind)}>
                  <option value="">Every kind</option>
                  {(Object.keys(ENTRY_LABEL) as EntryKind[]).map((k) => <option key={k} value={k}>{ENTRY_LABEL[k]}</option>)}
                </Select>
              </Field>
            )}
            <span className="flex-1" />
            {active && <ReportActions path={path} name={`${active.key}-${has('date') ? `${range.from}-to-${range.to}` : 'now'}`} canExport={can('reports.export')} disabled={!report} />}
          </div>
        </Panel>
      </div>
      <ReportView report={report} error={rep.error} onRetry={rep.refetch} fetching={rep.isFetching} org={org?.settings?.legalName || org?.name} />
    </div>
  )
}
