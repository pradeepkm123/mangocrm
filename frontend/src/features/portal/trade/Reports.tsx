import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { get, qs } from '@/lib/api'
import { cn } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { Field, Select } from '@/components/ui/form'
import { ErrorState, PageHeader, Panel, SkeletonRows } from '@/components/ui/misc'
import type { Range } from '@/features/billing/kit'
import { PeriodPicker, ReportActions, ReportView, startRange, type Filter, type NetReport } from '@/features/netreports/ReportView'

/**
 * A distributor's or dealer's own reports (docs/CHANNEL_NETWORK_PLAN.md H4; the brief's 15.14):
 * purchases, its sales, stock, credit, what is owed to it, product movement, returns and rewards.
 * Only its own records; each prints and exports as CSV or Excel.
 */
type Def = { key: string; title: string; filters: Filter[] }
type Other = { id: string; name: string; kind: 'company' | 'distributor' | 'dealer' }
type List = { reports: Def[]; partners: Other[]; products: { id: string; name: string }[] }

// Who the "with" filter offers on each report: suppliers for purchases, dealers for sales and dues.
const OTHERS: Record<string, Other['kind'][]> = { purchases: ['company', 'distributor'], sales: ['dealer'], collections: ['dealer'], returns: ['company', 'distributor', 'dealer'] }

export function TradeReports() {
  const org = useAuth((s) => s.profile?.tenant)
  const [params, setParams] = useSearchParams()
  const list = useQuery({ queryKey: ['portal', 'business-reports'], queryFn: () => get<List>('/portal/trade/business-reports') })
  const active = list.data?.reports.find((d) => d.key === params.get('r')) || list.data?.reports[0]
  const has = (f: Filter) => !!active?.filters.includes(f)
  const [range, setRange] = useState<Range>(startRange)
  const [otherId, setOtherId] = useState('')
  const [productId, setProductId] = useState('')

  const others = useMemo(() => (list.data?.partners || []).filter((p) => (OTHERS[active?.key || ''] || []).includes(p.kind)), [list.data, active])
  const other = others.some((p) => p.id === otherId) ? otherId : ''
  const query = {
    ...(has('date') ? range : {}),
    partnerId: has('partner') && other ? other : undefined,
    productId: has('product') && productId ? productId : undefined,
  }
  const path = active ? `/portal/trade/business-reports/${active.key}${qs(query)}` : ''
  const rep = useQuery({ queryKey: ['portal', 'business-report', path], queryFn: () => get<NetReport>(path), enabled: !!active, placeholderData: keepPreviousData })

  if (list.error) return <ErrorState error={list.error} onRetry={list.refetch} />
  if (!list.data || !active) return <SkeletonRows rows={5} />
  const report = rep.data?.key === active.key ? rep.data : undefined
  return (
    <div className="space-y-4">
      <PageHeader title="Reports" subtitle="Your own business: what you bought and sold, your stock, credit, dues, returns and points." />
      <div className="no-print space-y-3">
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Reports">
          {list.data.reports.map((d) => (
            <button
              key={d.key}
              type="button"
              role="tab"
              aria-selected={active.key === d.key}
              onClick={() => setParams((p) => { p.set('r', d.key); return p }, { replace: true })}
              className={cn('rounded-xl border px-3 py-1.5 text-[12.5px] font-bold transition', active.key === d.key ? 'border-accent bg-tint text-accent' : 'border-line bg-surface text-dim hover:text-fg')}
            >
              {d.title}
            </button>
          ))}
        </div>
        <Panel>
          <div className="flex flex-wrap items-end gap-3">
            {has('date') && <PeriodPicker value={range} onChange={setRange} />}
            {has('partner') && others.length > 0 && (
              <Field label="With" className="w-56">
                <Select value={other} onChange={(e) => setOtherId(e.target.value)}>
                  <option value="">Everyone</option>
                  {others.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </Select>
              </Field>
            )}
            {has('product') && (
              <Field label="Product" className="w-60">
                <Select value={productId} onChange={(e) => setProductId(e.target.value)}>
                  <option value="">Every product</option>
                  {list.data.products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </Select>
              </Field>
            )}
            <span className="flex-1" />
            <ReportActions path={path} name={`${active.key}-${has('date') ? `${range.from}-to-${range.to}` : 'now'}`} canExport disabled={!report} />
          </div>
        </Panel>
      </div>
      <ReportView report={report} error={rep.error} onRetry={rep.refetch} fetching={rep.isFetching} org={org?.name} />
    </div>
  )
}
