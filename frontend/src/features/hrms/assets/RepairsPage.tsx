import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import { Search, Wrench } from 'lucide-react'
import { api, qs } from '@/lib/api'
import { fmtDateTime } from '@/lib/utils'
import type { Column } from '@/components/ui/data-table'
import { Input, Segmented } from '@/components/ui/form'
import { Badge, Empty, ErrorState, PageHeader, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { Figure } from '../ui'
import { plural, useDebounced, usePage } from '../util'
import { RepairSheet } from './RepairSheet'
import type { Listed, Repair, RepairList, RepairStatus } from './types'
import { Callout, MissingLink, RepairBadge, SEG_TOUCH, TableOrCards } from './ui'
import { fmtDay, rupees, useOpenParam } from './util'

type View = 'all' | RepairStatus

const columns: Column<Repair>[] = [
  { key: 'asset', header: 'Asset', fixed: true, cell: (r) => <span className="block min-w-0"><b className="block">{r.asset.tag}</b><small className="text-xs text-faint">{r.asset.name}</small></span> },
  { key: 'issue', header: 'Problem', cell: (r) => <span className="block max-w-xs wrap-anywhere">{r.issue}</span> },
  { key: 'status', header: 'Status', cell: (r) => <span className="flex flex-wrap gap-1"><RepairBadge r={r} />{r.warrantyService && <Badge tone="info">Warranty</Badge>}</span> },
  { key: 'raised', header: 'Raised', cell: (r) => fmtDateTime(r.raisedAt) },
  { key: 'provider', header: 'Service provider', cell: (r) => r.provider || '—' },
  { key: 'expected', header: 'Expected back', cell: (r) => (r.expectedBack ? fmtDay(r.expectedBack) : '—') },
  { key: 'cost', header: 'Cost', cell: (r) => (r.status === 'completed' ? (r.costPaise === null ? 'Not recorded' : rupees(r.costPaise)) : '—') },
]

/**
 * Repair & Maintenance (HR and the Super Admin): every repair request, from the request to the service provider to completion. A repair is raised from
 * an asset's page or from a returned asset's outcome, and shows up here. A link from elsewhere (?repair=<id>) opens that repair.
 */
export default function RepairsPage() {
  const [params] = useSearchParams()
  const [view, setView] = useState<View>(['requested', 'in_repair', 'completed', 'cancelled'].includes(params.get('status') || '') ? (params.get('status') as RepairStatus) : 'all')
  const [search, setSearch] = useState('')
  const [open, setOpenRepair, junkLink] = useOpenParam('repair')
  const q = useDebounced(search.trim())
  const [page, setPage] = usePage(JSON.stringify([view, q]))
  const list = useQuery({
    queryKey: ['hrms', 'assets', 'repairs', { view, q, page }],
    queryFn: () => api<Listed<RepairList>>(`/hrms/assets/repairs${qs({ status: view === 'all' ? '' : view, q, page })}`),
    placeholderData: keepPreviousData,
  })
  const d = list.data?.data
  const pages = list.data?.meta
  const c = d?.counts
  const count = (s: RepairStatus) => (c ? ` (${c[s]})` : '')

  return (
    <div className="page-in">
      <PageHeader
        kicker="Human Resources"
        title="Repair & Maintenance"
        subtitle="Repair requests for company assets: the service provider, warranty service, temporary replacements and what each repair cost."
      />
      <div className="space-y-4">
        {junkLink && <MissingLink what="a repair" onDismiss={() => setOpenRepair(null)} />}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5" role="group" aria-label="Repair counts">
          <Figure label="Open repairs" value={c ? c.open : '…'} tone={c?.open ? 'warn' : undefined} />
          <Figure label="Requested" value={c ? c.requested : '…'} />
          <Figure label="In repair" value={c ? c.in_repair : '…'} />
          <Figure label="Completed" value={c ? c.completed : '…'} />
          <Figure label="Cost of finished repairs" value={d ? rupees(d.completedCostPaise) : '…'} />
        </div>
        <p className="text-xs text-dim">The cost adds up the repairs where a cost was recorded. A repair completed with no cost recorded adds nothing and is shown as “Not recorded”.</p>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            className={SEG_TOUCH}
            label="Show"
            value={view}
            onChange={setView}
            options={[
              { value: 'all', label: 'All' },
              { value: 'requested', label: `Requested${count('requested')}` },
              { value: 'in_repair', label: `In repair${count('in_repair')}` },
              { value: 'completed', label: `Completed${count('completed')}` },
              { value: 'cancelled', label: `Cancelled${count('cancelled')}` },
            ]}
          />
          <div className="relative ml-auto w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Asset number, brand or model" aria-label="Search the repairs" className="pl-9" />
          </div>
        </div>
        {list.error && !d ? <ErrorState error={list.error} onRetry={list.refetch} /> : !d ? <SkeletonRows rows={4} /> : !d.items.length ? (
          <Panel>
            <Empty title={q || view !== 'all' ? 'No repairs match' : 'No repairs yet'} icon={<Wrench className="h-6 w-6" />}>
              {q || view !== 'all' ? 'Try another group or other words.' : 'Raise one from an asset’s page in Asset Inventory, or send a returned asset for repair when its return is approved. It then shows up here.'}
            </Empty>
          </Panel>
        ) : (
          <>
            <TableOrCards
              id="hrms-repairs"
              label="Repairs"
              rows={d.items}
              columns={columns}
              onOpen={(r) => setOpenRepair(r.id)}
              openLabel={(r) => `Repair of ${r.asset.tag}, ${r.status.replace('_', ' ')}: open`}
              card={(r) => (
                <>
                  <span className="flex flex-wrap items-center gap-1.5"><b className="text-[13px]">{r.asset.tag}</b><RepairBadge r={r} />{r.warrantyService && <Badge tone="info">Warranty</Badge>}</span>
                  <b className="wrap-anywhere text-[14px]">{r.issue}</b>
                  <span className="text-xs text-dim">{r.asset.name} · raised {fmtDateTime(r.raisedAt)}</span>
                  <span className="text-xs text-faint">{[r.provider, r.expectedBack && r.open ? `expected back ${fmtDay(r.expectedBack)}` : null, r.status === 'completed' ? `cost ${r.costPaise === null ? 'not recorded' : rupees(r.costPaise)}` : null].filter(Boolean).join(' · ') || 'No service provider yet'}</span>
                </>
              )}
            />
            {pages && <Pagination page={pages.page} pages={pages.pages} total={pages.total} onPage={setPage} />}
            <p className="sr-only" role="status" aria-live="polite">{plural(pages?.total || 0, 'repair')} shown</p>
          </>
        )}
        <Callout>A temporary replacement is another available asset given to the person whose asset is away. It has its own handover form and is returned like any other asset, on Asset Returns.</Callout>
      </div>
      {open && <RepairSheet id={open} onClose={() => setOpenRepair(null)} />}
    </div>
  )
}
